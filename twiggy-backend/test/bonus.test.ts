import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
delete process.env.DATABASE_URL;
// Never load a developer database for tests.
process.env.DATABASE_URL = "";
process.env.LOCAL_DB = "memory://";
process.env.EVAL_ENABLED = "true";
const { app } = await import("../src/app.js");
const { tx, seed, close } = await import("../src/db.js");
await seed();
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const root = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.close();
  await close();
});
const profile = {
  diet: "veg",
  city: "Bengaluru",
  budget: 500,
  allergens: ["peanut"],
};
async function api(
  path: string,
  token = "",
  body?: unknown,
  status = 200,
  method = body ? "POST" : "GET",
) {
  const r = await fetch(root + "/api/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  assert.equal(r.status, status, path + " " + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}
async function fresh(p = {}) {
  return (await api("eval/token", "", { ...profile, ...p })).token;
}
test("group access, guest safety, privacy and stale previews", async () => {
  const host = await fresh(),
    guest = await fresh({ allergens: ["tree_nut"] });
  const g = await api("groups", host, { name: "H" });
  const url = "groups/" + g.id;
  await api(url, guest, undefined, 403);
  await api(
    "groups/join",
    await fresh({ city: "Delhi" }),
    { invite: g.invite, name: "D" },
    409,
  );
  const joined = await api("groups/join", guest, {
    invite: g.invite,
    name: "F",
  });
  assert.equal(joined.invite, undefined);
  assert.equal(joined.address, undefined);
  await api(url + "/preview", guest, {}, 403);
  await api(url + "/place", guest, {}, 403);
  const edit = (dish_id: string, revision: number, quantity = 1) => ({
    dish_id,
    quantity,
    revision,
  });
  await api(url + "/items", guest, edit("D0151", 1), 409);
  await api(url + "/items", guest, edit("D0153", 1));
  await api(url + "/items", host, edit("D0001", 1), 409);
  const r = await api(url + "/items", host, edit("D0001", 2));
  assert.equal(r.total, 491);
  const p = await api(url + "/preview", host, {});
  await api(url + "/items", guest, edit("D0153", 3, 2), 409);
  await api(url + "/items", guest, edit("D0153", 3, 0));
  await api(url + "/place", host, { confirmation_id: p.confirmation_id }, 409);
  assert.equal((await api(url, host)).total, 343);
  await api(url + "/leave", guest, {});
  await api(url, guest, undefined, 403);
  await api(url + "/close", host, {});
  await api("groups/join", guest, { invite: g.invite, name: "F" }, 404);
});
test("shared dish aggregation, extra approval and personal cart isolation", async () => {
  const host = await fresh({ budget: 3000 }),
    guest = await fresh({ budget: 1500 });
  await api("cart/items", host, { dish_id: "D0151" });
  const g = await api("groups", host, { name: "H" });
  const url = "groups/" + g.id;
  await api("groups/join", guest, { name: "F", invite: g.invite });
  await api(url + "/items", guest, {
    dish_id: "D0001",
    quantity: 3,
    revision: 1,
  });
  await api(url + "/items", host, {
    dish_id: "D0001",
    quantity: 3,
    revision: 2,
  });
  const p = await api(url + "/preview", host, {});
  assert.equal(p.cart.items[0].quantity, 6);
  const extra = await api(url + "/place", host, {
    confirmation_id: p.confirmation_id,
  });
  assert.equal(extra.status, "EXTRA_CONFIRMATION_REQUIRED");
  const o = await api(url + "/place", host, {
    confirmation_id: extra.confirmation_id,
  });
  assert.equal(o.cart.total, 2058);
  await api(
    url + "/place",
    host,
    { confirmation_id: extra.confirmation_id },
    409,
  );
  assert.equal((await api("cart", host)).total, 148);
  assert.equal((await api(url, guest)).placed, true);
  assert.equal((await api("orders", guest)).orders.length, 0);
});
test("expired invitations are rejected", async () => {
  const host = await fresh(),
    g = await api("groups", host, { name: "A" });
  await tx((q) =>
    q("UPDATE group_carts SET expires=now()-interval '1 second' WHERE id=$1", [
      g.id,
    ]),
  );
  await api("groups/join", await fresh(), { invite: g.invite, name: "B" }, 404);
});
test("Sarvam proxy sends multipart and WAV with server credentials", async () => {
  const t = await fresh(),
    original = globalThis.fetch;
  process.env.SARVAM_API_KEY = "";
  await api("voice/speak", t, { text: "hello" }, 503);
  process.env.SARVAM_API_KEY = "mock";
  process.env.SARVAM_STT_MODEL = "";
  process.env.SARVAM_TTS_MODEL = "";
  let good = 0;
  try {
    globalThis.fetch = (async (url: any, opts: any) => {
      if (!String(url).startsWith("https://api.sarvam.ai/"))
        return original(url, opts);
      assert.equal(opts.headers["api-subscription-key"], "mock");
      if (String(url).endsWith("speech-to-text")) {
        assert.equal(opts.body.get("file").type, "audio/webm");
        assert.equal(opts.body.get("mode"), "codemix");
        assert.equal(opts.body.get("model"), "saaras:v4");
        good++;
        return Response.json({ transcript: "दो dosa", language_code: "hi-IN" });
      }
      assert.equal(JSON.parse(opts.body).language_code, "hi-IN");
      assert.equal(JSON.parse(opts.body).model, "bulbul:v4-flash");
      assert.equal(JSON.parse(opts.body).speaker, "aparna_hi_customer");
      assert.equal(JSON.parse(opts.body).speech_sample_rate, 24000);
      good++;
      return Response.json({
        audios: [Buffer.from("RIFFmock").toString("base64")],
      });
    }) as typeof fetch;
    const post = (path: string, type: string, body: string) =>
      fetch(root + "/api/voice/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + t, "content-type": type },
        body,
      });
    assert.equal(
      (await (await post("listen", "audio/webm;codecs=opus", "clip")).json())
        .text,
      "दो dosa",
    );
    const r = await post(
      "speak",
      "application/json",
      JSON.stringify({ text: "दो dosa", language: "hi-IN" }),
    );
    assert.match(r.headers.get("content-type")!, /audio\/wav/);
    assert.equal(await r.text(), "RIFFmock");
    assert.equal(good, 2);
  } finally {
    globalThis.fetch = original;
    process.env.SARVAM_API_KEY = "";
  }
});
test("meal boundaries use IST, weather affects ranking and offline preserves filters", async () => {
  const { contextAt, score } = await import("../src/context.js");
  const date = new Date("2026-01-01T03:00:00Z");
  const rain = contextAt(date, {
    temperature_2m: 23,
    precipitation: 2,
    weather_code: 61,
  });
  assert.equal(rain.meal, "Breakfast");
  const heat = contextAt(date, {
    temperature_2m: 37,
    precipitation: 0,
    weather_code: 0,
  });
  assert.ok(
    score({ name: "Pav Bhaji", rating: 4 }, rain) >
      score({ name: "Pav Bhaji", rating: 4 }, heat),
  );
  assert.ok(
    score({ name: "Rasmalai", rating: 4 }, heat) >
      score({ name: "Rasmalai", rating: 4 }, rain),
  );
  const t = await fresh({ diet: "jain", budget: 300, allergens: ["dairy"] });
  process.env.WEATHER_ENABLED = "false";
  const r = await api("recommendations", t);
  assert.equal(r.temperature, null);
  const all = (await api("restaurants", t)).restaurants.flatMap(
    (r: any) => r.dishes,
  );
  for (const id of r.ids) assert.ok(all.some((d: any) => d.id === id));
});
test("weather service uses city centre, caches valid responses and tolerates outage", async () => {
  const { context } = await import("../src/context.js");
  const original = globalThis.fetch;
  let requests = 0;
  process.env.WEATHER_ENABLED = "true";
  try {
    globalThis.fetch = (async (url: any) => {
      requests++;
      if (!String(url).includes("latitude=28.6139")) throw Error("offline");
      return Response.json({
        current: { temperature_2m: 29.1, precipitation: 1.2, weather_code: 63 },
      });
    }) as typeof fetch;
    assert.equal((await context("Delhi")).condition, "Rainy");
    assert.equal((await context("Delhi")).temperature, 29);
    assert.equal(requests, 1);
    assert.equal((await context("Pune")).condition, "Time only");
  } finally {
    globalThis.fetch = original;
    process.env.WEATHER_ENABLED = "false";
  }
});
