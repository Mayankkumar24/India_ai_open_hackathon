import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

Object.assign(process.env, {
  DATABASE_URL: "",
  LOCAL_DB: "memory://",
  WEATHER_ENABLED: "false",
  EVAL_ENABLED: "true",
  SEARCH_MODE: "lexical",
  GENIE_PLANNER: "sarvam",
  SARVAM_API_KEY: "",
  SARVAM_LLM_MODEL: "deepseekv4.1-flash-1214",
});
const { app } = await import("../src/app.js");
const { seed, close } = await import("../src/db.js");
const { planWithSarvam } = await import("../src/genie/planner.js");
await seed();
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const root = "http://127.0.0.1:" + (server.address() as any).port + "/api/";
after(async () => {
  server.close();
  await close();
});
async function fresh(budget = 500, city = "Bengaluru", allergens = ["peanut"]) {
  const r = await fetch(root + "eval/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      city,
      budget,
      allergens,
    }),
  });
  return (await r.json()).token;
}
async function chat(
  token: string,
  thread: string,
  message: string,
  receipt?: string,
) {
  const r = await fetch(root + "chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ thread, message, receipt }),
  });
  const raw = await r.text();
  assert.equal(r.status, 200, raw);
  assert.ok(!raw.includes("confirmation_id") && !raw.includes(token));
  const events: any = { tools: [] };
  for (const part of raw.trim().split("\n\n")) {
    const [k, v] = part.split("\n");
    const name = k.slice(7),
      value = JSON.parse(v.slice(6));
    if (name === "text") events[name] = (events[name] ?? "") + value;
    else events[name] = value;
    if (name === "tool" && value.phase === "done")
      events.tools.push(value.name);
  }
  assert.ok(events.done);
  return events;
}
test("no order on same-turn approval, unrelated yes, cross-user receipt or replay", async () => {
  const t = await fresh(),
    id = randomUUID();
  const p = await chat(
    t,
    id,
    "order spicy under 300 in 30 minutes no peanuts, yes",
  );
  assert.ok(p.preview, p.failure);
  assert.ok(p.preview.cart.total < 300 && p.preview.cart.eta_minutes <= 30);
  assert.ok(!p.tools.includes("place_order"));
  assert.ok(!(await chat(await fresh(), id, "yes", p.preview.receipt)).order);
  assert.ok(!(await chat(t, randomUUID(), "yes", p.preview.receipt)).order);
  const yes = await chat(t, id, "yes", p.preview.receipt);
  assert.equal(yes.order.status, "PLACED");
  assert.ok(!(await chat(t, id, "yes", p.preview.receipt)).order);
});
test("edit quantity, stale approval, less spicy swap, refusal", async () => {
  const t = await fresh(1500),
    id = randomUUID();
  assert.match((await chat(t, id, "make it two")).text, /Which/);
  const p = await chat(t, id, "order spicy paneer");
  assert.ok(p.preview, p.failure);
  const edit = await chat(t, id, "make it two");
  assert.equal(edit.preview.cart.items[0].quantity, 2);
  assert.ok(!(await chat(t, id, "yes", p.preview.receipt)).order);
  const swap = await chat(t, id, "swap paneer for something less spicy");
  assert.ok(swap.preview, swap.failure);
  assert.ok(
    swap.preview.cart.items[0].spice_level <
      p.preview.cart.items[0].spice_level,
  );
  await chat(t, id, "no");
  assert.ok(!(await chat(t, id, "yes", swap.preview.receipt)).order);
});
test("multi-restaurant MCP add, high value approval and budget guard", async () => {
  const t = await fresh(5000),
    id = randomUUID();
  const p = await chat(t, id, "order 5 masala dosa and rasmalai");
  assert.equal(p.preview.cart.groups.length, 2);
  assert.ok(p.preview.cart.total > 2000);
  const second = await chat(t, id, "yes", p.preview.receipt);
  assert.ok(second.preview.again && !second.order);
  assert.equal(
    (await chat(t, id, "haan", second.preview.receipt)).order.suborders.length,
    2,
  );
  const s = await fresh();
  await chat(s, id, "order spicy under 300 within 30 minutes");
  assert.match((await chat(s, id, "make it two")).failure, /budget/);
});
test("selecting the second suggestion preserves its exact ID and request limits", async () => {
  const t = await fresh(1000),
    id = randomUUID();
  const r = await chat(t, id, "spicy under 300 in 30 minutes");
  const p = await chat(t, id, "add the second one");
  assert.equal(p.preview.cart.items[0].id, r.choices.ids[1]);
  assert.match((await chat(t, id, "make it two")).failure, /budget/);
});
// Each fixture supplies the decisions expected from a language model, in turn order.
function scripted(...plans: unknown[]) {
  let index = 0;
  return () => plans[index++] ?? { action: "clarify", question: "Which dish?" };
}
// Intercept only Token Factory. The Node HTTP server and MCP client run normally.
async function mockSarvam(
  run: () => Promise<void>,
  observe?: (ctx: any) => void,
  proposal?: (payload: any) => unknown,
) {
  const original = globalThis.fetch;
  const mock = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const payload = JSON.parse(raw);
    if (
      req.headers["api-subscription-key"] !== "test-only" ||
      req.url !== "/v2/chat/completions" ||
      payload.model !== "deepseekv4.1-flash-1214"
    ) {
      res.writeHead(401).end();
      return;
    }
    if (payload.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const delta of [
        { reasoning_content: "hidden" },
        { content: "Try the dosa. " },
        { content: "Which one?" },
      ]) {
        const line =
          "data: " + JSON.stringify({ choices: [{ delta }] }) + "\r\n\r\n";
        res.write(line.slice(0, 7));
        res.write(line.slice(7));
      }
      res.end("data: [DONE]\n\n");
      return;
    }
    if (
      payload.tool_choice !== "required" ||
      payload.tools.length !== 1 ||
      payload.tools[0].function.name !== "plan_food" ||
      !payload.tools[0].function.parameters.properties.action
    ) {
      res.writeHead(400).end();
      return;
    }
    observe?.(JSON.parse(payload.messages[1].content));
    const { message } = JSON.parse(payload.messages[1].content);
    if (message === "limit") {
      res.writeHead(429).end("sensitive payload");
      return;
    }
    const args = {
      action:
        message === "find" || message.startsWith("Order something spicy")
          ? "search"
          : "add",
      requests: [{ query: "masala dosa" }],
    };
    const call = {
      id: "call_1",
      type: "function",
      function: {
        name: message === "bypass" ? "place_order" : "plan_food",
        arguments:
          message === "malformed"
            ? "invalid"
            : JSON.stringify(proposal?.(payload) ?? args),
      },
    };
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: message === "short" ? "length" : "tool_calls",
            message: {
              role: "assistant",
              tool_calls: message === "duplicate" ? [call, call] : [call],
            },
          },
        ],
        usage: {
          prompt_tokens: 501,
          completion_tokens: 70,
          completion_tokens_details: { reasoning_tokens: 30 },
        },
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(mock, "listening");
  process.env.SARVAM_API_KEY = "test-only";
  globalThis.fetch = ((url: any, init: any) => {
    if (String(url).startsWith("https://api.sarvam.ai/")) {
      assert.equal(String(url), "https://api.sarvam.ai/v2/chat/completions");
      return original(
        "http://127.0.0.1:" +
          (mock.address() as any).port +
          new URL(url).pathname,
        init,
      );
    }
    return original(url, init);
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
    process.env.SARVAM_API_KEY = "";
    mock.close();
  }
}
test("DeepSeek via Sarvam validates the plan, schema and billable token metadata", () =>
  mockSarvam(async () => {
    const r = await planWithSarvam({
      profile: {},
      cart: [],
      history: [],
      message: "dosa manga do",
    });
    assert.equal(r.plan.action, "add");
    assert.deepEqual(r.usage, { input: 501, output: 70, thinking: 30 });
  }));
test("streamed Sarvam recommendations suppress reasoning and use real MCP checkout", () =>
  mockSarvam(async () => {
    const t = await fresh(),
      id = randomUUID();
    const r = await chat(t, id, "find");
    assert.equal(r.mode, "deepseekv4.1-flash-1214");
    assert.equal(r.text, "Try the dosa. Which one?", r.failure);
    assert.ok(r.tools.includes("search_restaurants"));
    const added = await chat(t, id, "add a dosa");
    assert.ok(added.preview);
    const blocked = await chat(t, id, "bypass", added.preview.receipt);
    assert.ok(blocked.failure && !blocked.tools.includes("place_order"));
  }));
test("provider errors and invalid calls never fall through to a local action", () =>
  mockSarvam(async () => {
    const t = await fresh();
    for (const text of ["malformed", "duplicate", "short", "limit"]) {
      const r = await chat(t, randomUUID(), text);
      assert.ok(r.failure && !r.tools.includes("add_to_cart") && !r.order);
      if (text === "limit") {
        assert.match(r.failure, /limit/);
        assert.ok(!r.failure.includes("sensitive"));
      }
    }
  }));

test("spicy alternatives, budget change and exact multi-restaurant paneer checkout", async () => {
  const t = await fresh(),
    id = randomUUID();
  const options = await chat(
    t,
    id,
    "Hey Jenny, order something spicy like Dal Makhani and Paneer Butter Masala.",
  );
  assert.ok(
    options.choices.ids.includes("D1815") &&
      options.choices.ids.includes("D1656"),
    JSON.stringify(options),
  );
  const denied = await chat(t, id, "Add Kadhai Paneer and Chilli Paneer both.");
  assert.match(denied.failure, /budget/);
  const raised = await chat(
    t,
    id,
    "No, increase my budget. I can ready to pay almost ₹1000 for this.",
  );
  assert.match(raised.text, /1000/);
  const pair = await chat(t, id, "Add Kadhai Paneer and Chilli Paneer both.");
  assert.equal(pair.preview?.cart.total, 681, JSON.stringify(pair));
  assert.deepEqual(
    pair.preview.cart.items.map((d: any) => d.id),
    ["D1656", "D1815"],
  );
  const done = await chat(
    t,
    id,
    "Yes, place this order.",
    pair.preview.receipt,
  );
  assert.equal(done.order.cart.total, 681);
  const cart = await fetch(root + "cart", {
    headers: { authorization: "Bearer " + t },
  }).then((r) => r.json());
  assert.equal(cart.active_budget, 500);
});
test("unit price is not a budget, unresolved correction blocks confirmation", async () => {
  const t = await fresh(),
    id = randomUUID();
  await chat(t, id, "order spicy like dal makhani");
  await chat(t, id, "increase my budget to ₹1,000");
  const a = await chat(t, id, "Add Chilli Paneer");
  assert.equal(a.preview?.cart.total, 409, JSON.stringify(a));
  const b = await chat(t, id, "Add Kadhai Paneer which is cost ₹272.");
  assert.equal(b.preview?.cart.total, 681, JSON.stringify(b));
  const correction = await chat(
    t,
    id,
    "You have chosen wrong dish; we are discussing about the Chilli Paneer and Kadai Paneer regular.",
  );
  assert.match(correction.text, /both/);
  const c = await chat(t, id, "Yes, place this order.", b.preview.receipt);
  assert.ok(!c.preview && !c.order && !c.tools.includes("preview_order"));
});
test("spice applies to main only and explicit price cannot raise spending cap", async () => {
  const t = await fresh(900),
    id = randomUUID();
  const p = await chat(
    t,
    id,
    "order something spicy and add one sweet dish also",
  );
  assert.equal(p.preview?.cart.items.length, 2, JSON.stringify(p));
  assert.ok(p.preview.cart.items.some((d: any) => d.spice_level >= 4));
  assert.ok(p.preview.cart.items.some((d: any) => d.spice_level < 4));
  const q = await chat(t, id, "Add Kadai Paneer which costs ₹1000");
  assert.ok(!q.preview && !q.tools.includes("add_to_cart"));
});
test("correction blocks Dabeli checkout and a unit price cannot raise the budget", () =>
  mockSarvam(
    async () => {
      const token = (
        await (
          await fetch(root + "eval/token", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              city: "Bengaluru",
              diet: "veg",
              allergens: [],
              budget: 500,
            }),
          })
        ).json()
      ).token;
      const thread = randomUUID();
      await fetch(root + "cart/items", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({ dish_id: "D2718" }),
      });
      const options = await chat(
        token,
        thread,
        "order something spicy like Dal Makhani and Paneer Butter Masala",
      );
      assert.ok(options.choices.ids.includes("D1815"));
      const correction = await chat(
        token,
        thread,
        "You have chosen wrong dish; we are discussing about the Chilli Paneer and Kadai Paneer regular.",
      );
      assert.ok(correction.text.includes("Dabeli"));
      const blocked = await chat(token, thread, "Yes, place this order.");
      assert.ok(!blocked.preview && !blocked.order);
      const p = await chat(
        token,
        thread,
        "Replace with Kadhai Paneer which costs ₹272.",
      );
      assert.equal(p.preview?.cart.total, 272, JSON.stringify(p));
      assert.deepEqual(
        p.preview.cart.items.map((d: any) => d.id),
        ["D1815"],
      );
      const denied = await chat(token, thread, "Add Chilli Paneer ₹409.");
      assert.match(denied.failure, /budget/);
    },
    undefined,
    scripted(
      { action: "search", requests: [{ query: "Kadai Paneer" }] },
      {
        action: "clarify",
        question: "Should I replace Dabeli with Chilli Paneer or Kadai Paneer?",
      },
      {
        action: "swap",
        target: "D2718",
        requests: [
          { query: "Kadai Paneer Regular", price: 272, option_id: "D1815" },
        ],
      },
      { action: "add", requests: [{ query: "Chilli Paneer", price: 409 }] },
    ),
  ));
test("both after a correction replaces the wrong dish atomically", async () => {
  const t = (
    await (
      await fetch(root + "eval/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          city: "Bengaluru",
          diet: "veg",
          allergens: [],
          budget: 500,
        }),
      })
    ).json()
  ).token;
  const thread = randomUUID();
  await fetch(root + "cart/items", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + t,
    },
    body: JSON.stringify({ dish_id: "D2718" }),
  });
  await chat(
    t,
    thread,
    "order spicy like Dal Makhani and Paneer Butter Masala",
  );
  await chat(
    t,
    thread,
    "Wrong dish, we are discussing Chilli Paneer and Kadai Paneer regular.",
  );
  const rejected = await chat(t, thread, "both");
  assert.match(rejected.failure, /budget/);
  await chat(t, thread, "raise my budget to ₹1000");
  const both = await chat(t, thread, "both");
  assert.equal(both.preview?.cart.total, 681, JSON.stringify(both));
  assert.deepEqual(
    both.preview.cart.items.map((d: any) => d.id),
    ["D1656", "D1815"],
  );
});

async function guest() {
  const token = await fetch(root + "eval/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      city: "Bengaluru",
      diet: "veg",
      budget: 500,
      allergens: [],
    }),
  }).then((r) => r.json());
  return token.token as string;
}
test("spoken branch, price, filler words and variant bind to the actual menu ID", async () => {
  for (const msg of [
    "Order Rasmalai Large with one twenty four rupees.",
    "Rasmalai large from the Biryani Express that is cost one uh two four rupees and place the final order.",
    "I already told you that order Rasmalai large from Biryani Express 31 that that is costing 124 rupees.",
  ]) {
    const result = await chat(await guest(), randomUUID(), msg);
    assert.equal(
      result.preview?.cart.items[0].id,
      "D0769",
      JSON.stringify(result),
    );
    assert.equal(result.preview.cart.total, 124);
    assert.ok(!result.order);
  }
});
test("spoken correction and dessert resolve both planned items", () =>
  mockSarvam(
    async () => {
      const result = await chat(
        await guest(),
        randomUUID(),
        "Older Kadai Paneer, regular and add some sweets also.",
      );
      assert.equal(
        result.preview?.cart.items.length,
        2,
        JSON.stringify(result),
      );
      assert.ok(result.preview.cart.items.some((i: any) => i.id === "D1815"));
      assert.ok(
        result.preview.cart.items.some((i: any) =>
          /rasmalai|chikki|jamun|custard|brownie/i.test(i.name),
        ),
      );
    },
    undefined,
    scripted({
      action: "batch",
      actions: [
        {
          action: "add",
          query: "Kadai Paneer Regular",
          restaurant: "R073",
          quantity: 1,
        },
        {
          action: "add",
          query: "Rasmalai Large",
          restaurant: "R031",
          quantity: 1,
        },
      ],
    }),
  ));
test("spoken budget and exact dessert in one turn; no checkout until explicit approval", () =>
  mockSarvam(
    async () => {
      const id = randomUUID(),
        t = await guest();
      const first = await chat(
        t,
        id,
        "Order Kadai Paneer regular from Tadka Cafe 73",
      );
      assert.equal(first.preview?.cart.total, 272, JSON.stringify(first));
      const next = await chat(
        t,
        id,
        "Yes, please add it and increase my budget from five hundred to eight hundred and please order Rasmalai large that is costing one hundred twenty-four rupees from Biryani Express that has a number R031. Please order both the items in the cart.",
        first.preview.receipt,
      );
      assert.equal(next.preview?.cart.total, 396, JSON.stringify(next));
      assert.equal(next.preview.cart.active_budget, 800);
      assert.ok(!next.order);
      const more = await chat(
        t,
        id,
        "Order Rasmalai and Chilli Paneer. Order both these order immediately, don't look at the budget.",
      );
      assert.equal(more.preview?.cart.items.length, 3, JSON.stringify(more));
      assert.equal(more.preview.cart.total, 668);
      assert.ok(!more.order);
    },
    undefined,
    scripted(
      {
        action: "add",
        requests: [{ query: "Kadai Paneer Regular", restaurant: "R073" }],
      },
      {
        action: "add",
        budget_change: { mode: "set", amount: 800 },
        requests: [{ query: "Rasmalai Large", price: 124, restaurant: "R031" }],
      },
      {
        action: "add",
        budget_change: { mode: "ignore" },
        requests: [{ query: "Chilli Paneer", restaurant: "R067", price: 272 }],
      },
    ),
  ));
test("exact budget command, non-mutating restrictions, and negated commands", async () => {
  const id = randomUUID(),
    t = await guest();
  const a = await chat(
    t,
    id,
    "Why you are wasting time? Just exact budget is ₹800. Set my exact budget ₹800.",
  );
  assert.match(a.text, /₹800/);
  await chat(t, id, "Do not increase my budget to ₹900");
  const r = await chat(t, id, "What kind of restrictions you are seeing?");
  assert.match(r.text, /₹800 left/);
  assert.ok(!r.preview);
  const wrong = await chat(
    t,
    id,
    "Add Rasmalai large from Biryani Express 31 for ₹148",
  );
  assert.ok(!wrong.preview && !wrong.order);
  const retry = await chat(t, id, "Yes, please add it.");
  assert.ok(!retry.preview && !retry.order);
});
test("a dessert price cap is separate from the previous main", async () => {
  const t = await guest(),
    id = randomUUID();
  const a = await chat(t, id, "Order Kadai Paneer regular from Tadka Cafe 73");
  assert.equal(a.preview?.cart.total, 272, JSON.stringify(a));
  const b = await chat(t, id, "Add one sweet dish also, under ₹300.");
  assert.equal(b.preview?.cart.items.length, 2, JSON.stringify(b));
  assert.ok(b.preview.cart.total > 300 && b.preview.cart.total <= 500);
});
test("a request to ignore the budget never authorizes a charge; an explicit raise allows an exact retry", async () => {
  const t = await guest(),
    id = randomUUID();
  await chat(t, id, "Order Kadai Paneer regular from Tadka Cafe 73");
  const denied = await chat(
    t,
    id,
    "Order Chilli Paneer costing 409 rupees. Don't look at the budget.",
  );
  assert.match(denied.failure, /₹681.*₹181.*₹500/);
  assert.ok(!denied.order && !denied.preview);
  const detail = await chat(t, id, "What kind of restrictions you are seeing?");
  assert.match(detail.text, /₹228 left/);
  await chat(t, id, "Set my exact budget ₹800.");
  const result = await chat(t, id, "Yes, please add it.");
  assert.equal(result.preview?.cart.total, 681, JSON.stringify(result));
  assert.ok(!result.order);
});
test("explicit order uses the planner decision; browse and vague turns cannot mutate", () =>
  mockSarvam(
    async () => {
      const token = await fresh(),
        thread = randomUUID();
      const preview = await chat(
        token,
        thread,
        "Order something spicy under ₹300 arriving within 30 minutes. Vegetarian, no peanuts.",
      );
      assert.equal(preview.route.proposed, "add");
      assert.equal(preview.route.action, "add");
      assert.ok(preview.preview && !preview.order, JSON.stringify(preview));
      assert.ok(
        preview.preview.cart.total < 300 &&
          preview.preview.cart.eta_minutes <= 30,
      );
      assert.ok(
        preview.preview.cart.items.every(
          (d: any) =>
            d.spice_level >= 4 &&
            !d.allergens.includes("peanut") &&
            d.veg_type === "veg",
        ),
      );
      const browse = await chat(token, thread, "Show me something spicy");
      assert.ok(browse.choices && !browse.tools.includes("add_to_cart"));
      const vague = await chat(token, thread, "Order something nice");
      assert.equal(vague.text.split("?").length, 2);
      assert.ok(!vague.preview && !vague.order);
      const stale = await chat(token, thread, "yes", preview.preview.receipt);
      assert.ok(!stale.order);
    },
    undefined,
    scripted(
      {
        action: "add",
        requests: [{ query: "" }],
        veg: true,
        max_total: 299,
        max_eta: 30,
        min_spice: 4,
        allergens: ["peanut"],
      },
      { action: "search", min_spice: 4 },
      { action: "clarify", question: "Which dish or cuisine would you like?" },
    ),
  ));
test("retry truncation once at a higher token limit without replaying commerce writes", async () => {
  const original = fetch,
    limits: number[] = [];
  process.env.SARVAM_API_KEY = "temporary";
  globalThis.fetch = (async (u: any, options: any) => {
    if (!String(u).includes("api.sarvam.ai")) return original(u, options);
    const body = JSON.parse(options.body);
    limits.push(body.max_tokens);
    const call = {
      type: "function",
      function: {
        name: "plan_food",
        arguments: JSON.stringify({
          action: "add",
          requests: [{ query: "masala dosa" }],
        }),
      },
    };
    return Response.json({
      choices: [
        {
          finish_reason: limits.length === 1 ? "length" : "tool_calls",
          message: { tool_calls: [call] },
        },
      ],
    });
  }) as typeof fetch;
  try {
    const turn = await chat(await fresh(), randomUUID(), "Add masala dosa");
    assert.deepEqual(limits, [2048, 4096]);
    assert.equal(
      turn.tools.filter((v: string) => v === "add_to_cart").length,
      1,
    );
    assert.ok(turn.preview && !turn.order);
  } finally {
    globalThis.fetch = original;
    process.env.SARVAM_API_KEY = "";
  }
});
test("a clarification retains the explicit order intent, with no automatic placement", async () => {
  const t = await fresh(),
    id = randomUUID();
  const q = await chat(t, id, "Order something nice");
  assert.match(q.text, /budget/);
  const p = await chat(t, id, "spicy under ₹300 within 30 minutes");
  assert.ok(p.preview && !p.order, JSON.stringify(p));
  assert.ok(p.preview.cart.total < 300 && p.preview.cart.eta_minutes <= 30);
});
async function delhi(peanut = false) {
  const r = await fetch(root + "eval/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      city: "Delhi",
      budget: 500,
      allergens: ["shellfish", "dairy", "egg", ...(peanut ? ["peanut"] : [])],
    }),
  });
  return (await r.json()).token;
}
const pairMessage =
  "जीरा rice ₹231 वाला order कर दो और peanut chikki large 156 वाला भी order कर दो।";
test("Delhi Hinglish full history, category followup, independent prices and add plus browse", async () => {
  const plans: any[] = [];
  await mockSarvam(
    async () => {
      const t = await delhi(),
        id = randomUUID();
      const ask =
        "Jenny मेरे location पर 50 minute में आने वाली कौन कौन सी sweets dish हैं जो कि अच्छी हों और popular हों?";
      const a = await chat(t, id, ask);
      assert.match(a.text, /Only Peanut Chikki/);
      assert.match(a.text, /popularity/);
      const restriction = await chat(
        t,
        id,
        "क्या restrictions हैं मेरे area में, बताऊँ मुझे?",
      );
      assert.match(restriction.text, /dairy/);
      const more = await chat(t, id, "मुझे ज़रूर ढूंढो और मुझे ढूंढ के जल्दी से बताओ।");
      assert.ok(more.choices.ids.includes("D1568"));
      assert.equal(more.choices.rules.max_eta, 50);
      await chat(
        t,
        id,
        "Jenny, मैंने कहा था मुझे कुछ sweet में चाहिए, तुम मसालेदार दिखा रहे हो।",
      );
      const other = await chat(t, id, "कुछ और नहीं है क्या sweets में?");
      assert.ok(
        other.choices.ids.every((d: string) => !more.choices.ids.includes(d)),
      );
      const first = await chat(
        t,
        id,
        "Jenny एक काम करो peanut चिक्की large order कर दो from Tiffin Darbar 63 जो कि ₹156 का है और 35 minute में आ रहा है और मुझे कोई jeera rice में भी कोई option दिखाओ।",
      );
      assert.equal(first.preview?.cart.total, 156, JSON.stringify(first));
      assert.equal(first.preview.cart.items[0].id, "D1568");
      assert.ok(first.choices.ids.includes("D0805"));
      const corrected = await chat(
        t,
        id,
        "मैंने कहा है कि जीरा rice ₹156 का ना भी हो तो भी चलेगा। ₹156 वाला peanut chikki large cart में add कर दो और जीरा rice में कुछ options दिखाओ।",
      );
      assert.equal(corrected.preview?.cart.total, 156);
      const ref = await chat(
        t,
        id,
        "इसको cart में add करो और जीरा rice में भी 1-2 option दिखाओ मुझे क्या-क्या है।",
      );
      assert.equal(ref.preview?.cart.total, 156);
      const pair = await chat(t, id, pairMessage);
      assert.equal(pair.preview?.cart.total, 387, JSON.stringify(pair));
      assert.deepEqual(
        pair.preview.cart.items.map((d: any) => d.id),
        ["D0805", "D1568"],
      );
      assert.ok(!pair.order);
      // Deterministic turns are recorded, even when they skip inference.
      await chat(t, id, "find");
      assert.equal(plans.at(-1).history.length, 9);
      assert.equal(plans.at(-1).history[8].message, pairMessage);
      assert.equal(plans.at(-1).history[0].message, ask);
      assert.ok(!JSON.stringify(plans).includes(first.preview.receipt));
      await chat(t, randomUUID(), "find");
      assert.equal(plans.at(-1).history.length, 0);
    },
    (ctx) => plans.push(ctx),
    scripted(
      { action: "search", requests: [{ query: "dessert" }], max_eta: 50 },
      { action: "constraints" },
      { action: "search", requests: [{ query: "dessert" }], max_eta: 50 },
      { action: "search", requests: [{ query: "dessert" }], max_eta: 50 },
      {
        action: "search",
        requests: [{ query: "dessert" }],
        max_eta: 50,
        more_options: true,
      },
      ...Array(3).fill({
        action: "add",
        ensure_present: true,
        requests: [
          { query: "Peanut Chikki Large", restaurant: "R063", price: 156 },
        ],
        browse: "Jeera Rice",
      }),
      {
        action: "add",
        requests: [{ query: "Jeera Rice", restaurant: "R033", price: 231 }],
      },
      { action: "search" },
      { action: "search" },
    ),
  );
});
test("two independently quoted products add atomically or leave the cart unchanged", async () => {
  const t = await delhi(),
    id = randomUUID();
  const first = await chat(t, id, pairMessage);
  assert.equal(first.preview?.cart.total, 387, JSON.stringify(first));
  assert.equal(
    first.tools.filter((s: string) => s === "add_to_cart").length,
    1,
  );
  for (const [token, msg] of [
    [await delhi(true), pairMessage],
    [await delhi(), pairMessage.replace("156", "999")],
  ]) {
    const r = await chat(token, randomUUID(), msg);
    assert.ok(!r.preview && !r.tools.includes("add_to_cart") && !r.order);
    const c = await fetch(root + "cart", {
      headers: { Authorization: "Bearer " + token },
    }).then((r) => r.json());
    assert.equal(c.total, 0);
  }
});

test("Hyderabad: a failed dessert search yields to cart checkout, with a fresh receipt", async () => {
  const token = await fresh(793, "Hyderabad", ["peanut", "gluten"]),
    thread = randomUUID();
  const ask = (message: string, receipt?: string) =>
    chat(token, thread, message, receipt);
  const first = await ask(
    "Okay, then ordered Veg Dum Biryani regular that is costing around ₹341 and show me some sweets options also.",
  );
  assert.equal(first.preview?.cart.items[0].id, "D0684", JSON.stringify(first));
  assert.equal(first.preview.cart.total, 341);
  assert.ok(!first.choices && !first.order);
  const repeat = await ask(
    "Yes, add this veg dum biryani regular into the cart and show me some sweet dishes options also.",
    first.preview.receipt,
  );
  assert.equal(repeat.preview?.cart.total, 341, JSON.stringify(repeat));
  assert.ok(!repeat.tools.includes("add_to_cart") && !repeat.order);
  const miss = await ask("Is there any rasmalai, or jalebi, or rasgulla?");
  assert.ok(!miss.preview && !miss.choices, JSON.stringify(miss));
  const review = await ask("Okay, then order what is there in the cart.");
  assert.deepEqual(review.tools, ["view_cart", "get_profile", "preview_order"]);
  assert.equal(review.preview.cart.total, 341);
  assert.ok(!review.order && !review.planning);
  const second = await ask(
    "I said ordered the veg biryani, veg dum biryani that is already in the cart.",
    review.preview.receipt,
  );
  assert.equal(second.preview?.cart.total, 341, JSON.stringify(second));
  assert.notEqual(second.preview.receipt, review.preview.receipt);
  assert.ok(!(await ask("yes", review.preview.receipt)).order);
  const final = await ask("order what's in my cart");
  assert.equal((await ask("yes", final.preview.receipt)).order.cart.total, 341);
});
test("cart controls bypass the planner and never expand a subset into a full checkout", () =>
  mockSarvam(
    async () => {
      const token = await fresh(1500),
        thread = randomUUID();
      const ask = (message: string) => chat(token, thread, message);
      assert.match((await ask("checkout")).text, /empty/);
      const p = await ask(
        "Add Chilli Paneer ₹409 and Kadai Paneer regular ₹272 from Tadka Cafe 73",
      );
      assert.equal(p.preview?.cart.total, 681, JSON.stringify(p));
      const partial = await ask("order only my chilli paneer");
      assert.ok(!partial.preview && !partial.order && !partial.planning);
      assert.match((await ask("forget sweets")).text, /unchanged/);
      const whole = await ask("review my cart");
      assert.equal(whole.preview.cart.total, 681);
      assert.ok(!whole.planning);
    },
    undefined,
    scripted({
      action: "batch",
      actions: [
        { action: "add", query: "Chilli Paneer", price: 409, quantity: 1 },
        {
          action: "add",
          query: "Kadai Paneer Regular",
          price: 272,
          restaurant: "R073",
          quantity: 1,
        },
      ],
    }),
  ));
test("a browse question cannot authorize a model-proposed write", () =>
  mockSarvam(async () => {
    const t = await fresh(793, "Hyderabad", ["peanut", "gluten"]);
    const id = randomUUID();
    const r = await chat(
      t,
      id,
      "Is there any Rasmalai or Veg Dum Biryani regular?",
    );
    assert.ok(!r.tools.includes("edit_cart") && !r.preview, JSON.stringify(r));
    assert.ok(!r.preview && !r.tools.includes("add_to_cart"));
    assert.match(
      (await chat(t, id, "cart mein jo hai wahi order kar do")).text,
      /empty/,
    );
  }));

test("Hinglish multi-edit uses one MCP write, rejects ambiguity, stale revisions and over-budget batches", async () => {
  const token = await fresh(2500),
    thread = randomUUID();
  const cart = async (path = "", body?: unknown) =>
    fetch(root + "cart" + path, {
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    });
  const initial = await cart("/items", {
    dish_id: "D0001",
    quantity: 1,
    additional: [{ dish_id: "D0005", quantity: 1 }],
  });
  assert.ok(initial.ok);
  const before = await initial.json();
  const actions = [
    { action: "remove", target: "D0001" },
    { action: "quantity", target: "D0005", quantity: 3 },
    {
      action: "add",
      query: "Rava Upma",
      restaurant: "Chaat Hub 1",
      quantity: 2,
      price: 343,
    },
  ];
  const msg =
    "Mysore Masala Dosa hata do, Idli Sambar teen kar do aur Chaat Hub 1 se 343 wale do Rava Upma add karo";
  let proposal: unknown = { action: "batch", actions };
  let prompt = "";
  await mockSarvam(
    async () => {
      const r = await chat(token, thread, msg);
      assert.ok(r.preview, JSON.stringify(r));
      assert.match(prompt, /English only/);
      assert.equal(r.tools.filter((t: string) => t === "edit_cart").length, 1);
      assert.equal(r.preview.cart.revision, before.revision + 1);
      assert.deepEqual(
        r.preview.cart.items.map((i: any) => [i.id, i.quantity]),
        [
          ["D0003", 2],
          ["D0005", 3],
        ],
      );
      assert.ok(!r.order);
      const saved = await (await cart()).json();
      const stale = await cart("/edits", {
        revision: before.revision,
        actions: [
          { action: "remove", dish_id: "D0003" },
          { action: "quantity", dish_id: "D0005", quantity: 1 },
        ],
      });
      assert.equal(stale.status, 409);
      proposal = {
        action: "batch",
        actions: [
          { action: "remove", target: "D0003" },
          { action: "quantity", target: "D0005", quantity: 10 },
        ],
      };
      const failed = await chat(
        token,
        thread,
        "Remove Rava Upma and make Idli Sambar 10",
      );
      assert.match(failed.failure, /budget/);
      proposal = {
        action: "batch",
        actions: [
          { action: "remove", target: "D0005" },
          { action: "add", query: "Rava Upma", quantity: 1 },
        ],
      };
      const unclear = await chat(
        token,
        thread,
        "Remove Idli Sambar and add Rava Upma",
      );
      assert.match(unclear.text, /restaurant and price/);
      assert.ok(!unclear.tools.includes("edit_cart"));
      proposal = { action: "add", requests: [{ query: "Idli Sambar" }] };
      const incomplete = await chat(
        token,
        thread,
        "Remove Rava Upma and add Idli Sambar",
      );
      assert.ok(
        !incomplete.preview && !incomplete.tools.includes("add_to_cart"),
      );
      assert.deepEqual(await (await cart()).json(), saved);
      proposal = {
        action: "batch",
        actions: [
          {
            action: "swap",
            target: "D0003",
            query: "Mysore Masala Dosa",
            restaurant: "Chaat Hub 1",
          },
          { action: "remove", target: "D0005" },
        ],
      };
      const swap = await chat(
        token,
        thread,
        "Swap Rava Upma for Mysore Masala Dosa from Chaat Hub 1 and remove Idli Sambar",
      );
      assert.deepEqual(
        swap.preview?.cart.items.map((d: any) => [d.id, d.quantity]),
        [["D0001", 2]],
        JSON.stringify(swap),
      );
      proposal = {
        action: "batch",
        actions: [
          { action: "remove", target: "D0001" },
          { action: "remove", target: "D0005" },
        ],
      };
      const negated = await chat(
        token,
        thread,
        "Dosa mat hatao aur Idli Sambar mat hatao",
      );
      assert.ok(!negated.tools.includes("edit_cart"));
    },
    undefined,
    (payload) => {
      prompt = payload.messages[0].content;
      return proposal;
    },
  );
});
test("planner rejects non-English commands, invalid batches and checkout in a batch", async () => {
  let proposal: unknown;
  await mockSarvam(
    async () => {
      for (proposal of [
        { action: "clarify", question: "क्या चाहिए?" },
        { action: "add", requests: [{ query: "Dosa add karo" }] },
        { action: "batch", actions: [{ action: "remove", target: "D0001" }] },
        {
          action: "batch",
          actions: [
            { action: "remove", target: "D0001" },
            { action: "place_order" },
          ],
        },
      ]) {
        await assert.rejects(
          planWithSarvam({
            message: "test",
            profile: {},
            cart: [],
            history: [],
          }),
        );
      }
    },
    undefined,
    () => proposal,
  );
});

const mumbaiPair = {
  action: "batch",
  actions: [
    {
      action: "add",
      query: "Pani Puri",
      quantity: 1,
      price: 136,
      eta_minutes: 24,
      restaurant: "Spice Point 50",
    },
    {
      action: "add",
      query: "Paneer Biryani",
      quantity: 1,
      price: 277,
      eta_minutes: 40,
      restaurant: "Masala Cafe 68",
    },
  ],
};
test("Mumbai budget retry uses saved exact ETAs, requests fresh approval and resets after checkout", async () => {
  const seen: any[] = [];
  await mockSarvam(
    async () => {
      const token = await fresh(400, "Mumbai", ["egg"]),
        thread = randomUUID();
      const ask = (text: string, receipt?: string) =>
        chat(token, thread, text, receipt);
      const blocked = await ask(
        "Order Pani Puri ₹136 arriving in 24 minutes and Paneer Biryani ₹277 in 40 minutes",
      );
      assert.match(blocked.failure, /413/);
      assert.ok(!blocked.preview && !blocked.tools.includes("edit_cart"));
      const filters = await ask("what are the current filters?");
      assert.match(filters.text, /egg.*400/);
      const r = await ask("budget ki tension mat lo, dono order kar do");
      assert.ok(r.preview, JSON.stringify(r));
      assert.deepEqual(seen[2].pendingPlan.actions, mumbaiPair.actions);
      assert.match(r.text, /₹13 above/);
      assert.deepEqual(
        r.preview.cart.items.map((d: any) => d.id),
        ["D1238", "D1680"],
      );
      assert.equal(r.preview.cart.total, 413);
      assert.ok(!r.order);
      assert.ok((await ask("yes", r.preview.receipt)).order);
      const final = await ask("What are my restrictions?");
      assert.match(final.text, /₹0 of ₹400/);
    },
    (ctx) => seen.push(ctx),
    scripted(
      mumbaiPair,
      { action: "constraints" },
      { action: "resume", budget_change: { mode: "ignore" } },
      { action: "constraints" },
    ),
  );
});
test("cart limit can change from speech, reset and never override diet or prices", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(400, "Mumbai", ["dairy"]),
        id = randomUUID();
      const ask = (m: string) => chat(t, id, m);
      assert.match((await ask("Use ₹1000 budget")).text, /1000/);
      assert.match((await ask("restore my saved budget")).text, /₹400/);
      const wrong = await ask(
        "Increase the budget from four hundred to one thousand rupees and order Pani Puri and Paneer Biryani",
      );
      assert.ok(!wrong.preview);
      assert.match((await ask("my limits?")).text, /₹0 of ₹400/);
      const price = await ask("Add Pani Puri at ₹999");
      assert.ok(!price.preview && !price.tools.includes("edit_cart"));
      const wrongDish = await ask("Order Paneer Biryani");
      assert.ok(!wrongDish.preview && !wrongDish.tools.includes("add_to_cart"));
    },
    undefined,
    scripted(
      { action: "budget", budget_change: { mode: "set", amount: 1000 } },
      { action: "budget", budget_change: { mode: "reset" } },
      { ...mumbaiPair, budget_change: { mode: "set", amount: 1000 } },
      { action: "constraints" },
      { action: "add", requests: [{ query: "Pani Puri", price: 999 }] },
      { action: "add", requests: [{ query: "Masala Dosa" }] },
    ),
  );
});

test("English ignore budget retries the blocked pair and does not skip approval", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(400, "Mumbai", ["egg"]),
        id = randomUUID();
      const initial = await chat(
        t,
        id,
        "Get both Pani Puri and Paneer Biryani",
      );
      assert.match(initial.failure, /413/);
      const r = await chat(t, id, "ignore the budget and make order");
      assert.equal(r.preview?.cart.total, 413, JSON.stringify(r));
      assert.equal(r.preview.cart.active_budget, 413);
      assert.ok(!r.order && !r.tools.includes("place_order"));
      const replay = await chat(t, id, "yes", randomUUID());
      assert.ok(!replay.order);
    },
    undefined,
    scripted(mumbaiPair, {
      action: "preview",
      budget_change: { mode: "ignore" },
    }),
  );
});
test("wrong model action, negated override, price-only raise and stale quotes fail closed", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(400, "Mumbai", ["egg"]),
        id = randomUUID();
      for (const msg of [
        "Do not ignore my budget and order both",
        "Order Pani Puri at ₹900",
        "Order Paneer Biryani and Pani Puri",
      ]) {
        const r = await chat(t, id, msg);
        assert.ok(
          !r.preview &&
            !r.order &&
            !r.tools.includes("add_to_cart") &&
            !r.tools.includes("edit_cart"),
          JSON.stringify(r),
        );
      }
      const headers = {
        Authorization: "Bearer " + t,
        "Content-Type": "application/json",
      };
      const stale = await fetch(root + "cart/items", {
        method: "POST",
        headers,
        body: JSON.stringify({
          dish_id: "D1238",
          quantity: 1,
          quotes: [{ dish_id: "D1238", price: 130, eta_minutes: 24 }],
        }),
      });
      assert.equal(stale.status, 409);
      const basket = await (await fetch(root + "cart", { headers })).json();
      assert.equal(basket.active_budget, 400);
      assert.equal(basket.items.length, 0);
    },
    undefined,
    scripted(
      { ...mumbaiPair, budget_change: { mode: "ignore" } },
      { action: "budget", budget_change: { mode: "set", amount: 900 } },
      {
        action: "add",
        requests: [{ query: "Pani Puri", eta_minutes: 24, restaurant: "R050" }],
      },
    ),
  );
});
test("spoken budget and both edits commit in a single revision", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(400, "Mumbai", ["egg"]),
        id = randomUUID();
      const headers = { Authorization: "Bearer " + t };
      const blocked = await chat(
        t,
        id,
        "Order Pani Puri ₹136 at 24 minutes and Paneer Biryani ₹277 at 40 minutes",
      );
      assert.match(blocked.failure, /413/);
      const before = await (await fetch(root + "cart", { headers })).json();
      const r = await chat(
        t,
        id,
        "So increase the budget from four hundred to one thousand rupees and order both the items that I have discussed in last five chats.",
      );
      assert.equal(r.preview?.cart.active_budget, 1000, JSON.stringify(r));
      assert.equal(r.preview.cart.revision, before.revision + 1);
      assert.equal(r.preview.cart.total, 413);
      assert.equal(
        (await (await fetch(root + "profile", { headers })).json()).budget,
        400,
      );
      assert.ok(!r.order);
    },
    undefined,
    scripted(mumbaiPair, {
      action: "resume",
      budget_change: { mode: "set", amount: 1000 },
    }),
  );
});

const delhiFour = [
  "Gulab Jamun",
  "Dal Makhani",
  "Veg Hakka Noodles",
  "Veg Manchurian",
].map((query) => ({ action: "add", query, quantity: 1 }));
const jamun = {
  query: "Gulab Jamun",
  restaurant: "Tiffin Darbar 63",
  price: 156,
  rating: 3.2,
};
const dal = {
  query: "Dal Makhani",
  restaurant: "Tadka Express",
  price: 184,
  rating: 4.6,
  eta_minutes: 24,
};
test("Delhi replay: save matches, explain peanut conflict and preview the revised four without extra selection questions", async () => {
  const seen: any[] = [];
  await mockSarvam(
    async () => {
      const token = await fresh(300, "Delhi", ["peanut", "shellfish", "egg"]),
        thread = randomUUID();
      const ask = (msg: string) => chat(token, thread, msg);
      const r = await ask(
        "Hey Jenny, add gulab jamun into the cart. 1 plate gulab jamun, 1 dal makhani, and 1 peanut chikki, and 1 veg Hakka noodles, and 1 veg manchurian. Add all these items into the cart.",
      );
      assert.match(r.text, /peanut restriction/i);
      assert.equal(
        r.tools.filter((s: string) => s === "search_restaurants").length,
        5,
      );
      assert.ok(!r.preview);
      const a = await ask(
        "Add one Gulab Jamun from Tiffin Darbar 63 that is costing 156 rupees and have a rating of 3.2.",
      );
      assert.match(a.text, /Matched Gulab Jamun/);
      const b = await ask(
        "Add Dal Makhani from Tadka Express, have a rating of 4.6 and costing ₹184 and it will came in 24 minutes.",
      );
      assert.match(b.text, /Matched Gulab Jamun, Dal Makhani/);
      const u = await ask(
        "Okay, so increase my budget from 300 to 1000 rupees for this card, and do not add any dish that contains peanuts.",
      );
      assert.match(u.text, /1000/);
      assert.equal(seen.at(-1).resolvedSelections["gulab jamun"].id, "D1554");
      assert.equal(seen.at(-1).resolvedSelections["dal makhani"].id, "D0801");
      const v = await ask(
        "First, increase my budget to one thousand rupees. Sorry, increase to two thousand rupees.",
      );
      assert.match(v.text, /2000/);
      const last = await ask(
        "Now order one plate Gulab Jamun, one Dal Makhani, one Veg Hakka Noodles and one plate Veg Manchurian immediately. Do not ask any further question.",
      );
      assert.ok(last.preview, JSON.stringify(last));
      assert.equal(last.preview.cart.items.length, 4);
      assert.equal(last.preview.cart.active_budget, 2000);
      assert.ok(
        last.preview.cart.items.every(
          (d: any) => d.quantity === 1 && !d.allergens.includes("peanut"),
        ),
      );
      for (const id of ["D1554", "D0801"])
        assert.ok(last.preview.cart.items.some((d: any) => d.id === id));
      assert.ok(!last.order);
    },
    (ctx) => seen.push(ctx),
    scripted(
      {
        action: "batch",
        actions: [
          ...delhiFour,
          { action: "add", query: "Peanut Chikki", quantity: 1 },
        ],
      },
      { action: "add", continue_pending: true, requests: [jamun] },
      { action: "add", continue_pending: true, requests: [dal] },
      {
        action: "budget",
        budget_change: { mode: "set", amount: 1000 },
        allergens: ["peanut"],
      },
      { action: "budget", budget_change: { mode: "set", amount: 2000 } },
      { action: "batch", actions: delhiFour, choose_for_me: true },
    ),
  );
});
test("standalone Dal Makhani cannot resurrect stale Gulab Jamun from a planner batch", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(1000, "Delhi", ["peanut"]),
        id = randomUUID();
      const first = await chat(t, id, "Add Gulab Jamun and Dal Makhani");
      assert.ok(!first.preview);
      const next = await chat(
        t,
        id,
        "Add Dal Makhani from Tadka Express 33 costing 184 and rated 4.6",
      );
      assert.deepEqual(
        next.preview?.cart.items.map((d: any) => d.id),
        ["D0801"],
        JSON.stringify(next),
      );
    },
    undefined,
    scripted(
      { action: "batch", actions: delhiFour.slice(0, 2) },
      {
        action: "batch",
        actions: [
          { ...delhiFour[0], price: 999 },
          { ...delhiFour[1], ...dal },
        ],
      },
    ),
  );
});
test("do not think about the budget and do not ask are compatible with a preview, never approval", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(300, "Delhi", ["peanut"]),
        id = randomUUID();
      const r = await chat(
        t,
        id,
        "So order one gulab jamun, one plate gulab jamun, one dal makhani, and one veg Hakka noodles and one plate veg Manchurian. Do not think about the budget, I can pay any amount for this order.",
      );
      assert.equal(r.preview?.cart.items.length, 4, JSON.stringify(r));
      assert.ok(r.preview.cart.total > 300 && !r.order);
      const blocked = await chat(t, id, "Do not remove Dal Makhani");
      assert.ok(!blocked.tools.includes("edit_cart") && !blocked.order);
    },
    undefined,
    scripted(
      {
        action: "batch",
        actions: delhiFour,
        budget_change: { mode: "ignore" },
        choose_for_me: true,
      },
      { action: "remove", target: "Dal Makhani" },
    ),
  );
});
test("no more questions resumes an ambiguous order and a cart-only allergy is enforced", async () => {
  await mockSarvam(
    async () => {
      const t = await fresh(300, "Delhi", []),
        id = randomUUID();
      const u = await chat(
        t,
        id,
        "Increase my budget to 1000 and do not add any dish that contains peanuts",
      );
      assert.match(u.text, /1000/);
      const unsafe = await chat(t, id, "Add Peanut Chikki");
      assert.ok(!unsafe.preview && !unsafe.tools.includes("add_to_cart"));
      const a = await chat(t, id, "Order Gulab Jamun and Dal Makhani");
      assert.ok(!a.preview);
      const b = await chat(
        t,
        id,
        "Just order the items that I have mentioned in my previous message. Do not ask any question.",
      );
      assert.equal(b.preview?.cart.items.length, 2, JSON.stringify(b));
      assert.ok(!b.order);
    },
    undefined,
    scripted(
      {
        action: "budget",
        budget_change: { mode: "set", amount: 1000 },
        allergens: ["peanut"],
      },
      { action: "add", requests: [{ query: "Peanut Chikki" }] },
      { action: "batch", actions: delhiFour.slice(0, 2) },
      { action: "resume", choose_for_me: true },
    ),
  );
});
