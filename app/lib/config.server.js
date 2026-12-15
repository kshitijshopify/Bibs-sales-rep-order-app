/* eslint-env node */
// App settings from environment variables. All are optional.
import { parseCurrencyRules } from "./currency.js";

function intSetting(env, name, fallback, { min, max }) {
  const raw = String(env[name] ?? "").trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * - ORDER_HISTORY_MAX_ORDERS (default 80): newest orders of the location read for
 *   "previously ordered". 0 turns the feature off.
 * - CATALOG_CACHE_MINUTES (default 10): how long a location's catalog and order
 *   history stay in memory ("Refresh" in the app skips the cache).
 * - ACCESS_LOG_RETENTION_DAYS (default 180): access log rows older than this are deleted.
 * - DRAFT_ORDER_TAG (default "sales-rep-app"): tag on every draft order the app creates.
 * - CURRENCY_BY_COUNTRY (default "DK:DKK") and DEFAULT_CURRENCY (default "EUR"): the
 *   currency a customer orders in, by the country of their location's address.
 */
export function readConfig(env = process.env) {
  const tag = String(env.DRAFT_ORDER_TAG ?? "").trim();
  return {
    currencyRules: parseCurrencyRules(env.CURRENCY_BY_COUNTRY, env.DEFAULT_CURRENCY),
    historyMaxOrders: intSetting(env, "ORDER_HISTORY_MAX_ORDERS", 80, { min: 0, max: 500 }),
    cacheMinutes: intSetting(env, "CATALOG_CACHE_MINUTES", 10, { min: 0, max: 240 }),
    accessLogRetentionDays: intSetting(env, "ACCESS_LOG_RETENTION_DAYS", 180, { min: 1, max: 3650 }),
    draftOrderTag: tag ? tag.slice(0, 40) : "sales-rep-app",
    maxCatalogProducts: 5000,
  };
}

export const config = readConfig();
