import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { basket } from "../deliveries.js";
import type { Tool } from "../commerce.js";
import { SafeError, type Input, type Cart } from "./session.js";
import { edits, editedLines } from "../cart-edits.js";
const issues: Record<string, string> = {
  STALE_QUOTE:
    "A price or delivery time changed. Please check the options again.",
  STALE_CART: "Your cart changed. Please review it and repeat the edits.",
  ALLERGEN_CONFLICT:
    "That item conflicts with an allergy. Which alternative would you like?",
  DIET_CONFLICT:
    "That item conflicts with your diet. Would you like a different dish?",
  BUDGET_EXCEEDED:
    "That would exceed your budget. Would you like a smaller quantity?",
  INVALID_OR_STALE_CONFIRMATION:
    "The preview expired or changed. Ask me to review your cart again.",
  EMPTY_CART: "Your cart is empty. What should I look for?",
  SPICE_CONFLICT: "The spice levels conflict. Which dish should I change?",
  ETA_EXCEEDED:
    "That would exceed your delivery time. Would you like a faster option?",
  RESTAURANT_CLOSED:
    "That restaurant is closed. Would you like another option?",
};
export function createGateway({
  port,
  auth,
  send,
}: Pick<Input, "port" | "auth" | "send">) {
  const client = new Client({ name: "twiggy-genie", version: "1.0.0" });
  let before: Cart | undefined, verified: Cart | undefined;
  // Only the server's own loopback listener receives this user's bearer credential.
  const transport = new StreamableHTTPClientTransport(
    new URL("http://127.0.0.1:" + port + "/mcp"),
    { requestInit: { headers: { Authorization: auth } } },
  );
  async function call(name: Tool, args: Record<string, unknown> = {}) {
    const start = Date.now();
    send("tool", { name, phase: "start" });
    const result = await client.callTool({ name, arguments: args });
    send("tool", {
      name,
      phase: result.isError ? "error" : "done",
      ms: Date.now() - start,
    });
    if (result.isError || !result.structuredContent) {
      const c = (result.content as any[])[0];
      let code = "";
      try {
        code = JSON.parse(c.text).error;
      } catch {}
      throw new SafeError(
        issues[code] ||
          "The tool could not complete that request. Check your cart before trying again.",
      );
    }
    const data = result.structuredContent as Record<string, any>;
    if (
      before &&
      [
        "edit_cart",
        "add_to_cart",
        "update_cart_item",
        "remove_from_cart",
        "replace_cart_item",
      ].includes(name)
    ) {
      let expected = new Map(before.items.map((d) => [d.id, d.quantity]));
      const id = String(args.dish_id);
      const increase = (key: string, count: number) =>
        expected.set(key, (expected.get(key) ?? 0) + count);
      if (name === "edit_cart") {
        expected = new Map(
          Object.entries(
            editedLines(
              Object.fromEntries(expected),
              edits.parse(args.actions),
            ),
          ),
        );
      } else if (name === "add_to_cart") {
        increase(id, Number(args.quantity ?? 1));
      } else if (name === "update_cart_item")
        expected.set(id, Number(args.quantity));
      else {
        if (name === "replace_cart_item")
          increase(String(args.new_dish_id), expected.get(id)!);
        expected.delete(id);
      }
      for (const entry of (args.additional ?? []) as {
        dish_id: string;
        quantity: number;
      }[])
        increase(entry.dish_id, entry.quantity);
      const after = basket.parse(data);
      if (
        after.revision !== before.revision + 1 ||
        expected.size !== after.items.length ||
        after.items.some((d) => expected.get(d.id) !== d.quantity)
      )
        throw new SafeError(
          "The cart changed unexpectedly. Please review it before continuing.",
        );
      verified = after;
    }
    if (
      name === "preview_order" &&
      verified &&
      JSON.stringify(basket.parse(data.cart)) !== JSON.stringify(verified)
    )
      throw new SafeError(
        "The cart changed during checkout. Please review it again.",
      );
    if (data.ranking) {
      const { metrics, used, requested, reason, ranked_ids } = data.ranking;
      for (const metric of metrics) send("provider", metric);
      send("retrieval", {
        used,
        requested,
        reason,
        count: ranked_ids.length,
        top: ranked_ids.slice(0, 5),
      });
    }
    return data;
  }

  return {
    call,
    connect: () => client.connect(transport),
    close: () => client.close(),
    observe: (cart: Cart) => {
      before = cart;
    },
  };
}
