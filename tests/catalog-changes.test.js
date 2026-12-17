/* eslint-env node */
// A cached catalog is read again early only when something the list shows changed in Shopify.
import test from "node:test";
import assert from "node:assert/strict";
import { CHANGES_QUERY, cardFieldsDiffer, catalogHasChanged, createChangeDetector } from "../app/lib/catalog-changes.server.js";

const FETCHED = "2026-12-17T10:00:00.000Z";
const card = (id, extra = {}) => ({ id, title: `Product ${id}`, handle: `product-${id}`, productType: "Pacifier", vendor: "BIBS", tags: ["SS27", "Glow"], category: "", ...extra });
const node = (id, extra = {}) => ({ id, title: `Product ${id}`, handle: `product-${id}`, productType: "Pacifier", vendor: "BIBS", tags: ["Glow", "SS27"], status: "ACTIVE", createdAt: "2025-01-01T00:00:00Z", category: null, ...extra });
const catalog = { fetchedAt: FETCHED, products: [card("1"), card("2")] };
const answer = (nodes, hasNextPage = false) => async () => ({ products: { nodes, pageInfo: { hasNextPage } } });

test("what counts as a change of a card", () => {
  assert.equal(cardFieldsDiffer(card("1"), node("1")), false); // same fields, tags in another order
  assert.equal(cardFieldsDiffer(card("1"), node("1", { tags: ["glow", "ss27"] })), false); // case only
  assert.equal(cardFieldsDiffer(card("1"), node("1", { tags: ["Glow", "SS27", "Phase out"] })), true);
  assert.equal(cardFieldsDiffer(card("1"), node("1", { tags: ["Glow"] })), true);
  assert.equal(cardFieldsDiffer(card("1"), node("1", { title: "New name" })), true);
  assert.equal(cardFieldsDiffer(card("1"), node("1", { handle: "new" })), true);
  assert.equal(cardFieldsDiffer(card("1"), node("1", { productType: "Bottle" })), true);
  assert.equal(cardFieldsDiffer(card("1"), node("1", { vendor: "Other" })), true);
  assert.equal(cardFieldsDiffer(card("1", { category: "A > B" }), node("1", { category: { fullName: "A > B" } })), false);
  assert.equal(cardFieldsDiffer(card("1", { category: "A > B" }), node("1", { category: { fullName: "A > C" } })), true);
  assert.equal(cardFieldsDiffer(card("1", { productType: undefined }), node("1", { productType: "" })), false);
});

test("catalog check: stock-only changes and unknown products do not reload, real changes do", async () => {
  assert.equal(await catalogHasChanged(answer([]), catalog), false); // nothing changed
  assert.equal(await catalogHasChanged(answer([node("1")]), catalog), false); // an order touched product 1 (stock), card the same
  assert.equal(await catalogHasChanged(answer([node("9")]), catalog), false); // an old product of another catalog
  assert.equal(await catalogHasChanged(answer([node("9", { status: "DRAFT" })]), catalog), false);
  assert.equal(await catalogHasChanged(answer([node("1", { tags: ["Glow", "SS27", "Phase out"] })]), catalog), true); // tag added
  assert.equal(await catalogHasChanged(answer([node("2", { title: "Renamed" })]), catalog), true);
  assert.equal(await catalogHasChanged(answer([node("2", { status: "ARCHIVED" })]), catalog), true); // left the catalog
  assert.equal(await catalogHasChanged(answer([node("9", { createdAt: "2026-12-17T10:05:00Z" })]), catalog), true); // brand-new product
  assert.equal(await catalogHasChanged(answer([node("9", { createdAt: "2026-12-17T10:05:00Z", status: "DRAFT" })]), catalog), false);
  assert.equal(await catalogHasChanged(answer([], true), catalog), true); // too many changes to compare
  assert.equal(await catalogHasChanged(async () => ({ products: null }), catalog), false);
  assert.equal(await catalogHasChanged(answer([node("1", { title: "x" })]), { ...catalog, fetchedAt: "junk" }), false);
});

test("catalog check: asks only for products changed after the catalog was read (with a safety margin)", async () => {
  let seen = null;
  await catalogHasChanged(async (query, variables) => { seen = { query, variables }; return { products: { nodes: [], pageInfo: { hasNextPage: false } } }; }, catalog);
  assert.equal(seen.query, CHANGES_QUERY);
  assert.match(CHANGES_QUERY, /sortKey: UPDATED_AT/);
  assert.equal(seen.variables.query, "updated_at:>'2026-12-17T09:58:00.000Z'"); // 2 minutes before 10:00
});

test("change detector: not for a young catalog, one question per half minute, errors keep the cache", async () => {
  let time = Date.parse(FETCHED);
  let asked = 0;
  const graphql = async () => { asked += 1; return { products: { nodes: [node("1", { title: "Renamed" })], pageInfo: { hasNextPage: false } } }; };
  const detector = createChangeDetector({ minAgeSeconds: 60, now: () => time });
  const check = () => detector.isOutdated({ key: "shop|loc", graphql, catalog });

  time += 30_000;
  assert.equal(await check(), false);
  assert.equal(asked, 0, "30 s old: used as is");

  time += 31_000; // 61 s old
  assert.equal(await check(), true);
  assert.equal(await check(), true);
  assert.equal(asked, 1, "the second page open within 30 s reuses the answer");

  time += 31_000;
  assert.equal(await check(), true);
  assert.equal(asked, 2, "after 30 s it asks again");

  const other = await detector.isOutdated({ key: "shop|other", graphql, catalog });
  assert.equal(other, true);
  assert.equal(asked, 3, "another location is its own question");

  const failing = createChangeDetector({ minAgeSeconds: 60, now: () => time });
  assert.equal(await failing.isOutdated({ key: "k", graphql: async () => { throw new Error("Shopify is down"); }, catalog }), false);
  assert.equal(await createChangeDetector({ minAgeSeconds: 0, now: () => time }).isOutdated({ key: "k", graphql, catalog }), false);
  assert.equal(await createChangeDetector({ minAgeSeconds: 60 }).isOutdated({ key: "k", graphql, catalog: { products: [] } }), false);
});
