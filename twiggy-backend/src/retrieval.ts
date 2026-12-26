import { createHash } from "node:crypto";
import { z } from "zod";
import type { restaurant } from "./catalog.js";
import { tx } from "./db.js";
import {
  request,
  measurement,
  embeddingModel,
  key,
  telemetry,
  ProviderError,
} from "./provider.js";
type Venue = z.infer<typeof restaurant>;
type Item = Venue["dishes"][number];
type Metric = z.infer<typeof measurement>;
export const mode = z.enum(["lexical", "semantic", "hybrid"]);
type Mode = z.infer<typeof mode>;
export const ranking = z.object({
  requested: mode,
  used: mode,
  reason: z.string().optional(),
  ranked_ids: z.string().array(),
  metrics: measurement.array(),
});
export function configuredMode(): Mode {
  return mode.parse(process.env.SEARCH_MODE || "hybrid");
}
const canonical = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\bkadhai\b/g, "kadai")
    .replace(/\bchili\b/g, "chilli");
function words(text: string) {
  return canonical(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
function document(d: Item, cuisine: string) {
  const tags = [
    d.veg_type === "veg" ? "vegetarian" : "nonveg",
    d.jain_friendly ? "jain" : "",
    d.spice_level >= 4
      ? "spicy teekha तीखा"
      : d.spice_level <= 2
        ? "mild"
        : "medium",
  ];
  if (/jamun|rasmalai|custard|chikki|brownie/i.test(d.name))
    tags.push("sweet dessert meetha मिठाई");
  if (/salad|sprouts|upma|khichdi/i.test(d.name)) tags.push("light halka हल्का");
  return [d.name, cuisine, ...tags.filter(Boolean)].join(" ");
}
export function bm25(query: string, docs: string[]) {
  const tokenized = docs.map(words),
    n = docs.length;
  const avg = tokenized.reduce((sum, t) => sum + t.length, 0) / n || 1;
  const scores = docs.map(() => 0);
  for (const term of new Set(words(query))) {
    const freq = tokenized.map(
      (tokens) => tokens.filter((w) => w === term).length,
    );
    const df = freq.filter(Boolean).length,
      idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
    freq.forEach((f, i) => {
      scores[i] +=
        (idf * f * 2.2) /
        (f + 1.2 * (0.25 + (0.75 * tokenized[i].length) / avg));
    });
  }
  return scores;
}
const vector = z
  .array(z.number().finite())
  .length(768)
  .transform((v) => {
    const length = Math.hypot(...v);
    if (!length || !Number.isFinite(length))
      throw new ProviderError("Invalid embedding norm.", "invalid_embedding");
    return v.map((n) => n / length);
  });
async function embed(input: string[]) {
  return request(
    "embed",
    () => ({ input, encoding_format: "float" }),
    async (res, meter) => {
      const raw = await res.json();
      meter(raw.usage);
      const rows = z
        .array(z.object({ index: z.number().int(), embedding: vector }))
        .length(input.length)
        .parse(raw.data)
        .sort((a, b) => a.index - b.index);
      if (rows.some((r, i) => r.index !== i))
        throw new ProviderError("Invalid vector indexes.", "invalid_embedding");
      return rows.map((r) => r.embedding);
    },
  );
}
const fingerprint = (s: string) =>
  createHash("sha256")
    .update(embeddingModel + "\n" + s)
    .digest("hex");
const queryCache = new Map<string, { until: number; value: number[] }>();
async function semantic(query: string, docs: string[]) {
  const texts = [...new Set(docs)].map((d) => "title: none | text: " + d);
  const hashes = texts.map(fingerprint);
  const vectors = new Map<string, number[]>();
  const cached = await tx((q) =>
    q(
      "SELECT fingerprint,vector FROM search_embeddings WHERE fingerprint=ANY($1::text[])",
      [hashes],
    ),
  );
  for (const row of cached)
    vectors.set(row.fingerprint, vector.parse(row.vector));
  const absent = texts.filter((_, i) => !vectors.has(hashes[i]));
  const prompt = "task: search result | query: " + query;
  const hash = fingerprint(prompt);
  const hit = queryCache.get(hash);
  let q = hit && hit.until > Date.now() ? hit.value : undefined;
  const inputs = q ? absent : [prompt, ...absent];
  for (let i = 0; i < inputs.length; i += 64) {
    const batch = inputs.slice(i, i + 64);
    const rows = await embed(batch);
    const inserts: { id: string; v: number[] }[] = [];
    for (const [j, text] of batch.entries()) {
      if (text === prompt) {
        q = rows[j];
        if (queryCache.size >= 256)
          queryCache.delete(queryCache.keys().next().value!);
        queryCache.set(hash, { until: Date.now() + 300000, value: q });
      } else {
        const id = fingerprint(text);
        vectors.set(id, rows[j]);
        inserts.push({ id, v: rows[j] });
      }
    }
    if (inserts.length)
      await tx((q) =>
        q(
          "INSERT INTO search_embeddings SELECT j->>'id', j->'v' FROM jsonb_array_elements($1::jsonb) j ON CONFLICT DO NOTHING",
          [JSON.stringify(inserts)],
        ),
      );
  }
  return docs.map((d) =>
    vectors
      .get(fingerprint("title: none | text: " + d))!
      .reduce((s, v, i) => s + v * q![i], 0),
  );
}
// Equal scores share a rank, independent of row order.
function reciprocal(scores: number[]) {
  const unique = [...new Set(scores.filter((x) => x > 0))].sort(
    (a, b) => b - a,
  );
  const positions = new Map(unique.map((s, i) => [s, 61 / (61 + i)]));
  return scores.map((s) => positions.get(s) ?? 0);
}
export function affinity(history: { snapshot: { items: Item[] } }[]) {
  const counts = new Map<string, number>();
  history.forEach(({ snapshot }, i) => {
    for (const item of snapshot.items)
      counts.set(item.id, (counts.get(item.id) ?? 0) + 1 / (1 + i));
  });
  return counts;
}
export async function retrieve(
  venues: Venue[],
  text: string,
  requested: Mode,
  counts: Map<string, number>,
  budget: number,
  hardMatch = false,
) {
  const rows = venues.flatMap((v) =>
    v.dishes.map((d) => ({ d, v, doc: document(d, v.cuisine) })),
  );
  const metrics: Metric[] = [];
  let used = requested,
    reason: string | undefined;
  const query = text.trim().slice(0, 500);
  const lexical = bm25(
    query,
    rows.map((x) => x.doc + " " + x.v.name),
  );
  let sem: number[] = rows.map(() => 0);
  if (requested !== "lexical" && rows.length && query) {
    if (!key()) {
      used = "lexical";
      reason = "no_key";
    } else
      try {
        sem = await telemetry.run(
          (m) => metrics.push(m),
          () =>
            semantic(
              query,
              rows.map((x) => x.doc),
            ),
        );
      } catch (e) {
        used = "lexical";
        reason = e instanceof ProviderError ? e.code : "embedding_unavailable";
      }
  }
  const l = reciprocal(lexical),
    s = reciprocal(sem);
  const scored = rows
    .map(({ d, v }, i) => {
      const relevance =
        used === "lexical"
          ? l[i]
          : used === "semantic"
            ? s[i]
            : (l[i] + s[i]) / 2;
      const preference = Math.min(1, counts.get(d.id) ?? 0);
      const business =
        (0.4 * (d.rating + v.rating)) / 10 +
        0.25 / (1 + d.eta_minutes / 30) +
        0.15 * Math.max(0, 1 - d.price / budget) +
        0.2 * preference;
      const exact =
        !!query &&
        [d.name, v.name].some((name) => canonical(name) === canonical(query));
      return {
        id: d.id,
        score: (exact ? 2 : 0) + 0.8 * relevance + 0.2 * business,
        keep: hardMatch || !query || exact || relevance > 0,
      };
    })
    .filter((x) => x.keep)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const ranked_ids = scored.map((r) => r.id);
  const positions = new Map(ranked_ids.map((id, i) => [id, i]));
  const restaurants = venues
    .map((v) => ({
      ...v,
      dishes: v.dishes
        .filter((d) => positions.has(d.id))
        .sort((a, b) => positions.get(a.id)! - positions.get(b.id)!),
    }))
    .filter((v) => v.dishes.length)
    .sort(
      (a, b) => positions.get(a.dishes[0].id)! - positions.get(b.dishes[0].id)!,
    );
  return {
    restaurants,
    ranking: { used, requested, reason, ranked_ids, metrics },
  };
}
