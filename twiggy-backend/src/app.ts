import { groupRoutes } from "./groups.js";
import { voice, configured } from "./voice.js";
import { context, score } from "./context.js";
import { chat } from "./genie/http.js";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { account, authenticate } from "./auth.js";
import { tools, execute, type Tool } from "./commerce.js";
import { tx } from "./db.js";
import { Problem, profileSchema, normalize, requireThat } from "./catalog.js";
export const app = express();
const origin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
app.use(helmet(), cors({ origin }), express.json({ limit: "32kb" }));
app.get("/health", (_req, res) => {
  res.json({ ok: true });
});
const authLimiter = rateLimit({ windowMs: 60000, limit: 15 });
for (const mode of ["signup", "login"] as const) {
  app.post("/api/auth/" + mode, authLimiter, async (req, res) => {
    res.json(await account(mode, req.body));
  });
}
if (process.env.EVAL_ENABLED !== "false")
  app.post(
    "/api/eval/token",
    rateLimit({ windowMs: 60000, limit: 120 }),
    async (req, res) => {
      res.json(await account("eval", req.body));
    },
  );
app.use(async (req, res, next) => {
  res.locals.session = await authenticate(req.get("authorization"));
  next();
});
app.use("/api/groups", groupRoutes);
app.use("/api/voice", rateLimit({ windowMs: 60000, limit: 24 }), voice);
app.get("/api/features", (_req, res) => {
  res.json({ sarvam: configured() });
});
app.get("/api/recommendations", async (_req, res) => {
  const owner = res.locals.session.owner;
  const { city } = await execute(owner, "get_profile", {});
  const ctx = await context(city);
  const { restaurants, ranking } = await execute(owner, "search_restaurants", {
    search_mode: "lexical",
  });
  const ranks = new Map<string, number>(
    ranking.ranked_ids.map((id: string, i: number) => [id, i]),
  );
  const seen = new Set<string>();
  const ids = restaurants
    .flatMap((r: any) => r.dishes)
    .sort(
      (a: any, b: any) =>
        score(b, ctx) -
          score(a, ctx) +
          ((ranks.get(a.id) ?? 0) - (ranks.get(b.id) ?? 0)) /
            Math.max(1, ranks.size) || a.eta_minutes - b.eta_minutes,
    )
    .filter((d: any) => {
      const k = d.name.split(" (")[0];
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 15)
    .map((d: any) => d.id);
  res.json({ ...ctx, ids });
});
app.post(
  "/api/chat",
  rateLimit({
    windowMs: 60000,
    limit: 40,
    keyGenerator: (_req, res) => res.locals.session.owner,
  }),
  chat,
);
app.post("/api/auth/logout", async (req, res) => {
  await tx((q) =>
    q("DELETE FROM sessions WHERE digest=$1", [res.locals.session.digest]),
  );
  res.sendStatus(204);
});
app.put("/api/profile", async (req, res) => {
  const profile = normalize(profileSchema.parse(req.body));
  const id = res.locals.session.owner;
  await tx(async (q) => {
    await q(
      "UPDATE users SET profile=$1,cart='{}',revision=revision+1 WHERE id=$2",
      [JSON.stringify(profile), id],
    );
    await q("DELETE FROM previews WHERE owner=$1", [id]);
  });
  res.json(profile);
});
const routes: Record<Tool, string> = {
  get_profile: "GET /profile",
  search_restaurants: "GET /restaurants",
  get_menu: "GET /restaurants/:restaurant_id/menu",
  view_cart: "GET /cart",
  add_to_cart: "POST /cart/items",
  update_cart_item: "PATCH /cart/items/:dish_id",
  remove_from_cart: "DELETE /cart/items/:dish_id",
  replace_cart_item: "POST /cart/items/:dish_id/replace",
  edit_cart: "POST /cart/edits",
  clear_cart: "DELETE /cart",
  preview_order: "POST /orders/preview",
  place_order: "POST /orders",
  get_order_history: "GET /orders",
  track_order: "GET /orders/:order_id",
  cancel_order: "POST /orders/:order_id/cancel",
};
function parseQuery(params: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(params).map(([k, v]) => {
      if (typeof v !== "string") return [k, v];
      if (k === "allergens") return [k, v.split(",")];
      if (k === "veg")
        return [k, v === "true" ? true : v === "false" ? false : v];
      if (
        [
          "max_total",
          "max_eta",
          "min_spice",
          "max_spice",
          "min_rating",
          "quantity",
          "max_price",
        ].includes(k)
      )
        return [k, Number(v)];
      return [k, v];
    }),
  );
}
const searchLimiter = rateLimit({
  windowMs: 60000,
  limit: 90,
  keyGenerator: (_req, res) => res.locals.session.owner,
});
app.get("/api/restaurants", (req, res, next) =>
  req.query.discovery || req.query.search_mode
    ? searchLimiter(req, res, next)
    : next(),
);
for (const name of Object.keys(routes) as Tool[]) {
  const [method, path] = routes[name].split(" ");
  app
    .route("/api" + path)
    [method.toLowerCase() as "get" | "post" | "delete" | "patch"](
      async (req, res) => {
        const data = method === "GET" ? parseQuery(req.query) : req.body;
        res.json(
          await execute(res.locals.session.owner, name, {
            ...data,
            ...req.params,
          }),
        );
      },
    );
}
app.get("/api/orders/:id/events", async (req, res) => {
  const read = () =>
    execute(res.locals.session.owner, "track_order", {
      order_id: req.params.id,
    });
  let order = await read();
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let previous = "";
  while (!res.destroyed) {
    const current = JSON.stringify(order.suborders);
    if (previous !== current) {
      res.write("event: order\ndata: " + JSON.stringify(order) + "\n\n");
      previous = current;
    } else res.write(": ping\n\n");
    if (["CANCELLED", "DELIVERED"].includes(order.status)) break;
    await new Promise((r) => setTimeout(r, 2000));
    if (!res.destroyed) order = await read();
  }
  res.end();
});
function failure(error: unknown) {
  if (error instanceof Problem)
    return { status: error.status, error: error.message };
  if (error instanceof z.ZodError)
    return { status: 400, error: "INVALID_INPUT", details: error.issues };
  if (
    error instanceof Error &&
    "status" in error &&
    [400, 413].includes(Number(error.status))
  )
    return { status: Number(error.status), error: "INVALID_BODY" };
  console.error(error instanceof Error ? error.name : "Internal error");
  return { status: 500, error: "INTERNAL_ERROR" };
}
app.post("/mcp", async (req, res) => {
  requireThat(
    !req.headers.origin || req.headers.origin === origin,
    "ORIGIN_DENIED",
    403,
  );
  const owner = res.locals.session.owner;
  const mcp = new McpServer({ name: "twiggy", version: "1.0.0" });
  for (const name of Object.keys(tools) as Tool[]) {
    const t = tools[name];
    mcp.registerTool(
      name,
      {
        description: t.description,
        inputSchema: t.input,
        outputSchema: t.output,
      },
      async (args: unknown) => {
        try {
          const result = await execute(owner, name, args);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (e) {
          return {
            isError: true,
            content: [
              { type: "text" as const, text: JSON.stringify(failure(e)) },
            ],
          };
        }
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void mcp.close();
  });
  await mcp.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.all("/mcp", (_req, res) => {
  res.set("Allow", "POST").sendStatus(405);
});
const handler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const { status, ...body } = failure(err);
  if (status === 401) res.set("WWW-Authenticate", "Bearer");
  res.status(status).json(body);
};
app.use(handler);
