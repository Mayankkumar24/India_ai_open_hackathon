import {
  mode,
  ranking,
  retrieve,
  affinity,
  configuredMode,
} from "./retrieval.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { tx, type Query } from "./db.js";
import {
  restaurant,
  filters,
  limits,
  quantity,
  profileSchema,
  requireThat,
  readDish,
  violation,
  catalogue,
  Problem,
  type Profile,
} from "./catalog.js";
const food = z.string().regex(/^D\d{4}$/);
const oid = z.string().uuid();
import { basket, order, groupLines, history, asOrder } from "./deliveries.js";
export { advance } from "./deliveries.js";
const preview = {
  confirmation_id: oid,
  expires_at: z.string(),
  requires_extra_confirmation: z.boolean(),
  cart: basket,
};
function spec(
  description: string,
  input: z.ZodRawShape,
  output: z.ZodRawShape,
) {
  return {
    description,
    input: z.object(input).strict(),
    output: z.object(output),
  };
}
import { edits, editedLines } from "./cart-edits.js";
const quotes = z
  .array(
    z
      .object({
        dish_id: food,
        rating: z.number().min(0).max(5).optional(),
        price: z.number().int().positive(),
        eta_minutes: z.number().int().positive(),
      })
      .strict(),
  )
  .max(8)
  .optional();
export const tools = {
  edit_cart: spec(
    "Apply ordered cart changes together at the observed revision.",
    {
      revision: z.number().int().nonnegative(),
      actions: edits,
      quotes,
      ...limits,
    },
    basket.shape,
  ),
  search_restaurants: spec(
    "Use query for literal matches, discovery for multilingual preferences or search_mode for ranked query search. Find open restaurants and safe dishes in your city. Prices in INR, ETA in minutes, rating applies to restaurant. Repeat current constraints on cart writes.",
    {
      ...filters,
      quote_only: z.boolean().optional(),
      search_mode: mode.optional(),
      discovery: z.string().trim().min(1).max(500).optional(),
    },
    { restaurants: restaurant.array(), ranking: ranking.optional() },
  ),
  get_menu: spec(
    "Get eligible dishes for one restaurant.",
    { restaurant_id: z.string().regex(/^R\d{3}$/), ...filters },
    { restaurant },
  ),
  add_to_cart: spec(
    "Add a dish from any open restaurant in the delivery city. Pass current restrictions with every request.",
    {
      dish_id: food,
      revision: z.number().int().nonnegative().optional(),
      quotes,
      quantity: quantity.default(1),
      additional: z
        .array(z.object({ dish_id: food, quantity }).strict())
        .max(3)
        .optional(),
      ...limits,
    },
    basket.shape,
  ),
  update_cart_item: spec(
    "Set an existing line to an absolute quantity.",
    { dish_id: food, quantity, ...limits },
    basket.shape,
  ),
  replace_cart_item: spec(
    "Swap one line, preserving quantity.",
    {
      dish_id: food,
      new_dish_id: food,
      additional: z
        .array(z.object({ dish_id: food, quantity }).strict())
        .max(3)
        .optional(),
      ...limits,
    },
    basket.shape,
  ),
  remove_from_cart: spec("Remove a line.", { dish_id: food }, basket.shape),
  clear_cart: spec("Empty the cart and invalidate previews.", {}, basket.shape),
  view_cart: spec("Read the current cart.", {}, basket.shape),
  preview_order: spec(
    "Show all restaurant groups, separate ETAs and combined total and wait for explicit user consent before calling place_order.",
    limits,
    preview,
  ),
  place_order: spec(
    "Only after user approval. If EXTRA_CONFIRMATION_REQUIRED show total and ask again before using the NEW confirmation_id.",
    { confirmation_id: oid },
    {
      ...order.partial().shape,
      status: z.enum(["PLACED", "EXTRA_CONFIRMATION_REQUIRED"]),
      cart: basket,
      confirmation_id: oid.optional(),
      expires_at: z.string().optional(),
    },
  ),
  track_order: spec(
    "Track your order including the status of each restaurant delivery.",
    { order_id: oid },
    order.shape,
  ),
  cancel_order: spec(
    "Cancel one delivery by restaurant_id or omit restaurant_id to cancel all remaining deliveries. Only PLACED or ACCEPTED deliveries are eligible.",
    {
      order_id: oid,
      restaurant_id: z
        .string()
        .regex(/^R\d{3}$/)
        .optional(),
    },
    order.shape,
  ),
  get_order_history: spec(
    "See the last 20 orders.",
    {},
    { orders: order.array() },
  ),
  get_profile: spec(
    "Read the active dietary and delivery profile.",
    {},
    profileSchema.shape,
  ),
};
export type Tool = keyof typeof tools;
export async function checkout(
  q: Query,
  user: string,
  id: string,
  cart: z.infer<typeof basket> & { group_id?: string },
) {
  const [v] = await q(
    "SELECT * FROM previews WHERE owner=$1 AND id=$2 AND expires>clock_timestamp() FOR UPDATE",
    [user, id],
  );
  requireThat(
    v && v.revision === cart.revision && isDeepStrictEqual(v.snapshot, cart),
    "INVALID_OR_STALE_CONFIRMATION",
  );
  if (cart.total > 2000 && !v.challenged) {
    const next = randomUUID();
    await q("UPDATE previews SET challenged=true,id=$1 WHERE owner=$2", [
      next,
      user,
    ]);
    return {
      status: "EXTRA_CONFIRMATION_REQUIRED",
      cart,
      confirmation_id: next,
      expires_at: new Date(v.expires).toISOString(),
    };
  }
  const [created] = await q(
    "INSERT INTO orders(id,owner,snapshot,status) VALUES($1,$2,$3,'PLACED') RETURNING *",
    [randomUUID(), user, JSON.stringify(cart)],
  );
  if (!cart.group_id)
    await q("UPDATE users SET cart='{}', revision=revision+1 WHERE id=$1", [
      user,
    ]);
  await q("DELETE FROM previews WHERE owner=$1", [user]);
  return asOrder(q, created);
}
// A standalone cart limit update invalidates outstanding approvals.
// No planner field or public MCP max_total argument can raise it.
export async function setCartBudget(
  owner: string,
  revision: number,
  amount: number,
  excluded: Profile["allergens"] = [],
) {
  z.number().int().positive().max(1000000).parse(amount);
  return tx(async (q) => {
    const [u] = await q(
      "SELECT cart,revision FROM users WHERE id=$1 FOR UPDATE",
      [owner],
    );
    if (!u || u.revision !== revision) return false;
    const cart = {
      ...u.cart,
      budget: amount,
      constraints: { ...u.cart.constraints },
    };
    if (excluded.length) {
      for (const id of Object.keys(u.cart.lines ?? {})) {
        const [dish] = await q(
          "SELECT record FROM dishes WHERE id=$1 FOR SHARE",
          [id],
        );
        if (!dish || excluded.some((a) => dish.record.allergens.includes(a)))
          return false;
      }
      cart.constraints.allergens = [
        ...new Set([...(cart.constraints.allergens ?? []), ...excluded]),
      ];
    }
    delete cart.constraints.max_total;
    await q("UPDATE users SET cart=$1, revision=revision+1 WHERE id=$2", [
      JSON.stringify(cart),
      owner,
    ]);
    await q("DELETE FROM previews WHERE owner=$1", [owner]);
    return true;
  });
}
// Only the chat orchestrator supplies a scoped change. REST and MCP arguments
// cannot inject a ceiling. A changed quote aborts before saving either change.
type ScopedLimit = { amount: number; expectedTotal: number };
export async function execute(
  owner: string,
  name: Tool,
  raw: unknown,
  scoped?: ScopedLimit,
) {
  if (scoped) {
    requireThat(name === "edit_cart", "INVALID_SCOPE");
    z.number().int().positive().max(1000000).parse(scoped.amount);
  }
  const spec = tools[name];
  const a = spec.input.parse(raw);
  if (name === "search_restaurants") {
    const ranked = !!(a.discovery || a.search_mode);
    const data = await tx(async (q) => {
      const [u] = await q("SELECT profile,cart FROM users WHERE id=$1", [
        owner,
      ]);
      requireThat(u, "UNAUTHORIZED", 401);
      const delivery = {
        ...u.profile,
        budget: a.quote_only ? 1000000 : (u.cart.budget ?? u.profile.budget),
      };
      a.allergens = [
        ...new Set([
          ...(u.cart.constraints?.allergens ?? []),
          ...(a.allergens ?? []),
        ]),
      ];
      const strict = !!a.discovery && !!a.query;
      const restaurants = await catalogue(q, delivery, {
        ...a,
        query: ranked && !strict ? undefined : a.query,
      });
      const history = ranked
        ? await q(
            "SELECT snapshot,delivery_statuses FROM orders WHERE owner=$1 AND status='DELIVERED' ORDER BY created_at DESC LIMIT 12",
            [owner],
          )
        : [];
      return {
        restaurants,
        history,
        strict,
        budget: Math.min(delivery.budget, a.max_total ?? Infinity),
      };
    });
    if (!ranked) return spec.output.parse({ restaurants: data.restaurants });
    const result = await retrieve(
      data.restaurants,
      a.discovery ?? a.query ?? "",
      a.search_mode ?? configuredMode(),
      affinity(
        data.history.map((r) => ({
          snapshot: {
            items: r.snapshot.items.filter(
              (d: any) =>
                r.delivery_statuses?.[d.restaurant_id] !== "CANCELLED",
            ),
          },
        })),
      ),
      data.budget,
      data.strict || !!a.discovery,
    );
    return spec.output.parse(result);
  }
  return tx(async (q) => {
    const [u] = await q("SELECT * FROM users WHERE id=$1 FOR UPDATE", [owner]);
    requireThat(u, "UNAUTHORIZED", 401);
    const p: Profile = u.profile;
    if (name === "get_profile") return p;
    const ceiling = scoped?.amount ?? u.cart.budget ?? p.budget;
    const delivery = { ...p, budget: ceiling };
    if (name === "get_menu")
      return {
        restaurant: (await catalogue(q, delivery, a, a.restaurant_id))[0],
      };
    if (
      name === "track_order" ||
      name === "cancel_order" ||
      name === "get_order_history"
    )
      return history(
        q,
        owner,
        a.order_id,
        name === "cancel_order",
        a.restaurant_id,
      );
    let lines: Record<string, number> = u.cart.lines ?? {};
    const id = a.dish_id;
    let changed = true;
    switch (name) {
      case "edit_cart":
        requireThat(a.revision === u.revision, "STALE_CART", 409);
        lines = editedLines(lines, a.actions);
        break;
      case "clear_cart":
        for (const k of Object.keys(lines)) delete lines[k];
        break;
      case "add_to_cart":
        if (a.revision !== undefined)
          requireThat(a.revision === u.revision, "STALE_CART", 409);
        for (const entry of [a, ...(a.additional ?? [])])
          lines[entry.dish_id] = quantity.parse(
            (lines[entry.dish_id] ?? 0) + entry.quantity,
          );
        break;
      case "update_cart_item":
      case "remove_from_cart":
      case "replace_cart_item": {
        requireThat(lines[id], "ITEM_NOT_FOUND", 404);
        const count = lines[id];
        delete lines[id];
        if (name === "update_cart_item") lines[id] = a.quantity;
        if (name === "replace_cart_item") {
          lines[a.new_dish_id] = quantity.parse(
            (lines[a.new_dish_id] ?? 0) + count,
          );
          for (const entry of a.additional ?? [])
            lines[entry.dish_id] = quantity.parse(
              (lines[entry.dish_id] ?? 0) + entry.quantity,
            );
        }
        break;
      }
      default:
        changed = false;
    }
    const prior = { ...u.cart.constraints };
    if (scoped) delete prior.max_total;
    const constraints = { ...prior, ...z.object(limits).parse(a) };
    if (
      name === "replace_cart_item" &&
      a.max_spice !== undefined &&
      a.min_spice === undefined
    )
      delete constraints.min_spice;
    // Keep request-level allergy and diet restrictions across turns.
    const diets: string[] = [
      ...new Set<string>(
        [...(u.cart.diets ?? []), a.diet, a.veg ? "veg" : null].filter(Boolean),
      ),
    ];
    constraints.allergens = [
      ...new Set([
        ...(u.cart.constraints?.allergens ?? []),
        ...(a.allergens ?? []),
      ]),
    ];
    const items = [];
    for (const key of Object.keys(lines).sort()) {
      const d = await readDish(q, p, key);
      for (const quote of a.quotes ?? []) {
        if (quote.dish_id === key)
          requireThat(
            d.price === quote.price &&
              d.eta_minutes === quote.eta_minutes &&
              (quote.rating === undefined || quote.rating === d.rating),
            "STALE_QUOTE",
          );
      }
      for (const diet of [p.diet, ...diets]) {
        const issue = violation(d, p, { ...constraints, diet });
        if (issue) throw new Problem(issue);
      }
      items.push({
        ...d,
        quantity: lines[key],
        subtotal: d.price * lines[key],
      });
    }
    const total = items.reduce((s, d) => s + d.subtotal, 0);
    if (scoped) requireThat(total === scoped.expectedTotal, "STALE_QUOTE");
    requireThat(
      total <= Math.min(ceiling, constraints.max_total ?? Infinity),
      "BUDGET_EXCEEDED",
    );
    // Spice is a selection preference. Preserve safety and spend limits, but
    // allow a later dessert to differ from a previously selected spicy main.
    delete constraints.min_spice;
    delete constraints.max_spice;
    const cart = {
      items,
      ...(constraints.allergens.length && (items.length || name === "view_cart")
        ? { cart_allergens: constraints.allergens }
        : {}),
      active_budget: Math.min(
        name === "clear_cart" ? p.budget : ceiling,
        constraints.max_total ?? Infinity,
      ),
      groups: await groupLines(q, items),
      total,
      eta_minutes: Math.max(0, ...items.map((d) => d.eta_minutes)),
      address: p.address!,
      revision: u.revision + Number(changed),
    };
    if (changed || name === "preview_order") {
      await q("DELETE FROM previews WHERE owner=$1", [owner]);
      await q("UPDATE users SET cart=$1,revision=$2 WHERE id=$3", [
        JSON.stringify(
          items.length
            ? {
                lines,
                constraints,
                diets,
                budget: scoped?.amount ?? u.cart.budget,
              }
            : {},
        ),
        cart.revision,
        owner,
      ]);
    }
    if (name === "preview_order") {
      requireThat(items.length, "EMPTY_CART");
      const confirmation_id = randomUUID();
      const [v] = await q(
        "INSERT INTO previews(owner,id,revision,snapshot,expires) VALUES($1,$2,$3,$4,clock_timestamp()+interval '5 minutes') RETURNING expires",
        [owner, confirmation_id, cart.revision, JSON.stringify(cart)],
      );
      return {
        confirmation_id,
        expires_at: new Date(v.expires).toISOString(),
        requires_extra_confirmation: total > 2000,
        cart,
      };
    }
    if (name === "place_order")
      return checkout(q, owner, a.confirmation_id, cart);
    return cart;
  }).then((r) => spec.output.parse(r));
}
