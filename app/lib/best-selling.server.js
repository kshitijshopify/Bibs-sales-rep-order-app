// "Best selling" order of the products, for the products a customer has not ordered before.
//
// The Admin API cannot sort products by sales (ProductSortKeys has no BEST_SELLING), but a
// collection's products can be (ProductCollectionSortKeys.BEST_SELLING, Shopify's own
// store-wide sales ranking, the same as "Best selling" on the storefront). So the ranking
// is read from one collection that holds all products: BEST_SELLING_COLLECTION (handle or
// ID), else the first that exists of DEFAULT_HANDLES. Only product IDs are read.

import { toGid } from "./ids.js";

export const DEFAULT_HANDLES = ["all", "all-products"];
export const MAX_RANKED_PRODUCTS = 10000;

export const BEST_SELLING_QUERY = `#graphql
  query SalesRepBestSelling($identifier: CollectionIdentifierInput!, $after: String) {
    collectionByIdentifier(identifier: $identifier) {
      id
      title
      products(first: 250, after: $after, sortKey: BEST_SELLING) {
        nodes { id }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

/** "all" → { handle: "all" }; "123" / "gid://shopify/Collection/123" → { id }. */
export function collectionIdentifier(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const id = toGid("Collection", text);
  if (id) return { id };
  if (text.startsWith("gid://")) return null; // another type: not a collection
  return { handle: text.toLowerCase() };
}

async function rankFrom(graphql, identifier, maxProducts) {
  const ids = [];
  let after = null;
  let collection = null;
  let truncated = false;
  do {
    const data = await graphql(BEST_SELLING_QUERY, { identifier, after });
    const node = data?.collectionByIdentifier;
    if (!node) return null;
    collection = collection ?? { id: node.id, title: node.title };
    for (const product of node.products?.nodes ?? []) if (product?.id) ids.push(product.id);
    after = node.products?.pageInfo?.hasNextPage ? node.products.pageInfo.endCursor : null;
    if (after && ids.length >= maxProducts) {
      truncated = true;
      after = null;
    }
  } while (after);
  return { collection, ids, truncated };
}

/**
 * @returns {Promise<{ collection: { id, title } | null, ids: string[], truncated: boolean, configured: boolean, error?: string }>}
 *   ids: product GIDs, best selling first. No collection → ids is empty.
 */
export async function loadBestSelling(graphql, configured, { maxProducts = MAX_RANKED_PRODUCTS } = {}) {
  if (configured) {
    const identifier = collectionIdentifier(configured);
    if (!identifier) return { collection: null, ids: [], truncated: false, configured: true, error: `“${configured}” is not a collection handle or ID.` };
    const found = await rankFrom(graphql, identifier, maxProducts);
    return found
      ? { ...found, configured: true }
      : { collection: null, ids: [], truncated: false, configured: true, error: `The collection “${configured}” was not found.` };
  }
  for (const handle of DEFAULT_HANDLES) {
    const found = await rankFrom(graphql, { handle }, maxProducts);
    if (found) return { ...found, configured: false };
  }
  return { collection: null, ids: [], truncated: false, configured: false };
}

/** Puts `salesRank` (0 = best selling) on the products in the ranking; others get null. */
export function applySalesRank(products, ranking) {
  const rank = new Map((ranking?.ids ?? []).map((id, index) => [id, index]));
  return products.map((product) => ({ ...product, salesRank: rank.has(product.id) ? rank.get(product.id) : null }));
}
