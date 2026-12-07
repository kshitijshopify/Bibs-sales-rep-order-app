// Collections, for the "Collection" filter and for collection names in the search (e.g. a
// collection called "SS27" whose products have no SS27 tag).
// Collection.products has no filter argument, so a collection's product IDs are loaded once
// (cached) and the browser keeps only the products that are in the location's own product
// list: a collection never shows a product the customer cannot buy.

import { AdminApiError } from "./admin-api.server.js";
import { numericId } from "./ids.js";

// Only collections on the Online Store (what buyers can browse), without empty ones.
export const COLLECTIONS_QUERY = `#graphql
  query SalesRepCollections($after: String) {
    collections(first: 250, after: $after, sortKey: TITLE, query: "published_status:published") {
      nodes {
        id
        title
        handle
        productsCount { count }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

export const COLLECTION_PRODUCTS_QUERY = `#graphql
  query SalesRepCollectionProducts($id: ID!, $after: String) {
    collection(id: $id) {
      id
      title
      products(first: 250, after: $after) {
        nodes { id }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

export const MAX_COLLECTIONS = 2000;
export const MAX_COLLECTION_PRODUCTS = 5000;

export function normalizeCollection(node) {
  if (!node?.id || !node.title) return null;
  const count = node.productsCount?.count;
  return { id: node.id, title: node.title, handle: node.handle ?? "", productsCount: Number.isFinite(count) ? count : null };
}

/** Published collections A–Z: [{ id, title, handle, productsCount }]. */
export async function loadCollections(graphql, { maxCollections = MAX_COLLECTIONS } = {}) {
  const collections = [];
  let after = null;
  let truncated = false;
  do {
    const data = await graphql(COLLECTIONS_QUERY, { after });
    const connection = data?.collections;
    for (const node of connection?.nodes ?? []) {
      const collection = normalizeCollection(node);
      if (collection && collection.productsCount !== 0) collections.push(collection);
    }
    after = connection?.pageInfo?.hasNextPage ? connection.pageInfo.endCursor : null;
    if (after && collections.length >= maxCollections) {
      truncated = true;
      after = null;
    }
  } while (after);
  return { collections: collections.slice(0, maxCollections), truncated };
}

/** { id, title, productIds (numeric, as strings), truncated } of one collection. */
export async function loadCollectionProducts(graphql, collectionId, { maxProducts = MAX_COLLECTION_PRODUCTS } = {}) {
  const productIds = [];
  let title = null;
  let after = null;
  let truncated = false;
  do {
    const data = await graphql(COLLECTION_PRODUCTS_QUERY, { id: collectionId, after });
    const collection = data?.collection;
    if (!collection) throw new AdminApiError("This collection was not found.", "not_found");
    title = collection.title;
    for (const node of collection.products?.nodes ?? []) {
      const id = numericId(node?.id);
      if (id) productIds.push(id);
    }
    after = collection.products?.pageInfo?.hasNextPage ? collection.products.pageInfo.endCursor : null;
    if (after && productIds.length >= maxProducts) {
      truncated = true;
      after = null;
    }
  } while (after);
  return { id: collectionId, title, productIds: productIds.slice(0, maxProducts), truncated };
}
