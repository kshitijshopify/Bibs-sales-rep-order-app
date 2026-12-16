// Exact prices from the location's own price list in the order currency.
//
// Normally Shopify's catalog price for the location (contextualPricing) is already in the
// order currency and nothing here is used. When it is not (e.g. a Danish customer whose
// catalog has a DKK price list, but Shopify answers in EUR), the DKK prices are read
// straight from that price list: fixed prices and the ones Shopify calculates from the
// price list's adjustment (PriceList.prices returns both). Only when there is no such price
// list does the app fall back to Shopify's converted prices (conversion.server.js, "≈").
//
// Several price lists in the order currency: the lowest price per variant wins, like
// Shopify does for a customer with several catalogs.

const toNumber = (amount) => {
  const value = Number(amount);
  return Number.isFinite(value) ? value : null;
};

export const PRICE_LIST_PRICES_QUERY = `#graphql
  query SalesRepPriceListPrices($id: ID!, $after: String) {
    priceList(id: $id) {
      id
      currency
      prices(first: 250, after: $after) {
        nodes {
          price { amount currencyCode }
          variant { id product { id } }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

export const PRODUCT_PRICE_LIST_QUERY = `#graphql
  query SalesRepProductPriceList($id: ID!, $query: String!) {
    priceList(id: $id) {
      id
      currency
      prices(first: 250, query: $query) {
        nodes {
          price { amount currencyCode }
          compareAtPrice { amount currencyCode }
          quantityPriceBreaks(first: 3) { nodes { minimumQuantity price { amount currencyCode } } }
          variant { id }
        }
      }
    }
  }
`;

export const MAX_PRICE_LIST_PRICES = 25000;

/** Active catalogs of the location whose price list is in the order currency → price list IDs. */
export function priceListsInOrderCurrency(location) {
  if (!location?.currency) return [];
  const ids = (location.activeCatalogs ?? [])
    .filter((catalog) => catalog.priceListId && catalog.priceListCurrency === location.currency)
    .map((catalog) => catalog.priceListId);
  return [...new Set(ids)];
}

/** Keeps the lowest price per variant. */
function keepLowest(map, variantId, entry) {
  const current = map.get(variantId);
  if (!current || entry.price < current.price) map.set(variantId, entry);
}

/**
 * Every price of the price lists, as product price ranges.
 * @returns {Promise<{ currency: string, products: Record<string, { min: number, max: number }>, variants: number, truncated: boolean }>}
 */
export async function loadPriceListRanges(graphql, priceListIds, { currency, maxPrices = MAX_PRICE_LIST_PRICES } = {}) {
  const variants = new Map();
  let truncated = false;
  let read = 0;
  for (const id of priceListIds) {
    let after = null;
    do {
      const data = await graphql(PRICE_LIST_PRICES_QUERY, { id, after });
      const list = data?.priceList;
      if (!list) break; // deleted since the location was read
      if (currency && list.currency !== currency) break;
      for (const node of list.prices?.nodes ?? []) {
        read += 1;
        const price = toNumber(node?.price?.amount);
        const variantId = node?.variant?.id;
        const productId = node?.variant?.product?.id;
        if (price === null || !variantId || !productId) continue;
        keepLowest(variants, variantId, { price, productId });
      }
      after = list.prices?.pageInfo?.hasNextPage ? list.prices.pageInfo.endCursor : null;
      if (after && read >= maxPrices) {
        truncated = true;
        after = null;
      }
    } while (after);
  }
  const products = {};
  for (const { price, productId } of variants.values()) {
    const range = products[productId];
    if (!range) products[productId] = { min: price, max: price };
    else {
      range.min = Math.min(range.min, price);
      range.max = Math.max(range.max, price);
    }
  }
  return { currency, products, variants: variants.size, truncated };
}

/**
 * Product cards: price ranges from the price list. Products the price list has no price
 * for are returned in `missing` (unchanged), so the caller can still convert them.
 */
export function applyPriceListToProducts(products, ranges) {
  const covered = [];
  const missing = [];
  for (const product of products) {
    const range = ranges?.products?.[product.id];
    if (!range) {
      missing.push(product);
      continue;
    }
    covered.push({
      ...product,
      catalogCurrency: product.currency,
      minPrice: range.min,
      maxPrice: range.max,
      currency: ranges.currency,
      fromPriceList: true,
    });
  }
  return { covered, missing };
}

/**
 * One product's variant prices from the price lists: variant ID → { price, compareAtPrice, priceBreaks }.
 */
export async function loadProductPriceListPrices(graphql, priceListIds, productId, { currency } = {}) {
  const numeric = String(productId ?? "").split("/").pop();
  const prices = new Map();
  for (const id of priceListIds) {
    const data = await graphql(PRODUCT_PRICE_LIST_QUERY, { id, query: `product_id:${numeric}` });
    const list = data?.priceList;
    if (!list || (currency && list.currency !== currency)) continue;
    for (const node of list.prices?.nodes ?? []) {
      const price = toNumber(node?.price?.amount);
      const variantId = node?.variant?.id;
      if (price === null || !variantId) continue;
      keepLowest(prices, variantId, {
        price,
        compareAtPrice: toNumber(node.compareAtPrice?.amount),
        priceBreaks: (node.quantityPriceBreaks?.nodes ?? [])
          .map((b) => ({ minimumQuantity: b?.minimumQuantity, price: toNumber(b?.price?.amount) }))
          .filter((b) => b.minimumQuantity > 0 && b.price !== null)
          .sort((a, b) => a.minimumQuantity - b.minimumQuantity),
      });
    }
  }
  return prices;
}

/** Product window: variants get the price list prices; variants without one are returned in `missing`. */
export function applyPriceListToVariants(variants, prices, currency) {
  const missing = [];
  const result = variants.map((variant) => {
    const entry = prices.get(variant.id);
    if (!entry || variant.price === null) {
      if (variant.price !== null) missing.push(variant.id);
      return variant;
    }
    return {
      ...variant,
      catalogPrice: variant.price,
      catalogCurrency: variant.currency,
      price: entry.price,
      compareAtPrice: entry.compareAtPrice,
      priceBreaks: entry.priceBreaks,
      currency,
      fromPriceList: true,
    };
  });
  return { variants: result, missing };
}
