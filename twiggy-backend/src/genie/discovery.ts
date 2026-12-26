import { resolveItems, isSweet, type splitItems } from "./items.js";
import { constraints } from "./planner.js";
import type { Turn, Choice } from "./session.js";
export async function compound(
  {
    state,
    cart,
    active,
    send,
    message,
    present,
    call,
    reply,
    clarify,
    show,
  }: Turn,
  split: NonNullable<ReturnType<typeof splitItems>>,
) {
  if (split.error || !split.items)
    return await clarify(split.error ?? "Which items should I add?");
  send("route", {
    proposed: "compound",
    action: split.items.map((i) => i.action).join(" + "),
    phase: state.phase ?? "idle",
  });
  const result = await resolveItems(
    split.items,
    cart,
    message,
    call,
    state.options ?? [],
    active,
  );
  if (result.error || !result.picks) {
    if (result.choices) present(result.choices, constraints(message));
    return await clarify(result.error ?? "Which option did you mean?");
  }
  const cards = result.cards;
  delete state.desserts;
  delete state.correction;
  delete state.swapTarget;
  state.focus = result.picks.length === 1 ? result.picks[0] : undefined;
  const list = cards
    .map((d) => d.name + " ₹" + d.price + " (" + d.eta_minutes + " min)")
    .join(", ");
  delete state.options;
  delete state.suggestions;
  if (cards.length) present(cards, result.rules);
  if (!result.picks.length)
    return await reply(list || "No matching options found.");
  const preview = await call("preview_order");
  const summary = preview.cart.items
    .map((i: any) => i.quantity + " × " + i.name + " ₹" + i.subtotal)
    .join(", ");
  const exploring = split.items.some((i) => i.action === "search");
  const category = split.items.find((i) => i.action === "search")?.query;
  const info = exploring
    ? list
      ? " Options only, not added: " + list + "."
      : " No eligible options for " + category + "."
    : "";
  const answer = /[\u0900-\u097f]/.test(message)
    ? (result.summary ? "वही item दोबारा नहीं जोड़ा। " : "") +
      "Cart में " +
      summary +
      " है। कुल ₹" +
      preview.cart.total +
      "। " +
      (exploring
        ? list
          ? "सिर्फ़ विकल्प दिखा रहा हूँ। " + list + "। इन्हें cart में नहीं जोड़ा। "
          : "दूसरे item का कोई विकल्प नहीं मिला। "
        : "") +
      "क्या preview वाला order कर दूँ?"
    : result.summary +
      "In your cart, " +
      summary +
      ". Total ₹" +
      preview.cart.total +
      "." +
      info +
      " Shall I place just the items in the preview?";
  await show(preview, false, false, answer);
}
export function wantsDesserts({ message, state, named }: Turn) {
  const sweets = /\b(?:sweets?|desserts?)\b/i.test(message);
  const continuing =
    state.desserts &&
    !named.length &&
    /ढूंढ|ढूँढ|बताओ|और दिखा|more options|keep looking|find them|show me more/i.test(
      message,
    );
  return (
    (sweets || continuing) &&
    !named.length &&
    !/\b(?:add|order|get me|buy|bring|swap|remove|replace|manga)\b|जोड़|डाल दो/i.test(
      message,
    ) &&
    (continuing ||
      /[\u0900-\u097f]|\b(?:show|popular|other|more|recommend|options|find|suggest)\b/i.test(
        message,
      ))
  );
}
export async function desserts(
  { message, state, send, present, call, reply, clarify }: Turn,
  planned?: {
    rules: ReturnType<typeof constraints> | Record<string, any>;
    more: boolean;
  },
) {
  const hardRules = planned?.rules ?? constraints(message);
  const max_eta = hardRules.max_eta ?? state.desserts?.max_eta;
  const filters = { ...hardRules, max_eta };
  const more =
    planned?.more ??
    (!!state.desserts &&
      /कुछ और|और दिखा|other|different|more options|show me more/i.test(message));
  const seen = more ? state.desserts!.seen : [];
  send("route", {
    proposed: "desserts",
    action: "search",
    phase: state.phase ?? "idle",
  });
  const { restaurants } = await call("search_restaurants", {
    ...filters,
    discovery: "sweet dessert मिठाई",
  });
  const all: Choice[] = restaurants
    .flatMap((r: any) => r.dishes)
    .filter((d: Choice) => isSweet(d.name))
    .sort(
      (a: Choice, b: Choice) =>
        b.rating - a.rating || a.eta_minutes - b.eta_minutes,
    );
  const alternatives = all.filter((d) => !seen.includes(d.id));
  const unique = new Map<string, Choice>();
  for (const d of alternatives) {
    const base = d.name.split(" (")[0];
    if (!unique.has(base)) unique.set(base, d);
  }
  const cards = [...new Set([...unique.values(), ...alternatives])].slice(0, 3);
  state.desserts = { max_eta, seen: [...seen, ...cards.map((d) => d.id)] };
  delete state.focus;
  delete state.swapTarget;
  if (!cards.length) {
    delete state.suggestions;
    delete state.options;
    return await clarify(
      all.length
        ? "You’ve seen all eligible sweets. Would you like to change the delivery time?"
        : "No sweets match the current filters. Would you like to change the delivery time?",
    );
  }
  present(cards, filters);
  state.phase = "choosing";
  state.question = "Which sweet would you like?";
  const types = [...new Set(all.map((d) => d.name.split(" (")[0]))];
  const intro =
    types.length === 1 ? "Only " + types[0] + " matches your filters. " : "";
  const popular = /popular|लोकप्रिय/i.test(message)
    ? "I have ratings but no popularity counts. "
    : "";
  return await reply(
    intro +
      popular +
      cards
        .map(
          (d) =>
            d.name +
            " ₹" +
            d.price +
            " (" +
            d.rating +
            " stars, " +
            d.eta_minutes +
            " min)",
        )
        .join(", ") +
      ". " +
      state.question,
  );
}
