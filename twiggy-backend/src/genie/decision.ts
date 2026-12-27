import { desserts } from "./discovery.js";
import { z } from "zod";
import { limits, Problem } from "../catalog.js";
import { execute, setCartBudget } from "../commerce.js";
import { editedLines, type Edits } from "../cart-edits.js";
import { isSweet, translateNames } from "./items.js";
import { mentions, normal } from "./dialogue.js";
import { fulfill } from "./fulfillment.js";
import { operations, options } from "./batch.js";

import { type Plan } from "./planner.js";
import { resetTask, SafeError, type Turn, type Choice } from "./session.js";

type Profile = {
  owner: string;
  budget: number;
  diet: string;
  allergens: string[];
};
const filters = z.object(limits);
// The planner supplies intent. Only catalogue rows determine prices, IDs and ETAs.
export async function runDecision(t: Turn, proposal: Plan, profile: Profile) {
  const { state, cart, active, send, reply, clarify, call, show, message } = t;
  // Defend against a spoken restaurant threshold being parsed as an exact dish score.
  const threshold =
    /\brestaurants?\b[^.!?]{0,48}\brating\s+(?:of\s+)?(one|two|three|four|five|[0-5](?:\.\d+)?)\s+(?:or|and)\s+(?:greater|higher|above|more)\b/i.exec(
      message,
    );
  if (threshold) {
    const raw = threshold[1].toLowerCase();
    const min = ["zero", "one", "two", "three", "four", "five"].indexOf(raw);
    const score = min < 0 ? Number(raw) : min;
    if (score > 5)
      return clarify(
        "Restaurant ratings go up to 5. What minimum should I use?",
      );
    proposal = { ...proposal, min_rating: score };
    for (const e of [...(proposal.requests ?? []), ...(proposal.actions ?? [])])
      if ("rating" in e && e.rating === score) delete e.rating;
  }
  const change = proposal.budget_change;
  const pending =
    state.draft?.revision === cart.revision ? state.draft.plan : undefined;
  // A pair from discovery is a selection, not a partially completed cart edit.
  if (
    !pending &&
    state.suggestions &&
    state.options?.length &&
    !proposal.browse &&
    ["add", "batch", "resume"].includes(proposal.action) &&
    /\b(?:both|dono|donon)\b|दोनों/i.test(message) &&
    /\b(?:add|order|buy|jodo|daalo|mangao)\b|जोड़|मंगा|ऑर्डर/i.test(message) &&
    !/\b(?:except|instead|only one|not both|skip|without one|remove|replace|swap)\b/i.test(
      message,
    ) &&
    operations(proposal).every((e) => e.action === "add")
  ) {
    const options = state.options;
    const last = state.history.findLast((h) => h.choices?.length);
    const spoken = options.filter((d) =>
      normal(last?.answer ?? "").includes(normal(d.name)),
    );
    const pair = options.length === 2 ? options : spoken;
    if (
      pair.length !== 2 ||
      new Set(pair.map((d) => d.id)).size !== 2 ||
      !pair.every(
        (d) =>
          state.suggestions!.ids.includes(d.id) &&
          last?.choices?.some((c) => c.startsWith(d.id + " ")),
      )
    )
      return clarify(
        "Which two should I add from " +
          options
            .slice(0, 6)
            .map((d) => d.name)
            .join(", ") +
          "?",
      );
    const prior = filters.parse(state.suggestions.rules);
    const edits = operations(proposal);
    if (
      edits.length > 2 ||
      edits.some(
        (e) =>
          e.action === "add" &&
          e.option_id &&
          !pair.some((d) => d.id === e.option_id),
      )
    )
      return clarify(
        "I suggested " +
          pair.map((d) => d.name).join(" and ") +
          ". Which dishes should I include?",
      );
    const actions = pair.map((d) => {
      const existing = edits.find(
        (e) =>
          e.action === "add" &&
          (e.option_id === d.id || normal(e.query) === normal(d.name)),
      );
      return {
        ...existing,
        action: "add" as const,
        query: d.name,
        option_id: d.id,
        quantity:
          existing?.action === "add"
            ? existing.quantity
            : (proposal.quantity ?? 1),
      };
    });
    const { requests, quantity, continue_pending, ...rest } = proposal;
    proposal = {
      ...prior,
      ...rest,
      action: "batch",
      actions,
      allergens: [
        ...new Set([...(prior.allergens ?? []), ...(proposal.allergens ?? [])]),
      ],
    };
    if (change) delete proposal.max_total;
  }
  const resume =
    proposal.action === "resume" ||
    (!!pending && change?.mode === "ignore" && proposal.action === "preview");
  if (resume && !pending)
    return clarify(
      "I have no pending edits for this cart. Which dishes should I use?",
    );
  const plan: Plan = resume
    ? {
        ...(pending ?? { action: "preview" as const }),
        budget_change: change,
        choose_for_me: proposal.choose_for_me ?? pending?.choose_for_me,
      }
    : proposal;
  if (resume && change) delete plan.max_total;
  send("route", {
    proposed: proposal.action,
    action: plan.action,
    phase: state.phase,
  });
  if (plan.action === "constraints") {
    const eta =
      state.draft?.plan.max_eta ??
      state.suggestions?.rules.max_eta ??
      state.desserts?.max_eta;
    return reply(
      "Your " +
        t.city +
        " profile uses the " +
        profile.diet +
        " diet. Saved allergens: " +
        (profile.allergens.join(", ") || "none") +
        (cart.cart_allergens?.length
          ? ". Cart exclusions: " + cart.cart_allergens.join(", ")
          : "") +
        ". Cart total ₹" +
        cart.total +
        " of ₹" +
        active +
        ". Saved budget ₹" +
        profile.budget +
        "." +
        (eta ? " Delivery limit " + eta + " minutes." : ""),
    );
  }
  if (plan.action === "clarify")
    return clarify(plan.question ?? "Which dish would you like?");
  const rules = filters.parse(plan);
  // Fail closed if speech names a peanut exclusion that the planner dropped.
  if (
    /(?:do not add|don['’]t add|without|no|avoid|exclude|bina)\b[^.!?]{0,60}\bpeanuts?\b/i.test(
      message,
    )
  )
    rules.allergens = [
      ...new Set([...(rules.allergens ?? []), "peanut" as const]),
    ];
  if (
    plan.action === "add" &&
    plan.requests?.some((r) => r.option_id) &&
    state.suggestions
  ) {
    const prior = filters.parse(state.suggestions.rules);
    rules.allergens = [
      ...new Set([...(prior.allergens ?? []), ...(rules.allergens ?? [])]),
    ];
    if (prior.diet && !rules.diet) rules.diet = prior.diet;
    if (prior.veg) rules.veg = true;
    if (prior.max_total && !change)
      rules.max_total = Math.min(prior.max_total, rules.max_total ?? Infinity);
  }

  const mutating =
    ["add", "batch", "swap", "remove", "quantity", "budget", "usual"].includes(
      plan.action,
    ) || !!change;
  // Only a negated operation conflicts with a write. "Do not ask" and
  // "do not think about the budget" do not negate any cart operation.
  const denied =
    /\b(?:do not|don['’]t|never)\s+(?:please\s+)?(remove|delete|swap|replace|order|place|buy|add|change|raise|increase|ignore|set|update|lower|reset)\b/gi;
  const conflict = [...message.matchAll(denied)].some((m) => {
    const verb = m[1].toLowerCase();
    if (verb === "add" && plan.action === "budget") return false;
    if (
      verb === "add" &&
      rules.allergens?.length &&
      /^(?:\s+(?:any|a|the))?\s*(?:dish|food|item|anything).*?(?:contain|with|having)/i.test(
        message.slice(m.index! + m[0].length),
      )
    )
      return false;
    return true;
  });
  if (
    mutating &&
    (conflict ||
      /\bmat\s+(?:hata\w*|daal\w*|add|order|kar\w*|nikal\w*|badal\w*|jod\w*|lagao|ignore)\b|मत (?:हटा|डाल|जोड़|कर|मंगा)|\b(?:unless|if)\b/i.test(
        message,
      ) ||
      /^(?:show|find|list|suggest|recommend|what|which|is there|why)\b/i.test(
        message,
      ))
  )
    return clarify("I left the cart unchanged. Which changes do you want?");
  if (change) {
    // A unit price alone cannot authorize a higher spending limit.
    if (
      !/\b(?:budget|budge|limit|money|afford|spend|kharcha|paise|paisa|price cap|pay extra|regardless of cost)\b|बजट|पैसे|खर्च/i.test(
        message,
      ) &&
      (change.mode === "set" || /₹|\d|rupees|costing|priced/i.test(message))
    )
      return clarify("Should I change the spending limit for this cart?");
    if (change.mode === "set") {
      const amounts = message.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g);
      if (
        amounts &&
        !amounts.includes(String(change.amount)) &&
        !/hundred|thousand|sau|hazar|hazaar|सौ|हज़ार/i.test(message)
      )
        return clarify("What amount should I use for this cart?");
    }
  }
  const amount =
    change?.mode === "set"
      ? change.amount
      : change?.mode === "reset"
        ? profile.budget
        : undefined;
  if (plan.action === "budget" || plan.action === "preview") {
    if (amount !== undefined) {
      if (amount < cart.total)
        return clarify(
          "Your current cart costs ₹" +
            cart.total +
            ". Which item should I change?",
        );
      if (
        !(await setCartBudget(
          profile.owner,
          cart.revision,
          amount,
          rules.allergens,
        ))
      )
        return clarify(
          "Check the current cart for conflicting items before changing the limit.",
        );
      if (state.draft) {
        state.draft.revision = cart.revision + 1;
        delete state.draft.plan.max_total;
      }
      state.lastRevision = cart.revision + 1;
      if (plan.action === "budget" || !cart.items.length)
        return reply(
          "This cart’s budget is ₹" +
            amount +
            ". Your saved budget is ₹" +
            profile.budget +
            "." +
            (rules.allergens?.length
              ? " Excluded for this cart: " + rules.allergens.join(", ") + "."
              : ""),
        );
    }
    if (!cart.items.length)
      return clarify("What dishes should I add for this order?");
    return show(await call("preview_order", rules));
  }
  if (!mutating || plan.action === "usual") {
    if (plan.action === "search") {
      delete state.draft;
      delete state.options;
      delete state.suggestions;
      if (plan.requests?.length === 1 && plan.requests[0].query === "dessert")
        return desserts(t, { rules, more: !!plan.more_options });
    }
    return fulfill(t, plan, rules, plan.requests?.[0]?.price, undefined, false);
  }
  if (
    plan.action !== "batch" &&
    /\b(?:remove|delete|hata|hatao|nikalo)\b|हटा/i.test(message) &&
    /\b(?:add|jodo|daal|dalo)\b|जोड़|डाल/i.test(message)
  )
    return clarify("Which items should I remove and which should I add?");
  let ops = operations(plan);
  // Ground literal menu mentions without assigning intent. A planner conflict
  // may request clarification, but cannot change the requested dish.
  const named = mentions(translateNames(message));
  if (
    resume &&
    named.length &&
    ops.some(
      (e) =>
        "query" in e &&
        !named.some(
          (n) => normal(e.query).includes(n) || n.includes(normal(e.query)),
        ),
    )
  ) {
    return clarify(
      "The pending items differ from your latest list. Please confirm the dishes to keep.",
    );
  }
  const matchesName = (query: string) =>
    named.some((n) => normal(query).includes(n) || n.includes(normal(query)));
  // A standalone named order cannot acquire unrelated lines from an older draft.
  if (
    pending &&
    !resume &&
    !plan.continue_pending &&
    named.length &&
    ops.every((e) => e.action === "add")
  ) {
    const current = ops.filter(
      (e) => e.action === "add" && matchesName(e.query),
    );
    if (
      current.length &&
      current.length < ops.length &&
      ops.every(
        (e) =>
          e.action === "add" &&
          (matchesName(e.query) ||
            operations(pending).some(
              (old) => "query" in old && normal(old.query) === normal(e.query),
            )),
      )
    )
      ops = current;
  }
  if (plan.continue_pending && !resume) {
    if (
      !pending &&
      (!ops.length ||
        ops.some(
          (e) =>
            e.action !== "add" ||
            !e.option_id ||
            !state.suggestions?.ids.includes(e.option_id),
        ))
    )
      return clarify("Which dish should I add? You can select a dish card.");
    if (pending) {
      const previous = operations(pending);
      if (
        !ops.length ||
        ops.some(
          (e) =>
            e.action !== "add" ||
            previous.filter(
              (old) =>
                old.action === "add" && normal(old.query) === normal(e.query),
            ).length !== 1,
        )
      )
        return clarify("Which pending dish should I change?");
      ops = previous.map((old) => {
        const update = ops.find(
          (e) =>
            e.action === "add" &&
            old.action === "add" &&
            normal(e.query) === normal(old.query),
        );
        return update ? ({ ...old, ...update } as typeof old) : old;
      });
      const prior = filters.parse(pending);
      rules.allergens = [
        ...new Set([...(prior.allergens ?? []), ...(rules.allergens ?? [])]),
      ];
      for (const [key, value] of Object.entries(prior))
        if (!(key in rules) && !(change && key === "max_total"))
          Object.assign(rules, { [key]: value });
    }
  }
  const refs = cart.items
    .map((d) => normal(d.name))
    .concat(
      ops.flatMap((e) => [
        ...("query" in e ? [normal(e.query)] : []),
        ...("target" in e
          ? [
              normal(
                cart.items.find((d) => d.id === e.target)?.name ?? e.target,
              ),
            ]
          : []),
      ]),
    );
  if (plan.browse) refs.push(normal(plan.browse));
  if (
    !resume &&
    refs.length &&
    named.some(
      (n) =>
        !refs.some(
          (q) =>
            q &&
            (q.includes(n) || n.includes(q) || (q === "dessert" && isSweet(n))),
        ),
    )
  )
    return clarify(
      "The selected dishes don’t match your request. Which items should I use?",
    );
  const { budget_change: discard, ...draft } = plan;
  delete draft.continue_pending;
  const resolved: Record<string, Choice> = {};
  const previous = state.draft?.resolved ?? {};
  const savedPlan: Plan =
    ops.length >= 2
      ? {
          action: "batch",
          actions: ops,
          ...rules,
          choose_for_me: plan.choose_for_me,
          ensure_present: plan.ensure_present,
          browse: plan.browse,
        }
      : ops.length === 1 && ops[0].action === "add" && plan.action === "batch"
        ? {
            action: "add",
            requests: [(({ action, ...r }) => r)(ops[0])],
            ...rules,
          }
        : draft;
  state.draft = { revision: cart.revision, plan: savedPlan, resolved };
  if (
    plan.action === "add" &&
    !change &&
    !plan.browse &&
    (!ops.length || ops.every((e) => "query" in e && !e.query))
  ) {
    return fulfill(t, plan, rules, undefined, undefined, false);
  }
  if (!ops.length) return clarify("Which dish and quantity should I use?");
  const actions: Edits = [];
  const quotes: {
    dish_id: string;
    price: number;
    eta_minutes: number;
    rating: number;
  }[] = [];
  const issues: string[] = [];
  const candidates: Choice[] = [];
  const deniedAllergens = [
    ...new Set([
      ...profile.allergens,
      ...(cart.cart_allergens ?? []),
      ...(rules.allergens ?? []),
    ]),
  ];
  const prices = new Map(cart.items.map((d) => [d.id, d.price]));
  for (const edit of ops) {
    let id = "";
    if ("target" in edit) {
      const key = normal(edit.target);
      const matches = cart.items.filter(
        (d) => normal(d.id) === key || normal(d.name).includes(key),
      );
      if (!key || matches.length !== 1) {
        issues.push("Which cart item do you mean by " + edit.target + "?");
        continue;
      }
      id = matches[0].id;
      if (edit.action === "remove") {
        actions.push({ action: "remove", dish_id: id });
        continue;
      }
      if (edit.action === "quantity") {
        actions.push({
          action: "quantity",
          dish_id: id,
          quantity: edit.quantity,
        });
        continue;
      }
    }
    let matches = await options(t, edit, rules);
    const key = normal(edit.query);
    const pin = previous[key];
    if (
      pin &&
      !edit.option_id &&
      !edit.fastest &&
      matches.some(
        (d) =>
          d.id === pin.id &&
          d.price === pin.price &&
          d.eta_minutes === pin.eta_minutes &&
          d.rating === pin.rating,
      )
    )
      matches = matches.filter((d) => d.id === pin.id);
    if (!matches.length) {
      const allergy = deniedAllergens.find((a) => key.split(" ").includes(a));
      issues.push(
        allergy
          ? edit.query +
              " conflicts with your " +
              allergy +
              " restriction. Please omit or replace it."
          : "I couldn’t match " +
              edit.query +
              " with those details and your restrictions.",
      );
      continue;
    }
    if (matches.length > 1 && !plan.choose_for_me) {
      candidates.push(...matches.slice(0, 3));
      issues.push(
        "Which " +
          edit.query +
          " do you want? Choose an option or specify the restaurant and price, rating or arrival time.",
      );
      continue;
    }
    const d = matches.sort(
      (a, b) =>
        a.price - b.price ||
        b.rating - a.rating ||
        a.eta_minutes - b.eta_minutes ||
        a.id.localeCompare(b.id),
    )[0];
    resolved[key] = {
      id: d.id,
      name: d.name,
      price: d.price,
      eta_minutes: d.eta_minutes,
      restaurant_id: d.restaurant_id,
      rating: d.rating,
      spice_level: d.spice_level,
    };
    prices.set(d.id, d.price);
    quotes.push({
      dish_id: d.id,
      price: d.price,
      eta_minutes: d.eta_minutes,
      rating: d.rating,
    });
    if (edit.action === "add" && plan.ensure_present) {
      const existing = cart.items.find((row) => row.id === d.id);
      if (existing) {
        if (existing.quantity < edit.quantity)
          actions.push({
            action: "quantity",
            dish_id: d.id,
            quantity: edit.quantity,
          });
        continue;
      }
    }
    if (edit.action === "add")
      actions.push({ action: "add", dish_id: d.id, quantity: edit.quantity });
    else actions.push({ action: "swap", dish_id: id, new_dish_id: d.id });
  }
  if (issues.length) {
    if (candidates.length) t.present(candidates.slice(0, 6), rules);
    const ready = Object.values(resolved).map((d) => d.name);
    return clarify(
      (ready.length ? "Matched " + ready.join(", ") + ". " : "") +
        issues.join(" ") +
        " Cart unchanged.",
    );
  }
  let lines: Record<string, number>;
  try {
    lines = editedLines(
      Object.fromEntries(cart.items.map((d) => [d.id, d.quantity])),
      actions,
    );
  } catch {
    return clarify(
      "Those changes conflict with each other or exceed the quantity limit. Which counts should I use?",
    );
  }
  const total = Object.entries(lines).reduce(
    (n, [id, count]) => n + prices.get(id)! * count,
    0,
  );
  const ceiling =
    change?.mode === "ignore" ? Math.max(active, total) : (amount ?? active);
  if (total > Math.min(ceiling, rules.max_total ?? Infinity)) {
    state.question =
      "Would you like to change the cart budget or edit the items?";
    throw new SafeError(
      "That totals ₹" +
        total +
        ", above the ₹" +
        Math.min(ceiling, rules.max_total ?? Infinity) +
        " budget. Your cart is unchanged. " +
        state.question,
    );
  }
  let cards: Choice[] = [];
  if (plan.browse) {
    const choices = await options(
      t,
      { action: "add", query: plan.browse, quantity: 1 },
      rules,
    );
    const prices = new Set<number>();
    cards = choices
      .filter((d) => !prices.has(d.price) && prices.add(d.price))
      .slice(0, 6);
  }
  const args = { revision: cart.revision, actions, quotes, ...rules };
  let updated;
  if (!actions.length) {
    if (amount !== undefined && amount !== active) {
      if (
        !(await setCartBudget(
          profile.owner,
          cart.revision,
          amount,
          rules.allergens,
        ))
      )
        return clarify("Your cart changed. Please review it again.");
      updated = { ...cart, revision: cart.revision + 1 };
    } else updated = cart;
  } else if (change) {
    try {
      updated = await execute(profile.owner, "edit_cart", args, {
        amount: ceiling,
        expectedTotal: total,
      });
    } catch (err) {
      if (err instanceof Problem)
        throw new SafeError(
          "The cart, prices or restrictions changed. Please review the cart again.",
        );
      throw err;
    }
  } else if (
    actions.length === 1 &&
    actions[0].action === "add" &&
    !plan.browse
  ) {
    const { dish_id, quantity } = actions[0];
    updated = await call("add_to_cart", {
      dish_id,
      quantity,
      revision: cart.revision,
      quotes,
      ...rules,
    });
  } else updated = await call("edit_cart", args);
  resetTask(state);
  if (!updated.items.length) return reply("Your cart is empty.");
  const preview = await call("preview_order");
  if (
    preview.cart.revision !== updated.revision ||
    preview.cart.total !== total
  )
    throw new SafeError("The cart changed. Please review it before checkout.");
  const notice =
    change?.mode === "ignore" && total > active
      ? "This order is ₹" +
        (total - active) +
        " above your ₹" +
        active +
        " limit. Your saved budget remains ₹" +
        profile.budget +
        ". "
      : amount
        ? "This cart’s budget is ₹" + amount + ". "
        : "";
  if (cards.length) t.present(cards, rules);
  return show(
    preview,
    false,
    plan.hinglish,
    notice || plan.browse
      ? notice +
          "Your cart has " +
          preview.cart.items
            .map((i: any) => i.quantity + " × " + i.name)
            .join(", ") +
          " for ₹" +
          total +
          ". " +
          (plan.browse ? "Suggestions are separate from the cart. " : "") +
          "Shall I place this order?"
      : "",
  );
}
