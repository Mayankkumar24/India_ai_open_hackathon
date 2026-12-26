import { z } from "zod";
import type { Query } from "./db.js";
import { requireThat, dish, quantity } from "./catalog.js";

const line = dish.extend({ quantity, subtotal: z.number() });
const group = z.object({
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  dish_ids: z.string().array(),
  subtotal: z.number(),
  eta_minutes: z.number(),
});
export const basket = z.object({
  items: line.array(),
  groups: group.array(),
  total: z.number(),
  eta_minutes: z.number(),
  address: z.string(),
  revision: z.number(),
  cart_allergens: dish.shape.allergens.optional(),
  active_budget: z.number().optional(),
});
const lifecycle = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);
type Status = z.infer<typeof lifecycle>;
export const order = z.object({
  order_id: z.string().uuid(),
  status: lifecycle,
  cart: basket,
  created_at: z.string(),
  suborders: group.extend({ status: lifecycle }).array(),
  active_total: z.number(),
  active_eta_minutes: z.number(),
});

export async function groupLines(q: Query, items: z.infer<typeof line>[]) {
  const groups = new Map<string, z.infer<typeof group>>();
  for (const item of items) {
    const id = item.restaurant_id;
    let g = groups.get(id);
    if (!g) {
      const [r] = await q(
        "SELECT record->>'name' AS name FROM restaurants WHERE id=$1",
        [id],
      );
      g = {
        restaurant_id: id,
        restaurant_name: r?.name ?? id,
        dish_ids: [],
        subtotal: 0,
        eta_minutes: 0,
      };
      groups.set(id, g);
    }
    g.dish_ids.push(item.id);
    g.subtotal += item.subtotal;
    g.eta_minutes = Math.max(g.eta_minutes, item.eta_minutes);
  }
  return [...groups.values()];
}

// Orders from the first release have one delivery and no group metadata.
async function load(q: Query, r: Record<string, any>) {
  const cart = r.snapshot as z.infer<typeof basket>;
  cart.groups ??= await groupLines(q, cart.items);
  return {
    order_id: r.id as string,
    cart,
    created_at: new Date(r.created_at).toISOString(),
    suborders: cart.groups.map((g) => ({
      ...g,
      status: (r.delivery_statuses[g.restaurant_id] ?? r.status) as Status,
    })),
  };
}
function summary(data: Awaited<ReturnType<typeof load>>) {
  const active = data.suborders.filter((s) => s.status !== "CANCELLED");
  const status = active.reduce<Status>(
    (state, s) =>
      lifecycle.options.indexOf(s.status) < lifecycle.options.indexOf(state)
        ? s.status
        : state,
    "CANCELLED",
  );
  return {
    ...data,
    status,
    active_total: active.reduce((sum, g) => sum + g.subtotal, 0),
    active_eta_minutes: Math.max(0, ...active.map((g) => g.eta_minutes)),
  };
}
export async function asOrder(q: Query, r: Record<string, any>) {
  return summary(await load(q, r));
}
function phase(seconds: number): Status {
  return seconds >= 120
    ? "DELIVERED"
    : seconds >= 60
      ? "OUT_FOR_DELIVERY"
      : seconds >= 25
        ? "PREPARING"
        : seconds >= 10
          ? "ACCEPTED"
          : "PLACED";
}
async function update(
  q: Query,
  r: Record<string, any>,
  cancel = false,
  restaurantId?: string,
) {
  const data = await load(q, r);
  let changed = false;
  for (const s of data.suborders) {
    if (s.status === "CANCELLED" || s.status === "DELIVERED") continue;
    // Speed up shorter routes but preserve at least half the normal cancellation window.
    const scale = Math.max(
      0.5,
      s.eta_minutes / Math.max(1, data.cart.eta_minutes),
    );
    const next = phase(Number(r.elapsed) / scale);
    if (lifecycle.options.indexOf(next) > lifecycle.options.indexOf(s.status)) {
      s.status = next;
      changed = true;
    }
  }
  if (cancel) {
    const targets = data.suborders.filter((s) =>
      restaurantId
        ? s.restaurant_id === restaurantId
        : s.status !== "CANCELLED",
    );
    requireThat(
      targets.length,
      restaurantId ? "SUBORDER_NOT_FOUND" : "TOO_LATE_TO_CANCEL",
      restaurantId ? 404 : 409,
    );
    requireThat(
      targets.every((s) => ["PLACED", "ACCEPTED"].includes(s.status)),
      "TOO_LATE_TO_CANCEL",
    );
    for (const s of targets) s.status = "CANCELLED";
    changed = true;
  }
  const result = summary(data);
  if (changed)
    await q("UPDATE orders SET status=$1,delivery_statuses=$2 WHERE id=$3", [
      result.status,
      JSON.stringify(
        Object.fromEntries(
          data.suborders.map((s) => [s.restaurant_id, s.status]),
        ),
      ),
      r.id,
    ]);
  return result;
}
const select =
  "SELECT *,EXTRACT(EPOCH FROM (clock_timestamp()-created_at)) AS elapsed FROM orders ";
export async function advance(q: Query) {
  const rows = await q(
    select +
      "WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY id FOR UPDATE SKIP LOCKED",
  );
  for (const r of rows) await update(q, r);
}
export async function history(
  q: Query,
  owner: string,
  id?: string,
  cancel = false,
  restaurantId?: string,
) {
  const rows = await q(
    select +
      "WHERE owner=$1 AND ($2::uuid IS NULL OR id=$2) ORDER BY created_at DESC LIMIT 20 FOR UPDATE",
    [owner, id ?? null],
  );
  if (id) {
    requireThat(rows.length, "ORDER_NOT_FOUND", 404);
    return update(q, rows[0], cancel, restaurantId);
  }
  const orders = [];
  for (const row of rows) orders.push(await update(q, row));
  return { orders };
}
