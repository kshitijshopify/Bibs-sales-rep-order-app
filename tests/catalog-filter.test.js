/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { allTags, filterProducts, normalizeText, productTypes, seasonOf, seasonTags, sortProducts } from "../app/lib/catalog-filter.js";
import { buildSkuQuery } from "../app/lib/sku-search.server.js";

const p = (id, title, extra = {}) => ({
  id,
  title,
  handle: title.toLowerCase().replace(/\s+/g, "-"),
  productType: "Pacifier",
  vendor: "BIBS",
  tags: [],
  createdAt: "2026-01-01T00:00:00Z",
  minPrice: 5,
  ...extra,
});

const products = [
  p("1", "Colour Pacifier", { tags: ["SS27", "label:Trending"], createdAt: "2026-06-01T00:00:00Z", minPrice: 4 }),
  p("2", "Bottle Complete", { tags: ["AW26"], productType: "Bottle", minPrice: 9 }),
  p("3", "Supreme Pacifier", { tags: ["SS26"], createdAt: "2025-01-01T00:00:00Z", minPrice: null }),
  p("4", "Pacifier Clip Søt", { tags: ["ss27"], productType: "Accessories", minPrice: 2 }),
];

test("season tags: detected and newest season first", () => {
  assert.deepEqual(seasonOf("SS27"), { code: "SS", year: 27, rank: 1 });
  assert.deepEqual(seasonOf("aw-2026"), { code: "AW", year: 26, rank: 3 });
  assert.equal(seasonOf("label:SS27"), null);
  assert.equal(seasonOf("Summer"), null);
  assert.deepEqual(seasonTags(products), ["SS27", "AW26", "SS26"]);
});

test("tags and product types lists", () => {
  assert.deepEqual(allTags(products).map((t) => `${t.tag}:${t.count}`), ["AW26:1", "label:Trending:1", "SS26:1", "SS27:1", "ss27:1"]);
  assert.deepEqual(productTypes(products), ["Accessories", "Bottle", "Pacifier"]);
});

test("search: every word must match title, tags, type or handle; accents ignored", () => {
  const ids = (list) => list.map((x) => x.id);
  assert.equal(normalizeText("Søt Café"), "søt cafe");
  assert.deepEqual(ids(filterProducts(products, { search: "pacifier" })), ["1", "3", "4"]);
  assert.deepEqual(ids(filterProducts(products, { search: "pacifier ss27" })), ["1", "4"]);
  assert.deepEqual(ids(filterProducts(products, { search: "bottle" })), ["2"]);
  assert.deepEqual(ids(filterProducts(products, { search: "trending" })), ["1"]);
  assert.deepEqual(ids(filterProducts(products, { search: "sot" })), []);
  assert.deepEqual(ids(filterProducts(products, { search: "søt" })), ["4"]);
  assert.deepEqual(ids(filterProducts(products, { search: "AB-123", skuMatches: ["2"] })), ["2"]);
});

test("filters: tags (any, case-insensitive), type, previously ordered", () => {
  const ids = (list) => list.map((x) => x.id);
  assert.deepEqual(ids(filterProducts(products, { tags: ["SS27"] })), ["1", "4"]);
  assert.deepEqual(ids(filterProducts(products, { tags: ["SS27", "AW26"] })), ["1", "2", "4"]);
  assert.deepEqual(ids(filterProducts(products, { productType: "Bottle" })), ["2"]);
  const history = { products: { 3: { orders: 1 } } };
  assert.deepEqual(ids(filterProducts(products, { onlyOrdered: true, history })), ["3"]);
  assert.deepEqual(ids(filterProducts(products, { onlyOrdered: true, history: null })), []);
});

test("sorting: previously ordered first (most orders, then most recent), then A–Z", () => {
  const ids = (list) => list.map((x) => x.id);
  const history = {
    products: {
      2: { orders: 1, lastOrderedAt: "2026-11-01" },
      3: { orders: 3, lastOrderedAt: "2026-01-01" },
      4: { orders: 1, lastOrderedAt: "2026-12-01" },
    },
  };
  assert.deepEqual(ids(sortProducts(products, "ordered", history)), ["3", "4", "2", "1"]);
  assert.deepEqual(ids(sortProducts(products, "ordered", null)), ["2", "1", "4", "3"]);
  assert.deepEqual(ids(sortProducts(products, "newest")), ["1", "2", "4", "3"]);
  assert.deepEqual(ids(sortProducts(products, "price_asc")), ["4", "1", "2", "3"]);
  assert.deepEqual(ids(sortProducts(products, "price_desc")), ["2", "1", "4", "3"]);
  assert.deepEqual(ids(products), ["1", "2", "3", "4"], "the input list is not changed");
});

test("SKU search query", () => {
  assert.equal(buildSkuQuery("ab"), null);
  assert.equal(buildSkuQuery("  5713795 "), "sku:5713795*");
  assert.equal(buildSkuQuery('AB-12"3'), "sku:AB-123*");
  assert.equal(buildSkuQuery("---"), null);
});
