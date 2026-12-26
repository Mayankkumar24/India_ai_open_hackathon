import { z } from "zod";
import { quantity, requireThat } from "./catalog.js";

const dish_id = z.string().regex(/^D\d{4}$/);
export const edits = z
  .array(
    z.discriminatedUnion("action", [
      z.object({ action: z.literal("add"), dish_id, quantity }).strict(),
      z.object({ action: z.literal("remove"), dish_id }).strict(),
      z.object({ action: z.literal("quantity"), dish_id, quantity }).strict(),
      z
        .object({ action: z.literal("swap"), dish_id, new_dish_id: dish_id })
        .strict(),
    ]),
  )
  .min(1)
  .max(8);
export type Edits = z.infer<typeof edits>;

// Work on a copy so a failing operation cannot leak an intermediate cart.
export function editedLines(current: Record<string, number>, actions: Edits) {
  const lines = { ...current };
  for (const edit of actions) {
    const id = edit.dish_id;
    const count = lines[id];
    if (edit.action !== "add") requireThat(count, "ITEM_NOT_FOUND", 404);
    switch (edit.action) {
      case "add":
        lines[id] = quantity.parse((count ?? 0) + edit.quantity);
        break;
      case "quantity":
        lines[id] = edit.quantity;
        break;
      case "remove":
        delete lines[id];
        break;
      case "swap":
        requireThat(id !== edit.new_dish_id, "INVALID_SWAP");
        delete lines[id];
        lines[edit.new_dish_id] = quantity.parse(
          (lines[edit.new_dish_id] ?? 0) + count,
        );
        break;
    }
  }
  return lines;
}
