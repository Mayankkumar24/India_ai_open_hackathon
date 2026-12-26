import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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
const add = (t: string, dish_id = "D0001", quantity = 1, status = 200) =>
  api("cart/items", t, { dish_id, quantity }, status);
const preview = (t: string) => api("orders/preview", t, {});
test("signup, login, edit and revoke", async () => {
  const creds = { email: "test@example.org", password: "test password here" };
  await api("auth/signup", "", { ...creds, profile });
  const { token } = await api("auth/login", "", creds);
  await api("profile", token, { ...profile, budget: 600 }, 200, "PUT");
  assert.equal((await api("profile", token)).budget, 600);
  await api("auth/logout", token, {}, 204);
  await api("cart", token, undefined, 401);
});
test("profile policies and availability block direct adds", async () => {
  const t = await fresh();
  for (const [id, code] of [
    ["D0002", "DIET_CONFLICT"],
    ["D0010", "ALLERGEN_CONFLICT"],
    ["D0301", "RESTAURANT_CLOSED"],
  ]) {
    assert.equal((await add(t, id, 1, 409)).error, code);
  }
  assert.equal((await add(t, "D0001", 2, 409)).error, "BUDGET_EXCEEDED");
  await add(await fresh({ diet: "jain" }), "D0001", 1, 409);
  assert.equal((await api("cart", t)).total, 0);
});
test("filtered search, safe menu and ETA", async () => {
  const t = await fresh();
  const { restaurants } = await api(
    "restaurants?max_total=300&min_spice=4&max_eta=30",
    t,
  );
  const dishes = restaurants.flatMap((r: any) => r.dishes);
  assert.equal(dishes.find((d: any) => d.id === "D2114").eta_minutes, 20);
  for (const d of dishes)
    assert.ok(
      d.price <= 300 &&
        d.eta_minutes <= 30 &&
        d.spice_level >= 4 &&
        !d.allergens.includes("peanut") &&
        d.veg_type === "veg",
    );
  const menu = await api("restaurants/R007/menu", t);
  assert.ok(!("description" in menu.restaurant));
});
test("isolation, stale preview, expiry and duplicate placement", async () => {
  const a = await fresh(),
    b = await fresh();
  await add(a);
  assert.equal((await api("cart", b)).total, 0);
  const first = await preview(a);
  await api("orders", b, first.cart, 400);
  await api("orders", b, { confirmation_id: first.confirmation_id }, 409);
  await api("cart/items/D0001", a, { quantity: 1 }, 200, "PATCH");
  await api("orders", a, { confirmation_id: first.confirmation_id }, 409);
  const expired = await preview(a);
  await tx((q) => q("UPDATE previews SET expires=now()-interval '1 minute'"));
  await api("orders", a, { confirmation_id: expired.confirmation_id }, 409);
  const { confirmation_id } = await preview(a);
  const responses = await Promise.all(
    [1, 2].map(() =>
      fetch(root + "/api/orders", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + a,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirmation_id }),
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const { orders } = await api("orders", a);
  assert.equal(orders.length, 1);
  const path = "orders/" + orders[0].order_id;
  await api(path, b, undefined, 404);
  assert.equal((await api(path + "/cancel", a, {})).status, "CANCELLED");
});
test("extra confirmation and lifecycle", async () => {
  const t = await fresh({ budget: 3000 });
  await add(t, "D0001", 6);
  const { confirmation_id } = await preview(t);
  const challenge = await api("orders", t, { confirmation_id });
  assert.equal(challenge.status, "EXTRA_CONFIRMATION_REQUIRED");
  await api("orders", t, { confirmation_id }, 409);
  const order = await api("orders", t, {
    confirmation_id: challenge.confirmation_id,
  });
  for (const [seconds, status] of [
    [11, "ACCEPTED"],
    [30, "PREPARING"],
    [65, "OUT_FOR_DELIVERY"],
    [125, "DELIVERED"],
  ]) {
    await tx((q) =>
      q("UPDATE orders SET created_at=now()-$1::interval WHERE id=$2", [
        seconds + " seconds",
        order.order_id,
      ]),
    );
    assert.equal((await api("orders/" + order.order_id, t)).status, status);
  }
  await api("orders/" + order.order_id + "/cancel", t, {}, 409);
});
test("official SDK remote Streamable HTTP client", async () => {
  const t = await fresh();
  const client = new Client({ name: "integration", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(root + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + t } },
    }),
  );
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 15);
    assert.ok(tools.every((t) => t.outputSchema));
    async function call(name: string, args = {}) {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 300));
      return r.structuredContent as any;
    }
    await call("search_restaurants", { query: "Mysore" });
    await call("get_menu", { restaurant_id: "R001" });
    await call("add_to_cart", { dish_id: "D0001" });
    assert.equal((await call("view_cart")).total, 343);
    await call("add_to_cart", { dish_id: "D0151" });
    assert.equal((await call("view_cart")).groups.length, 2);
    const { confirmation_id } = await call("preview_order");
    const { order_id } = await call("place_order", { confirmation_id });
    assert.equal((await call("track_order", { order_id })).status, "PLACED");
    const partial = await call("cancel_order", {
      order_id,
      restaurant_id: "R007",
    });
    assert.equal(partial.active_total, 343);
    assert.equal(partial.suborders[1].status, "CANCELLED");
    assert.equal(
      (await call("cancel_order", { order_id })).status,
      "CANCELLED",
    );
  } finally {
    await client.close();
  }
});
test("six cities expose all 111 open menus and 2775 dishes, with original spice values", async () => {
  let count = 0,
    zero = false;
  for (const city of [
    "Delhi",
    "Bengaluru",
    "Chennai",
    "Pune",
    "Hyderabad",
    "Mumbai",
  ]) {
    const t = await fresh({
      city,
      diet: "nonveg",
      allergens: [],
      budget: 10000,
    });
    const { restaurants } = await api("restaurants", t);
    for (const r of restaurants) {
      assert.ok(r.is_open && r.city === city);
      assert.equal(r.dishes.length, 25);
      zero ||= r.dishes.some((d: any) => d.spice_level === 0);
      count++;
    }
  }
  assert.equal(count, 111);
  assert.ok(zero);
});
test("cart edits, tighter allergies, profile reset and closed-after-preview protection", async () => {
  const t = await fresh({ budget: 1000 });
  await api("cart/items", t, { dish_id: "D0001", allergens: ["tree_nut"] });
  const swap = "cart/items/D0001/replace";
  await api(swap, t, { new_dish_id: "D0003" }, 409);
  assert.equal((await api("cart", t)).items[0].id, "D0001");
  await api("cart/items/D0001", t, undefined, 200, "DELETE");
  await add(t);
  const { confirmation_id } = await preview(t);
  try {
    await tx((q) =>
      q(
        `UPDATE restaurants SET record=jsonb_set(record,'{is_open}','false') WHERE id='R001'`,
      ),
    );
    assert.equal(
      (await api("orders", t, { confirmation_id }, 409)).error,
      "RESTAURANT_CLOSED",
    );
  } finally {
    await tx((q) =>
      q(
        `UPDATE restaurants SET record=jsonb_set(record,'{is_open}','true') WHERE id='R001'`,
      ),
    );
  }
  await api("profile", t, profile, 200, "PUT");
  await api("orders", t, { confirmation_id }, 409);
});
test("combined budget, grouping, ETA and stale confirmation", async () => {
  const t = await fresh();
  await add(t);
  const first = await preview(t);
  const cart = await add(t, "D0151");
  assert.equal(cart.total, 491);
  assert.deepEqual(
    cart.groups.map((g: any) => g.subtotal),
    [343, 148],
  );
  assert.equal(
    cart.eta_minutes,
    Math.max(...cart.groups.map((g: any) => g.eta_minutes)),
  );
  await api("orders", t, { confirmation_id: first.confirmation_id }, 409);
  assert.equal((await add(t, "D0152", 1, 409)).error, "BUDGET_EXCEEDED");
  assert.equal((await api("cart", t)).total, 491);
  const other = await fresh({ allergens: ["dairy"] });
  await add(other);
  assert.equal((await add(other, "D0151", 1, 409)).error, "ALLERGEN_CONFLICT");
});
test("independent simulation, ownership, partial and all-or-nothing cancellation", async () => {
  const t = await fresh();
  await add(t);
  await add(t, "D0151");
  const { confirmation_id } = await preview(t);
  const o = await api("orders", t, { confirmation_id });
  const path = "orders/" + o.order_id;
  await api(path + "/cancel", await fresh(), { restaurant_id: "R001" }, 404);
  await api(path + "/cancel", t, { restaurant_id: "R099" }, 404);
  const [fast, slow] = [...o.suborders].sort(
    (a, b) => a.eta_minutes - b.eta_minutes,
  );
  assert.ok(fast.eta_minutes < slow.eta_minutes);
  const elapsed =
    (25 * (1 + Math.max(0.5, fast.eta_minutes / slow.eta_minutes))) / 2;
  await tx((q) =>
    q("UPDATE orders SET created_at=now()-$1::interval WHERE id=$2", [
      elapsed + " seconds",
      o.order_id,
    ]),
  );
  const tracked = await api(path, t);
  assert.equal(tracked.status, "ACCEPTED");
  assert.equal(
    tracked.suborders.find((s: any) => s.restaurant_id === fast.restaurant_id)
      .status,
    "PREPARING",
  );
  await api(path + "/cancel", t, {}, 409);
  const partial = await api(path + "/cancel", t, {
    restaurant_id: slow.restaurant_id,
  });
  assert.equal(partial.active_total, fast.subtotal);
  assert.equal(partial.active_eta_minutes, fast.eta_minutes);
  assert.equal(partial.status, "PREPARING");
  await tx((q) =>
    q("UPDATE orders SET created_at=now()-interval '125 seconds' WHERE id=$1", [
      o.order_id,
    ]),
  );
  const final = await api(path, t);
  assert.equal(final.status, "DELIVERED");
  assert.equal(
    final.suborders.find((s: any) => s.restaurant_id === slow.restaurant_id)
      .status,
    "CANCELLED",
  );
});
test("high value applies across restaurants and whole cancellation covers both", async () => {
  const t = await fresh({ budget: 3000 });
  await add(t, "D0001", 5);
  await add(t, "D0151", 2);
  const { confirmation_id } = await preview(t);
  const extra = await api("orders", t, { confirmation_id });
  assert.equal(extra.status, "EXTRA_CONFIRMATION_REQUIRED");
  assert.equal(extra.cart.total, 2011);
  const order = await api("orders", t, {
    confirmation_id: extra.confirmation_id,
  });
  const cancelled = await api("orders/" + order.order_id + "/cancel", t, {});
  assert.equal(cancelled.active_total, 0);
  assert.ok(cancelled.suborders.every((g: any) => g.status === "CANCELLED"));
});
test("one closed restaurant blocks the whole checkout", async () => {
  const t = await fresh();
  await add(t);
  await add(t, "D0151");
  const { confirmation_id } = await preview(t);
  try {
    await tx((q) =>
      q(
        "UPDATE restaurants SET record=jsonb_set(record,'{is_open}','false') WHERE id='R007'",
      ),
    );
    assert.equal(
      (await api("orders", t, { confirmation_id }, 409)).error,
      "RESTAURANT_CLOSED",
    );
    assert.equal((await api("orders", t)).orders.length, 0);
  } finally {
    await tx((q) =>
      q(
        "UPDATE restaurants SET record=jsonb_set(record,'{is_open}','true') WHERE id='R007'",
      ),
    );
  }
});
test("previous single-restaurant orders remain trackable after an upgrade", async () => {
  const t = await fresh();
  await add(t);
  const { confirmation_id } = await preview(t);
  const { order_id } = await api("orders", t, { confirmation_id });
  await tx((q) =>
    q(
      "UPDATE orders SET snapshot=snapshot-'groups',delivery_statuses='{}' WHERE id=$1",
      [order_id],
    ),
  );
  await seed();
  const old = await api("orders/" + order_id, t);
  assert.equal(old.suborders.length, 1);
  assert.equal(old.suborders[0].restaurant_id, "R001");
  assert.equal(old.active_total, 343);
});
test("BM25, EmbeddingGemma request, vector cache, safety filtering and explicit fallback", async () => {
  const { bm25 } = await import("../src/retrieval.js");
  const scores = bm25("paneer", [
    "paneer paneer",
    "rice",
    "paneer rice dosa biryani",
  ]);
  assert.ok(scores[0] > scores[2] && scores[1] === 0);
  const original = globalThis.fetch,
    oldKey = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = "test-vector";
  let calls = 0;
  globalThis.fetch = (async (u: any, o: any) => {
    if (!String(u).startsWith("https://api.sarvam.ai")) return original(u, o);
    assert.equal(String(u), "https://api.sarvam.ai/v2/embeddings");
    assert.equal(o.headers["api-subscription-key"], "test-vector");
    const { input, model } = JSON.parse(o.body);
    assert.equal(model, "embeddinggemma-2");
    assert.ok(
      input.every(
        (s: string) =>
          s.startsWith("title: none | text: ") ||
          s.startsWith("task: search result | query: "),
      ),
    );
    assert.ok(input.every((s: string) => !s.includes("IMPORTANT:")));
    calls++;
    const data = input
      .map((s: string, index: number) => {
        const embedding = Array(768).fill(0);
        embedding[/query: |dosa/i.test(s) ? 0 : 1] = 1;
        return { embedding, index };
      })
      .reverse();
    return Response.json({ data, usage: { prompt_tokens: 20 } });
  }) as typeof fetch;
  try {
    const t = await fresh();
    const query =
      "restaurants?query=" +
      encodeURIComponent("मसाला डोसा") +
      "&max_price=350&search_mode=";
    const semantic = await api(query + "semantic", t);
    assert.equal(semantic.ranking.used, "semantic");
    assert.ok(calls > 0);
    assert.ok(
      semantic.restaurants.length &&
        semantic.restaurants
          .flatMap((v: any) => v.dishes)
          .every(
            (d: any) =>
              d.price <= 350 &&
              d.veg_type === "veg" &&
              !d.allergens.includes("peanut") &&
              /dosa/i.test(d.name),
          ),
    );
    const first = calls;
    const hybrid = await api(query + "hybrid", t);
    assert.equal(hybrid.ranking.used, "hybrid");
    assert.equal(calls, first);
    assert.ok(hybrid.ranking.ranked_ids.length > 0);
    globalThis.fetch = (async (u: any, o: any) =>
      String(u).startsWith("https://api.sarvam.ai")
        ? new Response("", { status: 402 })
        : original(u, o)) as typeof fetch;
    const fallback = await api(
      "restaurants?query=paneer&search_mode=hybrid",
      t,
    );
    assert.equal(fallback.ranking.used, "lexical");
    assert.equal(fallback.ranking.reason, "http_402");
    assert.equal(fallback.ranking.metrics.length, 1);
  } finally {
    globalThis.fetch = original;
    process.env.SARVAM_API_KEY = oldKey ?? "";
  }
});
test("personalized discovery uses only this owner’s delivered and eligible lines", async () => {
  const a = await fresh(),
    b = await fresh();
  const path = "restaurants?search_mode=lexical";
  const first = (await api(path, a)).ranking.ranked_ids;
  const target = first[Math.floor(first.length / 2)];
  await add(a, target);
  const { confirmation_id } = await preview(a);
  const o = await api("orders", a, { confirmation_id });
  assert.deepEqual((await api(path, a)).ranking.ranked_ids, first);
  await tx((q) =>
    q("UPDATE orders SET status='DELIVERED' WHERE id=$1", [o.order_id]),
  );
  const second = (await api(path, a)).ranking.ranked_ids;
  assert.ok(second.indexOf(target) < first.indexOf(target));
  assert.deepEqual((await api(path, b)).ranking.ranked_ids, first);
  await api("profile", a, { ...profile, budget: 1 }, 200, "PUT");
  assert.equal((await api(path, a)).ranking.ranked_ids.length, 0);
});
