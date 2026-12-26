import { centres, type Profile } from "./catalog.js";
import { z } from "zod";
const current = z.object({
  temperature_2m: z.number(),
  precipitation: z.number(),
  weather_code: z.number(),
});
type Weather = z.infer<typeof current>;
const cache = new Map<
  string,
  { until: number; value: Promise<Weather | null> }
>();
async function weather(city: Profile["city"]) {
  if (process.env.WEATHER_ENABLED === "false") return null;
  const cached = cache.get(city);
  if (cached && cached.until > Date.now()) return cached.value;
  const [latitude, longitude] = centres[city];
  const value = fetch(
    "https://api.open-meteo.com/v1/forecast?latitude=" +
      latitude +
      "&longitude=" +
      longitude +
      "&current=temperature_2m,precipitation,weather_code",
    { signal: AbortSignal.timeout(2200) },
  )
    .then(async (r) => (r.ok ? current.parse((await r.json()).current) : null))
    .catch(() => null);
  const entry = { until: Date.now() + 900000, value };
  cache.set(city, entry);
  if (!(await value)) entry.until = Date.now() + 60000;
  return value;
}
export function contextAt(date: Date, w: Weather | null) {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(date),
  );
  const meal =
    hour < 5
      ? "Late night"
      : hour < 11
        ? "Breakfast"
        : hour < 16
          ? "Lunch"
          : hour < 19
            ? "Evening snacks"
            : hour < 23
              ? "Dinner"
              : "Late night";
  const condition = !w
    ? "Time only"
    : w.precipitation > 0 || w.weather_code >= 51
      ? "Rainy"
      : w.temperature_2m >= 32
        ? "Hot"
        : w.temperature_2m <= 18
          ? "Cool"
          : "Mild";
  return {
    meal,
    condition,
    temperature: w ? Math.round(w.temperature_2m) : null,
  };
}
export async function context(city: Profile["city"]) {
  return { city, ...contextAt(new Date(), await weather(city)) };
}
const meals = {
  Breakfast: /idli|dosa|upma|paratha|vada|poha/i,
  Lunch: /rice|biryani|chole|paneer|dal/i,
  "Evening snacks": /puri|vada|pav|chaat|dabeli|roll/i,
  Dinner: /paneer|dal|biryani|curry|noodles/i,
  "Late night": /idli|upma|dosa|soup|salad|roll/i,
};
export function score(
  d: { name: string; rating: number },
  ctx: ReturnType<typeof contextAt>,
) {
  const preferred =
    ctx.condition === "Hot"
      ? /rasmalai|custard|salad|kulfi|ice cream|curd|fruit/i
      : ["Cool", "Rainy"].includes(ctx.condition)
        ? /sambar|pav bhaji|soup|vada|paratha|noodles|curry/i
        : null;
  return (
    d.rating +
    (meals[ctx.meal as keyof typeof meals].test(d.name) ? 0.65 : 0) +
    (preferred?.test(d.name) ? 0.9 : 0)
  );
}
