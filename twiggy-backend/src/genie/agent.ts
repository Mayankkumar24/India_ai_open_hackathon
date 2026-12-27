import { createGateway } from "./gateway.js";
import {
  SafeError,
  type Input,
  type Choice,
  type Turn,
  load,
  save,
  resetTask,
  takeApproval,
  beginReview,
} from "./session.js";
export { SafeError } from "./session.js";
import { compound, desserts, wantsDesserts } from "./discovery.js";
import { runDecision } from "./decision.js";
import { applyPlan } from "./policy.js";
import { controlFor, scopeMatches } from "./controls.js";
import { translateNames, splitItems } from "./items.js";

import { normalizeTranscript, restaurantHint, budgetClause } from "./speech.js";
import { key as configuredKey, model, ProviderError } from "../sarvam.js";
const key = () =>
  process.env.GENIE_PLANNER === "local" ? undefined : configuredKey();

import { basket, order } from "../deliveries.js";
import { mentions, requestedBudget } from "./dialogue.js";
import { setCartBudget } from "../commerce.js";
import { type Plan, planWithSarvam, local, constraints } from "./planner.js";
export async function converse({
  owner,
  thread,
  message,
  receipt,
  auth,
  port,
  send,
}: Input) {
  const originalMessage = message;
  let prefix = "";
  const provider = key() ? model() : "Local rules";
  send("mode", provider);

  const gateway = createGateway({ port, auth, send });
  const { call } = gateway;
  const state = await load(owner, thread);
  const pending = takeApproval(state);
  const control = controlFor(message);
  let choices: string[] = [];
  async function reply(text: string, streamed = false) {
    state.history.push({
      message: originalMessage,
      answer: prefix + text,
      choices,
    });
    await save(owner, thread, state);
    if (!streamed) send("text", text);
  }
  async function show(
    r: Record<string, any>,
    again = false,
    hinglish = false,
    extra = "",
  ) {
    const cart = basket.parse(r.cart);

    const suggestions = extra ? state.suggestions : undefined;
    const focus = extra ? state.focus : undefined;
    const previewReceipt = beginReview(
      state,
      cart.revision,
      r.confirmation_id,
      again,
    );
    if (suggestions) state.suggestions = suggestions;
    if (focus) state.focus = focus;
    send("preview", {
      cart,
      expires_at: r.expires_at,
      receipt: previewReceipt,
      again,
    });
    await reply(
      extra ||
        (again
          ? "This exceeds ₹2,000. Please confirm a second time to place the order."
          : hinglish
            ? "Cart taiyaar hai. Order kar doon?"
            : "Your cart has " +
              cart.items.map((d) => d.quantity + " × " + d.name).join(", ") +
              " for ₹" +
              cart.total +
              ". Shall I place this order?"),
    );
  }
  try {
    if (pending) await save(owner, thread, state);

    await gateway.connect();
    if (control.kind === "approve") {
      if (state.question) return await reply(state.question);
      if (!pending || receipt !== pending.receipt)
        return await reply(
          "I need a current preview first. Shall we review the cart?",
        );
      const result = await call("place_order", { confirmation_id: pending.id });
      if (result.status === "EXTRA_CONFIRMATION_REQUIRED")
        return await show(result, true);
      const placed = order.parse(result);
      resetTask(state);
      state.phase = "ordered";
      delete state.lastRevision;
      delete state.options;
      send("order", placed);
      return await reply(
        "Order placed for ₹" +
          placed.cart.total +
          ". You can follow each delivery in Orders.",
      );
    }

    if (control.kind === "stop") {
      resetTask(state);
      return await reply("Stopped. Your cart is unchanged.");
    }
    if (!key()) message = translateNames(normalizeTranscript(message));
    const [snapshot, customer] = await Promise.all([
      call("view_cart"),
      call("get_profile"),
    ]);
    const cart = basket.parse(snapshot);
    const { city, diet, budget, allergens } = customer;
    if (
      state.lastRevision !== undefined &&
      state.lastRevision !== cart.revision
    ) {
      resetTask(state);
    }
    state.lastRevision = cart.revision;
    gateway.observe(cart);
    const clarify = async (question: string) => {
      state.phase = "clarifying";
      state.question = question;
      return reply(question);
    };

    if (control.kind === "review") {
      send("route", {
        proposed: "cart",
        action: "preview",
        phase: state.phase,
      });
      resetTask(state);
      if (!cart.items.length)
        return await clarify("Your cart is empty. What should I add?");
      if (!scopeMatches(control.scope, cart))
        return await clarify(
          "That doesn't match the full cart. Which items should I keep?",
        );
      return await show(await call("preview_order", constraints(message)));
    }
    let active = cart.active_budget ?? budget;
    const profile = { city, diet, budget: active, allergens };
    // Keep prior turns intact. Never let a size limit silently remove a user constraint.
    const present = (cards: Choice[], rules: Record<string, unknown>) => {
      state.options = cards;
      choices = cards.map((d) =>
        [
          d.id,
          d.name,
          d.restaurant_id,
          "₹" + d.price,
          d.rating + " stars",
          d.eta_minutes + "min",
        ].join(" "),
      );
      state.suggestions = { ids: cards.map((d) => d.id), rules };
      send("choices", state.suggestions);
    };

    if (key()) {
      if (JSON.stringify(state.history).length > 180000)
        throw new SafeError(
          "This conversation is too long. Please start a new chat.",
        );
      if (state.draft?.revision !== cart.revision) delete state.draft;
      const ctx = {
        profile: { ...profile, saved_budget: budget },
        cartAllergens: cart.cart_allergens,
        pendingPlan: state.draft?.plan,
        resolvedSelections: state.draft?.resolved,
        activeFilters: state.suggestions?.rules ?? state.followup,
        previousSelection: state.retry,
        cart: cart.items.map(
          ({
            id,
            name,
            quantity,
            spice_level,
            price,
            restaurant_id,
            eta_minutes,
          }) => ({
            eta_minutes,
            price,
            restaurant_id,
            id,
            name,
            quantity,
            spice_level,
          }),
        ),
        history: state.history,
        originalMessage,
        focus: state.focus,
        activeDessertSearch: state.desserts,
        suggestions: state.options,
        unresolved: state.question,
        phase: state.phase ?? "idle",
        message,
      };
      let plan: Plan;
      send("planning", true);
      try {
        const r = await planWithSarvam(ctx);
        plan = r.plan;
        if (process.env.SARVAM_DEBUG === "true") {
          const lines = plan.actions ?? plan.requests ?? [];
          console.info(
            JSON.stringify({
              event: "validated_plan",
              action: plan.action,
              budgetMode: plan.budget_change?.mode,
              continuePending: plan.continue_pending,
              chooseForMe: plan.choose_for_me,
              lines: lines.map((row) => ({
                action: "action" in row ? row.action : plan.action,
                hasPrice: "price" in row,
                hasRating: "rating" in row,
                hasETA: "eta_minutes" in row,
              })),
            }),
          );
        }
        send("usage", r.usage);
      } catch (err) {
        if (err instanceof ProviderError)
          throw new SafeError(err.message + " No order was placed.");
        throw new SafeError(
          "Genie could not validate the plan. Please rephrase. No order was placed.",
        );
      }

      return await runDecision(
        {
          state,
          cart,
          active,
          city,
          message,
          originalMessage,
          named: [],
          send,
          call,
          reply,
          show,
          clarify,
          present,
        },
        plan,
        { owner, budget, diet, allergens },
      );
    }
    // Offline rules are isolated from the provider path.
    if (
      state.correction &&
      !cart.items.some((d) => d.id === state.correction?.target)
    ) {
      delete state.correction;
      delete state.question;
    }
    if (state.retry && state.retry.revision !== cart.revision)
      delete state.retry;
    if (
      /(?:\b(?:what|which|why|tell me|show me)\b|क्या|कौन).*\b(?:restrictions?|constraints?|limits?|blocking)\b/i.test(
        message,
      )
    ) {
      return await reply(
        "Your " +
          city +
          " profile uses the " +
          diet +
          " diet. Saved allergens: " +
          (allergens.join(", ") || "none") +
          ". This cart has ₹" +
          (active - cart.total) +
          " left from ₹" +
          active +
          " after ₹" +
          cart.total +
          " in items. " +
          (state.retry
            ? "Should I recheck " +
              state.retry.query +
              " against the current menu?"
            : state.desserts
              ? "Should I continue looking for eligible sweets?"
              : "Which dish should I check?"),
      );
    }
    const clause = budgetClause(message);
    const amount = requestedBudget(message) ?? clause?.amount;
    let notice = "";
    const retry = state.retry;
    const followUp =
      !!retry &&
      /^(?:yes[, ]*)?(?:please )?(?:add|order|recheck|check) (?:it|that|that one)[.! ]*$/i.test(
        message,
      );
    if (amount !== undefined) {
      if (amount < Math.max(1, cart.total) || amount > 1000000)
        return await reply(
          "That limit cannot cover this cart or is outside the allowed range. What budget should I use?",
        );
      if (!(await setCartBudget(owner, cart.revision, amount)))
        return await reply("Your cart changed. What budget should I use now?");
      if (state.suggestions) delete state.suggestions.rules.max_total;
      if (state.question?.includes("what budget should I use?"))
        delete state.question;
      active = amount;
      profile.budget = amount;
      cart.active_budget = amount;
      cart.revision++;
      state.lastRevision = cart.revision;
      if (state.followup) delete state.followup.max_total;
      if (state.retry) state.retry.revision = cart.revision;
      notice = "I set this cart’s budget to ₹" + amount + ". ";

      message = clause?.rest ?? "";
      if (
        !mentions(message).length &&
        !/\b(?:sweet|dessert)s?\b/i.test(message)
      )
        return await reply(
          "This cart now has a ₹" +
            amount +
            " budget. Your saved budget is still ₹" +
            budget +
            ". " +
            (state.question ?? "What would you like to add?"),
        );
    }
    if (followUp && retry)
      message =
        "Add " +
        retry.query +
        (retry.price ? " ₹" + retry.price : "") +
        (retry.restaurant ? " from " + retry.restaurant : "");
    if (/\b(?:increase|raise|change|set|update)\b.*\bbudget\b/i.test(message))
      return await reply("What exact budget should I set for this cart?");
    // A fresh browsing request supersedes an unanswered selection. Preserve
    // history and the active cart, but do not leak old cuisine/price constraints.
    if (
      /^(?:please )?(?:show|find|suggest|recommend|list)\b/i.test(message) &&
      !/\b(?:more|other|same|those|them|it|that|instead|also|another|similar)\b/i.test(
        message,
      ) &&
      !/\b(?:add|order|replace|swap)\b/i.test(message)
    )
      resetTask(state);
    const named = mentions(message);
    const split = splitItems(
      message,
      city,
      state.focus ??
        (state.options?.length === 1 ? state.options[0] : undefined),
    );
    const restaurant = restaurantHint(message, city);
    if (!split && restaurant === "conflict")
      return await reply(
        "The restaurant name and number don’t match. Which branch do you want?",
      );
    const sweets = /\b(?:sweets?|desserts?)\b/i.test(message);
    const direct =
      /\b(?:add|order|get me|please bring)\b/i.test(message) &&
      !/\b(?:don’t|don't|do not|never|avoid|skip|without|instead|except|or|swap|replace|remove|show|recommend|suggest|like|if|why|what)\b/i.test(
        message,
      );
    const issued =
      direct ||
      (/\b(?:order|add)\b/i.test(message) &&
        /\bdon['’]t look at the budget\b/i.test(message));
    if (notice) {
      prefix = notice;
      send("text", notice);
    }

    if (
      /\b(?:don['’]?t|do not|never)\s+(?:add|order|swap|replace|place)\b/i.test(
        message,
      )
    )
      return await reply(
        "I left your cart unchanged. What would you like instead?",
      );
    if (
      /\b(?:wrong dish|wrong item|we are discussing|i meant)\b/i.test(
        message,
      ) &&
      named.length
    ) {
      if (cart.items.length === 1)
        state.correction = { target: cart.items[0].id, names: named };
      return await clarify(
        "Should I " +
          (cart.items.length === 1
            ? "replace " + cart.items[0].name + " with "
            : "add ") +
          named.join(" or ") +
          (named.length === 2 ? ", or would you like both?" : "?"),
      );
    }
    const corrected = state.correction;
    const both =
      corrected &&
      corrected.names.length === 2 &&
      /^(?:(?:add|order|replace with) )?both(?: of them)?[.! ]*$/i.test(
        message,
      );
    if (both) named.push(...corrected.names);
    const resolving =
      !!corrected &&
      named.length > 0 &&
      named.every((n) =>
        corrected.names.some((option) => option.startsWith(n)),
      ) &&
      !/\b(in addition|also keep|keep|show|suggest|options)\b/i.test(message);
    if (
      !resolving &&
      state.question &&
      /^(?:add |order )?both(?: of them)?[.! ]*$/i.test(message)
    ) {
      const earlier = state.options ?? [];
      if (earlier.length !== 2 || state.swapTarget)
        return await clarify("Which two dishes should I add?");
      await call("add_to_cart", {
        dish_id: earlier[0].id,
        additional: [{ dish_id: earlier[1].id, quantity: 1 }],
        ...state.suggestions?.rules,
      });
      return await show(await call("preview_order"));
    }
    const ordinal = message
      .toLowerCase()
      .match(
        /^(?:(?:add|order|choose|pick|i want) )?(?:the )?(first|second|third|fourth|fifth|sixth|[1-6])(?: one| option)?[.! ]*$/,
      );
    if (ordinal) {
      const n =
        Number(ordinal[1]) ||
        ["first", "second", "third", "fourth", "fifth", "sixth"].indexOf(
          ordinal[1],
        ) + 1;
      const dish_id = state.suggestions?.ids[n - 1];
      if (!dish_id) return await reply("Which dish would you like to add?");
      if (state.swapTarget)
        await call("replace_cart_item", {
          dish_id: state.swapTarget,
          new_dish_id: dish_id,
          ...state.suggestions?.rules,
        });
      else await call("add_to_cart", { dish_id, ...state.suggestions?.rules });
      return await show(await call("preview_order"));
    }
    const turn: Turn = {
      state,
      cart,
      active,
      city,
      restaurant,
      message,
      originalMessage,
      named,
      send,
      call,
      reply,
      show,
      clarify,
      present,
    };
    if (split) return await compound(turn, split);
    if (wantsDesserts(turn)) return await desserts(turn);
    if (JSON.stringify(state.history).length > 180000)
      throw new SafeError(
        "This chat is too long to send in full. Please start a new chat. Your cart is unchanged.",
      );
    const plan = local(message);
    return await applyPlan(turn, plan, {
      budget,
      issued,
      sweets,
      resolving,
      corrected,
    });
  } catch (err) {
    if (
      err instanceof SafeError &&
      JSON.stringify(state.history).length < 180000
    ) {
      state.history.push({
        message: originalMessage,
        answer: err.message,
        choices,
      });
      await save(owner, thread, state);
    }
    throw err;
  } finally {
    await gateway.close();
  }
}
