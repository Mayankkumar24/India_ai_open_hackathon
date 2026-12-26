import type { Profile } from "../catalog.js";
import type { Phase } from "./router.js";
import type { Plan } from "./planner.js";
import type { Tool } from "../commerce.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { tx } from "../db.js";
import { basket } from "../deliveries.js";
export type Cart = z.infer<typeof basket>;
export type History = { message: string; answer: string; choices?: string[] }[];
export type State = {
  focus?: Choice;
  desserts?: { max_eta?: number; seen: string[] };
  phase?: Phase;
  awaitingOrderDetails?: boolean;
  lastRevision?: number;
  draft?: { revision: number; plan: Plan; resolved?: Record<string, Choice> };
  followup?: Partial<Plan>;
  history: History;
  pending?: { id: string; receipt: string };
  question?: string;
  retry?: {
    query: string;
    price?: number;
    restaurant?: string;
    revision: number;
  };
  swapTarget?: string;
  correction?: { target: string; names: string[] };
  options?: Choice[];
  suggestions?: { ids: string[]; rules: Record<string, unknown> };
};
export type Send = (event: string, value: unknown) => void;
export type Input = {
  owner: string;
  thread: string;
  message: string;
  receipt?: string;
  auth: string;
  port: number;
  send: Send;
};
export type Choice = {
  id: string;
  name: string;
  price: number;
  eta_minutes: number;
  rating: number;
  spice_level: number;
  restaurant_id: string;
};
export class SafeError extends Error {}
export async function save(owner: string, thread: string, state: State) {
  await tx((q) =>
    q(
      `INSERT INTO genie_threads(owner,thread,state) VALUES($1,$2,$3)
 ON CONFLICT(owner,thread) DO UPDATE SET state=excluded.state,updated_at=now()`,
      [owner, thread, JSON.stringify(state)],
    ),
  );
}

export async function load(owner: string, thread: string): Promise<State> {
  const [row] = await tx((q) =>
    q("SELECT state FROM genie_threads WHERE owner=$1 AND thread=$2", [
      owner,
      thread,
    ]),
  );

  return row?.state ?? { history: [], phase: "idle" };
}
// A receipt is only meaningful on the turn immediately after a preview.
export function takeApproval(state: State) {
  const pending = state.pending;
  delete state.pending;
  if (state.phase !== "review" && state.phase !== "second_approval") return;
  state.phase = "idle";
  return pending;
}
export function resetTask(state: State) {
  const { history, lastRevision } = state;
  for (const k of Object.keys(state) as (keyof State)[]) delete state[k];
  Object.assign(state, { history, lastRevision, phase: "idle" });
}
export function beginReview(
  state: State,
  revision: number,
  id: string,
  again: boolean,
) {
  const options = state.options;
  resetTask(state);
  state.options = options;
  state.phase = again ? "second_approval" : "review";
  state.lastRevision = revision;
  state.pending = { id, receipt: randomUUID() };
  return state.pending.receipt;
}
export type Turn = {
  state: State;
  cart: Cart;
  active: number;
  city: Profile["city"];
  restaurant?: string;
  message: string;
  originalMessage: string;
  named: string[];
  send: Send;
  call: (
    name: Tool,
    args?: Record<string, unknown>,
  ) => Promise<Record<string, any>>;
  reply: (text: string, streamed?: boolean) => Promise<void>;
  show: (
    r: Record<string, any>,
    again?: boolean,
    hinglish?: boolean,
    extra?: string,
  ) => Promise<void>;
  clarify: (question: string) => Promise<void>;
  present: (cards: Choice[], rules: Record<string, unknown>) => void;
};
