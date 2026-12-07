// Collections: loading (server) and matching/filtering (browser).
import test from "node:test";
import assert from "node:assert/strict";
import { loadCollectionProducts, loadCollections, normalizeCollection } from "../app/lib/collections.server.js";
import { filterProducts, matchCollections } from "../app/lib/catalog-filter.js";

const gid = (n) => `gid://shopify/Product/${n}`;
const col = (n, title, count = 5) => ({ id: `gid://shopify/Collection/${n}`, title, handle: title.toLowerCase(), productsCount: { count } });

test("collections: all pages, published only, empty collections left out", async () => {
  const calls = [];
  const pages = [
    { collections: { nodes: [col(1, "AW26"), col(2, "Empty", 0)], pageInfo: { hasNextPage: true, endCursor: "c1" } } },
    { collections: { nodes: [col(3, "SS27")], pageInfo: { hasNextPage: false, endCursor: null } } },
  ];
  const graphql = async (query, variables) => {
    calls.push({ query, variables });
    return pages[calls.length - 1];
  };
  const result = await loadCollections(graphql);
  assert.deepEqual(
    result.collections.map((c) => c.title),
    ["AW26", "SS27"],
  );
  assert.equal(result.truncated, false);
  assert.deepEqual(
    calls.map((c) => c.variables.after),
    [null, "c1"],
  );
  assert.match(calls[0].query, /published_status:published/);
  assert.equal(normalizeCollection({ id: "x" }), null);
  assert.equal(normalizeCollection({ id: "x", title: "T" }).productsCount, null);
});

test("collections: list stops at the maximum", async () => {
  const graphql = async () => ({
    collections: { nodes: [col(1, "A"), col(2, "B")], pageInfo: { hasNextPage: true, endCursor: "next" } },
  });
  const result = await loadCollections(graphql, { maxCollections: 3 });
  assert.equal(result.collections.length, 3);
  assert.equal(result.truncated, true);
});

test("collection products: numeric IDs over pages, maximum, not found", async () => {
  const pages = [
    { collection: { id: "c", title: "SS27", products: { nodes: [{ id: gid(1) }, { id: gid(2) }], pageInfo: { hasNextPage: true, endCursor: "p1" } } } },
    { collection: { id: "c", title: "SS27", products: { nodes: [{ id: gid(3) }], pageInfo: { hasNextPage: false, endCursor: null } } } },
  ];
  let call = 0;
  const all = await loadCollectionProducts(async () => pages[call++], "c");
  assert.deepEqual(all, { id: "c", title: "SS27", productIds: ["1", "2", "3"], truncated: false });

  call = 0;
  const capped = await loadCollectionProducts(async () => pages[call++], "c", { maxProducts: 2 });
  assert.deepEqual(capped.productIds, ["1", "2"]);
  assert.equal(capped.truncated, true);

  await assert.rejects(
    loadCollectionProducts(async () => ({ collection: null }), "c"),
    (error) => error.code === "not_found",
  );
});

test("collection names in the search", () => {
  const list = [
    { id: "a", title: "SS27 Kids" },
    { id: "b", title: "SS27" },
    { id: "c", title: "AW-26" },
    { id: "d", title: "Pacifiers" },
    { id: "e", title: "Summer classics" },
  ];
  assert.deepEqual(
    matchCollections(list, "ss27").map((c) => c.id),
    ["b", "a"],
  );
  assert.deepEqual(
    matchCollections(list, "aw26").map((c) => c.id),
    ["c"],
  );
  assert.deepEqual(
    matchCollections(list, "pacif").map((c) => c.id),
    ["d"],
  );
  assert.deepEqual(matchCollections(list, "ss"), []); // too short
  assert.deepEqual(matchCollections(list, "classic summer").map((c) => c.id), ["e"]);
  assert.deepEqual(matchCollections(list, "ss27 kids").map((c) => c.id), ["a"]);
  assert.deepEqual(matchCollections(list, "mer"), []); // must start a word
  assert.equal(matchCollections(list, "s", 3).length, 0);
});

test("filters: collection filter and collection search hits", () => {
  const products = [
    { id: gid(1), title: "Pacifier Rose", tags: ["SS27"], productType: "Pacifier" },
    { id: gid(2), title: "Bottle Sage", tags: [], productType: "Bottle" },
    { id: gid(3), title: "Teether Blush", tags: [], productType: "Teether" },
  ];
  const ids = (list) => list.map((p) => p.id);

  // Collection filter: only products in the chosen collection (and in the catalog).
  assert.deepEqual(ids(filterProducts(products, { inCollection: new Set([gid(2), gid(3), gid(99)]) })), [gid(2), gid(3)]);
  assert.deepEqual(ids(filterProducts(products, { inCollection: [gid(2)], productType: "Teether" })), []);
  assert.deepEqual(ids(filterProducts(products, { inCollection: null })), ids(products));

  // Search "ss27": tag hit + products of the matching collection.
  assert.deepEqual(ids(filterProducts(products, { search: "ss27" })), [gid(1)]);
  assert.deepEqual(ids(filterProducts(products, { search: "ss27", collectionMatches: new Set([gid(3)]) })), [gid(1), gid(3)]);
  // Other filters still apply to collection hits.
  assert.deepEqual(ids(filterProducts(products, { search: "ss27", collectionMatches: [gid(3)], productType: "Pacifier" })), [gid(1)]);
});
