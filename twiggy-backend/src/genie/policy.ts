import { z } from "zod";
import { limits } from "../catalog.js";
import type { Turn, State } from "./session.js";
import { route } from "./router.js";
import { fulfill } from "./fulfillment.js";
import { mentions, normal, quotedPrice } from "./dialogue.js";
import { constraints, type Plan } from "./planner.js";

// A model proposal cannot choose the confirmation path. Reconcile it with
// explicit selections and request limits before executing any commerce tool.
export async function applyPlan(
  turn: Turn,
  plan: Plan,
  {
    budget,
    issued,
    sweets,
    resolving,
    corrected,
  }: {
    budget: number;
    issued: boolean;
    sweets: boolean;
    resolving: boolean;
    corrected: State["correction"];
  },
) {
  const { message, cart, state, restaurant, named, send, clarify } = turn;

  // Never silently execute half of a clear remove-and-add instruction.
  if (
    /\b(?:remove|delete|hata|hatao|nikalo)\b|हटा/i.test(message) &&
    /\b(?:add|jodo|daal|dalo)\b|जोड़|डाल/i.test(message)
  )
    return clarify(
      "Please repeat the separate cart changes with exact dish names and quantities.",
    );
  const suggested = plan.action;
  plan = route(message, plan);
  const hard = constraints(message);
  if (
    state.phase === "clarifying" &&
    state.awaitingOrderDetails &&
    /^(?:something |anything )?(?:spicy|mild|teekha|veg(?:etarian)?|jain|under |within |below )/i.test(
      message,
    ) &&
    !/\b(?:or|show|suggest|options|instead|cancel|forget|not|don't|remove|replace)\b|\?/i.test(
      message,
    )
  ) {
    plan.action = "add";
    if (!named.length && !sweets)
      plan.requests = [{ query: "", cuisine: plan.requests?.[0]?.cuisine }];
  }
  delete state.awaitingOrderDetails;
  if (
    plan.action === "search" &&
    !named.length &&
    !sweets &&
    !restaurant &&
    /\b(?:chatpata|halka|light|comfort|refreshing|craving|healthy)\b|[\u0900-\u097f]/i.test(
      message,
    )
  )
    plan.requests = [{ query: "", cuisine: plan.requests?.[0]?.cuisine }];
  const itemCap =
    sweets &&
    !named.length &&
    cart.items.length > 0 &&
    /\b(?:also|another|add)\b/i.test(message) &&
    !/\b(?:order total|cart|total|budget)\b/i.test(message)
      ? hard.max_total
      : undefined;
  if (itemCap !== undefined) {
    delete hard.max_total;
    delete plan.max_total;
  }
  if (
    issued &&
    (named.length || sweets) &&
    !/^\s*(?:show|suggest|recommend|find)\b/i.test(message)
  )
    plan.action = "add";
  if (
    issued &&
    named.length &&
    !hard.max_total &&
    /don['’]t look at the budget/i.test(message)
  )
    delete plan.max_total;
  if (issued && sweets && !named.length && !("min_spice" in hard))
    plan.requests = [{ query: "dessert", quantity: 1 }];
  if (
    issued &&
    named.length === 1 &&
    restaurant &&
    !/\b(?:cuisine|chinese|indian)\b/i.test(message)
  ) {
    const original = plan.requests?.find((r) =>
      normal(r.query).includes(named[0].split(" ")[0]),
    );
    plan.requests = [
      { query: named[0], restaurant, quantity: original?.quantity },
    ];
  }
  const price =
    hard.max_total === undefined && itemCap === undefined
      ? quotedPrice(message)
      : undefined;
  if (price !== undefined) delete plan.max_total;
  const adding = /^(?:please )?(?:add|order|get me)\b/i.test(message);
  const replacing = /^(?:please )?(?:replace|swap)\b/i.test(message);
  const explicit =
    adding &&
    !/\b(like|or|instead|except|without|don.t|not|but)\b/i.test(message);
  if (explicit && named.length) plan.action = "add";
  if (
    named.length &&
    /\b(?:show|suggest|options|recommend)\b/i.test(message) &&
    !adding &&
    !replacing
  )
    plan.action = "search";
  if (named.length && /\blike\b/i.test(message) && "min_spice" in hard)
    plan.action = "search";
  if (
    /^(?:is|are) there\b/i.test(message) &&
    !/\b(?:add|order|remove|replace)\b/i.test(message)
  )
    plan.action = "search";
  if (replacing) plan.action = "swap";
  if (resolving) {
    plan.action = "swap";
    plan.target = corrected!.target;
    plan.requests = named.map((n) => ({
      query: corrected!.names.find((o) => o.startsWith(n)) ?? n,
    }));
  }
  if (
    !resolving &&
    plan.action === "swap" &&
    /^replace (?:it )?with /i.test(message)
  )
    delete plan.target;
  if (
    !resolving &&
    plan.action === "swap" &&
    /\b(?:with|for)\b/i.test(message) &&
    named.length > 1 &&
    /\b(both|and)\b/i.test(message)
  )
    return await clarify(
      "Which single replacement should I use, or should I add both separately?",
    );
  if (plan.action === "add" && /\bor\b/i.test(message) && named.length > 1)
    return await clarify("Which one should I add, " + named.join(" or ") + "?");
  if (
    (plan.action === "add" ||
      plan.action === "swap" ||
      plan.action === "search") &&
    named.length
  ) {
    const wanted = resolving
      ? plan.requests!.map((r) => r.query)
      : plan.action === "swap"
        ? mentions(message.split(/\b(?:with|for)\b/i).at(-1)!)
        : named;
    const old = plan.requests ?? [];
    if (wanted.length) {
      if (price !== undefined && wanted.length > 1)
        return await clarify(
          "Please give me one dish and price at a time so I can match each option.",
        );
      if (wanted.length > 4)
        return await clarify("Which four items should I start with?");
      plan.requests = wanted.map((query, i) => {
        const match = old.find((r) => normal(r.query) === query) ?? old[i];
        const result = { ...match, query };
        if (restaurant && wanted.length === 1) result.restaurant = restaurant;
        if (
          price !== undefined &&
          wanted.length === 1 &&
          !/\b(?:two|three|four|[2-9])\s+(?:portions?|plates?|rasmalai|kadai|chilli)\b/i.test(
            message,
          )
        )
          result.quantity = 1;
        return result;
      });
      for (const other of old) {
        const q = normal(other.query);
        if (
          plan.action !== "swap" &&
          q &&
          normal(message).includes(q) &&
          !wanted.some((n) => n.includes(q) || q.includes(n)) &&
          /^(sweet|desserts?|chicken biryani|dosa|idli|noodles|biryani)$/.test(
            q,
          )
        )
          plan.requests.push(other);
      }
      if (plan.requests.length > 4)
        return await clarify("Which four items should I start with?");
    }
  }
  if (
    plan.action === "search" &&
    sweets &&
    /\bor (?:any|anything|other)\b/i.test(message) &&
    plan.requests?.length &&
    !plan.requests.some((r) => /^(?:sweets?|desserts?)$/i.test(r.query))
  ) {
    plan.requests.push({ query: "dessert" });
  }
  if (plan.action === "search") {
    delete state.retry;
    delete state.correction;
    delete state.suggestions;
    delete state.options;
    delete state.swapTarget;
    delete state.focus;
    delete state.desserts;
  }
  if (
    /\b(?:sweet|dessert)\b/i.test(message) &&
    "min_spice" in hard &&
    hard.min_spice &&
    !named.length &&
    ["add", "search"].includes(plan.action)
  ) {
    plan.requests = [
      plan.requests?.find((r) => !/(sweet|dessert)/i.test(r.query)) ?? {
        query: "",
      },
      { query: "dessert" },
    ];
  }
  if (
    sweets &&
    issued &&
    named.length &&
    !named.some((n) => /rasmalai|custard|jamun|chikki|brownie/.test(n))
  ) {
    plan.requests = (plan.requests ?? []).filter(
      (r) => !/^sweets?$|^desserts?$/i.test(r.query),
    );
    plan.requests.push({ query: "dessert", quantity: 1 });
  }
  if (
    !hard.max_total &&
    cart.active_budget !== budget &&
    !/budget|under|within|limit|below|at most/i.test(message)
  )
    delete plan.max_total;
  const inherited =
    state.phase === "clarifying" &&
    state.followup &&
    !/\b(?:start over|forget|instead|new order)\b/i.test(message)
      ? state.followup
      : {};
  const rules = {
    ...z.object(limits).parse(inherited),
    ...z.object(limits).parse(plan),
    ...hard,
    allergens: [
      ...new Set([
        ...(inherited.allergens ?? []),
        ...(plan.allergens ?? []),
        ...hard.allergens,
      ]),
    ],
  };
  send("route", {
    proposed: suggested,
    action: plan.action,
    phase: state.phase ?? "idle",
  });
  if (plan.action === "clarify") {
    state.followup = rules;
    state.awaitingOrderDetails =
      /^(?:please )?(order|get me|add|bring me)\b/i.test(message);
  } else delete state.followup;

  return await fulfill(turn, plan, rules, price, itemCap, resolving);
}
