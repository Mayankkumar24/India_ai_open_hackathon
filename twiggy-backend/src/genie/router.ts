import { constraints, local, type Plan } from "./planner.js";
import { mentions } from "./dialogue.js";
export type Phase =
  "idle" | "choosing" | "clarifying" | "review" | "second_approval" | "ordered";
export function route(message: string, proposed: Plan) {
  const text = message.toLowerCase().trim();
  const limits = constraints(message);
  const named = mentions(message);
  const browse =
    /^(?:please )?(?:show|find|recommend|suggest|list|compare|what|which|dikhao|batao)\b|\b(?:options|recommendations|dikhao|suggest karo)\b/.test(
      text,
    );
  const command =
    /^(?:please )?(?:order|get me|add|bring me|send me)\b|\b(?:manga do|order kar do|laga do)\b/.test(
      text,
    );
  const vague =
    /^(?:(?:please )?(?:get me|order|add) )?(?:something|anything|kuch)(?: nice| good| tasty| achha)?[.! ]*$/.test(
      text,
    );
  const broad =
    /\b(something|anything|kuch|food|meal|lunch|breakfast|dinner)\b/.test(
      text,
    ) &&
    !named.length &&
    !/\b(?:from|restaurant|sweet|dessert|dosa|paneer|biryani|noodles|idli|pizza|burger|like|instead|and add|or)\b/.test(
      text,
    );
  const sufficient = !!(
    limits.max_total ||
    limits.max_eta ||
    limits.veg ||
    limits.diet ||
    "min_spice" in limits ||
    "max_spice" in limits ||
    proposed.requests?.some((r) => r.cuisine)
  );
  const plan = { ...proposed };
  if (vague)
    return {
      action: "clarify",
      question: "Which dish, cuisine or budget should I use?",
    } as Plan;
  if (
    /^(?:make it|make that|quantity)\s+(one|two|three|four|\d+)[.! ]*$/.test(
      text,
    )
  )
    return local(message);
  if (
    /^(?:check ?out|preview|review (?:my )?cart|place (?:my |this |the )?order)[.! ]*$/.test(
      text,
    )
  )
    return { action: "preview" } as Plan;
  if (
    (browse ||
      (/\b(?:chatpata|halka|dikhao)\b|दिखाओ|सुझाओ/.test(text) && !command)) &&
    !/\b(?:track|status|where is|past order|usual)\b/.test(text)
  ) {
    plan.action = "search";
  } else if (
    command &&
    broad &&
    sufficient &&
    !/\b(?:don't|do not|except|instead|cancel|replace|remove|skip|not sure)\b/.test(
      text,
    )
  ) {
    plan.action = "add";
  }
  if (broad && sufficient && ["add", "search"].includes(plan.action)) {
    plan.requests = [
      {
        query: "",
        quantity: plan.quantity ?? 1,
        cuisine: plan.requests?.find((r) => r.cuisine)?.cuisine,
      },
    ];
  }
  if (
    plan.action === "add" &&
    !command &&
    !named.length &&
    /\b(something|anything)\b/.test(text)
  )
    plan.action = "search";
  return plan;
}
