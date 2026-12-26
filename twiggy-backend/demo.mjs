const base = (process.env.BASE_URL || "http://127.0.0.1:3000") + "/api";
let token;
async function request(path, body) {
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await res.json();
  if (!res.ok) throw Error(JSON.stringify(result));
  return result;
}
token = (
  await request("/eval/token", {
    city: "Bengaluru",
    diet: "veg",
    allergens: ["peanut"],
    budget: 300,
  })
).token;
const { restaurants } = await request(
  "/restaurants?min_spice=4&max_eta=30&max_price=299",
);
const dish = restaurants
  .flatMap((r) => r.dishes)
  .sort((a, b) => a.eta_minutes - b.eta_minutes)[0];
if (!dish) throw Error("No matching dish");
await request("/cart/items", {
  dish_id: dish.id,
  max_total: 299,
  min_spice: 4,
  max_eta: 30,
});
const preview = await request("/orders/preview", {});
console.log(JSON.stringify(preview, null, 2));
console.log("Stopped at preview. No order placed.");
