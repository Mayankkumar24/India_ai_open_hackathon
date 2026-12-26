import { normal } from "./dialogue.js";
import type { Cart } from "./session.js";

type Control =
  { kind: "approve" | "stop" | "plan" } | { kind: "review"; scope?: string };

// Only a standalone assent can spend the previous turn's receipt.
export function controlFor(input: string): Control {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/[.! ]+$/, "")
    .replace(/\s+/g, " ");
  if (
    /^(yes|yes please|confirm|haan|han|हाँ|haan kar do|yes[ ,]+place (?:it|(?:this |the |my )?order))$/.test(
      text,
    )
  )
    return { kind: "approve" };
  if (
    /^(no|no thanks|nahi|nahin|नहीं|cancel checkout|never mind|nevermind|(?:forget|skip|leave)(?: about)? (?:the )?(?:sweets?|desserts?|it|that))$/.test(
      text,
    )
  )
    return { kind: "stop" };
  const command = text
    .replace(/कार्ट/g, "cart")
    .replace(/ऑर्डर/g, "order")
    .replace(/।$/, "")
    .replace(/^(?:(?:ok(?:ay)?|then|please|i said|yes)[, ]+)+/, "")
    .replace(/ (?:please|now)$/, "");
  if (
    /^(?:check ?out|preview|(?:review|preview|checkout|check out|order|place|confirm)(?: everything in| all items in| (?:what(?:['’]s| is)(?: there)?|whatever is) (?:already )?in)? (?:my |this |the |our )?cart|place (?:my |this |the )?order|cart (?:mein|me|में) (?:जो है|jo hai) (?:(?:वही|wahi|wo) )?order (?:कर दो|kar do))$/.test(
      command,
    )
  )
    return { kind: "review" };
  const scoped =
    command.match(
      /^order(?:ed)? (.+?) (?:that(?:'s| is)|which is)?\s*(?:already )?in (?:my |the )?cart$/,
    ) ??
    command.match(/^order (?:only|just) (.+)$/) ??
    command.match(/^order (.+) only$/);
  if (scoped) return { kind: "review", scope: scoped[1] };
  return { kind: "plan" };
}

// Checkout covers the entire basket. Never silently expand a subset request.
export function scopeMatches(scope: string | undefined, cart: Cart) {
  if (!scope) return true;
  if (cart.items.length !== 1) return false;
  const dish = normal(cart.items[0].name);
  return scope.split(",").every((part) => {
    const name = normal(part).replace(/^(?:the|my) /, "");
    return (
      !!name && name.split(" ").every((word) => dish.split(" ").includes(word))
    );
  });
}
