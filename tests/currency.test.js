// Order currency: DK customers in DKK, everyone else in EUR.
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CURRENCY_RULES, mainPriceCurrency, orderCurrencyFor, parseCurrencyRules } from "../app/lib/currency.js";
import { mergeCompanyResults } from "../app/lib/companies.server.js";
import { calculateDraft, createDraft } from "../app/lib/draft-order.server.js";
import { emptyCart, priceDifferences, setLineQuantity } from "../app/lib/cart.js";

test("order currency by country: DK → DKK, all others → EUR", () => {
  assert.equal(orderCurrencyFor({ countryCode: "DK", locationCurrency: "EUR" }), "DKK");
  assert.equal(orderCurrencyFor({ countryCode: "dk" }), "DKK");
  for (const country of ["SE", "NO", "FI", "DE", "NL", "IS"]) assert.equal(orderCurrencyFor({ countryCode: country, locationCurrency: "SEK" }), "EUR");
  // No address: Shopify's location currency decides only when it is DKK.
  assert.equal(orderCurrencyFor({ locationCurrency: "DKK" }), "DKK");
  assert.equal(orderCurrencyFor({ locationCurrency: "NOK" }), "EUR");
  assert.equal(orderCurrencyFor({}), "EUR");
  assert.equal(orderCurrencyFor({ countryCode: "SE" }, parseCurrencyRules("SE:SEK", "EUR")), "SEK");
  assert.deepEqual(DEFAULT_CURRENCY_RULES, { byCountry: { DK: "DKK" }, fallback: "EUR" });
});

test("customer list shows the order currency", () => {
  const companies = mergeCompanyResults({
    companies: {
      nodes: [
        {
          id: "C1",
          name: "Kids DK",
          locations: {
            nodes: [
              { id: "L1", name: "Aarhus", currency: "EUR", shippingAddress: { city: "Aarhus", countryCode: "DK" } },
              { id: "L2", name: "Malmö", currency: "SEK", shippingAddress: { city: "Malmö", countryCode: "SE" } },
            ],
          },
        },
      ],
    },
  });
  assert.deepEqual(
    companies[0].locations.map((l) => [l.name, l.currency]),
    [
      ["Aarhus", "DKK"],
      ["Malmö", "EUR"],
    ],
  );
});

test("main price currency of the catalog", () => {
  assert.equal(mainPriceCurrency([{ currency: "EUR" }, { currency: "EUR" }, { currency: "DKK" }, {}]), "EUR");
  assert.equal(mainPriceCurrency([]), null);
});

const V = (n) => `gid://shopify/ProductVariant/${n}`;
const money = (amount, currencyCode) => ({ presentmentMoney: { amount: String(amount), currencyCode } });
const calculated = (currency) => ({
  presentmentCurrencyCode: currency,
  taxesIncluded: false,
  totalQuantityOfLineItems: 2,
  subtotalPriceSet: money(74.6, currency),
  totalDiscountsSet: money(0, currency),
  totalShippingPriceSet: money(0, currency),
  totalTaxSet: money(0, currency),
  totalPriceSet: money(74.6, currency),
  lineItems: [{ quantity: 2, variant: { id: V(1) }, originalUnitPriceSet: money(37.3, currency), discountedTotalSet: money(74.6, currency) }],
  warnings: [],
  alerts: [],
});

test("draft in DKK: Shopify's DKK amounts are used", async () => {
  const inputs = [];
  const calc = await calculateDraft(async (query, { input }) => {
    inputs.push(input);
    return { draftOrderCalculate: { calculatedDraftOrder: calculated("DKK"), userErrors: [] } };
  }, { presentmentCurrencyCode: "DKK", lineItems: [] });
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].presentmentCurrencyCode, "DKK");
  assert.equal(calc.currency, "DKK");
  assert.deepEqual(calc.warnings, []);
});

test("draft: a refused currency falls back to Shopify's own currency, with a warning", async () => {
  const inputs = [];
  const graphql = async (query, { input }) => {
    inputs.push(input);
    const refused = input.presentmentCurrencyCode === "DKK";
    const key = /draftOrderCreate/.test(query) ? "draftOrderCreate" : "draftOrderCalculate";
    if (refused) return { [key]: { userErrors: [{ field: ["presentmentCurrencyCode"], message: "Currency is not supported" }] } };
    return key === "draftOrderCreate"
      ? { draftOrderCreate: { draftOrder: { id: "D", legacyResourceId: "1", name: "#D1", totalPriceSet: money(10, "EUR") }, userErrors: [] } }
      : { draftOrderCalculate: { calculatedDraftOrder: calculated("EUR"), userErrors: [] } };
  };
  const calc = await calculateDraft(graphql, { presentmentCurrencyCode: "DKK", lineItems: [] });
  assert.equal(inputs.length, 2);
  assert.equal("presentmentCurrencyCode" in inputs[1], false);
  assert.equal(calc.currency, "EUR");
  assert.match(calc.warnings[0], /did not accept DKK.*in EUR/);

  const draft = await createDraft(graphql, { presentmentCurrencyCode: "DKK", lineItems: [] });
  assert.equal(draft.currency, "EUR");
  assert.match(draft.warning, /did not accept DKK/);

  // Other errors are not retried.
  await assert.rejects(
    calculateDraft(async () => ({ draftOrderCalculate: { userErrors: [{ field: ["lineItems"], message: "Variant not found" }] } }), {
      presentmentCurrencyCode: "DKK",
    }),
    /Variant not found/,
  );
});

test("price check: EUR catalog prices are not compared with a DKK calculation", () => {
  const cart = setLineQuantity(emptyCart(), { variantId: V(1), productId: "P1", productTitle: "Pacifier", price: 5, currency: "EUR", rule: {}, priceBreaks: [] }, 2);
  assert.deepEqual(priceDifferences(cart, [{ variantId: V(1), unitPrice: 37.3 }], "DKK"), []);
  assert.equal(priceDifferences(cart, [{ variantId: V(1), unitPrice: 6 }], "EUR").length, 1);
  assert.equal(priceDifferences(cart, [{ variantId: V(1), unitPrice: 6 }]).length, 1);
});
