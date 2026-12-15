// Customer picker: find B2B companies and their locations by name.
// Two searches run together: companies by company name and locations by location
// name, so "Copenhagen" finds a company's Copenhagen store too.

import { DEFAULT_CURRENCY_RULES, orderCurrencyFor } from "./currency.js";

const LOCATION_FIELDS = `
  id
  name
  currency
  shippingAddress { city countryCode }
`;

export const COMPANY_SEARCH_QUERY = `#graphql
  query SalesRepCompanySearch($query: String, $withQuery: Boolean!) {
    companies(first: 20, query: $query, sortKey: NAME) {
      nodes {
        id
        name
        locationsCount { count }
        locations(first: 15, sortKey: NAME) { nodes { ${LOCATION_FIELDS} } }
      }
      pageInfo { hasNextPage }
    }
    companyLocations(first: 20, query: $query, sortKey: COMPANY_AND_LOCATION_NAME) @include(if: $withQuery) {
      nodes {
        ${LOCATION_FIELDS}
        company { id name locationsCount { count } }
      }
    }
  }
`;

/**
 * Turns what the rep typed into a Shopify search query: special characters are
 * removed, words are kept as typed ("baby sh" → "baby sh"). Empty → null (all
 * companies, A–Z).
 * No "*": Shopify's company search already matches the start of a name ("Pow" finds
 * Powderbound), and a wildcard on the default field finds nothing (tested on a store).
 */
export function buildSearchQuery(text) {
  const words = String(text ?? "")
    .replace(/[\\:()"'*<>=!{}[\]^~]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word && !/^(and|or|not)$/i.test(word))
    .slice(0, 6);
  return words.length ? words.join(" ") : null;
}

const toLocation = (node, currencyRules) => ({
  id: node.id,
  name: node.name,
  // The currency the customer orders in (DK → DKK, others → EUR), see currency.js.
  currency: orderCurrencyFor({ countryCode: node.shippingAddress?.countryCode, locationCurrency: node.currency }, currencyRules),
  city: node.shippingAddress?.city ?? null,
  countryCode: node.shippingAddress?.countryCode ?? null,
});

/** Merges both result lists into companies with their (matching) locations. */
export function mergeCompanyResults(data, currencyRules = DEFAULT_CURRENCY_RULES) {
  const companies = new Map();
  for (const company of data?.companies?.nodes ?? []) {
    companies.set(company.id, {
      id: company.id,
      name: company.name,
      locationsTotal: company.locationsCount?.count ?? company.locations?.nodes?.length ?? 0,
      locations: (company.locations?.nodes ?? []).map((node) => toLocation(node, currencyRules)),
    });
  }
  for (const node of data?.companyLocations?.nodes ?? []) {
    if (!node?.company) continue;
    let company = companies.get(node.company.id);
    if (!company) {
      company = { id: node.company.id, name: node.company.name, locationsTotal: node.company.locationsCount?.count ?? 1, locations: [] };
      companies.set(company.id, company);
    }
    if (!company.locations.some((location) => location.id === node.id)) company.locations.push(toLocation(node, currencyRules));
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return [...companies.values()]
    .map((company) => ({ ...company, locations: [...company.locations].sort(byName) }))
    .filter((company) => company.locations.length > 0)
    .sort(byName);
}

/** { companies, more }: `more` when Shopify has more companies than the first 20. */
export async function searchCompanies(graphql, text, { currencyRules = DEFAULT_CURRENCY_RULES } = {}) {
  const query = buildSearchQuery(text);
  const data = await graphql(COMPANY_SEARCH_QUERY, { query, withQuery: Boolean(query) });
  return { companies: mergeCompanyResults(data, currencyRules), more: Boolean(data?.companies?.pageInfo?.hasNextPage) };
}
