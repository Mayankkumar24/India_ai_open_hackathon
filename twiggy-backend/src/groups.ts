import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { tx, type Query } from "./db.js";
import {
  type Profile,
  requireThat,
  readDish,
  violation,
  quantity,
  Problem,
} from "./catalog.js";
import { groupLines } from "./deliveries.js";
import { checkout } from "./commerce.js";
type Member = { name: string; lines: Record<string, number> };
type Room = {
  id: string;
  host: string;
  invite: string;
  revision: number;
  expires: Date;
  placed?: string;
  closed: boolean;
  members: Record<string, Member>;
};
const uuid = z.string().uuid();
const nickname = z.string().trim().min(1).max(28);
const edit = z
  .object({
    dish_id: z.string().regex(/^D\d{4}$/),
    quantity: quantity.or(z.literal(0)),
    revision: z.number().int().nonnegative(),
  })
  .strict();
const join = z.object({ name: nickname, invite: uuid }).strict();
export const groupRoutes = Router();
async function room(q: Query, id: string) {
  const [row] = await q(
    "SELECT * FROM group_carts WHERE id=$1 AND NOT closed AND expires>clock_timestamp() FOR UPDATE",
    [id],
  );
  requireThat(row, "GROUP_EXPIRED_OR_CLOSED", 404);
  return row as Room;
}
async function persist(q: Query, g: Room) {
  g.revision++;
  await q("UPDATE group_carts SET members=$2,revision=$3 WHERE id=$1", [
    g.id,
    JSON.stringify(g.members),
    g.revision,
  ]);
  await q("DELETE FROM previews WHERE owner=$1 AND snapshot->>'group_id'=$2", [
    g.host,
    g.id,
  ]);
}
async function profiles(q: Query, g: Room) {
  const rows = await q(
    "SELECT id,profile FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE",
    [Object.keys(g.members)],
  );
  return new Map<string, Profile>(rows.map((r) => [r.id, r.profile]));
}
// A closed restaurant or changed profile must not prevent members from removing items.
async function build(q: Query, g: Room, user: string, strict: boolean) {
  const users = await profiles(q, g),
    host = users.get(g.host)!;
  const names = await q(
    "SELECT id,record FROM dishes WHERE id=ANY($1::text[])",
    [
      [
        ...new Set(
          Object.values(g.members).flatMap((m) => Object.keys(m.lines)),
        ),
      ],
    ],
  );
  const byId = new Map(names.map((r) => [r.id, r.record]));
  const counts = new Map<string, number>();
  const contributions = Object.entries(g.members)
    .sort(([a], [b]) => Number(b === g.host) - Number(a === g.host))
    .map(([id, m]) => {
      const lines = Object.entries(m.lines).map(([key, count]) => {
        const item = byId.get(key);
        requireThat(item, "DISH_NOT_FOUND", 404);
        counts.set(key, (counts.get(key) ?? 0) + count);
        return {
          dish_id: key,
          name: item.name,
          quantity: count,
          subtotal: item.price * count,
        };
      });
      return {
        host: id === g.host,
        name: m.name,
        mine: id === user,
        lines,
        subtotal: lines.reduce((n, d) => n + d.subtotal, 0),
      };
    });
  const total = contributions.reduce((n, m) => n + m.subtotal, 0);
  const view = {
    id: g.id,
    host: g.host === user,
    invite: g.host === user ? g.invite : undefined,
    city: host.city,
    revision: g.revision,
    expires: g.expires,
    placed: !!g.placed,
    contributions,
    total,
  };
  if (!strict) return { view };
  const items = [];
  for (const [key, count] of [...counts].sort()) {
    const dish = await readDish(q, host, key);
    for (const [id, m] of Object.entries(g.members)) {
      if (!m.lines[key] && id !== g.host) continue;
      const p = users.get(id)!;
      requireThat(p.city === host.city, "GROUP_CITY_MISMATCH");
      const issue = violation(dish, p, {});
      if (issue) throw new Problem(issue);
    }
    items.push({
      ...dish,
      quantity: quantity.parse(count),
      subtotal: dish.price * count,
    });
  }
  requireThat(total <= host.budget, "BUDGET_EXCEEDED");
  for (const [id, m] of Object.entries(g.members)) {
    const amount = Object.entries(m.lines).reduce(
      (s, [key, n]) => s + n * byId.get(key).price,
      0,
    );
    requireThat(amount <= users.get(id)!.budget, "BUDGET_EXCEEDED");
  }
  return {
    view,
    cart: {
      group_id: g.id,
      revision: g.revision,
      items,
      groups: await groupLines(q, items),
      address: host.address!,
      total,
      eta_minutes: Math.max(0, ...items.map((d) => d.eta_minutes)),
    },
  };
}
groupRoutes.post("/", async (req, res) => {
  const user = res.locals.session.owner;
  const name = nickname.parse(req.body?.name);
  res.json(
    await tx(async (q) => {
      const [row] = await q(
        "INSERT INTO group_carts(id,host,invite,members) VALUES($1,$2,$3,$4) RETURNING *",
        [
          randomUUID(),
          user,
          randomUUID(),
          JSON.stringify({ [user]: { name, lines: {} } }),
        ],
      );
      return (await build(q, row as Room, user, false)).view;
    }),
  );
});
groupRoutes.post("/join", async (req, res) => {
  const { invite, name } = join.parse(req.body),
    user = res.locals.session.owner;
  res.json(
    await tx(async (q) => {
      const [r] = await q("SELECT id FROM group_carts WHERE invite=$1", [
        invite,
      ]);
      requireThat(r, "INVALID_INVITE", 404);
      const g = await room(q, r.id);
      requireThat(!g.placed, "GROUP_ORDERED");
      if (!g.members[user]) {
        requireThat(Object.keys(g.members).length < 20, "GROUP_FULL");
        requireThat(
          !Object.values(g.members).some(
            (m) => m.name.toLowerCase() === name.toLowerCase(),
          ),
          "NAME_IN_USE",
        );
        g.members[user] = { name, lines: {} };
        const people = await profiles(q, g);
        requireThat(
          people.get(user)!.city === people.get(g.host)!.city,
          "GROUP_CITY_MISMATCH",
        );
        await persist(q, g);
      }
      return (await build(q, g, user, false)).view;
    }),
  );
});
groupRoutes.get("/:id", async (req, res) => {
  const user = res.locals.session.owner;
  res.json(
    await tx(async (q) => {
      const g = await room(q, uuid.parse(req.params.id));
      requireThat(g.members[user], "NOT_A_MEMBER", 403);
      return (await build(q, g, user, false)).view;
    }),
  );
});
groupRoutes.post("/:id/:action", async (req, res) => {
  const { action, id } = req.params,
    user = res.locals.session.owner;
  res.json(
    await tx(async (q) => {
      const g = await room(q, uuid.parse(id));
      const m = g.members[user];
      requireThat(m, "NOT_A_MEMBER", 403);
      requireThat(!g.placed, "GROUP_ORDERED");
      if (action === "leave") {
        requireThat(g.host !== user, "HOST_MUST_CLOSE");
        delete g.members[user];
        await persist(q, g);
        return { left: true };
      }
      if (action === "items") {
        const a = edit.parse(req.body);
        requireThat(a.revision === g.revision, "GROUP_CHANGED");
        const before = m.lines[a.dish_id] ?? 0;
        if (a.quantity) m.lines[a.dish_id] = a.quantity;
        else delete m.lines[a.dish_id];
        await persist(q, g);
        return (await build(q, g, user, a.quantity > before)).view;
      }
      requireThat(g.host === user, "HOST_ONLY", 403);
      if (action === "close") {
        await q("UPDATE group_carts SET closed=true WHERE id=$1", [g.id]);
        await persist(q, g);
        return { closed: true };
      }
      requireThat(
        action === "preview" || action === "place",
        "UNKNOWN_ACTION",
        404,
      );
      const { cart } = await build(q, g, user, true);
      requireThat(cart?.items.length, "EMPTY_CART");
      if (action === "preview") {
        const confirmation_id = randomUUID();
        const [v] = await q(
          `INSERT INTO previews(owner,id,revision,snapshot,expires) VALUES($1,$2,$3,$4,least($5::timestamptz,clock_timestamp()+interval '5 minutes'))
 ON CONFLICT(owner) DO UPDATE SET id=excluded.id,revision=excluded.revision,snapshot=excluded.snapshot,expires=excluded.expires,challenged=false RETURNING expires`,
          [user, confirmation_id, g.revision, JSON.stringify(cart), g.expires],
        );
        return {
          confirmation_id,
          cart,
          expires_at: v.expires,
          requires_extra_confirmation: cart.total > 2000,
        };
      }
      const result = await checkout(
        q,
        user,
        uuid.parse(req.body?.confirmation_id),
        cart,
      );
      if ("order_id" in result)
        await q("UPDATE group_carts SET placed=$1 WHERE id=$2", [
          result.order_id,
          g.id,
        ]);
      return result;
    }),
  );
});
