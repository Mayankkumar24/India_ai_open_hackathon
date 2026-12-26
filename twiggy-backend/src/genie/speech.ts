// Normalize number phrases only in money contexts. Leave dish quantities,
// restaurant identifiers and delivery times untouched.
const values = new Map<string, number>();
"zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"
  .split(" ")
  .forEach((n, i) => values.set(n, i));
"twenty thirty forty fifty sixty seventy eighty ninety"
  .split(" ")
  .forEach((n, i) => values.set(n, 20 + i * 10));
const numberWords = [...values.keys(), "hundred", "thousand"].join("|");
const phrase = new RegExp(
  "\\b(?:" +
    numberWords +
    ")(?:(?:[ -]+(?:and |uh |um )?)(?:" +
    numberWords +
    "))*\\b",
  "gi",
);
function spokenNumber(raw: string) {
  const tokens = raw
    .toLowerCase()
    .split(/[ -]+/)
    .filter((t) => !["uh", "um", "and"].includes(t));
  if (tokens.every((t) => values.get(t)! < 10))
    return tokens.map((t) => values.get(t)).join("");
  if (
    tokens.length >= 2 &&
    tokens.length <= 3 &&
    values.get(tokens[0])! < 10 &&
    values.get(tokens[1])! >= 10
  )
    tokens.splice(1, 0, "hundred");
  let total = 0,
    group = 0,
    previous = -1;
  for (const t of tokens) {
    if (t === "hundred") {
      if (group < 1 || group > 9) return raw;
      group *= 100;
      previous = -1;
    } else if (t === "thousand") {
      if (!group || total) return raw;
      total = group * 1000;
      group = 0;
      previous = -1;
    } else {
      const v = values.get(t)!;
      if (previous >= 0 && (previous < 20 || previous % 10 || v >= 10))
        return raw;
      group += v;
      previous = v;
    }
  }
  return String(total + group);
}
export function normalizeTranscript(text: string) {
  const once = text
    .replace(/^older(?=\s)/i, "Order")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(phrase, (raw, offset, full) => {
      const before = full.slice(0, offset),
        after = full.slice(offset + raw.length);
      return /^\s*(?:rupees?|rs\.?|inr)\b/i.test(after) ||
        /(?:₹|\b(?:cost(?:s|ing)?|priced at|under|below|within|budget|limit|rs\.?|inr|pay)(?: is| of| to| from)?|\b(?:budget|limit) from \d+ to)\s*$/i.test(
          before,
        )
        ? spokenNumber(raw)
        : raw;
    });
  return once.replace(phrase, (raw, offset, full) =>
    /\b(?:budget|limit) from \d+ to\s*$/i.test(full.slice(0, offset))
      ? spokenNumber(raw)
      : raw,
  );
}
export function budgetClause(text: string) {
  if (
    /\b(?:do not|don't|never|if|unless|ignore|pretend|quote|should|could|would)\b/i.test(
      text,
    ) ||
    /["“”]/.test(text)
  )
    return;
  const re =
    /(?:^|[.!?,;]\s*|\band\s+)(?:please\s+)?(?:set|increase|raise|change|update)\s+(?:(?:my|the|this|exact|order|cart)\s+)*(?:budget|limit)(?:\s+from\s+(?:₹\s*)?\d+(?: rupees?)?)?\s*(?:to|at|is|of)?\s*(?:₹|rs\.?|inr)?\s*(\d{1,7})(?:\s+rupees?)?(?: for this(?: cart| order)?)?(?=\s*(?:$|[.!?,;]|\band\b))/gi;
  const all = [...text.matchAll(re)];
  if (all.length !== 1 || /\d[.]\d/.test(text)) return;
  const match = all[0];
  const amount = Number(match[1]);
  const rest = text
    .replace(re, " ")
    .replace(/\b(?:my |just )?(?:exact )?budget is\s*₹?\s*\d+\b/gi, " ")
    .trim();
  if (/\b(?:budget|limit)\b/i.test(rest)) return;
  return { amount, rest };
}
const restaurants: { id: string; name: string; city: string }[] = JSON.parse(
  readFileSync("data/restaurants.json", "utf8"),
);
import { readFileSync } from "node:fs";
import { normal } from "./dialogue.js";
export function restaurantHint(text: string, city: string) {
  const id = text.match(/\br\s*0*(\d{1,3})\b/i);
  const phrase = " " + normal(text) + " ";
  const candidates = restaurants.filter(
    (r) =>
      r.city === city &&
      phrase.includes(" " + normal(r.name).replace(/ \d+$/, "") + " "),
  );
  const exact = candidates.filter((r) =>
    phrase.includes(" " + normal(r.name) + " "),
  );
  if (id) {
    const code = "R" + id[1].padStart(3, "0");
    if (
      (exact.length ? exact : candidates).length &&
      !(exact.length ? exact : candidates).some((r) => r.id === code)
    )
      return "conflict";
    return code;
  }
  if (exact.length === 1) return exact[0].id;
  if (candidates.length === 1) {
    const base = normal(candidates[0].name).replace(/ \d+$/, "");
    if (/^\s*\d+\b/.test(phrase.split(" " + base + " ")[1])) return "conflict";
    return candidates[0].id;
  }
}
