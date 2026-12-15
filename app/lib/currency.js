// The customer's order currency (BIBS rule): Danish customers order in DKK, everyone else
// in EUR. Used for the customer list, the order page and the draft order's currency.
// Shared by the server and the browser. The rule can be changed with env variables
// (see config.server.js): CURRENCY_BY_COUNTRY="DK:DKK" and DEFAULT_CURRENCY="EUR".

export const DEFAULT_CURRENCY_RULES = Object.freeze({ byCountry: Object.freeze({ DK: "DKK" }), fallback: "EUR" });

const CURRENCY = /^[A-Z]{3}$/;
const COUNTRY = /^[A-Z]{2}$/;

/** "DK:DKK, FO:DKK" + "EUR" → { byCountry: { DK: "DKK", FO: "DKK" }, fallback: "EUR" }. Bad parts are skipped. */
export function parseCurrencyRules(byCountryText, fallbackText) {
  const byCountry = {};
  for (const part of String(byCountryText ?? "").split(",")) {
    const [country, currency] = part.split(":").map((value) => String(value ?? "").trim().toUpperCase());
    if (COUNTRY.test(country) && CURRENCY.test(currency)) byCountry[country] = currency;
  }
  const fallback = String(fallbackText ?? "").trim().toUpperCase();
  return {
    byCountry: Object.keys(byCountry).length ? byCountry : { ...DEFAULT_CURRENCY_RULES.byCountry },
    fallback: CURRENCY.test(fallback) ? fallback : DEFAULT_CURRENCY_RULES.fallback,
  };
}

/**
 * The currency a company location orders in.
 * countryCode: the location's shipping (else billing) country. Without an address,
 * Shopify's own location currency decides when it is one of the rule currencies (DKK).
 */
export function orderCurrencyFor({ countryCode, locationCurrency } = {}, rules = DEFAULT_CURRENCY_RULES) {
  const country = String(countryCode ?? "").trim().toUpperCase();
  if (country) return rules.byCountry[country] ?? rules.fallback;
  if (locationCurrency && Object.values(rules.byCountry).includes(locationCurrency)) return locationCurrency;
  return rules.fallback;
}

/** The currency most catalog prices come in (what Shopify prices this customer in), or null. */
export function mainPriceCurrency(products) {
  const counts = new Map();
  for (const product of products ?? []) if (product?.currency) counts.set(product.currency, (counts.get(product.currency) ?? 0) + 1);
  let best = null;
  for (const [currency, count] of counts) if (!best || count > counts.get(best)) best = currency;
  return best;
}
