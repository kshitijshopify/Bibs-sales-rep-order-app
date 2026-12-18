/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { gidList, numericId, toGid } from "../app/lib/ids.js";
import { readConfig } from "../app/lib/config.server.js";
import { DEFAULT_QUICK_FILTERS } from "../app/lib/quick-filters.js";
import { createTtlCache } from "../app/lib/cache.server.js";
import { logAccess, pruneAccessLog, resetPruneTimer } from "../app/lib/access-log.server.js";
import { formatMoney, formatPriceRange } from "../app/lib/money.js";

test("GID helpers accept numbers and GIDs of the right type only", () => {
  assert.equal(toGid("CompanyLocation", "123"), "gid://shopify/CompanyLocation/123");
  assert.equal(toGid("CompanyLocation", "gid://shopify/CompanyLocation/9"), "gid://shopify/CompanyLocation/9");
  assert.equal(toGid("CompanyLocation", "gid://shopify/Product/9"), null);
  assert.equal(toGid("Product", "12a"), null);
  assert.equal(numericId("gid://shopify/Product/77"), "77");
  assert.equal(numericId("x"), null);
  assert.deepEqual(gidList("Product", "1, 2,abc,gid://shopify/Product/3,1"), [
    "gid://shopify/Product/1",
    "gid://shopify/Product/2",
    "gid://shopify/Product/3",
  ]);
  assert.equal(gidList("Product", "1,2,3", 2).length, 2);
});

test("config: defaults, limits and junk values", () => {
  assert.deepEqual(readConfig({}), {
    currencyRules: { byCountry: { DK: "DKK" }, fallback: "EUR" },
    historyMaxOrders: 80, cacheMinutes: 15, catalogChangeCheckSeconds: 60, accessLogRetentionDays: 180, draftOrderTag: "sales-rep-app", maxCatalogProducts: 5000,
    defaultShipping: { enabled: true, match: "standard" }, preparedCartDays: 30, preparedCartRetentionDays: 180, bestSellingCollection: null,
    quickFilters: DEFAULT_QUICK_FILTERS, phaseOutTag: "Phase out",
    blockOutOfStock: true, releaseDateMetafield: { namespace: "custom", key: "distributor_order_release_date" } });
  const custom = readConfig({ ORDER_HISTORY_MAX_ORDERS: "9999", CATALOG_CACHE_MINUTES: "x", ACCESS_LOG_RETENTION_DAYS: "30", DRAFT_ORDER_TAG: " rep " });
  assert.equal(custom.historyMaxOrders, 500);
  assert.equal(custom.cacheMinutes, 15);
  assert.equal(custom.accessLogRetentionDays, 30);
  assert.equal(custom.draftOrderTag, "rep");
  assert.equal(readConfig({ ORDER_HISTORY_MAX_ORDERS: "0" }).historyMaxOrders, 0);
  assert.deepEqual(readConfig({ CURRENCY_BY_COUNTRY: "dk:dkk, FO:DKK, xx, SE:kr", DEFAULT_CURRENCY: "eur" }).currencyRules, {
    byCountry: { DK: "DKK", FO: "DKK" },
    fallback: "EUR",
  });
  assert.deepEqual(readConfig({ CURRENCY_BY_COUNTRY: "junk", DEFAULT_CURRENCY: "euro" }).currencyRules, { byCountry: { DK: "DKK" }, fallback: "EUR" });
});

test("TTL cache: expiry, force and one shared load", async () => {
  let time = 0;
  const cache = createTtlCache({ ttlMs: 100, now: () => time });
  let loads = 0;
  const load = async () => {
    loads += 1;
    return `value${loads}`;
  };
  const [a, b] = await Promise.all([cache.wrap("k", load), cache.wrap("k", load)]);
  assert.equal(a, "value1");
  assert.equal(b, "value1");
  assert.equal(loads, 1);
  assert.equal(await cache.wrap("k", load), "value1");
  assert.equal(await cache.wrap("k", load, { force: true }), "value2");
  time = 200;
  assert.equal(cache.get("k"), undefined);
  await assert.rejects(cache.wrap("bad", async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(cache.get("bad"), undefined);
});

test("access log stores IDs only and prunes old rows", async () => {
  resetPruneTimer();
  const rows = [];
  const deleted = [];
  const db = {
    accessLog: {
      create: async ({ data }) => rows.push(data),
      deleteMany: async ({ where }) => {
        deleted.push(where);
        return { count: 2 };
      },
    },
  };
  const lines = [];
  await logAccess(
    db,
    { shop: "s.myshopify.com", staffUserId: 42, action: "view_location", companyLocationId: "gid://shopify/CompanyLocation/1" },
    { retentionDays: 10, now: () => 10 * 86400000 + 5, log: (line) => lines.push(line) },
  );
  assert.deepEqual(rows[0], { shop: "s.myshopify.com", staffUserId: "42", action: "view_location", companyLocationId: "gid://shopify/CompanyLocation/1", draftOrderId: null });
  assert.match(lines[0], /staff=42 view_location location=gid:\/\/shopify\/CompanyLocation\/1/);
  assert.equal(deleted[0].createdAt.lt.getTime(), 5);
  assert.equal(await pruneAccessLog(db, 1, () => 86400000), 2);

  // A broken database never throws to the caller.
  await logAccess({ accessLog: { create: async () => Promise.reject(new Error("db down")) } }, { shop: "s", action: "x" }, { log: () => {} });
});

test("money formatting", () => {
  assert.equal(formatMoney(4.5, "EUR"), "€4.50");
  assert.equal(formatMoney(null, "EUR"), "—");
  assert.equal(formatMoney("12", null), "12.00");
  assert.equal(formatPriceRange(4.5, 4.5, "EUR"), "€4.50");
  assert.equal(formatPriceRange(4.5, 6, "EUR"), "€4.50 – €6.00");
  assert.match(formatMoney(100, "DKK"), /100\.00/);
});
