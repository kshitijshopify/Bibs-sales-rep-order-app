/* eslint-env node */
// App settings from environment variables. All are optional.
import { parseCurrencyRules } from "./currency.js";
import { parseQuickFilters, phaseOutTagSetting } from "./quick-filters.js";
import { blockOutOfStockSetting, releaseMetafieldSetting } from "./orderable.js";

function intSetting(env, name, fallback, { min, max }) {
  const raw = String(env[name] ?? "").trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** DEFAULT_SHIPPING_RATE → { enabled, match }. */
export function shippingSetting(raw) {
  const text = String(raw ?? "").trim();
  if (/^(off|none|no|false|0)$/i.test(text)) return { enabled: false, match: "" };
  return { enabled: true, match: (text || "standard").slice(0, 100) };
}

/**
 * - ORDER_HISTORY_MAX_ORDERS (default 80): newest orders of the location read for
 *   "previously ordered". 0 turns the feature off.
 * - CATALOG_CACHE_MINUTES (default 15): how long a location's catalog and order
 *   history stay in memory. An order page that stays open re-reads them by itself after the
 *   same time (0 = no cache, no automatic refresh). "Refresh catalog" in the app does it at once.
 * - CATALOG_CHANGE_CHECK_SECONDS (default 60): a cached catalog older than this is checked with one
 *   small query when a page asks for it; if products shown in the list changed in Shopify (tags,
 *   title, type, vendor, category, status, new products) it is read again before its time is up.
 *   0 = no check.
 * - ACCESS_LOG_RETENTION_DAYS (default 180): access log rows older than this are deleted.
 * - DRAFT_ORDER_TAG (default "sales-rep-app"): tag on every draft order the app creates.
 * - CURRENCY_BY_COUNTRY (default "DK:DKK") and DEFAULT_CURRENCY (default "EUR"): the
 *   currency a customer orders in, by the country of their location's address.
 * - DEFAULT_SHIPPING_RATE (default "standard"): drafts get the cheapest shipping rate whose
 *   name contains this text (else the cheapest rate). "off" adds no shipping.
 * - BEST_SELLING_COLLECTION (no default): handle or ID of a collection with all products;
 *   its "Best selling" order sorts the products the customer has not ordered before.
 * - QUICK_FILTERS (default: tags "Qty:Flow Pack", "Glow" and "Type:Colour"): the chips under the search
 *   box. JSON like [{"label":"Glow","tag":"Glow"},{"label":"Hats","category":"Hats"}] (tag = exact
 *   product tag, category = product category or type); "off" = no chips.
 * - PHASE_OUT_TAG (default "Phase out"): products with this tag get a "Phase out" label; "off" = none.
 * - BLOCK_OUT_OF_STOCK (default on): a variant that is out of stock cannot be ordered (product window,
 *   draft order, customer's cart) unless its product has a release date. "off" = old behaviour.
 * - RELEASE_DATE_METAFIELD (default "custom.distributor_order_release_date"): the product metafield
 *   ("namespace.key") with the release date; any non-empty value lets an out-of-stock variant be ordered.
 * - PREPARED_CART_DAYS (default 30): how long a cart the rep sent to a customer is offered
 *   on the store. PREPARED_CART_RETENTION_DAYS (default 180): when it is deleted.
 */
export function readConfig(env = process.env) {
  const tag = String(env.DRAFT_ORDER_TAG ?? "").trim();
  return {
    currencyRules: parseCurrencyRules(env.CURRENCY_BY_COUNTRY, env.DEFAULT_CURRENCY),
    historyMaxOrders: intSetting(env, "ORDER_HISTORY_MAX_ORDERS", 80, { min: 0, max: 500 }),
    cacheMinutes: intSetting(env, "CATALOG_CACHE_MINUTES", 15, { min: 0, max: 240 }),
    catalogChangeCheckSeconds: intSetting(env, "CATALOG_CHANGE_CHECK_SECONDS", 60, { min: 0, max: 3600 }),
    accessLogRetentionDays: intSetting(env, "ACCESS_LOG_RETENTION_DAYS", 180, { min: 1, max: 3650 }),
    draftOrderTag: tag ? tag.slice(0, 40) : "sales-rep-app",
    defaultShipping: shippingSetting(env.DEFAULT_SHIPPING_RATE),
    preparedCartDays: intSetting(env, "PREPARED_CART_DAYS", 30, { min: 1, max: 365 }),
    preparedCartRetentionDays: intSetting(env, "PREPARED_CART_RETENTION_DAYS", 180, { min: 7, max: 3650 }),
    bestSellingCollection: String(env.BEST_SELLING_COLLECTION ?? "").trim().slice(0, 255) || null,
    quickFilters: parseQuickFilters(env.QUICK_FILTERS),
    phaseOutTag: phaseOutTagSetting(env.PHASE_OUT_TAG),
    blockOutOfStock: blockOutOfStockSetting(env.BLOCK_OUT_OF_STOCK),
    releaseDateMetafield: releaseMetafieldSetting(env.RELEASE_DATE_METAFIELD),
    maxCatalogProducts: 5000,
  };
}

export const config = readConfig();

/** The app's client ID (public): used for the theme editor deep link that turns the store embed on. */
export const appApiKey = () => String(process.env.SHOPIFY_API_KEY ?? "");
