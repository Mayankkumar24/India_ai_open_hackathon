import { test } from "node:test";
import assert from "node:assert/strict";
import { search, limits } from "../src/api.ts";
const base = {
  name: "Masala Dosa",
  restaurant: "Dosa Co",
  cuisine: "South Indian",
  price: 272,
  eta_minutes: 22,
  allergens: [],
  veg_type: "veg",
  spice_level: 4,
};
test("strict rupee ceiling and ETA remain independent", () => {
  assert.equal(limits("Within 30 min").max_total, undefined);
  assert.equal(limits("Under ₹300 in 30 minutes").max_total, 299);
  assert.equal(limits("Under ₹300 in 30 minutes").max_eta, 30);
});
test("request limits survive dish selection", () => {
  const s =
    "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian";
  const options = [
    base,
    ...[
      { price: 300 },
      { eta_minutes: 31 },
      { allergens: ["peanut"] },
      { veg_type: "egg" },
      { spice_level: 1 },
    ].map((x) => ({ ...base, ...x })),
  ];
  assert.deepEqual(search(s, options), [base]);
  assert.deepEqual(limits(s).allergens, ["peanut"]);
});
test("ambiguous input needs clarification", () =>
  assert.equal(search("make it two", [base]), null));
test("match cuisine", () =>
  assert.deepEqual(search("South Indian", [base]), [base]));
test("item prices and order ceilings are different", () => {
  assert.equal(limits("Kadhai Paneer which costs ₹272").max_total, undefined);
  assert.equal(limits("within ₹1,000").max_total, 1000);
});
