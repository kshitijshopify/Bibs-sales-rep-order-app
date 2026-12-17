/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { PUBLICATION_PRODUCTS_QUERY, STORE_PRODUCTS_QUERY, loadCatalog, normalizeProduct } from "../app/lib/catalog.server.js";
import { loadOrderHistory, summarizeOrders } from "../app/lib/order-history.server.js";
import { buildProductQuery, loadProductDetail } from "../app/lib/product-detail.server.js";

const LOCATION = "gid://shopify/CompanyLocation/1";

const product = (id, title, extra = {}) => ({
  id,
  title,
  handle: title.toLowerCase(),
  productType: "Pacifier",
  vendor: "BIBS",
  tags: ["SS27"],
  createdAt: "2026-01-01T00:00:00Z",
  hasOnlyDefaultVariant: false,
  variantsCount: { count: 3 },
  featuredMedia: { preview: { image: { url: `https://cdn/${id}.jpg`, altText: null } } },
  publishedInContext: true,
  contextualPricing: { priceRange: { minVariantPrice: { amount: "4.5", currencyCode: "EUR" }, maxVariantPrice: { amount: "6.0", currencyCode: "EUR" } } },
  ...extra,
});

test("normalizeProduct keeps the card fields and the catalog price range", () => {
  assert.deepEqual(normalizeProduct(product("P1", "Colour")), {
    id: "P1",
    title: "Colour",
    handle: "colour",
    productType: "Pacifier",
    vendor: "BIBS",
    tags: ["SS27"],
    category: "",
    createdAt: "2026-01-01T00:00:00Z",
    image: "https://cdn/P1.jpg",
    imageAlt: "Colour",
    variantsCount: 3,
    singleVariant: false,
    minPrice: 4.5,
    maxPrice: 6,
    currency: "EUR",
  });
});

test("catalog: pages through every publication, de-duplicates and applies publishedInContext", async () => {
  const pages = {
    "PubA|": { nodes: [product("P1", "Bottle"), product("P2", "Hidden", { publishedInContext: false })], pageInfo: { hasNextPage: true, endCursor: "c1" } },
    "PubA|c1": { nodes: [product("P3", "Anchor")], pageInfo: { hasNextPage: false, endCursor: null } },
    "PubB|": { nodes: [product("P1", "Bottle"), product("P4", "Clip")], pageInfo: { hasNextPage: false, endCursor: null } },
  };
  const calls = [];
  const graphql = async (query, variables) => {
    assert.equal(query, PUBLICATION_PRODUCTS_QUERY);
    assert.equal(variables.location, LOCATION);
    assert.equal(variables.query, "status:active");
    calls.push(`${variables.publication}|${variables.after ?? ""}`);
    return { publication: { products: pages[`${variables.publication}|${variables.after ?? ""}`] } };
  };
  const { products, meta } = await loadCatalog(graphql, { locationId: LOCATION, visibility: { mode: "publications", publicationIds: ["PubA", "PubB"] } });
  assert.deepEqual(products.map((p) => p.title), ["Anchor", "Bottle", "Clip"]);
  assert.deepEqual(calls.sort(), ["PubA|", "PubA|c1", "PubB|"]);
  assert.equal(meta.mode, "publications");
  assert.equal(meta.hiddenByContext, 1);
  assert.equal(meta.scanned, 5);
});

test("catalog: Online Store products when no catalog has a publication; missing publication is counted", async () => {
  const graphql = async (query, variables) => {
    assert.equal(query, STORE_PRODUCTS_QUERY);
    assert.equal(variables.query, "status:active published_status:published");
    return { products: { nodes: [product("P9", "Store")], pageInfo: { hasNextPage: false } } };
  };
  const { products, meta } = await loadCatalog(graphql, { locationId: LOCATION, visibility: { mode: "online_store", publicationIds: [] } });
  assert.equal(products.length, 1);
  assert.equal(meta.mode, "online_store");

  const missing = await loadCatalog(async () => ({ publication: null }), { locationId: LOCATION, visibility: { mode: "publications", publicationIds: ["Gone"] } });
  assert.equal(missing.products.length, 0);
  assert.equal(missing.meta.missingSources, 1);
});

test("catalog: stops at the product limit", async () => {
  let page = 0;
  const graphql = async () => {
    page += 1;
    return { publication: { products: { nodes: [product(`P${page}a`, `A${page}`), product(`P${page}b`, `B${page}`)], pageInfo: { hasNextPage: true, endCursor: `c${page}` } } } };
  };
  const { products, meta } = await loadCatalog(graphql, { locationId: LOCATION, visibility: { mode: "publications", publicationIds: ["P"] }, maxProducts: 3 });
  assert.equal(products.length, 4);
  assert.equal(meta.truncated, true);
  assert.equal(page, 2);
});

const order = (name, createdAt, lines, extra = {}) => ({ name, createdAt, lines, ...extra });

test("history summary: counts orders per product/variant and the last quantity", () => {
  const summary = summarizeOrders([
    order("#3", "2026-11-01", [
      { productId: "A", variantId: "A1", quantity: 6 },
      { productId: "A", variantId: "A1", quantity: 6 },
      { productId: "A", variantId: "A2", quantity: 3 },
    ]),
    order("#2", "2026-09-01", [{ productId: "A", variantId: "A1", quantity: 24 }, { productId: "B", variantId: "B1", quantity: 0 }]),
    order("#1", "2026-05-01", [{ productId: "C", variantId: "C1", quantity: 1 }]),
  ]);
  assert.equal(summary.orderCount, 3);
  assert.deepEqual(summary.products.A, { orders: 2, quantity: 39, lastOrderedAt: "2026-11-01", lastOrderName: "#3" });
  assert.equal(summary.products.B, undefined);
  assert.deepEqual(summary.variants.A1, { orders: 2, quantity: 36, lastOrderedAt: "2026-11-01", lastQuantity: 12, lastOrderName: "#3" });
  assert.equal(summary.variants.C1.lastQuantity, 1);
  assert.deepEqual(summary.lastOrder, {
    name: "#3",
    createdAt: "2026-11-01",
    lines: [
      { variantId: "A1", productId: "A", quantity: 12 },
      { variantId: "A2", productId: "A", quantity: 3 },
    ],
  });
  assert.equal(summarizeOrders([]).lastOrder, null);
});

test("history loader: skips cancelled orders, reads extra line pages, respects the limit", async () => {
  const lineNode = (p, v, quantity, currentQuantity = quantity) => ({ quantity, currentQuantity, product: { id: p }, variant: { id: v } });
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push(variables);
    if (variables.order) {
      return { order: { lineItems: { nodes: [lineNode("B", "B1", 2)], pageInfo: { hasNextPage: false } } } };
    }
    if (!variables.after) {
      return {
        companyLocation: {
          orders: {
            nodes: [
              { id: "O3", name: "#3", createdAt: "2026-11-01", cancelledAt: null, lineItems: { nodes: [lineNode("A", "A1", 10, 8)], pageInfo: { hasNextPage: true, endCursor: "l1" } } },
              { id: "O2", name: "#2", createdAt: "2026-10-01", cancelledAt: "2026-10-02", lineItems: { nodes: [lineNode("X", "X1", 99)], pageInfo: {} } },
            ],
            pageInfo: { hasNextPage: true, endCursor: "o1" },
          },
        },
      };
    }
    return {
      companyLocation: {
        orders: {
          nodes: [{ id: "O1", name: "#1", createdAt: "2026-09-01", cancelledAt: null, lineItems: { nodes: [lineNode("A", "A1", 5)], pageInfo: {} } }],
          pageInfo: { hasNextPage: true, endCursor: "o2" },
        },
      },
    };
  };
  const history = await loadOrderHistory(graphql, { locationId: LOCATION, maxOrders: 2 });
  assert.equal(history.orderCount, 2);
  assert.equal(history.products.X, undefined);
  assert.equal(history.variants.A1.lastQuantity, 8); // current quantity after edits
  assert.equal(history.variants.B1.quantity, 2);
  assert.equal(history.limitReached, true);
  assert.deepEqual(calls.map((c) => c.first ?? `lines:${c.after}`), [2, "lines:l1", 1]);

  assert.equal((await loadOrderHistory(async () => assert.fail("no call"), { locationId: LOCATION, maxOrders: 0 })).orderCount, 0);
});

const variant = (id, extra = {}) => ({
  id,
  title: `Colour ${id}`,
  sku: `SKU-${id}`,
  availableForSale: true,
  inventoryQuantity: 12,
  inventoryPolicy: "DENY",
  selectedOptions: [{ name: "Colour", value: id }],
  media: { nodes: [] },
  pub0: true,
  pub1: false,
  contextualPricing: {
    price: { amount: "4.20", currencyCode: "EUR" },
    compareAtPrice: null,
    quantityRule: { minimum: 6, maximum: null, increment: 6 },
    quantityPriceBreaks: { nodes: [{ minimumQuantity: 48, price: { amount: "3.90", currencyCode: "EUR" } }] },
  },
  ...extra,
});

test("product query has one publication check per catalog publication", () => {
  const query = buildProductQuery(2);
  assert.match(query, /\$p0: ID!, \$p1: ID!/);
  assert.match(query, /pub1: publishedOnPublication\(publicationId: \$p1\)/);
  assert.doesNotMatch(buildProductQuery(0), /publishedOnPublication/);
});

test("product detail: variants with catalog price/rule, unpublished variants removed, pagination", async () => {
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push(variables);
    const productNode = {
      id: "P1",
      title: "Pacifier",
      handle: "pacifier",
      productType: "Pacifier",
      vendor: "BIBS",
      tags: [],
      status: "ACTIVE",
      ppub0: false,
      ppub1: true,
      hasOnlyDefaultVariant: false,
      featuredMedia: null,
      publishedInContext: true,
    };
    if (!variables.after) {
      return { product: { ...productNode, variants: { nodes: [variant("V1"), variant("V2", { pub0: false, pub1: false })], pageInfo: { hasNextPage: true, endCursor: "v1" } } } };
    }
    return { product: { ...productNode, variants: { nodes: [variant("V3", { pub0: false, pub1: true, inventoryQuantity: null })], pageInfo: { hasNextPage: false } } } };
  };
  const detail = await loadProductDetail(graphql, { productId: "P1", locationId: LOCATION, publicationIds: ["PubA", "PubB"] });
  assert.deepEqual(detail.variants.map((v) => v.id), ["V1", "V3"]);
  assert.equal(detail.hiddenVariants, 1);
  assert.deepEqual(detail.variants[0].rule, { minimum: 6, maximum: null, increment: 6 });
  assert.deepEqual(detail.variants[0].priceBreaks, [{ minimumQuantity: 48, price: 3.9 }]);
  assert.equal(detail.variants[0].price, 4.2);
  assert.equal(detail.variants[1].inventoryQuantity, null);
  assert.equal(calls[0].p0, "PubA");
  assert.equal(calls[0].p1, "PubB");
  assert.equal(calls[1].after, "v1");
});

test("product detail: a product the location cannot see has no variants; missing product is not_found", async () => {
  const graphql = async () => ({
    product: { id: "P", title: "X", status: "ACTIVE", publishedInContext: false, variants: { nodes: [variant("V1")], pageInfo: {} } },
  });
  const detail = await loadProductDetail(graphql, { productId: "P", locationId: LOCATION, publicationIds: [] });
  assert.equal(detail.variants.length, 0);
  assert.equal(detail.visible, false);
  await assert.rejects(loadProductDetail(async () => ({ product: null }), { productId: "P", locationId: LOCATION }), (e) => e.code === "not_found");
});

// Seen on a store: publishedInContext and variant publishedOnPublication answer true even
// for products that are not on the channel, so the product-level check decides.
test("product detail: product must be on a catalog publication or (no catalogs) the Online Store", async () => {
  const base = { id: "P", title: "X", status: "ACTIVE", publishedInContext: true, variants: { nodes: [variant("V1", { pub0: true })], pageInfo: {} } };
  const load = (node, publicationIds) => loadProductDetail(async () => ({ product: node }), { productId: "P", locationId: LOCATION, publicationIds });

  // Online Store mode: publishedAt decides.
  assert.equal((await load({ ...base, publishedAt: "2026-01-01T00:00:00Z" }, [])).variants.length, 1);
  const hidden = await load({ ...base, publishedAt: null }, []);
  assert.equal(hidden.visible, false);
  assert.equal(hidden.variants.length, 0);

  // Publications mode: the product itself must be on one of them.
  assert.equal((await load({ ...base, ppub0: true }, ["PubA"])).variants.length, 1);
  assert.equal((await load({ ...base, ppub0: false, publishedAt: "2026-01-01T00:00:00Z" }, ["PubA"])).visible, false);
  assert.match(buildProductQuery(1), /ppub0: publishedOnPublication\(publicationId: \$p0\)/);
  assert.match(buildProductQuery(0), /publishedAt/);
});

test("product detail: untracked stock is flagged", async () => {
  const node = {
    id: "P",
    title: "X",
    status: "ACTIVE",
    publishedAt: "2026-01-01T00:00:00Z",
    publishedInContext: true,
    variants: {
      nodes: [variant("V1", { inventoryItem: { tracked: false }, inventoryQuantity: -5 }), variant("V2", { inventoryItem: { tracked: true } }), variant("V3")],
      pageInfo: {},
    },
  };
  const detail = await loadProductDetail(async () => ({ product: node }), { productId: "P", locationId: LOCATION, publicationIds: [] });
  assert.deepEqual(
    detail.variants.map((v) => v.tracked),
    [false, true, true],
  );
});
