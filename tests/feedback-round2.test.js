/* eslint-env node */
// Client feedback round 2: filter reset, company link, best selling, default shipping,
// exact prices from the location's price list in the order currency.
import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_OPTION_VALUE, fromOptionValue, toOptionValue } from "../app/lib/select-value.js";
import { companyAdminUrl } from "../app/lib/ids.js";
import { shippingSetting, readConfig } from "../app/lib/config.server.js";
import { calculateDraft, chooseShippingRate, createDraft } from "../app/lib/draft-order.server.js";
import { applySalesRank, collectionIdentifier, loadBestSelling } from "../app/lib/best-selling.server.js";
import { SORT_OPTIONS, hasSalesRank, sortProducts } from "../app/lib/catalog-filter.js";
import {
  applyPriceListToProducts,
  applyPriceListToVariants,
  loadPriceListRanges,
  loadProductPriceListPrices,
  priceListsInOrderCurrency,
} from "../app/lib/price-list.server.js";
import { readCart, emptyCart } from "../app/lib/cart.js";

const P = (n) => `gid://shopify/Product/${n}`;
const V = (n) => `gid://shopify/ProductVariant/${n}`;

// ---- 2. filter reset ----
test("select values: an empty option value survives the Polaris select", () => {
  assert.equal(toOptionValue(""), EMPTY_OPTION_VALUE);
  assert.equal(toOptionValue(null), EMPTY_OPTION_VALUE);
  assert.equal(toOptionValue("Pacifier"), "Pacifier");
  assert.equal(fromOptionValue(EMPTY_OPTION_VALUE), "");
  assert.equal(fromOptionValue("Pacifier"), "Pacifier");
  assert.equal(fromOptionValue(undefined), "");
  assert.notEqual(EMPTY_OPTION_VALUE, "");
});

// ---- 3. company link ----
test("company admin links", () => {
  assert.equal(companyAdminUrl("gid://shopify/Company/12"), "shopify://admin/companies/12");
  assert.equal(companyAdminUrl("gid://shopify/Company/12", "gid://shopify/CompanyLocation/34"), "shopify://admin/companies/12/locations/34");
  assert.equal(companyAdminUrl(null), null);
  assert.equal(companyAdminUrl("junk"), null);
  assert.equal(companyAdminUrl("gid://shopify/Company/12", "junk"), null);
});

// ---- 4. best selling ----
test("best selling: collection identifier, ranking, sorting", async () => {
  assert.deepEqual(collectionIdentifier("All"), { handle: "all" });
  assert.deepEqual(collectionIdentifier("55"), { id: "gid://shopify/Collection/55" });
  assert.deepEqual(collectionIdentifier("gid://shopify/Collection/55"), { id: "gid://shopify/Collection/55" });
  assert.equal(collectionIdentifier("gid://shopify/Product/55"), null);
  assert.equal(collectionIdentifier(" "), null);

  // Two pages, best selling first.
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push(variables);
    if (variables.identifier.handle !== "all-products") return { collectionByIdentifier: null };
    return variables.after
      ? { collectionByIdentifier: { id: "c", title: "All products", products: { nodes: [{ id: P(1) }], pageInfo: { hasNextPage: false } } } }
      : { collectionByIdentifier: { id: "c", title: "All products", products: { nodes: [{ id: P(3) }, { id: P(2) }], pageInfo: { hasNextPage: true, endCursor: "x" } } } };
  };
  const ranking = await loadBestSelling(graphql, null);
  assert.deepEqual(ranking.ids, [P(3), P(2), P(1)]);
  assert.equal(ranking.collection.title, "All products");
  assert.equal(ranking.configured, false);
  assert.deepEqual(calls.map((c) => c.identifier.handle), ["all", "all-products", "all-products"]);

  const missing = await loadBestSelling(async () => ({ collectionByIdentifier: null }), "best");
  assert.equal(missing.ids.length, 0);
  assert.match(missing.error, /not found/);
  const none = await loadBestSelling(async () => ({ collectionByIdentifier: null }), null);
  assert.equal(none.error, undefined);

  const products = applySalesRank(
    [
      { id: P(1), title: "Alpha" },
      { id: P(2), title: "Beta" },
      { id: P(3), title: "Gamma" },
      { id: P(4), title: "Delta" },
    ],
    ranking,
  );
  assert.deepEqual(products.map((p) => p.salesRank), [2, 1, 0, null]);
  assert.equal(hasSalesRank(products), true);
  assert.equal(hasSalesRank([{ id: P(1), salesRank: null }]), false);
  assert.ok(SORT_OPTIONS.some((o) => o.value === "best_selling"));

  assert.deepEqual(sortProducts(products, "best_selling").map((p) => p.title), ["Gamma", "Beta", "Alpha", "Delta"]);
  // Previously ordered first, then the others by best selling (not A–Z).
  const history = { products: { [P(1)]: { orders: 2, lastOrderedAt: "2026-12-01T00:00:00Z" } } };
  assert.deepEqual(sortProducts(products, "ordered", history).map((p) => p.title), ["Alpha", "Gamma", "Beta", "Delta"]);
  // No ranking: A–Z as before.
  const plain = products.map((p) => ({ ...p, salesRank: null }));
  assert.deepEqual(sortProducts(plain, "ordered", history).map((p) => p.title), ["Alpha", "Beta", "Delta", "Gamma"]);
});

// ---- 5. default shipping ----
test("shipping setting from the environment", () => {
  assert.deepEqual(shippingSetting(undefined), { enabled: true, match: "standard" });
  assert.deepEqual(shippingSetting(" fragt "), { enabled: true, match: "fragt" });
  assert.deepEqual(shippingSetting("off"), { enabled: false, match: "" });
  assert.deepEqual(readConfig({ DEFAULT_SHIPPING_RATE: "none" }).defaultShipping, { enabled: false, match: "" });
  assert.equal(readConfig({ BEST_SELLING_COLLECTION: " all " }).bestSellingCollection, "all");
});

const RATES = [
  { handle: "h-express", title: "Danmark - Express", amount: 500 },
  { handle: "h-std", title: "Danmark - Standard fragt (inkl. pakkegebyr 29,- DKK)", amount: 329 },
  { handle: "h-std-big", title: "Standard pallet", amount: 900 },
  { handle: "h-pickup", title: "Afhentning", amount: 0 },
];

test("chooseShippingRate: cheapest standard rate, else cheapest", () => {
  assert.equal(chooseShippingRate(RATES, "standard").handle, "h-std");
  assert.equal(chooseShippingRate(RATES, "STANDARD FRAGT").handle, "h-std");
  assert.equal(chooseShippingRate(RATES, "overnight").handle, "h-pickup");
  assert.equal(chooseShippingRate(RATES, "").handle, "h-pickup");
  assert.equal(chooseShippingRate([], "standard"), null);
  assert.equal(chooseShippingRate([{ handle: "", title: "Standard", amount: 1 }], "standard"), null);
});

const money = (amount, currencyCode = "DKK") => ({ presentmentMoney: { amount: String(amount), currencyCode } });
function calculated({ shipping = 0, shippingLine = null, rates = RATES } = {}) {
  return {
    presentmentCurrencyCode: "DKK",
    taxesIncluded: false,
    totalQuantityOfLineItems: 6,
    subtotalPriceSet: money(239.88),
    totalDiscountsSet: money(0),
    totalShippingPriceSet: money(shipping),
    totalTaxSet: money((239.88 + shipping) * 0.25),
    totalPriceSet: money((239.88 + shipping) * 1.25),
    lineItems: [],
    warnings: [],
    alerts: [],
    shippingLine,
    availableShippingRates: rates.map((r) => ({ handle: r.handle, title: r.title, price: { amount: String(r.amount), currencyCode: "DKK" } })),
  };
}
const INPUT = { lineItems: [{ variantId: V(1), quantity: 6 }], presentmentCurrencyCode: "DKK", shippingAddress: { address1: "Stenbukken 1", countryCode: "DK" } };
const SHIPPING = { enabled: true, match: "standard" };

test("check prices adds the standard rate and its totals", async () => {
  const inputs = [];
  const graphql = async (query, { input }) => {
    inputs.push(input);
    return input.shippingLine
      ? { draftOrderCalculate: { calculatedDraftOrder: calculated({ shipping: 329, shippingLine: { title: "Danmark - Standard fragt", shippingRateHandle: "h-std", originalPriceSet: money(329) } }), userErrors: [] } }
      : { draftOrderCalculate: { calculatedDraftOrder: calculated(), userErrors: [] } };
  };
  const calc = await calculateDraft(graphql, INPUT, { shipping: SHIPPING });
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[1].shippingLine, { shippingRateHandle: "h-std" });
  assert.equal(calc.shipping, 329);
  assert.equal(calc.defaultShipping.title, RATES[1].title);
  assert.equal(calc.shippingLine.handle, "h-std");
  assert.deepEqual(calc.warnings, []);

  // Turned off by the rep: one calculation, no shipping.
  inputs.length = 0;
  const off = await calculateDraft(graphql, INPUT, { shipping: { ...SHIPPING, enabled: false } });
  assert.equal(inputs.length, 1);
  assert.equal(off.defaultShipping, null);

  // No address / no rates: a warning, the prices still come.
  const noAddress = await calculateDraft(graphql, { ...INPUT, shippingAddress: undefined }, { shipping: SHIPPING });
  assert.match(noAddress.warnings[0], /no shipping address/);
  const noRates = await calculateDraft(async () => ({ draftOrderCalculate: { calculatedDraftOrder: calculated({ rates: [] }), userErrors: [] } }), INPUT, { shipping: SHIPPING });
  assert.match(noRates.warnings[0], /no shipping rate/);

  // Rate refused on the second calculation: first calculation + warning.
  const refused = await calculateDraft(
    async (query, { input }) =>
      input.shippingLine
        ? { draftOrderCalculate: { calculatedDraftOrder: null, userErrors: [{ field: ["shippingLine"], message: "Shipping rate expired" }] } }
        : { draftOrderCalculate: { calculatedDraftOrder: calculated(), userErrors: [] } },
    INPUT,
    { shipping: SHIPPING },
  );
  assert.equal(refused.defaultShipping, null);
  assert.match(refused.warnings[0], /could not add the shipping rate/);
});

test("save adds the standard rate; a refused rate still saves the draft", async () => {
  const created = [];
  const draftOrder = (withShipping) => ({
    id: "gid://shopify/DraftOrder/9",
    legacyResourceId: "9",
    name: "#D9",
    totalPriceSet: money(withShipping ? 711.1 : 299.85),
    shippingLine: withShipping ? { title: "Danmark - Standard fragt", originalPriceSet: money(329) } : null,
  });
  const graphql = async (query, { input }) => {
    if (query.includes("draftOrderCalculate")) return { draftOrderCalculate: { calculatedDraftOrder: calculated(), userErrors: [] } };
    created.push(input);
    return { draftOrderCreate: { draftOrder: draftOrder(Boolean(input.shippingLine)), userErrors: [] } };
  };
  const draft = await createDraft(graphql, INPUT, { shipping: SHIPPING });
  assert.deepEqual(created[0].shippingLine, { shippingRateHandle: "h-std" });
  assert.deepEqual(draft.shipping, { title: "Danmark - Standard fragt", amount: 329 });
  assert.equal(draft.total, 711.1);
  assert.equal(draft.warning, null);

  created.length = 0;
  const refused = await createDraft(
    async (query, { input }) => {
      if (query.includes("draftOrderCalculate")) return { draftOrderCalculate: { calculatedDraftOrder: calculated(), userErrors: [] } };
      created.push(input);
      return input.shippingLine
        ? { draftOrderCreate: { draftOrder: null, userErrors: [{ field: ["shippingLine"], message: "Shipping rate is invalid" }] } }
        : { draftOrderCreate: { draftOrder: draftOrder(false), userErrors: [] } };
    },
    INPUT,
    { shipping: SHIPPING },
  );
  assert.equal(created.length, 2);
  assert.equal(refused.shipping, null);
  assert.match(refused.warning, /did not accept the shipping rate/);

  // Other errors are not hidden.
  await assert.rejects(
    createDraft(
      async (query) =>
        query.includes("draftOrderCalculate")
          ? { draftOrderCalculate: { calculatedDraftOrder: calculated(), userErrors: [] } }
          : { draftOrderCreate: { draftOrder: null, userErrors: [{ field: ["lineItems"], message: "Variant not available" }] } },
      INPUT,
      { shipping: SHIPPING },
    ),
    /Variant not available/,
  );
});

test("cart remembers the shipping choice", () => {
  assert.equal(emptyCart().addShipping, true);
  const storage = { getItem: () => JSON.stringify({ lines: {}, addShipping: false }) };
  assert.equal(readCart(storage, "k").addShipping, false);
  assert.equal(readCart({ getItem: () => JSON.stringify({ lines: {} }) }, "k").addShipping, true);
});

// ---- 1. exact prices from the price list in the order currency ----
const DK_LOCATION = {
  currency: "DKK",
  activeCatalogs: [
    { priceListId: "pl-eur", priceListCurrency: "EUR" },
    { priceListId: "pl-dkk", priceListCurrency: "DKK" },
    { priceListId: "pl-dkk2", priceListCurrency: "DKK" },
    { priceListId: null, priceListCurrency: null },
  ],
};

test("price lists in the order currency", () => {
  assert.deepEqual(priceListsInOrderCurrency(DK_LOCATION), ["pl-dkk", "pl-dkk2"]);
  assert.deepEqual(priceListsInOrderCurrency({ ...DK_LOCATION, currency: "SEK" }), []);
  assert.deepEqual(priceListsInOrderCurrency({ currency: null, activeCatalogs: DK_LOCATION.activeCatalogs }), []);
});

test("price list ranges: pages, lowest price per variant, product ranges", async () => {
  const price = (variant, product, amount) => ({ price: { amount: String(amount), currencyCode: "DKK" }, variant: { id: V(variant), product: { id: P(product) } } });
  const pages = {
    "pl-dkk|": { nodes: [price(1, 1, 40), price(2, 1, 55)], pageInfo: { hasNextPage: true, endCursor: "n" } },
    "pl-dkk|n": { nodes: [price(3, 2, 99.95)], pageInfo: { hasNextPage: false } },
    "pl-dkk2|": { nodes: [price(1, 1, 35), price(3, 2, 120)], pageInfo: { hasNextPage: false } },
  };
  const graphql = async (query, { id, after }) => ({ priceList: { id, currency: "DKK", prices: pages[`${id}|${after ?? ""}`] } });
  const ranges = await loadPriceListRanges(graphql, ["pl-dkk", "pl-dkk2"], { currency: "DKK" });
  assert.deepEqual(ranges.products, { [P(1)]: { min: 35, max: 55 }, [P(2)]: { min: 99.95, max: 99.95 } });
  assert.equal(ranges.variants, 3);

  // A price list in another currency is ignored.
  const other = await loadPriceListRanges(async () => ({ priceList: { id: "x", currency: "EUR", prices: pages["pl-dkk|"] } }), ["x"], { currency: "DKK" });
  assert.deepEqual(other.products, {});

  const { covered, missing } = applyPriceListToProducts(
    [
      { id: P(1), minPrice: 5, maxPrice: 7, currency: "EUR" },
      { id: P(3), minPrice: 9, maxPrice: 9, currency: "EUR" },
    ],
    ranges,
  );
  assert.deepEqual(covered, [{ id: P(1), minPrice: 35, maxPrice: 55, currency: "DKK", catalogCurrency: "EUR", fromPriceList: true }]);
  assert.deepEqual(missing.map((p) => p.id), [P(3)]);
});

test("product window: variant prices from the price list", async () => {
  const graphql = async (query, { id, query: search }) => {
    assert.equal(search, "product_id:7");
    return {
      priceList: {
        id,
        currency: "DKK",
        prices: {
          nodes:
            id === "pl-dkk"
              ? [
                  {
                    price: { amount: "40.00" },
                    compareAtPrice: { amount: "50.00" },
                    quantityPriceBreaks: { nodes: [{ minimumQuantity: 24, price: { amount: "36.00" } }] },
                    variant: { id: V(1) },
                  },
                ]
              : [{ price: { amount: "45.00" }, compareAtPrice: null, quantityPriceBreaks: { nodes: [] }, variant: { id: V(1) } }],
        },
      },
    };
  };
  const prices = await loadProductPriceListPrices(graphql, ["pl-dkk", "pl-dkk2"], P(7), { currency: "DKK" });
  assert.deepEqual(prices.get(V(1)), { price: 40, compareAtPrice: 50, priceBreaks: [{ minimumQuantity: 24, price: 36 }] });

  const { variants, missing } = applyPriceListToVariants(
    [
      { id: V(1), price: 5.36, compareAtPrice: null, currency: "EUR", priceBreaks: [] },
      { id: V(2), price: 6, compareAtPrice: null, currency: "EUR", priceBreaks: [] },
      { id: V(3), price: null, compareAtPrice: null, currency: null, priceBreaks: [] },
    ],
    prices,
    "DKK",
  );
  assert.equal(variants[0].price, 40);
  assert.equal(variants[0].currency, "DKK");
  assert.equal(variants[0].catalogPrice, 5.36);
  assert.equal(variants[0].fromPriceList, true);
  assert.equal(variants[1].currency, "EUR");
  assert.deepEqual(missing, [V(2)]);
});
