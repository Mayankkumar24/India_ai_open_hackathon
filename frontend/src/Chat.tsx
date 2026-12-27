import type { Cart, Order } from "./api";
import { Check, LoaderCircle, Sparkles, X } from "lucide-react";

type Trace = { name: string; phase: string; ms?: number };
export type Turn = {
  thread: string;
  text: string;
  ids: string[];
  answer: string;
  mode?: string;
  diagnostics?: string[];
  context?: { meal: string; temperature: number | null; condition: string };
  tools: Trace[];
  working?: boolean;
  failed?: boolean;
  preview?: { cart: Cart; receipt: string; again: boolean; expires_at: string };
  order?: Order;
  rules?: Record<string, unknown>;
};
export async function events(
  path: string,
  signal: AbortSignal,
  onEvent: (event: string, value: any) => void,
  body?: unknown,
) {
  const response = await fetch("/api/" + path, {
    signal,
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + sessionStorage.token,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok || !response.body)
    throw Error(
      response.status === 429
        ? "Please wait a minute before sending another message."
        : "Chat connection failed. Check the backend and reload.",
    );
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += value;
    const blocks = pending.split("\n\n");
    pending = blocks.pop()!;
    for (const block of blocks) {
      const [event, data] = block.split("\n");
      if (event.startsWith("event: ") && data?.startsWith("data: "))
        onEvent(event.slice(7), JSON.parse(data.slice(6)));
    }
  }
}
export async function talk(
  start: Turn,
  receipt: string | undefined,
  update: (turn: Turn) => void,
) {
  let turn = { ...start };
  try {
    let completed = false;
    await events(
      "chat",
      AbortSignal.timeout(120000),
      (event, value) => {
        if (
          event === "route" ||
          event === "provider" ||
          event === "retrieval"
        ) {
          const info =
            event === "route"
              ? "Intent · " + value.action
              : event === "provider"
                ? value.operation +
                  " · attempt " +
                  value.attempt +
                  " · " +
                  value.status +
                  " · " +
                  value.ms +
                  " ms"
                : "Search · " +
                  value.used +
                  (value.reason ? " (" + value.reason + ")" : "");
          turn.diagnostics = [...(turn.diagnostics ?? []), info];
        }
        if (event === "context") turn.context = value;
        if (event === "mode") turn.mode = value;
        if (event === "tool")
          turn.tools = [
            ...turn.tools.slice(0, value.phase === "start" ? undefined : -1),
            value,
          ];
        if (event === "choices") {
          turn.ids = value.ids;
          turn.rules = value.rules;
        }
        if (event === "text") turn.answer += value;
        if (event === "preview") turn.preview = value;
        if (event === "order") turn.order = value;
        if (event === "failure") {
          turn.failed = true;
          turn.answer = value;
        }
        if (event === "done") completed = true;
        update({ ...turn });
      },
      { message: start.text, thread: start.thread, receipt },
    );
    if (!completed)
      throw Error(
        "Connection interrupted. Check your cart and orders before retrying.",
      );
  } catch (e) {
    turn.failed = true;
    turn.answer = e instanceof Error ? e.message : "Chat failed.";
  }
  update({ ...turn, working: false });
}
export function Reply({
  turn,
  current,
  send,
  orders,
  busy,
}: {
  turn: Turn;
  current: boolean;
  send: (text: string) => void;
  orders: Order[];
  busy: boolean;
}) {
  const p = turn.preview;
  const o =
    orders.find((x) => x.order_id === turn.order?.order_id) ?? turn.order;
  return (
    <div className="reply">
      <div className="engine">
        <Sparkles size={16} />
        Genie <small>{turn.mode}</small>
        {turn.working && <LoaderCircle className="spin" size={16} />}
      </div>
      {!!turn.tools?.length && (
        <details className="trace">
          <summary>
            {turn.tools.length} MCP calls ·{" "}
            {turn.tools.at(-1)?.name.replaceAll("_", " ")}
          </summary>
          {turn.diagnostics?.map((line, i) => (
            <div key={"log" + i}>{line}</div>
          ))}
          {turn.tools.map((t, i) => (
            <div key={i}>
              {t.phase === "done" ? (
                <Check size={14} />
              ) : t.phase === "error" ? (
                <X size={14} />
              ) : (
                <LoaderCircle size={14} />
              )}{" "}
              {t.name}
              <span>{t.ms !== undefined ? t.ms + " ms" : "Running"}</span>
            </div>
          ))}
        </details>
      )}
      {turn.context && (
        <small className="forecast">
          {turn.context.meal} ·{" "}
          {turn.context.temperature === null ? (
            "Based on local time"
          ) : (
            <>
              {turn.context.temperature}°C · {turn.context.condition} ·{" "}
              <a
                href="https://open-meteo.com/"
                target="_blank"
                rel="noreferrer"
              >
                Open-Meteo
              </a>
            </>
          )}
        </small>
      )}
      {p && (
        <div className="quote">
          <div className="row">
            <b>{p.again ? "Second approval" : "Order preview"}</b>
            <b>₹{p.cart.total}</b>
          </div>
          {p.cart.groups.map((g) => (
            <div key={g.restaurant_id} className="quoteGroup">
              <div className="row">
                <strong>{g.restaurant_name}</strong>
                <small>{g.eta_minutes} min</small>
              </div>
              {p.cart.items
                .filter((d) => d.restaurant_id === g.restaurant_id)
                .map((d) => (
                  <div key={d.id} className="row">
                    <span>
                      {d.quantity} × {d.name}
                    </span>
                    <span>₹{d.price * d.quantity}</span>
                  </div>
                ))}
            </div>
          ))}
          <small>
            {p.cart.address} · Valid until{" "}
            {new Date(p.expires_at).toLocaleTimeString()}
          </small>
        </div>
      )}
      <p aria-live="polite" className={turn.failed ? "warn" : ""}>
        {turn.answer || (turn.working ? "Checking your request…" : "")}
      </p>
      {current && p && !turn.failed && (
        <div className="actions">
          <button
            disabled={busy}
            className="primary"
            onClick={() => send("yes")}
          >
            {p.again
              ? "Confirm again"
              : p.cart.total > 2000
                ? "Yes, continue"
                : "Yes, place order"}
          </button>
          <button
            disabled={busy}
            className="outline"
            onClick={() => send("no")}
          >
            No thanks
          </button>
        </div>
      )}
      {o && (
        <div className="quote">
          {o.suborders.map((g) => (
            <div className="row" key={g.restaurant_id}>
              <b>{g.restaurant_name}</b>
              <small>{g.status.replaceAll("_", " ")}</small>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
