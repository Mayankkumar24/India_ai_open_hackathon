// Uses a new evaluation account. Deliberately never sends "yes".
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const base = (process.env.BASE_URL || "http://127.0.0.1:3000") + "/api/";
const thread = randomUUID();
const login = await fetch(base + "eval/token", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    diet: "veg",
    city: "Bengaluru",
    allergens: ["peanut"],
    budget: 500,
  }),
});
assert.ok(login.ok, "Start the backend and enable evaluation accounts");
const { token } = await login.json();
const headers = {
  "content-type": "application/json",
  authorization: "Bearer " + token,
};
async function chat(message) {
  const res = await fetch(base + "chat", {
    method: "POST",
    headers,
    body: JSON.stringify({ thread, message }),
  });
  assert.ok(res.ok, "Chat endpoint failed with HTTP " + res.status);
  let result = {};
  for (const block of (await res.text()).trim().split("\n\n")) {
    const [event, data] = block.split("\n"),
      name = event.slice(7),
      value = JSON.parse(data.slice(6));
    if (name === "failure") throw new Error(value);
    if (name === "mode") {
      console.log("Provider:", value);
      if (process.argv.includes("--live"))
        assert.notEqual(
          value,
          "Local rules",
          "Configure SARVAM_API_KEY in the backend and restart",
        );
    }
    if (name === "tool" && value.phase === "done")
      console.log("MCP", value.name, value.ms + "ms");
    if (name === "text") process.stdout.write(value);
    result[name] = value;
  }
  console.log();
  return result;
}
const result = await chat(
  "Order something spicy under ₹300 arriving within 30 minutes. Vegetarian, no peanuts.",
);
assert.ok(result.preview, "No preview returned. Inspect the response above.");
const { cart } = result.preview;
assert.ok(cart.total < 300 && cart.eta_minutes <= 30 && cart.items.length);
assert.ok(
  cart.items.every(
    (d) =>
      d.spice_level >= 4 &&
      d.veg_type === "veg" &&
      !d.allergens.includes("peanut"),
  ),
);
console.log(
  cart.items.map((d) => d.name).join(", "),
  "₹" + cart.total,
  cart.eta_minutes + " min",
);
await chat("no");
const { orders } = await (await fetch(base + "orders", { headers })).json();
assert.equal(orders.length, 0);
console.log("Preview verified. No order placed.");

if (process.argv.includes("--voice")) {
  const audio = await fetch(base + "voice/speak", {
    method: "POST",
    headers,
    body: JSON.stringify({
      text: "One masala dosa please.",
      language: "en-IN",
    }),
  });
  assert.ok(audio.ok, "Sarvam voice synthesis failed: HTTP " + audio.status);
  const wav = Buffer.from(await audio.arrayBuffer());
  assert.equal(wav.subarray(0, 4).toString(), "RIFF", "Expected WAV audio");
  const transcript = await fetch(base + "voice/listen", {
    method: "POST",
    headers: { ...headers, "content-type": "audio/wav" },
    body: wav,
  });
  assert.ok(
    transcript.ok,
    "Sarvam transcription failed: HTTP " + transcript.status,
  );
  const result = await transcript.json();
  assert.ok(result.text?.trim(), "Sarvam returned an empty transcript");
  console.log("Voice round trip (TTS → STT):", result.text);
}
