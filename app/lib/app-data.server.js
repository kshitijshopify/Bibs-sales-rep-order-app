// Glue between the routes and the lib functions: authentication, caching and the
// "which errors does the sales rep see" mapping.

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { AdminApiError, graphqlFor } from "./admin-api.server.js";
import { createTtlCache } from "./cache.server.js";
import { config } from "./config.server.js";
import { loadLocation } from "./location.server.js";
import { loadCatalog } from "./catalog.server.js";
import { createChangeDetector } from "./catalog-changes.server.js";
import { loadOrderHistory } from "./order-history.server.js";
import { loadProductDetail } from "./product-detail.server.js";
import { logAccess } from "./access-log.server.js";
import { loadCollectionProducts, loadCollections } from "./collections.server.js";
import { applyRateToProducts, applyToVariants, catalogConversion, convertPrices, needsConversion } from "./conversion.server.js";
import { mainPriceCurrency } from "./currency.js";
import {
  applyPriceListToProducts,
  applyPriceListToVariants,
  loadPriceListRanges,
  loadProductPriceListPrices,
  priceListsInOrderCurrency,
} from "./price-list.server.js";
import { applySalesRank, loadBestSelling } from "./best-selling.server.js";
import { cancelPreparedCart, latestPreparedCart, savePreparedCart, toAdminSummary } from "./prepared-cart.server.js";

const minutes = (n) => n * 60 * 1000;
// Location data (contacts, open drafts) changes more often than products: short cache.
const locationCache = createTtlCache({ ttlMs: Math.min(minutes(config.cacheMinutes), minutes(1)), maxEntries: 100 });
const catalogCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 50 });
const changeDetector = createChangeDetector({ minAgeSeconds: config.catalogChangeCheckSeconds });
const historyCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 100 });
const productCache = createTtlCache({ ttlMs: minutes(Math.min(config.cacheMinutes, 5)), maxEntries: 600 });
const conversionCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 100 });
const priceListCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 50 });
// Sales ranking changes slowly and is the same for every customer of the shop.
const bestSellingCache = createTtlCache({ ttlMs: minutes(360), maxEntries: 20 });
// Collections are the same for every customer of the shop.
const collectionListCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 20 });
const collectionProductsCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 300 });

/** Authenticated admin context for a request from the embedded app. */
export async function adminContext(request) {
  const { admin, session, sessionToken } = await authenticate.admin(request);
  const scopes = String(session?.scope ?? "")
    .split(",")
    .map((scope) => scope.trim());
  return {
    graphql: graphqlFor(admin),
    shop: session.shop,
    staffUserId: sessionToken?.sub ? String(sessionToken.sub) : null,
    hasAllOrders: scopes.includes("read_all_orders"),
  };
}

export async function getLocation(ctx, locationId, { force = false } = {}) {
  return locationCache.wrap(`${ctx.shop}|${locationId}`, () => loadLocation(ctx.graphql, locationId, { currencyRules: config.currencyRules }), { force });
}

/** Shopify's best-selling order of the shop's products (see best-selling.server.js). */
export function getBestSelling(ctx, { force = false } = {}) {
  return bestSellingCache
    .wrap(ctx.shop, () => loadBestSelling(ctx.graphql, config.bestSellingCollection), { force })
    .catch((error) => ({ collection: null, ids: [], truncated: false, configured: Boolean(config.bestSellingCollection), error: describeForUser(error).message }));
}

/**
 * Cards of a catalog whose prices are not in the order currency (DK customer, EUR prices):
 * 1. exact prices from the location's price list in the order currency, if it has one;
 * 2. the rest: Shopify's converted prices (approximate, one exchange rate), see conversion.server.js.
 */
async function pricesInOrderCurrency(ctx, location, products, catalogCurrency, { force }) {
  const key = `${ctx.shop}|${location.id}`;
  const byId = new Map();
  let toConvert = products;
  let priceList = null;
  const listIds = priceListsInOrderCurrency(location);
  if (listIds.length) {
    const ranges = await priceListCache
      .wrap(`${key}|${listIds.join(",")}`, () => loadPriceListRanges(ctx.graphql, listIds, { currency: location.currency }), { force })
      .catch((error) => ({ error: describeForUser(error).message }));
    if (ranges.error) priceList = { error: ranges.error, currency: location.currency };
    else {
      const { covered, missing } = applyPriceListToProducts(products, ranges);
      for (const product of covered) byId.set(product.id, product);
      toConvert = missing;
      priceList = { currency: location.currency, covered: covered.length, missing: missing.length, truncated: ranges.truncated };
    }
    console.log(
      `[currency] ${ctx.shop} ${location.id}: ${location.currency} price list ` +
        (priceList.error ? `failed: ${priceList.error}` : `${priceList.covered} products, ${priceList.missing} without a price`),
    );
  }

  let conversion = null;
  if (toConvert.length) {
    conversion = await conversionCache
      .wrap(`${key}|${toConvert.length === products.length ? "all" : toConvert.length}`, () => catalogConversion(ctx.graphql, location, toConvert), { force })
      .catch((error) => ({ error: describeForUser(error).message }));
    conversion = { ...conversion, from: catalogCurrency, to: location.currency, products: toConvert.length };
    console.log(
      `[currency] ${ctx.shop} ${location.id}: ${catalogCurrency} → ${location.currency} ` +
        (conversion.error ? `failed: ${conversion.error}` : `rate ${conversion.rate} consistent=${conversion.consistent}`),
    );
    const usable = !conversion.error && conversion.consistent && conversion.rate;
    if (usable) for (const product of applyRateToProducts(toConvert, conversion)) byId.set(product.id, product);
  }
  return { products: products.map((product) => byId.get(product.id) ?? product), conversion, priceList };
}

/** Catalog snapshot and order history of a location, loaded side by side. */
export async function getCatalogAndHistory(ctx, location, { force = false } = {}) {
  const key = `${ctx.shop}|${location.id}`;
  const started = Date.now();
  // A cached catalog is read again early when products shown in the list changed in Shopify.
  const cached = force ? undefined : catalogCache.get(key);
  const outdated = cached ? await changeDetector.isOutdated({ key, graphql: ctx.graphql, catalog: cached }) : false;
  const [catalog, history, ranking] = await Promise.all([
    catalogCache.wrap(
      key,
      async () => {
        // Taken before reading: a product changed while the list loads is caught by the next check.
        const fetchedAt = new Date().toISOString();
        const loaded = await loadCatalog(ctx.graphql, { locationId: location.id, visibility: location.visibility, maxProducts: config.maxCatalogProducts });
        return { ...loaded, fetchedAt }; // shown next to the product count
      },
      { force: force || outdated },
    ),
    historyCache
      .wrap(key, () => loadOrderHistory(ctx.graphql, { locationId: location.id, maxOrders: config.historyMaxOrders }), { force })
      // Missing order access must not hide the products.
      .catch((error) => ({ error: describeForUser(error) })),
    // Not re-read on "Refresh catalog": the sales ranking changes slowly (6 h cache).
    getBestSelling(ctx),
  ]);

  const catalogCurrency = mainPriceCurrency(catalog.products);
  let products = catalog.products;
  let conversion = null;
  let priceList = null;
  if (needsConversion(location, catalogCurrency)) {
    ({ products, conversion, priceList } = await pricesInOrderCurrency(ctx, location, products, catalogCurrency, { force }));
  }
  products = applySalesRank(products, ranking);
  const bestSelling = {
    collection: ranking.collection?.title ?? null,
    ranked: products.filter((product) => product.salesRank !== null).length,
    configured: Boolean(ranking.configured),
    error: ranking.error ?? null,
  };

  console.log(
    `[catalog] ${ctx.shop} ${location.id}: ${catalog.products.length} products (${catalog.meta.mode}, ` +
      `${catalog.meta.sources} source(s), ${catalog.meta.scanned} scanned, ${catalog.meta.hiddenByContext} hidden by context)` +
      `, ${history.error ? `history failed: ${history.error.message}` : `${history.orderCount} orders`}` +
      `, best selling: ${bestSelling.error ? `failed: ${bestSelling.error}` : `${bestSelling.ranked} ranked`}` +
      `${outdated ? ", re-read early: products changed in Shopify" : ""} in ${Date.now() - started} ms`,
  );
  return { catalog: { ...catalog, products }, history, conversion, priceList, bestSelling };
}

export async function getProductDetail(ctx, location, productId) {
  return productCache.wrap(`${ctx.shop}|${location.id}|${productId}|${location.currency}`, async () => {
    const product = await loadProductDetail(ctx.graphql, { productId, locationId: location.id, publicationIds: location.visibility.publicationIds });
    const catalogCurrency = product.variants.find((variant) => variant.currency)?.currency ?? null;
    if (!needsConversion(location, catalogCurrency)) return product;

    // 1. Exact prices from the location's price list in the order currency.
    let variants = product.variants;
    const listIds = priceListsInOrderCurrency(location);
    if (listIds.length) {
      try {
        const prices = await loadProductPriceListPrices(ctx.graphql, listIds, productId, { currency: location.currency });
        variants = applyPriceListToVariants(variants, prices, location.currency).variants;
      } catch (error) {
        console.log(`[currency] price list prices of ${productId} failed: ${describeForUser(error).message}`);
      }
    }
    const fromPriceList = variants.some((variant) => variant.fromPriceList);
    const toConvert = variants.filter((variant) => !variant.fromPriceList && variant.price !== null);
    if (!toConvert.length) return { ...product, variants, priceListCurrency: fromPriceList ? location.currency : null };

    // 2. The rest: exact prices in the order currency from the same calculation as the draft order.
    const conversion = await convertPrices(
      ctx.graphql,
      location,
      toConvert.map((variant) => ({ variantId: variant.id, price: variant.price })),
    ).catch((error) => ({ error: describeForUser(error).message }));
    if (conversion.error || !conversion.consistent) {
      return {
        ...product,
        variants,
        priceListCurrency: fromPriceList ? location.currency : null,
        conversionError: conversion.error ?? `Shopify's ${location.currency} prices do not follow the ${catalogCurrency} catalog prices, so the catalog prices are shown.`,
      };
    }
    return {
      ...product,
      variants: applyToVariants(variants, conversion),
      convertedFrom: catalogCurrency,
      priceListCurrency: fromPriceList ? location.currency : null,
    };
  });
}

export function getCollections(ctx, { force = false } = {}) {
  return collectionListCache.wrap(ctx.shop, () => loadCollections(ctx.graphql), { force });
}

export function getCollectionProducts(ctx, collectionId, { force = false } = {}) {
  return collectionProductsCache.wrap(`${ctx.shop}|${collectionId}`, () => loadCollectionProducts(ctx.graphql, collectionId), { force });
}

// ---- carts sent to the customer's store cart (see prepared-cart.server.js) ----

/** Latest prepared cart of the location for the admin page (null when none). Never throws. */
export async function getPreparedCartSummary(ctx, locationId) {
  try {
    const row = await latestPreparedCart(prisma, { shop: ctx.shop, companyLocationId: locationId });
    return toAdminSummary(row, { maxAgeDays: config.preparedCartDays });
  } catch (error) {
    console.warn(`[prepared-cart] could not read: ${error.message}`);
    return null;
  }
}

export async function sendPreparedCart(ctx, location, { lines, note }) {
  const row = await savePreparedCart(prisma, {
    shop: ctx.shop,
    companyLocationId: location.id,
    lines,
    note,
    staffUserId: ctx.staffUserId,
    retentionDays: config.preparedCartRetentionDays,
  });
  return toAdminSummary(row, { maxAgeDays: config.preparedCartDays });
}

export function withdrawPreparedCart(ctx, locationId) {
  return cancelPreparedCart(prisma, { shop: ctx.shop, companyLocationId: locationId });
}

export function recordAccess(ctx, entry) {
  return logAccess(prisma, { shop: ctx.shop, staffUserId: ctx.staffUserId, ...entry }, { retentionDays: config.accessLogRetentionDays });
}

/** Drops cached data of one location (after a draft order was saved, "Refresh"). */
export function forgetLocation(ctx, locationId) {
  locationCache.delete(`${ctx.shop}|${locationId}`);
}

// "Save" pressed twice for the same order (double click, retry after a lost answer)
// returns the draft order created the first time instead of a second draft.
const createdDrafts = createTtlCache({ ttlMs: minutes(30), maxEntries: 500 });
const draftKey = (ctx, requestId) => `${ctx.shop}|${String(requestId ?? "").slice(0, 80)}`;
export const findCreatedDraft = (ctx, requestId) => (requestId ? createdDrafts.get(draftKey(ctx, requestId)) : undefined);
export const rememberCreatedDraft = (ctx, requestId, draft) => {
  if (requestId) createdDrafts.set(draftKey(ctx, requestId), draft);
};

const USER_MESSAGES = {
  access_denied:
    "Shopify refused access. Check that the app's scopes are approved and that protected customer data access is set up in the Dev Dashboard.",
  throttled: "Shopify is busy (rate limit). Wait a few seconds and try again.",
  not_found: null,
  invalid: null,
};

/** { code, message } safe to show in the app. Responses (re-auth) are re-thrown. */
export function describeForUser(error) {
  if (error instanceof Response) throw error;
  if (error instanceof AdminApiError) {
    const fixed = USER_MESSAGES[error.code];
    return { code: error.code, message: fixed ? `${fixed} (${error.message})` : error.message };
  }
  console.error("[app] unexpected error", error);
  return { code: "unexpected", message: error?.message || "Something went wrong." };
}
