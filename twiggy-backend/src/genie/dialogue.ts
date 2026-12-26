import { readFileSync } from "node:fs";
export const normal = (s: string) =>
  s
    .toLowerCase()
    .replace(/\bkadhai\b/g, "kadai")
    .replace(/\bchili\b/g, "chilli")
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();
const names = new Set<string>();
for (const { name } of JSON.parse(readFileSync("data/dishes.json", "utf8"))) {
  const base = normal(name.split("(")[0]);
  names.add(base);
}
// Longest catalogue phrase wins. Ignore quantity words around it.
export function mentions(text: string) {
  const words = normal(text).split(" "),
    result: string[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(6, words.length - i); n > 0; n--) {
      const phrase = words
        .slice(i, i + n)
        .join(" ")
        .replace(/biryanis$/, "biryani");
      if (names.has(phrase) || phrase === "chicken biryani") {
        const variant = words[i + n];
        result.push(
          phrase +
            (/^(regular|large|special|combo)$/.test(variant)
              ? " " + variant
              : ""),
        );
        i += n - 1;
        break;
      }
    }
  }
  return result;
}
export function requestedBudget(message: string) {
  // Accept a standalone imperative only. Price references, quoted text and
  // model-provided limits cannot authorize a higher cart budget.
  const s = message
    .toLowerCase()
    .trim()
    .replace(/(\d),(?=\d{3})/g, "$1");
  const m = s.match(
    /^(?:no[,. ]+)?(?:please )?(?:increase|raise|set|change|update) (?:my |the |this |order )*(?:budget|limit)(?: (?:for this order|for this cart))?(?: to| at| by up to|[., ]+i (?:am |am ready to |can |can ready to |am willing to )?pay(?: almost| up to)?)?\s*(?:₹|rs\.?|inr)?\s*(\d{1,7})(?: rupees)?(?: for this(?: order| cart)?)?[.! ]*$/,
  );
  return m ? Number(m[1]) : undefined;
}
export function quotedPrice(message: string) {
  const m =
    message.match(/(?:₹|\brs\.?|\bcost(?:s|ing)?|\bpriced at)\s*(\d+)\b/i) ??
    message.match(/\b(\d+)\s*(?:rupees?|inr|rs\.?)\b/i);
  return m ? Number(m[1]) : undefined;
}
