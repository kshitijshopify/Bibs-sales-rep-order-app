// Glue between the routes and the lib functions: authentication, caching and the
// "which errors does the sales rep see" mapping.

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { AdminApiError, graphqlFor } from "./admin-api.server.js";
import { createTtlCache } from "./cache.server.js";
import { config } from "./config.server.js";
import { loadLocation } from "./location.server.js";
import { loadCatalog } from "./catalog.server.js";
import { loadOrderHistory } from "./order-history.server.js";
import { loadProductDetail } from "./product-detail.server.js";
import { logAccess } from "./access-log.server.js";
import { loadCollectionProducts, loadCollections } from "./collections.server.js";

const minutes = (n) => n * 60 * 1000;
// Location data (contacts, open drafts) changes more often than products: short cache.
const locationCache = createTtlCache({ ttlMs: Math.min(minutes(config.cacheMinutes), minutes(1)), maxEntries: 100 });
const catalogCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 50 });
const historyCache = createTtlCache({ ttlMs: minutes(config.cacheMinutes), maxEntries: 100 });
const productCache = createTtlCache({ ttlMs: minutes(Math.min(config.cacheMinutes, 5)), maxEntries: 600 });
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

/** Catalog snapshot and order history of a location, loaded side by side. */
export async function getCatalogAndHistory(ctx, location, { force = false } = {}) {
  const key = `${ctx.shop}|${location.id}`;
  const started = Date.now();
  const [catalog, history] = await Promise.all([
    catalogCache.wrap(
      key,
      () => loadCatalog(ctx.graphql, { locationId: location.id, visibility: location.visibility, maxProducts: config.maxCatalogProducts }),
      { force },
    ),
    historyCache
      .wrap(key, () => loadOrderHistory(ctx.graphql, { locationId: location.id, maxOrders: config.historyMaxOrders }), { force })
      // Missing order access must not hide the products.
      .catch((error) => ({ error: describeForUser(error) })),
  ]);
  console.log(
    `[catalog] ${ctx.shop} ${location.id}: ${catalog.products.length} products (${catalog.meta.mode}, ` +
      `${catalog.meta.sources} source(s), ${catalog.meta.scanned} scanned, ${catalog.meta.hiddenByContext} hidden by context)` +
      `, ${history.error ? `history failed: ${history.error.message}` : `${history.orderCount} orders`} in ${Date.now() - started} ms`,
  );
  return { catalog, history };
}

export async function getProductDetail(ctx, location, productId) {
  return productCache.wrap(`${ctx.shop}|${location.id}|${productId}`, () =>
    loadProductDetail(ctx.graphql, { productId, locationId: location.id, publicationIds: location.visibility.publicationIds }),
  );
}

export function getCollections(ctx, { force = false } = {}) {
  return collectionListCache.wrap(ctx.shop, () => loadCollections(ctx.graphql), { force });
}

export function getCollectionProducts(ctx, collectionId, { force = false } = {}) {
  return collectionProductsCache.wrap(`${ctx.shop}|${collectionId}`, () => loadCollectionProducts(ctx.graphql, collectionId), { force });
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
