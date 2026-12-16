/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { fixQuantity, normalizeRule, quantityProblem, ruleText, stepQuantity, unitPriceFor } from "../app/lib/quantity.js";
import {
  addLines,
  addRecent,
  cartLinesForServer,
  cartSummary,
  emptyCart,
  lineFromVariant,
  linesByProduct,
  priceDifferences,
  readCart,
  readRecent,
  setLineQuantity,
  unitsByProduct,
  writeCart,
} from "../app/lib/cart.js";
import { buildDraftInput, calculateDraft, cleanLines, createDraft, toMailingAddress } from "../app/lib/draft-order.server.js";

const V = (n) => `gid://shopify/ProductVariant/${n}`;

test("quantity rules: fix, step, problems and text", () => {
  const rule = { minimum: 6, increment: 6, maximum: 60 };
  assert.deepEqual(normalizeRule(null), { minimum: 1, increment: 1, maximum: null });
  assert.equal(fixQuantity(0, rule), 0);
  assert.equal(fixQuantity(1, rule), 6);
  assert.equal(fixQuantity(13, rule), 18);
  assert.equal(fixQuantity(100, rule), 60);
  assert.equal(stepQuantity(0, rule, 1), 6);
  assert.equal(stepQuantity(6, rule, 1), 12);
  assert.equal(stepQuantity(60, rule, 1), 60);
  assert.equal(stepQuantity(6, rule, -1), 0);
  assert.equal(stepQuantity(18, rule, -1), 12);
  assert.equal(stepQuantity(3, {}, 1), 4);
  assert.equal(quantityProblem(3, rule), "Minimum 6");
  assert.equal(quantityProblem(66, rule), "Maximum 60");
  assert.equal(quantityProblem(9, rule), "Steps of 6");
  assert.equal(quantityProblem(12, rule), null);
  assert.equal(quantityProblem(0, rule), null);
  assert.equal(ruleText(rule), "Min 6 · steps of 6 · max 60");
  assert.equal(ruleText({}), "");
  assert.equal(ruleText({ increment: 3, minimum: 3 }), "Min 3 · steps of 3");
});

test("volume price breaks", () => {
  const breaks = [
    { minimumQuantity: 24, price: 4 },
    { minimumQuantity: 48, price: 3.5 },
  ];
  assert.equal(unitPriceFor(5, breaks, 12), 5);
  assert.equal(unitPriceFor(5, breaks, 24), 4);
  assert.equal(unitPriceFor(5, breaks, 100), 3.5);
  assert.equal(unitPriceFor(null, [], 3), null);
});

const product = { id: "gid://shopify/Product/1", title: "Pacifier", singleVariant: false, image: "p.jpg" };
const variant = (n, extra = {}) => ({
  id: V(n),
  title: `Colour ${n}`,
  sku: `S${n}`,
  image: null,
  price: 5,
  currency: "EUR",
  rule: { minimum: 6, increment: 6, maximum: null },
  priceBreaks: [{ minimumQuantity: 24, price: 4 }],
  ...extra,
});

test("cart: set, remove, add lines, summary and grouping", () => {
  let cart = emptyCart();
  cart = setLineQuantity(cart, lineFromVariant(product, variant(1)), 12);
  cart = setLineQuantity(cart, lineFromVariant(product, variant(2)), 24);
  cart = setLineQuantity(cart, lineFromVariant({ ...product, id: "gid://shopify/Product/2", title: "Bottle" }, variant(3, { rule: {} })), 1);
  assert.equal(cart.lines[V(1)].image, "p.jpg");
  assert.equal(cart.lines[V(1)].variantTitle, "Colour 1");

  const summary = cartSummary(cart);
  assert.equal(summary.lineCount, 3);
  assert.equal(summary.units, 37);
  assert.equal(summary.subtotal, 12 * 5 + 24 * 4 + 5);
  assert.equal(summary.currency, "EUR");
  assert.equal(summary.problems, 0);

  cart = setLineQuantity(cart, { ...cart.lines[V(1)] }, 7);
  assert.equal(cartSummary(cart).problems, 1);
  cart = setLineQuantity(cart, cart.lines[V(1)], 0);
  assert.equal(cart.lines[V(1)], undefined);

  cart = addLines(cart, [{ ...lineFromVariant(product, variant(2)), quantity: 5 }]);
  assert.equal(cart.lines[V(2)].quantity, 30); // 24 + 5 → next valid step of 6

  assert.deepEqual(unitsByProduct(cart), { "gid://shopify/Product/1": 30, "gid://shopify/Product/2": 1 });
  assert.deepEqual(linesByProduct(cart).map((g) => [g.productTitle, g.lines.length]), [
    ["Pacifier", 1],
    ["Bottle", 1],
  ]);
  assert.deepEqual(cartLinesForServer(cart).map((l) => l.quantity).sort(), [1, 30]);

  // Single-variant products have no variant title.
  assert.equal(lineFromVariant({ ...product, singleVariant: true }, variant(9)).variantTitle, null);
  // Junk lines are refused.
  assert.equal(setLineQuantity(emptyCart(), { variantId: "nope" }, 3).lines.nope, undefined);
});

test("cart storage: round trip, broken data, empty cart removed", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  let cart = setLineQuantity(emptyCart(), lineFromVariant(product, variant(1)), 6);
  cart = { ...cart, contactId: "CC1", note: "Hi" };
  writeCart(storage, "k", cart);
  assert.deepEqual(readCart(storage, "k").lines[V(1)].quantity, 6);
  assert.equal(readCart(storage, "k").contactId, "CC1");
  writeCart(storage, "k", emptyCart());
  assert.equal(store.has("k"), false);
  store.set("bad", "{not json");
  assert.deepEqual(readCart(storage, "bad"), emptyCart());
  store.set("odd", JSON.stringify({ lines: { a: { variantId: "x", quantity: 2 }, b: { variantId: V(5), quantity: -1 } } }));
  assert.deepEqual(readCart(storage, "odd").lines, {});

  const recent = addRecent(addRecent([], { locationId: "L1", companyName: "A" }), { locationId: "L2", companyName: "B" });
  assert.deepEqual(addRecent(recent, { locationId: "L1", companyName: "A" }).map((r) => r.locationId), ["L1", "L2"]);
  store.set("recent", JSON.stringify([{ locationId: "L1" }, null, { x: 1 }]));
  assert.equal(readRecent(storage, "recent").length, 1);
});

test("price differences between the app and Shopify's calculation", () => {
  let cart = setLineQuantity(emptyCart(), lineFromVariant(product, variant(1)), 24);
  cart = setLineQuantity(cart, lineFromVariant(product, variant(2)), 6);
  const differences = priceDifferences(cart, [
    { variantId: V(1), unitPrice: 4 },
    { variantId: V(2), unitPrice: 5.5 },
    { variantId: V(99), unitPrice: 1 },
  ]);
  assert.deepEqual(differences, [{ variantId: V(2), title: "Pacifier – Colour 2", expected: 5, actual: 5.5 }]);
});

const location = {
  id: "gid://shopify/CompanyLocation/1",
  company: { id: "gid://shopify/Company/1", name: "Baby Shop" },
  currency: "EUR",
  contacts: [{ id: "gid://shopify/CompanyContact/7", name: "Anna" }],
  shippingAddress: { address1: "Street 1", city: "Oslo", zip: "0150", countryCode: "NO", companyName: "Baby Shop", zoneCode: null, recipient: "Anna B" },
  billingAddress: null,
};

test("draft lines are validated and merged", () => {
  assert.deepEqual(cleanLines([{ variantId: V(1), quantity: 2 }, { variantId: V(1), quantity: 4 }, { variantId: V(2), quantity: 1 }]), [
    { variantId: V(1), quantity: 6 },
    { variantId: V(2), quantity: 1 },
  ]);
  assert.throws(() => cleanLines([]), (e) => e.code === "invalid");
  assert.throws(() => cleanLines("x"), (e) => e.code === "invalid");
  assert.throws(() => cleanLines([{ variantId: "gid://shopify/Product/1", quantity: 1 }]), (e) => e.code === "invalid");
  assert.throws(() => cleanLines([{ variantId: V(1), quantity: 1.5 }]), (e) => e.code === "invalid");
  assert.throws(() => cleanLines([{ variantId: V(1), quantity: 0 }]), (e) => e.code === "invalid");
});

test("draft input: purchasing entity, no prices, addresses, tag, PO and note", () => {
  const input = buildDraftInput({
    location,
    contactId: "gid://shopify/CompanyContact/7",
    lines: [{ variantId: V(1), quantity: 12 }],
    note: "  Deliver in March  ",
    poNumber: " PO-1 ",
    tag: "sales-rep-app",
  });
  assert.deepEqual(input.purchasingEntity, {
    purchasingCompany: {
      companyId: "gid://shopify/Company/1",
      companyContactId: "gid://shopify/CompanyContact/7",
      companyLocationId: "gid://shopify/CompanyLocation/1",
    },
  });
  assert.deepEqual(input.lineItems, [{ variantId: V(1), quantity: 12 }]);
  assert.equal(input.presentmentCurrencyCode, "EUR");
  assert.equal(input.note, "Deliver in March");
  assert.equal(input.poNumber, "PO-1");
  assert.deepEqual(input.tags, ["sales-rep-app"]);
  assert.deepEqual(input.shippingAddress, { address1: "Street 1", city: "Oslo", zip: "0150", countryCode: "NO", company: "Baby Shop", lastName: "Anna B" });
  assert.deepEqual(input.billingAddress, input.shippingAddress);

  const bare = buildDraftInput({ location: { ...location, shippingAddress: null, currency: null }, contactId: location.contacts[0].id, lines: [{ variantId: V(1), quantity: 1 }] });
  assert.equal(bare.shippingAddress, undefined);
  assert.equal(bare.presentmentCurrencyCode, undefined);
  assert.equal(bare.note, undefined);

  assert.throws(() => buildDraftInput({ location, contactId: "someone-else", lines: [{ variantId: V(1), quantity: 1 }] }), (e) => e.code === "invalid");
  assert.equal(toMailingAddress({ address1: "x" }), null);
});

test("calculate and create read Shopify's answer, userErrors are reported", async () => {
  const money = (amount) => ({ presentmentMoney: { amount: String(amount), currencyCode: "EUR" } });
  const calc = await calculateDraft(
    async () => ({
      draftOrderCalculate: {
        calculatedDraftOrder: {
          presentmentCurrencyCode: "EUR",
          taxesIncluded: false,
          totalQuantityOfLineItems: 12,
          subtotalPriceSet: money(48),
          totalDiscountsSet: money(0),
          totalShippingPriceSet: money(0),
          totalTaxSet: money(12),
          totalPriceSet: money(60),
          lineItems: [{ quantity: 12, variant: { id: V(1) }, originalUnitPriceSet: money(5), approximateDiscountedUnitPriceSet: money(4), discountedTotalSet: money(48) }],
          warnings: [{ message: "Discount not applied" }],
          alerts: [],
        },
        userErrors: [],
      },
    }),
    {},
  );
  assert.equal(calc.total, 60);
  assert.equal(calc.tax, 12);
  assert.deepEqual(calc.lines[0], { variantId: V(1), quantity: 12, originalUnitPrice: 5, unitPrice: 4, total: 48 });
  assert.deepEqual(calc.warnings, ["Discount not applied"]);

  await assert.rejects(
    calculateDraft(async () => ({ draftOrderCalculate: { calculatedDraftOrder: null, userErrors: [{ field: ["lineItems"], message: "Variant not available" }] } }), {}),
    /lineItems: Variant not available/,
  );

  const draft = await createDraft(
    async () => ({ draftOrderCreate: { draftOrder: { id: "gid://shopify/DraftOrder/5", legacyResourceId: "5", name: "#D5", totalPriceSet: money(60) }, userErrors: [] } }),
    {},
  );
  assert.deepEqual(draft, { id: "gid://shopify/DraftOrder/5", legacyId: "5", name: "#D5", total: 60, currency: "EUR", shipping: null, warning: null });
});
