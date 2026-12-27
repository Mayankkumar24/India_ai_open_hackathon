import { SafeError, type Turn, type Choice } from "./session.js";
import { isSweet } from "./items.js";
import { normal } from "./dialogue.js";
import { describe, type Plan } from "./planner.js";
import { key as configuredKey } from "../sarvam.js";
const key = () =>
  process.env.GENIE_PLANNER === "local" ? undefined : configuredKey();
import { context, score } from "../context.js";
import { z } from "zod";
import { limits } from "../catalog.js";
import { basket, order } from "../deliveries.js";

const filters = z.object(limits);
export async function fulfill(
  {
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
  }: Turn,
  plan: Plan,
  rules: z.infer<typeof filters>,
  price: number | undefined,
  itemCap: number | undefined,
  resolving: boolean,
) {
  const ask = () =>
    clarify(
      plan.hinglish
        ? "Kaunsi dish ya cuisine chahiye?"
        : "Which dish or cuisine would you like?",
    );
  const preview = async () =>
    show(await call("preview_order"), false, plan.hinglish);
  if (
    plan.action === "add" &&
    !plan.requests?.length &&
    !rules.max_total &&
    !rules.max_eta &&
    !rules.min_spice &&
    !rules.veg &&
    !rules.diet
  )
    return await ask();
  if (plan.action === "clarify")
    return await (plan.question ? clarify(plan.question) : ask());
  if (plan.action === "track" || plan.action === "usual") {
    const past = (await call("get_order_history")).orders as z.infer<
      typeof order
    >[];
    const recent =
      plan.action === "usual"
        ? past.find((o) => o.status === "DELIVERED")
        : past[0];
    if (!recent)
      return await reply(
        "I couldn’t find a matching past order. What would you like today?",
      );
    if (plan.action === "track") {
      const tracked = order.parse(
        await call("track_order", { order_id: recent.order_id }),
      );
      send("order", tracked);
      return await reply("Here’s the latest status of your order.");
    }
    if (cart.items.length)
      return await reply(
        "Your cart already has items. Would you like to review them first?",
      );
    const items = recent.cart.items
      .filter((d) =>
        recent.suborders.some(
          (g) =>
            g.restaurant_id === d.restaurant_id && g.status !== "CANCELLED",
        ),
      )
      .map((d) => ({ dish_id: d.id, quantity: d.quantity }));
    if (!items.length || items.length > 4)
      return await reply(
        "Please select the items to repeat from your order history.",
      );
    await call("add_to_cart", {
      ...items[0],
      additional: items.slice(1),
      ...rules,
    });
    return await preview();
  }
  if (plan.action === "preview") {
    if (!cart.items.length)
      return await clarify("Your cart is empty. What should I add?");
    await show(await call("preview_order", rules), false, plan.hinglish);
    return;
  }
  const target = plan.target?.toLowerCase();
  const matched = cart.items.filter(
    (d) =>
      !target ||
      d.id.toLowerCase() === target ||
      d.name.toLowerCase().includes(target),
  );
  const item = matched[0];
  if (["quantity", "remove", "swap"].includes(plan.action)) {
    if (matched.length !== 1)
      return await clarify("Which cart item do you mean?");
    if (plan.action === "quantity") {
      if (!plan.quantity) return await reply("How many would you like?");
      await call("update_cart_item", {
        dish_id: item.id,
        quantity: plan.quantity,
        ...rules,
      });
      return await preview();
    }
    if (plan.action === "remove") {
      const updated = await call("remove_from_cart", { dish_id: item.id });
      if (!updated.items.length)
        return await reply("Removed. Your cart is empty.");
      return await preview();
    }
    if (/less spicy|milder|kam teekha/i.test(message)) {
      if (item.spice_level === 0)
        return await reply("That dish is already at the mildest spice level.");
      rules.max_spice = item.spice_level - 1;
      delete rules.min_spice;
    }
  }
  const contextual =
    plan.action === "search" ||
    /weather|rain|garmi|mausam|baarish|breakfast|lunch|dinner|snack/i.test(
      message,
    );
  const ctxRank = contextual ? await context(city) : null;
  if (ctxRank) send("context", ctxRank);
  const requests = plan.requests?.length
    ? plan.requests
    : [
        {
          query: "",
          quantity: plan.quantity,
          restaurant: undefined,
          cuisine: undefined,
        },
      ];
  const alternatives =
    plan.action === "search" && requests.length > 1 && /\bor\b/i.test(message);
  if (requests.length > 4)
    return await clarify("Which four items should I start with?");
  if (requests.length === 1 && plan.action === "add" && named.length === 1) {
    state.retry = {
      query: requests[0].query,
      price,
      restaurant: requests[0].restaurant,
      revision: cart.revision,
    };
  }
  const selected: { dish_id: string; quantity: number }[] = [];
  const cards: Choice[] = [];
  let fallback = false;
  const mixed =
    requests.length > 1 &&
    requests.some((r) => /^(sweet|desserts?)$/i.test(r.query));
  let runningTotal = cart.total;
  // Preserve existing lines when the user asks for the set already being discussed.
  const ensureSet =
    plan.action === "add" &&
    /\bboth\b/i.test(message) &&
    !/\b(?:again|another|more|extra)\b/i.test(message);
  for (const request of requests) {
    if (
      ensureSet &&
      cart.items.some(
        (d) =>
          normal(d.name).includes(normal(request.query)) &&
          request.query &&
          (!request.restaurant || request.restaurant === d.restaurant_id) &&
          (!price || price === d.price),
      )
    )
      continue;
    const dessert = /^(sweet|desserts?)$/i.test(request.query);
    const count =
      plan.action === "swap"
        ? item.quantity
        : (request.quantity ?? plan.quantity ?? 1);
    const args = {
      ...rules,
      quantity: count,
      query: dessert
        ? ""
        : normal(request.query).replace(/ (regular|combo|large|special)$/, ""),
      cuisine: request.cuisine,
    };
    if (dessert && mixed) delete args.min_spice;
    if (dessert && plan.action === "add") {
      const available =
        Math.min(active, rules.max_total ?? Infinity) - runningTotal;
      if (available < 1)
        return await clarify(
          "There’s no budget left for dessert. What limit should I use?",
        );
      args.max_total = Math.min(itemCap ?? Infinity, available);
    }
    const { restaurants, ranking } = await call("search_restaurants", {
      ...args,
      discovery: message,
    });
    const position = new Map<string, number>(
      (ranking?.ranked_ids ?? []).map((id: string, i: number) => [id, i]),
    );
    const rank = (d: Choice) =>
      (position.get(d.id) ?? 10000) -
      (ctxRank ? 3 * (score(d, ctxRank) - d.rating) : 0);
    const requestedBranch =
      request.restaurant && normal(request.restaurant).replace(/^the /, "");
    let matches: Choice[] = restaurants
      .filter(
        (r: any) =>
          !requestedBranch ||
          [
            normal(r.id),
            normal(r.name),
            normal(r.name).replace(/ \d+$/, ""),
          ].includes(requestedBranch),
      )
      .flatMap((r: any) => r.dishes)
      .filter(
        (d: Choice) =>
          (!args.query || normal(d.name).includes(normal(request.query))) &&
          (price === undefined || requests.length !== 1 || d.price === price) &&
          (request.rating === undefined || d.rating === request.rating) &&
          (!request.price || request.price === d.price) &&
          (!request.eta_minutes || request.eta_minutes === d.eta_minutes) &&
          (!request.within_minutes ||
            d.eta_minutes <= request.within_minutes) &&
          (!dessert || isSweet(d.name)) &&
          (plan.action !== "swap" || d.id !== item?.id),
      )
      .sort(
        (a: Choice, b: Choice) =>
          (request.fastest ? a.eta_minutes - b.eta_minutes : 0) ||
          (args.query || dessert ? b.rating - a.rating : rank(a) - rank(b)) ||
          a.eta_minutes - b.eta_minutes,
      );
    if (!matches.length) {
      if (alternatives) continue;
      if (dessert && plan.action === "add")
        return await clarify(
          "No eligible dessert fits the remaining ₹" +
            args.max_total +
            ". I left the cart unchanged. Would you like to change the budget?",
        );

      if (count > 1 && args.query && !request.restaurant) {
        const one = await call("search_restaurants", {
          ...args,
          quantity: 1,
        });
        const costs = one.restaurants
          .flatMap((r: any) => r.dishes)
          .filter((d: Choice) => normal(d.name).includes(normal(request.query)))
          .map((d: Choice) => d.price * count);
        if (
          costs.length &&
          Math.min(...costs) > Math.min(active, rules.max_total ?? Infinity)
        )
          return await clarify(
            "For " +
              count +
              " portions, the lowest matching total is ₹" +
              Math.min(...costs) +
              ". Your limit is ₹" +
              Math.min(active, rules.max_total ?? Infinity) +
              ". Would you like fewer portions?",
          );
      }
      if (args.min_spice && args.query && !price && !request.restaurant) {
        const alt = await call("search_restaurants", { ...args, query: "" });
        const options: Choice[] = alt.restaurants.flatMap((r: any) => r.dishes);
        options.sort(
          (a, b) =>
            Number(/paneer/i.test(b.name)) - Number(/paneer/i.test(a.name)) ||
            b.rating - a.rating,
        );
        if (options.length) {
          cards.length = 0;
          const distinct = new Set<string>();
          for (const d of options) {
            const base = d.name.split(" (")[0];
            if (distinct.has(base)) continue;
            distinct.add(base);
            cards.push(
              options
                .filter((x) => x.name.split(" (")[0] === base)
                .sort(
                  (a, b) =>
                    Number(/combo|special|large/i.test(a.name)) -
                      Number(/combo|special|large/i.test(b.name)) ||
                    b.rating - a.rating ||
                    a.price - b.price,
                )[0],
            );
            if (cards.length === 3) break;
          }
          fallback = true;
          break;
        }
      }
      return await clarify(
        "I couldn’t find " +
          (request.query || "a dish") +
          (price ? " at ₹" + price : "") +
          " matching your restrictions in " +
          city +
          ". Your cart is unchanged. What should I look for instead?",
      );
    }
    if (plan.action !== "search" && args.query) {
      const previous =
        state.options?.filter(
          (d) =>
            normal(d.name).includes(normal(request.query)) &&
            (!price || requests.length > 1 || d.price === price) &&
            (!request.restaurant || matches.some((m) => m.id === d.id)),
        ) ?? [];
      if (previous.length) {
        matches = matches.filter((d) => previous.some((p) => p.id === d.id));
        if (!matches.length)
          return await clarify(
            "The earlier option no longer matches your restrictions. Should I show alternatives?",
          );
      }
      const exact = matches.filter(
        (d) => normal(d.name) === normal(request.query),
      );
      if (
        exact.length &&
        (previous.length || price || named.length === 1 || ensureSet)
      )
        matches = exact;
      if (
        matches.length > 1 &&
        ((previous.length > 1 && named.length > 0) ||
          price !== undefined ||
          (/ (regular|large|special|combo)$/.test(normal(request.query)) &&
            !mixed &&
            !restaurant))
      ) {
        const options = matches.slice(0, 6);
        state.options = options;
        state.swapTarget = plan.action === "swap" ? item.id : undefined;
        state.suggestions = { ids: options.map((d) => d.id), rules };
        send("choices", state.suggestions);
        return await clarify(
          "I found several matches for " +
            request.query +
            ". Which restaurant or numbered option did you mean?",
        );
      }
    }
    if (
      ensureSet &&
      !price &&
      !request.restaurant &&
      !state.options?.some((d) =>
        normal(d.name).includes(normal(request.query)),
      )
    ) {
      const fits = matches.filter(
        (d) =>
          runningTotal + count * d.price <=
          Math.min(active, rules.max_total ?? Infinity),
      );
      if (fits.length) matches = fits;
    }
    cards.push(...matches.slice(0, 3));
    selected.push({ dish_id: matches[0].id, quantity: count });
    runningTotal += matches[0].price * count;
  }
  if (plan.action === "search" || fallback) {
    if (!cards.length)
      return await clarify(
        "None of those options match your filters in " +
          city +
          ". What should I look for instead?",
      );

    const unique = [...new Map(cards.map((d) => [d.id, d])).values()].slice(
      0,
      6,
    );
    delete state.correction;
    delete state.swapTarget;
    // Keep the spoken pair and visible cards identical for broad discovery.
    if (
      !fallback &&
      key() &&
      requests.length === 1 &&
      !requests[0].query &&
      unique.length >= 2
    ) {
      const pair = unique.slice(0, 2);
      present(pair, rules);
      state.phase = "choosing";
      const sum = pair[0].price + pair[1].price;
      const cap = Math.min(active, rules.max_total ?? Infinity);
      const over = sum + cart.total > cap;
      state.question = plan.hinglish
        ? "Kaunsa add karun?"
        : "Which would you like to add?";
      return reply(
        pair
          .map((d) => d.name + " ₹" + d.price + " (" + d.eta_minutes + " min)")
          .join(" · ") +
          (plan.hinglish ? "। Dono ka total ₹" : ". Together they cost ₹") +
          sum +
          (over
            ? (plan.hinglish
                ? ", cart limit ₹"
                : ", which would exceed your cart limit of ₹") + cap
            : "") +
          ". " +
          state.question,
      );
    }
    present(unique, rules);
    if (fallback)
      return await clarify(
        "I couldn’t match the requested dishes at that spice level. Would you like " +
          unique.map((d) => d.name + " (₹" + d.price + ")").join(" or ") +
          " instead?",
      );
    state.phase = "choosing";
    state.question = "Which option would you like to add?";
    if (key()) {
      let spoken = "";
      try {
        await describe(
          {
            history: state.history,
            message: originalMessage,
            options: unique.map(({ name, price, eta_minutes }) => ({
              name,
              price,
              eta_minutes,
            })),
          },
          !!plan.hinglish,
          (part) => {
            spoken += part;
            send("text", part);
          },
        );
      } catch {
        if (spoken) {
          spoken += "…";
          send("text", "…");
        }
      }
      if (spoken) return await reply(spoken, true);
    }
    return await reply(
      plan.hinglish
        ? "Ye options mile. Kaunsa add karun?"
        : "Here are the closest matches. Which one would you like?",
    );
  }
  // Spice describes the selected main, not unrelated existing lines or desserts.
  // The exact IDs above already passed the MCP spice filter.
  if (mixed || cart.items.length) {
    delete rules.min_spice;
    delete rules.max_spice;
  }
  if (!selected.length && ensureSet) return await preview();
  if (
    plan.action === "add" &&
    runningTotal > Math.min(active, rules.max_total ?? Infinity)
  ) {
    const cap = Math.min(active, rules.max_total ?? Infinity);
    state.question = "Which item should I change, or what budget should I use?";
    throw new SafeError(
      "That would bring your cart to ₹" +
        runningTotal +
        ", ₹" +
        (runningTotal - cap) +
        " over your ₹" +
        cap +
        " budget. Your cart items are unchanged. " +
        state.question,
    );
  }
  if (plan.action === "swap" && selected.length > 1 && !resolving)
    return await clarify("Which one dish should replace " + item.name + "?");
  if (plan.action === "swap")
    await call("replace_cart_item", {
      dish_id: item.id,
      new_dish_id: selected[0].dish_id,
      additional: selected.slice(1),
      ...rules,
    });
  else
    await call("add_to_cart", {
      ...selected[0],
      additional: selected.slice(1),
      ...rules,
    });
  await preview();
}
