// Prices in the customer's order currency when their catalog price list is in another one
// (e.g. a Danish store on the EUR "EU" price list: order currency DKK).
//
// Shopify has no DKK catalog price for such a customer (B2B prices come in the price list's
// currency), and `contextualPricing(country: DK)` returns the DK *market* (retail) price,
// not the B2B one (checked on a store). So the DKK amounts come from the same place as the
// draft order's: draftOrderCalculate for this company location in DKK. What the app shows
// is then exactly what the draft order will say.
//
// Guard: the DKK prices must follow the catalog prices (same exchange rate for every
// line, give or take Shopify's rounding). If they do not, Shopify used other prices
// (e.g. retail ones) and the app keeps the catalog prices and says why.

import { buildDraftInput } from "./draft-order.server.js";

export const CONVERT_MUTATION = `#graphql
  mutation SalesRepConvertPrices($input: DraftOrderInput!) {
    draftOrderCalculate(input: $input) {
      calculatedDraftOrder {
        presentmentCurrencyCode
        lineItems {
          quantity
          variant { id }
          originalUnitPriceSet { presentmentMoney { amount currencyCode } }
        }
      }
      userErrors { field message }
    }
  }
`;

const MAX_ITEMS = 250;
// Rounding rules (x.95, whole numbers) move a price by up to about one currency unit;
// prices from another price list move them a lot more.
export const RATE_TOLERANCE = 0.25;
export const ROUNDING_ALLOWANCE = 1;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** Does the location need converted prices? (catalog currency ≠ order currency) */
export const needsConversion = (location, priceCurrency) => Boolean(priceCurrency && location?.currency && priceCurrency !== location.currency);

/**
 * items: [{ variantId, price }] with price in the catalog currency.
 * → { currency, prices: { variantId: amount }, rate, consistent } or { error }
 */
export async function convertPrices(graphql, location, items) {
  const usable = (items ?? []).filter((item) => item?.variantId).slice(0, MAX_ITEMS);
  if (!usable.length) return { error: "No prices to convert." };
  if (!location.defaultContactId) return { error: "This location has no contact, so Shopify cannot price an order for it." };

  const input = buildDraftInput({
    location,
    contactId: location.defaultContactId,
    lines: usable.map((item) => ({ variantId: item.variantId, quantity: 1 })),
  });
  const data = await graphql(CONVERT_MUTATION, { input });
  const payload = data?.draftOrderCalculate;
  const errors = (payload?.userErrors ?? []).map((e) => e?.message).filter(Boolean);
  if (errors.length) return { error: errors.join("; ") };
  const calculated = payload?.calculatedDraftOrder;
  if (!calculated || calculated.presentmentCurrencyCode !== location.currency) {
    return { error: `Shopify did not price the order in ${location.currency}.` };
  }

  const prices = {};
  for (const line of calculated.lineItems ?? []) {
    const amount = Number(line?.originalUnitPriceSet?.presentmentMoney?.amount);
    if (line?.variant?.id && Number.isFinite(amount)) prices[line.variant.id] = amount;
  }
  const priced = usable.filter((item) => Number(item.price) > 0 && prices[item.variantId] > 0);
  if (!priced.length) return { currency: location.currency, prices, rate: null, consistent: true };
  const rate = median(priced.map((item) => prices[item.variantId] / Number(item.price)));
  // Every price must be the catalog price at (about) one exchange rate.
  const consistent = priced.every((item) => {
    const expected = Number(item.price) * rate;
    return Math.abs(prices[item.variantId] - expected) <= Math.max(expected * RATE_TOLERANCE, ROUNDING_ALLOWANCE);
  });
  return { currency: location.currency, prices, rate, consistent };
}

const round2 = (value) => Math.round(value * 100) / 100;

/** A product window's variants in the order currency (exact per variant, breaks via the variant's own rate). */
export function applyToVariants(variants, conversion) {
  return variants.map((variant) => {
    const converted = conversion.prices[variant.id];
    if (converted === undefined || variant.price === null) return variant;
    const rate = variant.price > 0 ? converted / variant.price : conversion.rate;
    const scale = (amount) => (amount === null || amount === undefined || !rate ? amount : round2(amount * rate));
    return {
      ...variant,
      catalogPrice: variant.price,
      catalogCurrency: variant.currency,
      price: converted,
      compareAtPrice: scale(variant.compareAtPrice),
      currency: conversion.currency,
      priceBreaks: variant.priceBreaks.map((b) => ({ ...b, price: scale(b.price) })),
      converted: true,
    };
  });
}

/** Product cards: approximate prices with the catalog's median rate (the product window shows exact ones). */
export function applyRateToProducts(products, conversion) {
  if (!conversion?.rate) return products;
  return products.map((product) => ({
    ...product,
    catalogCurrency: product.currency,
    minPrice: product.minPrice === null ? null : round2(product.minPrice * conversion.rate),
    maxPrice: product.maxPrice === null ? null : round2(product.maxPrice * conversion.rate),
    currency: conversion.currency,
    approximate: true,
  }));
}

export const SAMPLE_VARIANTS_QUERY = `#graphql
  query SalesRepSampleVariants($ids: [ID!]!, $location: ID!) {
    nodes(ids: $ids) {
      ... on Product {
        variants(first: 1) {
          nodes { id contextualPricing(context: { companyLocationId: $location }) { price { amount currencyCode } } }
        }
      }
    }
  }
`;

/** The exchange rate for the product cards, from up to 25 products of the catalog. */
export async function catalogConversion(graphql, location, products) {
  const sample = products.filter((p) => p.minPrice > 0).slice(0, 25).map((p) => p.id);
  if (!sample.length) return { error: "No priced products to convert." };
  const data = await graphql(SAMPLE_VARIANTS_QUERY, { ids: sample, location: location.id });
  const items = [];
  for (const node of data?.nodes ?? []) {
    const variant = node?.variants?.nodes?.[0];
    const price = Number(variant?.contextualPricing?.price?.amount);
    if (variant?.id && Number.isFinite(price)) items.push({ variantId: variant.id, price });
  }
  return convertPrices(graphql, location, items);
}
