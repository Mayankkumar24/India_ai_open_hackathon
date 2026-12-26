import { telemetry } from "../provider.js";
import type { RequestHandler } from "express";
import { z } from "zod";
import { converse, SafeError } from "./agent.js";
import { requireThat } from "../catalog.js";
const inProgress = new Set<string>();
const body = z
  .object({
    thread: z.string().uuid(),
    message: z.string().trim().min(1).max(500),
    receipt: z.string().uuid().optional(),
  })
  .strict();
export const chat: RequestHandler = async (req, res) => {
  const input = body.parse(req.body);
  const owner = res.locals.session.owner;
  requireThat(!inProgress.has(owner), "CHAT_BUSY", 409);
  inProgress.add(owner);
  const send = (event: string, value: unknown) => {
    if (!res.destroyed)
      res.write(
        "event: " + event + "\ndata: " + JSON.stringify(value) + "\n\n",
      );
  };
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  const timer = setInterval(() => send("ping", true), 8000);
  try {
    await telemetry.run(
      (m) => send("provider", m),
      () =>
        converse({
          ...input,
          owner,
          port: req.socket.localPort!,
          auth: req.get("authorization")!,
          send,
        }),
    );
  } catch (error) {
    send(
      "failure",
      error instanceof SafeError
        ? error.message
        : "Genie could not finish. Check your cart and orders before retrying.",
    );
  } finally {
    clearInterval(timer);
    inProgress.delete(owner);
    send("done", true);
    res.end();
  }
};
