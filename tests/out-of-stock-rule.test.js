/* eslint-env node */
// Client rule: out of stock AND no release date → cannot be ordered (product window, draft order,
// customer's cart). Out of stock WITH a release date (metafield custom.distributor_order_release_date)
// → can be ordered.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RELEASE_METAFIELD,
  blockOutOfStockSetting,
  cleanReleaseDate,
  lineName,
  orderState,
  releaseDateText,
  releaseMetafieldSetting,
} from "../app/lib/orderable.js";
import { readConfig } from "../app/lib/config.server.js";
import { buildProductQuery, loadProductDetail, releaseDateField } from "../app/lib/product-detail.server.js";
import { assertLinesOrderable, buildStockQuery, findBlockedLines, namesText } from "../app/lib/stock-check.server.js";
import { AdminApiError } from "../app/lib/admin-api.server.js";
import { describeForUser } from "../app/lib/user-errors.server.js";
import {
  addLines,
  blockedLines,
  cartSummary,
  emptyCart,
  lineFromVariant,
  markBlocked,
  readCart,
  setLineQuantity,
  syncOrderable,
  writeCart,
} from "../app/lib/cart.js";

const V1 = "gid://shopify/ProductVariant/1";
const V2 = "gid://shopify/ProductVariant/2";
const V3 = "gid://shopify/ProductVariant/3";

test("rule: in stock → orderable; out of stock without release date → blocked; with release date → pre-order", () => {
  assert.deepEqual(orderState({ availableForSale: true, releaseDate: null }), { outOfStock: false, preorder: false, orderable: true });
  assert.deepEqual(orderState({ availableForSale: true, releaseDate: "2026-09-01" }), { outOfStock: false, preorder: false, orderable: true });
  assert.deepEqual(orderState({ availableForSale: false, releaseDate: null }), { outOfStock: true, preorder: false, orderable: false });
  assert.deepEqual(orderState({ availableForSale: false, releaseDate: "" }), { outOfStock: true, preorder: false, orderable: false });
  assert.deepEqual(orderState({ availableForSale: false, releaseDate: "   " }), { outOfStock: true, preorder: false, orderable: false });
  assert.deepEqual(orderState({ availableForSale: false, releaseDate: "2026-09-01" }), { outOfStock: true, preorder: true, orderable: true });
  // A past date counts too: the client's rule is "populated or not".
  assert.equal(orderState({ availableForSale: false, releaseDate: "2020-01-01" }).orderable, true);
  // Switched off: everything can be ordered, as before.
  assert.equal(orderState({ availableForSale: false, releaseDate: null }, { block: false }).orderable, true);
  // Unknown stock is not "out of stock".
  assert.equal(orderState({}).orderable, true);
});

test("release date text and cleaning", () => {
  assert.equal(cleanReleaseDate(null), null);
  assert.equal(cleanReleaseDate(undefined), null);
  assert.equal(cleanReleaseDate("  "), null);
  assert.equal(cleanReleaseDate(" 2026-09-01 "), "2026-09-01");
  assert.equal(releaseDateText("2026-09-01"), "01/09/2026");
  assert.equal(releaseDateText("2026-09-01T00:00:00Z"), "01/09/2026");
  assert.equal(releaseDateText("autumn 2026"), "autumn 2026");
  assert.equal(releaseDateText(null), "");
});

test("settings: metafield name and the on/off switch", () => {
  assert.deepEqual(releaseMetafieldSetting(undefined), DEFAULT_RELEASE_METAFIELD);
  assert.deepEqual(releaseMetafieldSetting(""), DEFAULT_RELEASE_METAFIELD);
  assert.deepEqual(releaseMetafieldSetting("custom.release_date"), { namespace: "custom", key: "release_date" });
  assert.deepEqual(releaseMetafieldSetting("my_app.release.date"), DEFAULT_RELEASE_METAFIELD); // the key may not hold a dot
  assert.deepEqual(releaseMetafieldSetting('x" y.z'), DEFAULT_RELEASE_METAFIELD); // nothing that could end up in the query
  assert.deepEqual(releaseMetafieldSetting("nodot"), DEFAULT_RELEASE_METAFIELD);
  assert.equal(blockOutOfStockSetting(undefined), true);
  assert.equal(blockOutOfStockSetting("on"), true);
  assert.equal(blockOutOfStockSetting("OFF"), false);
  assert.equal(blockOutOfStockSetting("false"), false);

  const config = readConfig({});
  assert.equal(config.blockOutOfStock, true);
  assert.deepEqual(config.releaseDateMetafield, DEFAULT_RELEASE_METAFIELD);
  assert.equal(readConfig({ BLOCK_OUT_OF_STOCK: "off" }).blockOutOfStock, false);
  assert.deepEqual(readConfig({ RELEASE_DATE_METAFIELD: "custom.my_date" }).releaseDateMetafield, { namespace: "custom", key: "my_date" });
});

test("product query reads the release date metafield of the product", () => {
  assert.equal(
    releaseDateField(),
    'releaseDate: metafield(namespace: "custom", key: "distributor_order_release_date") { value }',
  );
  assert.match(buildProductQuery(0), /releaseDate: metafield\(namespace: "custom", key: "distributor_order_release_date"\) \{ value \}/);
  assert.match(buildProductQuery(1, { namespace: "app", key: "date" }), /metafield\(namespace: "app", key: "date"\)/);
  assert.match(buildStockQuery(), /nodes\(ids: \$ids\)/);
  assert.match(buildStockQuery(), /releaseDate: metafield\(namespace: "custom", key: "distributor_order_release_date"\)/);
});

const variantNode = (id, availableForSale, extra = {}) => ({
  id,
  title: `Variant ${id.slice(-1)}`,
  sku: `S${id.slice(-1)}`,
  availableForSale,
  inventoryQuantity: availableForSale ? 5 : 0,
  inventoryPolicy: "DENY",
  selectedOptions: [],
  media: { nodes: [] },
  contextualPricing: { price: { amount: "4.20", currencyCode: "DKK" }, quantityRule: { minimum: 1, increment: 1 } },
  ...extra,
});

const productNode = (variants, releaseDate) => ({
  id: "P1",
  title: "Snowboard",
  status: "ACTIVE",
  publishedAt: "2026-01-01T00:00:00Z",
  publishedInContext: true,
  hasOnlyDefaultVariant: false,
  ...(releaseDate === undefined ? {} : { releaseDate }),
  variants: { nodes: variants, pageInfo: { hasNextPage: false } },
});

test("product detail: every variant says if it can be ordered", async () => {
  const load = (node, options = {}) => loadProductDetail(async () => ({ product: node }), { productId: "P1", locationId: "L", ...options });

  // No release date: the out-of-stock variant is blocked, the others are fine.
  const none = await load(productNode([variantNode(V1, true), variantNode(V2, false)], null));
  assert.equal(none.releaseDate, null);
  assert.deepEqual(none.variants.map((v) => [v.id, v.orderable, v.preorder]), [[V1, true, false], [V2, false, false]]);

  // The metafield query answers null when the field is not set: same thing.
  assert.equal((await load(productNode([variantNode(V2, false)]))).variants[0].orderable, false);

  // Release date set (as date or date-time): pre-order.
  const dated = await load(productNode([variantNode(V1, true), variantNode(V2, false)], { value: "2026-09-01" }));
  assert.equal(dated.releaseDate, "2026-09-01");
  assert.deepEqual(dated.variants.map((v) => [v.orderable, v.preorder, v.releaseDate]), [[true, false, "2026-09-01"], [true, true, "2026-09-01"]]);
  assert.equal((await load(productNode([variantNode(V2, false)], { value: "2026-09-01T00:00:00Z" }))).variants[0].orderable, true);

  // An empty value counts as empty.
  assert.equal((await load(productNode([variantNode(V2, false)], { value: " " }))).variants[0].orderable, false);

  // Rule switched off.
  const off = await load(productNode([variantNode(V2, false)], null), { blockOutOfStock: false });
  assert.equal(off.variants[0].orderable, true);

  // Backorder (CONTINUE) and untracked stock are "available for sale": never blocked.
  const backorder = await load(productNode([variantNode(V1, true, { inventoryQuantity: 0, inventoryPolicy: "CONTINUE" })], null));
  assert.equal(backorder.variants[0].orderable, true);
});

const stockAnswer = (nodes) => async () => ({ nodes });
const stockNode = (id, availableForSale, releaseValue, title = "Variant") => ({
  id,
  title,
  sku: null,
  availableForSale,
  product: { id: "P1", title: "Snowboard", releaseDate: releaseValue === undefined ? null : { value: releaseValue } },
});

test("server check: blocks out-of-stock lines without release date only", async () => {
  const lines = [{ variantId: V1 }, { variantId: V2 }, { variantId: V3 }];
  let sent = null;
  const graphql = async (query, variables) => {
    sent = { query, variables };
    return {
      nodes: [
        stockNode(V1, true, undefined, "Red"),
        stockNode(V2, false, undefined, "Blue"), // out of stock, no date → blocked
        stockNode(V3, false, "2026-09-01", "Green"), // out of stock, date → allowed
      ],
    };
  };
  const blocked = await findBlockedLines(graphql, lines);
  assert.deepEqual(sent.variables, { ids: [V1, V2, V3] });
  assert.deepEqual(blocked, [{ variantId: V2, productId: "P1", productTitle: "Snowboard", variantTitle: "Blue", sku: null }]);

  await assert.rejects(assertLinesOrderable(graphql, lines), (error) => {
    assert.ok(error instanceof AdminApiError);
    assert.equal(error.code, "out_of_stock");
    assert.deepEqual(error.details, { variantIds: [V2] });
    assert.match(error.message, /out of stock and has no release date/);
    assert.match(error.message, /Snowboard – Blue/);
    return true;
  });
  // The app shows the message and gets the variants to mark.
  try {
    await assertLinesOrderable(graphql, lines);
  } catch (error) {
    const shown = describeForUser(error);
    assert.equal(shown.code, "out_of_stock");
    assert.deepEqual(shown.details, { variantIds: [V2] });
    assert.doesNotMatch(shown.message, /\(/);
  }

  // All fine → nothing thrown.
  await assertLinesOrderable(stockAnswer([stockNode(V1, true), stockNode(V3, false, "2026-09-01")]), [{ variantId: V1 }, { variantId: V3 }]);
});

test("server check: rule off, deleted variants, default title, many names", async () => {
  // Off: no query at all.
  assert.deepEqual(await findBlockedLines(async () => assert.fail("no call"), [{ variantId: V1 }], { blockOutOfStock: false }), []);
  assert.deepEqual(await findBlockedLines(async () => assert.fail("no call"), []), []);
  // A variant Shopify does not know any more (null node) is left to Shopify's own error.
  assert.deepEqual(await findBlockedLines(stockAnswer([null]), [{ variantId: V1 }]), []);
  // Product without options: no "Default Title" in the message.
  const [one] = await findBlockedLines(stockAnswer([stockNode(V1, false, undefined, "Default Title")]), [{ variantId: V1 }]);
  assert.equal(one.variantTitle, null);
  assert.equal(namesText([one]), "Snowboard");
  // Lots of products: the first five by name, then a count.
  const many = Array.from({ length: 8 }, (_, i) => ({ productTitle: `P${i}`, variantTitle: null }));
  assert.equal(namesText(many), "P0, P1, P2, P3, P4 and 3 more");
  // A different metafield name goes into the query.
  let query = "";
  await findBlockedLines(async (q) => {
    query = q;
    return { nodes: [] };
  }, [{ variantId: V1 }], { releaseMetafield: { namespace: "app", key: "release" } });
  assert.match(query, /metafield\(namespace: "app", key: "release"\)/);
  // A failing query is not swallowed: the order must not go through unchecked.
  await assert.rejects(findBlockedLines(async () => Promise.reject(new AdminApiError("Shopify is busy", "throttled")), [{ variantId: V1 }]), /busy/);
});

const productOf = { id: "P1", title: "Snowboard", singleVariant: false };
const variantOf = (id, extra = {}) => ({
  id,
  title: `Variant ${id.slice(-1)}`,
  sku: null,
  image: null,
  price: 10,
  currency: "DKK",
  rule: { minimum: 1, increment: 1, maximum: null },
  priceBreaks: [],
  orderable: true,
  ...extra,
});

test("cart: lines keep the flag; old saved lines count as orderable; markBlocked and syncOrderable", () => {
  const ok = lineFromVariant(productOf, variantOf(V1));
  const no = lineFromVariant(productOf, variantOf(V2, { orderable: false }));
  assert.equal(ok.orderable, true);
  assert.equal(no.orderable, false);
  assert.equal(lineFromVariant(productOf, { ...variantOf(V1), orderable: undefined }).orderable, true);

  let cart = setLineQuantity(setLineQuantity(emptyCart(), ok, 2), no, 3);
  assert.deepEqual(blockedLines(cart).map((l) => l.variantId), [V2]);
  assert.equal(cartSummary(cart).blocked, 1);
  assert.equal(cartSummary(setLineQuantity(cart, no, 0)).blocked, 0);

  // Saved in the browser and read back; a line saved by an older version has no flag.
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  writeCart(storage, "k", cart);
  assert.equal(readCart(storage, "k").lines[V2].orderable, false);
  const old = JSON.parse(store.get("k"));
  delete old.lines[V2].orderable;
  store.set("k", JSON.stringify(old));
  assert.equal(readCart(storage, "k").lines[V2].orderable, true);

  // The server names variants that are out of stock now.
  const marked = markBlocked(cart, [V1, "gid://shopify/ProductVariant/99"]);
  assert.equal(marked.lines[V1].orderable, false);
  assert.equal(marked.lines[V1].quantity, 2);
  assert.equal(markBlocked(marked, [V1]), marked); // nothing new: same object

  // A product window with fresh data: stock came back / went away.
  const synced = syncOrderable(marked, [variantOf(V1, { orderable: true }), variantOf(V2, { orderable: false })]);
  assert.equal(synced.lines[V1].orderable, true);
  assert.equal(synced.lines[V2].orderable, false);
  assert.equal(syncOrderable(synced, [variantOf(V1), variantOf(V2, { orderable: false })]), synced);

  // Setting the quantity again from fresh variant data refreshes the flag too.
  const refreshed = setLineQuantity(marked, lineFromVariant(productOf, variantOf(V1)), 4);
  assert.equal(refreshed.lines[V1].orderable, true);

  // "Add last order" adds lines through addLines: orderable lines only get here.
  assert.equal(addLines(emptyCart(), [{ ...ok, quantity: 3 }]).lines[V1].quantity, 3);
  assert.equal(lineName({ productTitle: "Snowboard", variantTitle: "Blue" }), "Snowboard – Blue");
});
