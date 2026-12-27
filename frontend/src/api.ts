export type Profile = {
  city: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet: string;
  allergens: string[];
  budget: number;
};
export type Food = {
  id: string;
  name: string;
  restaurant_id: string;
  restaurant: string;
  cuisine: string;
  price: number;
  rating: number;
  eta_minutes: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
  jain_friendly: boolean;
};
export type Delivery = {
  restaurant_id: string;
  restaurant_name: string;
  eta_minutes: number;
  subtotal: number;
  dish_ids: string[];
};
export type Cart = {
  revision: number;
  active_budget?: number;
  groups: Delivery[];
  items: (Food & { quantity: number })[];
  address: string;
  total: number;
  eta_minutes: number;
};
export type Order = {
  active_total: number;
  active_eta_minutes: number;
  suborders: (Delivery & { status: string })[];
  order_id: string;
  cart: Cart;
  status: string;
  created_at: string;
};
export type Preview = {
  cart: Cart;
  confirmation_id: string;
  expires_at: string;
  requires_extra_confirmation?: boolean;
};
export const initial: Profile = {
  city: "Bengaluru",
  diet: "veg",
  budget: 500,
  allergens: [],
};
export const allergies = [
  "peanut",
  "tree_nut",
  "dairy",
  "egg",
  "soy",
  "gluten",
  "shellfish",
];
export const diets: Record<string, string> = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
};
const errors: Record<string, string> = {
  GROUP_CHANGED:
    "Someone updated the group. Wait for the latest cart, then try again.",
  GROUP_CITY_MISMATCH:
    "Everyone must select the host’s city under Preferences. Then reopen the link.",
  ALLERGEN_CONFLICT:
    "This conflicts with a listed allergy. Choose another dish.",
  DIET_CONFLICT: "This dish conflicts with your diet or the host’s diet.",
  GROUP_EXPIRED_OR_CLOSED:
    "The invitation expired or the host closed the group.",
  NAME_IN_USE: "That name is taken. Choose a different display name.",
  BUDGET_EXCEEDED:
    "This would exceed your budget. Reduce the quantity or update your preferences.",
  INVALID_OR_STALE_CONFIRMATION:
    "The preview expired or the cart changed. Review it again.",
  INVALID_CREDENTIALS: "Check your email and password.",
  EMAIL_IN_USE: "Email already registered. Try signing in.",
  INVALID_INPUT: "Check the fields and try again.",
  TOO_LATE_TO_CANCEL: "This order can no longer be cancelled.",
  TOKEN_INVALID: "Your session has expired. Reload to start again.",
};
export async function api<T>(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
): Promise<T> {
  const token = sessionStorage.token;
  const r = await fetch("/api/" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 204) return undefined as T;
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) {
    if (r.status === 401 && data?.error === "TOKEN_INVALID") resetSession();
    throw Error(
      errors[data?.error] ||
        data?.error?.replaceAll("_", " ") ||
        (r.status === 429
          ? "Too many attempts. Try again shortly."
          : "Cannot reach Twiggy. Check the backend on port 3000."),
    );
  }
  return data;
}
export async function catalogue() {
  const { restaurants } = await api<{
    restaurants: { name: string; cuisine: string; dishes: Food[] }[];
  }>("restaurants");
  return restaurants.flatMap((r) =>
    r.dishes.map((d) => ({ ...d, restaurant: r.name, cuisine: r.cuisine })),
  );
}
export const short = (s: string) => s.split(" (")[0];
export function photo(s: string) {
  return [
    /masala dosa/i,
    /paneer butter masala/i,
    /hakka noodles/i,
    /gulab jamun/i,
    /chole bhature/i,
    /idli/i,
    /pav bhaji/i,
    /biryani/i,
    /pani puri/i,
  ].findIndex((r) => r.test(s));
}
export function picks(food: Food[]) {
  const list = [...food].sort((a, b) => b.rating - a.rating);
  const sorted = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    .map((i) => list.find((d) => photo(d.name) === i))
    .filter((x): x is Food => !!x);
  const seen = new Set<string>();
  return [...sorted, ...list].filter((d) => {
    const key = short(d.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function limits(text: string) {
  const s = text.toLowerCase().replace(/(\d),(?=\d{3})/g, "$1");
  const cap = Number(
    s.match(
      /(?:under|below|within|budget|max|up to|at most)\s*(?:of|is|to)?\s*(?:₹|rs\.?)?\s*(\d+)(?!\d|\s*min)/,
    )?.[1] || Infinity,
  );
  const max = cap - Number(/under|below/.test(s));
  const eta = Number(s.match(/(\d+)\s*min/)?.[1] || Infinity);
  const spicy = /spicy|teekha|tikha/.test(s),
    mild = /less spicy|not spicy|mild/.test(s);
  const veg = /\bveg(etarian)?\b/.test(s) && !/non.?veg/.test(s);
  const avoid = allergies.filter(
    (a) =>
      s.includes(a.replace("_", " ")) &&
      /no |without|allerg|free|avoid/.test(s),
  );
  return {
    max_total: isFinite(max) ? max : undefined,
    max_eta: isFinite(eta) ? eta : undefined,
    min_spice: spicy && !mild ? 4 : undefined,
    max_spice: mild ? 2 : undefined,
    veg: veg || undefined,
    diet: s.includes("jain") ? "jain" : undefined,
    allergens: avoid,
  };
}
export function search(text: string, food: Food[]) {
  const s = text.toLowerCase();
  const {
    max_total: max = Infinity,
    max_eta: eta = Infinity,
    min_spice: spicy,
    max_spice: mild,
    veg,
    allergens: avoid,
  } = limits(text);
  const sweet = /sweet|dessert|meetha/.test(s);
  const words = s
    .replace(
      /(?:no|without|avoid) (peanuts?|tree nuts?|dairy|eggs?|soy|gluten|shellfish)/g,
      "",
    )
    .split(/[^a-z]+/)
    .filter(
      (w) =>
        w.length > 2 &&
        food.some((d) =>
          (d.name + " " + d.restaurant + " " + d.cuisine)
            .toLowerCase()
            .split(/[^a-z]+/)
            .includes(w),
        ) &&
        ![
          "veg",
          "egg",
          "the",
          "for",
          "and",
          "with",
          "from",
          "regular",
          "special",
          "food",
          "something",
          "minutes",
          "please",
          "sweet",
          "spicy",
        ].includes(w),
    );
  if (
    !words.length &&
    !sweet &&
    !spicy &&
    !mild &&
    !veg &&
    !avoid.length &&
    !Number.isFinite(max) &&
    !Number.isFinite(eta) &&
    !s.includes("jain")
  )
    return null;
  return food
    .filter(
      (d) =>
        d.price <= max &&
        d.eta_minutes <= eta &&
        (!veg || d.veg_type === "veg") &&
        (!s.includes("jain") || d.jain_friendly) &&
        (!sweet ||
          /chikki|jamun|rasmalai|custard|kulfi|kheer|cake|ice cream/i.test(
            d.name,
          )) &&
        (mild ? d.spice_level <= 2 : !spicy || d.spice_level >= 4) &&
        !avoid.some((a) => d.allergens.includes(a)) &&
        words.every((w) =>
          (d.name + " " + d.restaurant + " " + d.cuisine)
            .toLowerCase()
            .includes(w),
        ),
    )
    .sort((a, b) => b.rating - a.rating);
}

export function resetSession() {
  for (const k of ["email", "token", "saved", "history", "groupId"])
    sessionStorage.removeItem(k);
}
