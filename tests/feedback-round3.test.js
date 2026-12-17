/* eslint-env node */
// Client feedback round 3: quick search chips (Flow Pack, Glow, Colour), full-size product
// image, "Phase out" label.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_QUICK_FILTERS,
  matchesQuickFilter,
  parseQuickFilters,
  phaseOutTagSetting,
  productLabels,
  quickFilterCounts,
  tagIs,
  tagMentions,
  textHasTerm,
} from "../app/lib/quick-filters.js";
import { filterProducts } from "../app/lib/catalog-filter.js";
import { readConfig } from "../app/lib/config.server.js";
import { timeText } from "../app/lib/money.js";
import { STORE_PRODUCTS_QUERY, PUBLICATION_PRODUCTS_QUERY, normalizeProduct } from "../app/lib/catalog.server.js";
import { buildProductQuery, loadProductDetail, normalizeVariant } from "../app/lib/product-detail.server.js";

const p = (id, title, extra = {}) => ({ id, title, handle: title.toLowerCase(), productType: "Pacifier", vendor: "BIBS", tags: [], category: "", ...extra });

test("tags: exact tag, any case, spaces/dashes ignored, storefront label: prefix allowed", () => {
  assert.equal(tagIs("Qty:Flow Pack", "Qty:Flow Pack"), true);
  assert.equal(tagIs("qty:flow pack", "Qty:Flow Pack"), true);
  assert.equal(tagIs("Qty:Flow-Pack", "Qty:Flow Pack"), true);
  assert.equal(tagIs("Qty:FlowPack", "Qty:Flow Pack"), true);
  assert.equal(tagIs("Glow", "Glow"), true);
  assert.equal(tagIs("glow", "Glow"), true);
  assert.equal(tagIs("label:Glow", "Glow"), true);
  assert.equal(tagIs("Type:Colour", "Type:Colour"), true);
  assert.equal(tagIs("type:colour", "Type:Colour"), true);
  // other tags that only contain the words are not the tag
  assert.equal(tagIs("Qty:2 Pack", "Qty:Flow Pack"), false);
  assert.equal(tagIs("Flow Pack", "Qty:Flow Pack"), false);
  assert.equal(tagIs("Qty:Glow Pack", "Glow"), false);
  assert.equal(tagIs("Glow in the dark", "Glow"), false);
  assert.equal(tagIs("Glowing", "Glow"), false);
  assert.equal(tagIs("Type:Boheme", "Type:Colour"), false);
  assert.equal(tagIs("Colour", "Type:Colour"), false);
  assert.equal(tagIs("Type:Colour Block", "Type:Colour"), false);
  assert.equal(tagIs("", "Glow"), false);
  assert.equal(tagIs("Glow", ""), false);
  assert.equal(tagIs("Phase-out", "Phase out"), true);
  assert.equal(tagIs("PHASEOUT", "Phase out"), true);
  assert.equal(tagIs("label:Phase out", "Phase out"), true);
  assert.equal(tagIs("Phased out", "Phase out"), false);
  assert.equal(tagIs("Phase out soon", "Phase out"), false);
});

test("category text: whole words in the category path", () => {
  assert.equal(textHasTerm("Baby & Toddler > Baby Care > Colour", "Colour"), true);
  assert.equal(textHasTerm("Colour", "colour"), true);
  assert.equal(textHasTerm("Colourful", "colour"), false);
  assert.equal(textHasTerm("", "colour"), false);
  assert.equal(textHasTerm("Colour", ""), false);
});

const products = [
  p("1", "Colour 2 pack Blush", { tags: ["Qty:2 Pack", "Type:Colour", "label:SS26"] }),
  p("2", "Flow Pacifier", { tags: ["Qty:Flow Pack", "Glow"] }),
  p("3", "Glow Pacifier", { tags: ["label:Glow", "Type:Boheme"] }),
  p("4", "Old Pacifier", { tags: ["Phase out", "Glow", "Type:Colour"] }),
  p("5", "Plain Bottle", { tags: ["SS27"], productType: "Bottle" }),
  p("6", "Glow Multipack", { tags: ["Qty:Glow Pack"] }),
  p("7", "Hat", { category: "Apparel > Hats" }),
];

test("quick filters: the three BIBS tags, and category for a filter set up that way", () => {
  const [flow, glow, colour] = DEFAULT_QUICK_FILTERS;
  assert.deepEqual([flow.tag, glow.tag, colour.tag], ["Qty:Flow Pack", "Glow", "Type:Colour"]);
  const ids = (filter) => products.filter((product) => matchesQuickFilter(product, filter)).map((product) => product.id);
  assert.deepEqual(ids(flow), ["2"]);
  assert.deepEqual(ids(glow), ["2", "3", "4"]);
  assert.deepEqual(ids(colour), ["1", "4"]);
  assert.deepEqual(ids({ id: "c", label: "Hats", category: "Hats" }), ["7"]);
  assert.deepEqual(ids({ id: "c", label: "Bottle", category: "Bottle" }), ["5"]);
  assert.equal(matchesQuickFilter(products[0], { id: "x" }), false);
  assert.deepEqual(quickFilterCounts(products, DEFAULT_QUICK_FILTERS), { "q0-flowpack": 1, "q1-glow": 3, "q2-colour": 2 });
});

test("quick filters in the product list: several chips narrow the list (AND), no chip changes nothing", () => {
  const [flow, glow, colour] = DEFAULT_QUICK_FILTERS;
  const ids = (list) => list.map((product) => product.id);
  assert.deepEqual(ids(filterProducts(products, { quick: [] })), ["1", "2", "3", "4", "5", "6", "7"]);
  assert.deepEqual(ids(filterProducts(products, { quick: [glow] })), ["2", "3", "4"]);
  assert.deepEqual(ids(filterProducts(products, { quick: [glow, colour] })), ["4"]);
  assert.deepEqual(ids(filterProducts(products, { quick: [flow, colour] })), []);
  assert.deepEqual(ids(filterProducts(products, { quick: [glow], search: "pacifier", tags: ["Glow"] })), ["2", "4"]);
});

test("QUICK_FILTERS setting: defaults, off, JSON and junk", () => {
  assert.deepEqual(parseQuickFilters(""), DEFAULT_QUICK_FILTERS);
  assert.deepEqual(parseQuickFilters(undefined), DEFAULT_QUICK_FILTERS);
  assert.deepEqual(parseQuickFilters("off"), []);
  assert.deepEqual(parseQuickFilters("[]"), []);
  assert.deepEqual(parseQuickFilters("not json"), DEFAULT_QUICK_FILTERS);
  assert.deepEqual(parseQuickFilters('{"label":"x"}'), DEFAULT_QUICK_FILTERS);
  assert.deepEqual(parseQuickFilters('[{"nothing":1}]'), DEFAULT_QUICK_FILTERS);
  const custom = parseQuickFilters('[{"label":"Glow Up","tag":"Glow"},{"category":"Colour"},{"label":"Both","tag":"a","category":"b"},{"label":"none"}]');
  assert.deepEqual(custom, [
    { id: "q0-glowup", label: "Glow Up", tag: "Glow" },
    { id: "q1-colour", label: "Colour", category: "Colour" },
    { id: "q2-both", label: "Both", tag: "a" },
  ]);
  assert.equal(new Set(custom.map((f) => f.id)).size, custom.length);
  assert.equal(parseQuickFilters(JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ tag: `t${i}` })))).length, 8);
  assert.deepEqual(readConfig({ QUICK_FILTERS: "off" }).quickFilters, []);
  assert.deepEqual(readConfig({}).quickFilters, DEFAULT_QUICK_FILTERS);
});

test("Phase out label: tag setting and label list", () => {
  assert.equal(phaseOutTagSetting(undefined), "Phase out");
  assert.equal(phaseOutTagSetting("  Auslauf "), "Auslauf");
  assert.equal(phaseOutTagSetting("off"), null);
  assert.equal(readConfig({ PHASE_OUT_TAG: "none" }).phaseOutTag, null);
  assert.deepEqual(productLabels(products[3], "Phase out"), [{ id: "phase-out", text: "Phase out" }]);
  assert.deepEqual(productLabels(p("9", "X", { tags: ["label:Phase out"] }), "Phase out"), [{ id: "phase-out", text: "Phase out" }]);
  assert.deepEqual(productLabels(p("9", "X", { tags: ["phase-out"] }), "Phase out"), [{ id: "phase-out", text: "Phase out" }]);
  assert.deepEqual(productLabels(products[0], "Phase out"), []);
  // labels are looser than the quick filters: the tag may have more words around the term
  for (const tag of ["Phase out soon", "label:Phase out", "label:PHASE OUT", "Phase out SS26", "label:Phase-out", "Phase_out", "PHASEOUT", "label:Phaseout"]) {
    assert.deepEqual(productLabels(p("9", "X", { tags: ["SS26", tag] }), "Phase out"), [{ id: "phase-out", text: "Phase out" }], tag);
  }
  for (const tag of ["Phased out", "Phase", "Outphase", "Type:Colour", "label:SS26", "Qty:2 Pack"]) {
    assert.deepEqual(productLabels(p("9", "X", { tags: [tag] }), "Phase out"), [], tag);
  }
  assert.equal(tagMentions("label:Phase out", "Phase out"), true);
  assert.equal(tagMentions("Qty:Glow Pack", "Glow"), true); // looser on purpose: only labels use this
  assert.equal(tagIs("Qty:Glow Pack", "Glow"), false); // quick filters stay exact
  assert.deepEqual(productLabels(products[3], null), []);
  assert.deepEqual(productLabels({ title: "no tags" }, "Phase out"), []);
});

test("catalog: the product category comes with the card; the product window gets a large image", async () => {
  assert.match(STORE_PRODUCTS_QUERY, /category \{ fullName \}/);
  assert.match(PUBLICATION_PRODUCTS_QUERY, /category \{ fullName \}/);
  const node = { id: "P1", title: "A", handle: "a", tags: [], category: { fullName: "Baby > Colour" }, featuredMedia: null, contextualPricing: null };
  assert.equal(normalizeProduct(node).category, "Baby > Colour");
  assert.equal(normalizeProduct({ ...node, category: null }).category, "");

  assert.match(buildProductQuery(0), /large: url\(transform: \{ maxWidth: 1600, maxHeight: 1600 \}\)/);
  const variant = normalizeVariant({ id: "V1", title: "Round", media: { nodes: [{ preview: { image: { url: "https://cdn/s.jpg", large: "https://cdn/l.jpg" } } }] } }, 0);
  assert.equal(variant.image, "https://cdn/s.jpg");
  assert.equal(variant.imageLarge, "https://cdn/l.jpg");
  assert.equal(normalizeVariant({ id: "V2", title: "x" }, 0).imageLarge, null);

  const detail = await loadProductDetail(
    async () => ({
      product: {
        id: "P1", title: "A", handle: "a", status: "ACTIVE", publishedAt: "2026-01-01", hasOnlyDefaultVariant: true,
        featuredMedia: { preview: { image: { url: "https://cdn/s.jpg", large: "https://cdn/l.jpg", altText: "alt" } } },
        variants: { nodes: [], pageInfo: { hasNextPage: false } },
      },
    }),
    { productId: "P1", locationId: "L1", publicationIds: [] },
  );
  assert.equal(detail.image, "https://cdn/s.jpg");
  assert.equal(detail.imageLarge, "https://cdn/l.jpg");
});

test("catalog time shown next to the product count", () => {
  assert.equal(timeText(null), "");
  assert.equal(timeText("not a date"), "");
  assert.match(timeText("2026-12-17T10:05:00Z"), /^\d{1,2}[:.]\d{2}(\s?[AP]M)?$/i);
});
