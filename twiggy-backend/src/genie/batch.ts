import { z } from "zod";
import { limits, restaurant } from "../catalog.js";
import { normal } from "./dialogue.js";
import { isSweet } from "./items.js";
import type { Plan } from "./planner.js";
import type { Turn } from "./session.js";
type Edit = NonNullable<Plan["actions"]>[number];
type Selection = Extract<Edit, { action: "add" | "swap" }>;
const filters = z.object(limits);
type Rules = z.infer<typeof filters>;
export function operations(p: Plan): Edit[] {
  if (p.actions) return p.actions;
  if (p.action === "quantity" && p.target && p.quantity)
    return [{ action: "quantity", target: p.target, quantity: p.quantity }];
  if (p.action === "remove" && p.target)
    return [{ action: "remove", target: p.target }];
  if (p.action === "swap" && p.target && p.requests?.length === 1)
    return [{ ...p.requests[0], action: "swap", target: p.target }];
  if (p.action === "add")
    return (p.requests ?? []).map((r) => ({
      ...r,
      action: "add",
      quantity: r.quantity ?? p.quantity ?? 1,
    }));
  return [];
}

export async function options(turn: Turn, edit: Selection, rules: Rules) {
  const key = normal(edit.query);
  if (!key) return [];
  const sweet = /^(desserts?|sweets?)$/.test(key);
  const query = sweet
    ? ""
    : key.replace(/ (large|regular|special|combo|small)$/, "");
  const { restaurants } = await turn.call("search_restaurants", {
    ...rules,
    query,
    quote_only: true,
    ...("cuisine" in edit && edit.cuisine ? { cuisine: edit.cuisine } : {}),
  });
  const branch =
    edit.restaurant && normal(edit.restaurant).replace(/ restaurant$/, "");
  let dishes = restaurant
    .array()
    .parse(restaurants)
    .filter(
      (r) =>
        !branch ||
        [
          normal(r.name),
          normal(r.id),
          normal(r.name).replace(/ \d+$/, ""),
        ].includes(branch),
    )
    .flatMap((r) => r.dishes)
    .filter(
      (d) =>
        (sweet ? isSweet(d.name) : normal(d.name).includes(key)) &&
        (edit.rating === undefined || d.rating === edit.rating) &&
        (!edit.price || d.price === edit.price) &&
        (!edit.eta_minutes || d.eta_minutes === edit.eta_minutes) &&
        (!edit.within_minutes || d.eta_minutes <= edit.within_minutes) &&
        (!edit.option_id ||
          (d.id === edit.option_id &&
            turn.state.options?.some(
              (x) => x.id === d.id && x.price === d.price,
            ))),
    );
  if (edit.fastest && dishes.length) {
    const eta = Math.min(...dishes.map((d) => d.eta_minutes));
    dishes = dishes.filter((d) => d.eta_minutes === eta);
  }
  if (
    !edit.fastest &&
    !edit.eta_minutes &&
    !edit.option_id &&
    turn.state.options?.length
  ) {
    const seen = dishes.filter((d) =>
      turn.state.options?.some((prev) => prev.id === d.id),
    );
    if (seen.length === 1) return seen;
  }
  const exact = dishes.filter((d) => normal(d.name) === key);
  return exact.length ? exact : dishes;
}
