import { z } from "zod";
import type { Query } from "./db.js";
export class Problem extends Error {
  constructor(
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}
export function requireThat(
  ok: unknown,
  code: string,
  status = 409,
): asserts ok {
  if (!ok) throw new Problem(code, status);
}
export const centres = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Pune: [18.5204, 73.8567],
  Chennai: [13.0827, 80.2707],
};
const city = z.enum([
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Pune",
  "Chennai",
]);
const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const allergies = z
  .array(
    z.enum([
      "peanut",
      "tree_nut",
      "soy",
      "gluten",
      "dairy",
      "shellfish",
      "egg",
    ]),
  )
  .max(7);
const money = z.number().int().positive().max(1000000);
export const quantity = z.number().int().min(1).max(100);
export const profileSchema = z
  .object({
    city,
    diet,
    allergens: allergies.default([]),
    budget: money.default(500),
    address: z.string().trim().min(1).max(300).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .strict();
export type Profile = z.infer<typeof profileSchema>;
export function normalize(p: Profile) {
  requireThat(
    (p.lat === undefined) === (p.lng === undefined),
    "PROVIDE_BOTH_COORDINATES",
    400,
  );
  const [lat, lng] = centres[p.city];
  return {
    ...p,
    address: p.address ?? p.city + " centre",
    lat: p.lat ?? lat,
    lng: p.lng ?? lng,
  };
}
const spice = z.number().int().min(0).max(5);
export const limits = {
  diet: diet.optional(),
  veg: z.boolean().optional(),
  allergens: allergies.optional(),
  max_total: money.optional(),
  max_eta: z.number().positive().optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
};
export const filters = {
  ...limits,
  city: city.optional(),
  query: z.string().max(100).optional(),
  cuisine: z.string().max(60).optional(),
  max_price: money.optional(),
  min_rating: z.number().min(0).max(5).optional(),
  quantity: quantity.optional(),
};
type Filters = z.infer<z.ZodObject<typeof filters>>;
export const dish = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "nonveg", "egg"]),
  jain_friendly: z.boolean(),
  spice_level: spice,
  allergens: allergies,
  price: money,
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
});
export const restaurant = z.object({
  id: z.string(),
  name: z.string(),
  city,
  cuisine: z.string(),
  rating: z.number(),
  is_open: z.boolean(),
  price_band: z.number(),
  travel_minutes: z.number(),
  dishes: dish.array(),
});
type Dish = z.infer<typeof dish>;
function travel(p: Profile, r: Record<string, number>) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((r.lat - p.lat!) * rad) / 2) ** 2 +
    Math.cos(p.lat! * rad) *
      Math.cos(r.lat * rad) *
      Math.sin(((r.lng - p.lng!) * rad) / 2) ** 2;
  return Math.ceil(12742 * Math.asin(Math.sqrt(Math.min(a, 1))) * 3);
}
function allowed(d: Dish, diet: Profile["diet"]) {
  switch (diet) {
    case "jain":
      return d.veg_type === "veg" && d.jain_friendly;
    case "veg":
      return d.veg_type === "veg";
    case "eggetarian":
      return d.veg_type !== "nonveg";
    case "nonveg":
      return true;
  }
}
export function violation(d: Dish, p: Profile, f: Filters) {
  if (
    [...p.allergens, ...(f.allergens ?? [])].some((a) =>
      d.allergens.includes(a),
    )
  )
    return "ALLERGEN_CONFLICT";
  if (
    !allowed(d, p.diet) ||
    !allowed(d, f.diet ?? "nonveg") ||
    (f.veg && !allowed(d, "veg"))
  )
    return "DIET_CONFLICT";
  if (d.eta_minutes > (f.max_eta ?? Infinity)) return "ETA_EXCEEDED";
  if (d.spice_level < (f.min_spice ?? 0) || d.spice_level > (f.max_spice ?? 5))
    return "SPICE_CONFLICT";
}
export async function catalogue(q: Query, p: Profile, f: Filters, id?: string) {
  requireThat(!f.city || f.city === p.city, "CITY_MISMATCH");
  const rows = await q(
    "SELECT record FROM restaurants WHERE city=$1 AND ($2::text IS NULL OR id=$2) ORDER BY id",
    [p.city, id ?? null],
  );
  if (id) requireThat(rows.length, "RESTAURANT_NOT_FOUND", 404);
  const menus = await q(
    "SELECT record FROM dishes WHERE restaurant_id=ANY($1::text[]) ORDER BY id",
    [rows.map((r) => r.record.id)],
  );
  const result = [];
  for (const { record: r } of rows) {
    if (!r.is_open) {
      if (id) throw new Problem("RESTAURANT_CLOSED");
      continue;
    }
    if (
      !r.cuisine.toLowerCase().includes(f.cuisine?.toLowerCase() ?? "") ||
      r.rating < (f.min_rating ?? 0)
    )
      continue;
    const travel_minutes = travel(p, r);
    const dishes = menus
      .filter((m) => m.record.restaurant_id === r.id)
      .map(({ record: d }) =>
        dish.parse({ ...d, eta_minutes: d.prep_minutes + travel_minutes }),
      )
      .filter(
        (d) =>
          !violation(d, p, f) &&
          d.price <= (f.max_price ?? Infinity) &&
          d.price * (f.quantity ?? 1) <=
            Math.min(p.budget, f.max_total ?? Infinity) &&
          [d.name, r.name, r.cuisine].some((t) =>
            t.toLowerCase().includes(f.query?.trim().toLowerCase() ?? ""),
          ),
      );
    if (dishes.length || id)
      result.push(restaurant.parse({ ...r, travel_minutes, dishes }));
  }
  return result.sort((a, b) => b.rating - a.rating);
}
export async function readDish(q: Query, p: Profile, id: string) {
  const [row] = await q(
    "SELECT d.record AS d,r.record AS r FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=$1 AND r.city=$2 FOR SHARE",
    [id, p.city],
  );
  requireThat(row, "DISH_NOT_FOUND", 404);
  requireThat(row.r.is_open, "RESTAURANT_CLOSED");
  return dish.parse({
    ...row.d,
    eta_minutes: row.d.prep_minutes + travel(p, row.r),
  });
}
