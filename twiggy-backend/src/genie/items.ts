import { normal, mentions, quotedPrice } from "./dialogue.js";
import { restaurantHint } from "./speech.js";
import { constraints } from "./planner.js";
import type { Tool } from "../commerce.js";
import type { basket } from "../deliveries.js";
import type { z } from "zod";

export type Line = {
  id: string;
  restaurant_id: string;
  name: string;
  price: number;
  rating: number;
  eta_minutes: number;
  spice_level: number;
};
type Intent = {
  query: string;
  action: "add" | "search";
  price?: number;
  branch?: string;
  quantity: number;
  ref?: string;
  eta?: number;
};
type Call = (
  name: Tool,
  args?: Record<string, unknown>,
) => Promise<Record<string, any>>;
export const isSweet = (s: string) =>
  /jamun|rasmalai|custard|chikki|brownie|kheer|kulfi|cake|jalebi|rasgulla/i.test(
    s,
  );
export function translateNames(s: string) {
  return s
    .replace(/जीरा|ज़ीरा/g, "jeera")
    .replace(/चावल|राइस/g, "rice")
    .replace(/चिक्की/g, "chikki")
    .replace(/पीनट|मूंगफली/g, "peanut")
    .replace(/लार्ज/g, "large")
    .replace(/रेगुलर/g, "regular")
    .replace(/पनीर/g, "paneer")
    .replace(/कड़ाही|कढ़ाई/g, "kadai")
    .replace(/रस ?मलाई/g, "rasmalai")
    .replace(/मिनट/g, "minute")
    .replace(/ऑर्डर/g, "order")
    .replace(/कार्ट/g, "cart")
    .replace(/रुपये/g, "rupees")
    .replace(/मिठाइयाँ|मिठाई|मीठा/g, "dessert")
    .replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 2406));
}
const add = /\b(?:add|order(?:ed)?|get me|put|include|manga do)\b|जोड़|डाल दो/i;
const browse =
  /\b(?:show|options?|compare|suggest|find|list|dikhao)\b|दिखा|बताओ|ऑप्शन/i;
const dessertOptions = (part: string) =>
  browse.test(part) && /\b(?:sweets?|desserts?)\b/i.test(part);
const explicitPrice = (s: string) =>
  quotedPrice(
    s.replace(
      /\b(?:under|below|within|budget|max|up to|at most)\s*(?:of|is|to)?\s*(?:₹|rs\.?)?\s*\d+/gi,
      "",
    ),
  ) ??
  (Number(s.match(/(\d+)\s*(?:वाला|वाली|वाले|wala|wali)/i)?.[1] || 0) ||
    undefined);
export function splitItems(message: string, city: string, last?: Line) {
  if (
    /\b(?:swap|replace|remove|delete|hatao|hata|nikalo|badlo|quantity|increase|decrease|cancel|except|instead|or|without|don't|never|do not)\b|या फिर|मत |हटाओ|बदलो/i.test(
      message,
    )
  )
    return;
  const parts = message.split(/\s+(?:और|and|aur|plus|&)\s+|[।;]\s*/i);
  const output: Intent[] = [];
  const mixed =
    parts.some((s) => browse.test(s)) && parts.some((s) => add.test(s));
  const priced = parts.filter((s) => explicitPrice(s) !== undefined).length;
  const involved = parts.filter(
    (s) =>
      mentions(s).length ||
      dessertOptions(s) ||
      /इसको|इसे|वही|\b(?:it|that one)\b/i.test(s),
  );
  if (!mixed && involved.filter((s) => mentions(s).length).length < 2) return;
  if (involved.length < 2 || (!mixed && !priced)) return;
  if (!mixed && (!add.test(message) || browse.test(message))) return;
  for (const part of involved) {
    if (
      /ना भी हो|नहीं चाहिए|doesn.t have to|not necessarily|not required/i.test(
        part,
      )
    )
      continue;
    if (/\b(?:not|never|no)\b|मत|नहीं/i.test(part))
      return { error: "Which items should I include?" };
    const names = mentions(part);
    if (!names.length && dessertOptions(part)) names.push("dessert");
    const reference =
      !names.length && /इसको|इसे|वही|\b(?:it|that one)\b/i.test(part);
    if (names.length > 1 || (!reference && !names.length))
      return {
        error: "Please give one dish and its price per part of the request.",
      };
    if (reference && !last) return { error: "Which exact dish should I add?" };
    if (mixed && !add.test(part) && !browse.test(part))
      return {
        error: "Which dish should I add and which should I show options for?",
      };
    const branch = restaurantHint(part, city);
    if (branch === "conflict")
      return {
        error:
          "The restaurant name and number don’t match. Which branch do you mean?",
      };
    const action = browse.test(part) ? "search" : "add";
    const quantity =
      action === "search"
        ? 1
        : Number(
            part.match(
              /(?:^|\badd\s+|\border\s+)(\d+)\s+(?:plates? of |portions? of )?[a-z]/i,
            )?.[1] ?? 1,
          );
    output.push({
      query: reference ? normal(last!.name) : names[0],
      action,
      price: reference ? last!.price : explicitPrice(part),
      branch: reference ? last!.restaurant_id : branch,
      ref: reference ? last!.id : undefined,
      quantity,
      eta: constraints(part).max_eta,
    });
  }
  if (output.length < 2) return;
  if (output.length > 4)
    return { error: "Which four dishes should I start with?" };
  return { items: output };
}
export async function resolveItems(
  items: Intent[],
  cart: z.infer<typeof basket>,
  message: string,
  call: Call,
  previous: Line[],
  budget: number,
) {
  const { max_eta, ...rules } = constraints(message);
  const picks: Line[] = [],
    cards: Line[] = [];
  const changes: { dish_id: string; quantity: number }[] = [];
  const existing: string[] = [];
  let total = cart.total;
  for (const item of items) {
    if (item.quantity < 1 || item.quantity > 100)
      return { error: "How many portions should I add?" };
    const query = item.query.replace(
      / (large|small|regular|combo|special)$/,
      "",
    );
    const { restaurants } = await call("search_restaurants", {
      ...rules,
      ...(item.query === "dessert"
        ? { discovery: "sweet dessert मिठाई" }
        : { query }),
      quantity: item.quantity,
      max_eta: item.eta ?? max_eta,
    });
    let matches: Line[] = restaurants
      .filter((r: any) => !item.branch || r.id === item.branch)
      .flatMap((r: any) => r.dishes)
      .filter(
        (d: Line) =>
          (item.query === "dessert"
            ? isSweet(d.name)
            : normal(d.name).includes(item.query)) &&
          (!item.ref || item.ref === d.id) &&
          (item.price === undefined || item.price === d.price),
      )
      .sort(
        (a: Line, b: Line) =>
          Number(normal(b.name) === item.query) -
            Number(normal(a.name) === item.query) ||
          b.rating - a.rating ||
          a.eta_minutes - b.eta_minutes,
      );
    if (item.action === "search") {
      const distinct = new Set<number>();
      cards.push(
        ...matches
          .filter((d) => !distinct.has(d.price) && distinct.add(d.price))
          .slice(0, 3),
      );
      continue;
    }
    if (!matches.length)
      return {
        error:
          "I couldn’t find an eligible " +
          item.query +
          (item.price !== undefined ? " at ₹" + item.price : "") +
          ". No items changed. Which option should I check?",
      };
    const exact = matches.filter((d) => normal(d.name) === item.query);
    if (exact.length) matches = exact;
    const existingMatches = matches.filter((d) =>
      cart.items.some((i) => i.id === d.id),
    );
    if (existingMatches.length === 1) matches = existingMatches;
    const seen = matches.filter((d) => previous.some((p) => p.id === d.id));
    if (seen.length === 1) matches = seen;
    if (matches.length !== 1)
      return {
        error: "Which price or restaurant do you mean for " + item.query + "?",
        choices: matches.slice(0, 5),
      };
    const d = matches[0];
    picks.push(d);
    if (
      cart.items.some((i) => i.id === d.id) &&
      !/\b(?:another|extra|more|again)\b|एक और/i.test(message)
    ) {
      existing.push(d.name);
      continue;
    }
    changes.push({ dish_id: d.id, quantity: item.quantity });
    total += item.quantity * d.price;
  }
  if (total > Math.min(budget, rules.max_total ?? Infinity))
    return {
      error:
        "That would total ₹" +
        total +
        " and exceed the cart budget. Which item should I change?",
    };
  if (changes.length)
    await call("add_to_cart", {
      ...changes[0],
      additional: changes.slice(1),
      ...rules,
    });
  const summary = existing.length
    ? existing.join(", ") + " already in the cart. "
    : "";
  return { picks, cards, summary, rules };
}
