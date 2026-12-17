// Is the cached catalog of a location out of date? One small query asks Shopify which
// products changed since the catalog was read (max 50), and the answer is compared with what
// the cached cards show. Only a change to something the list shows (title, handle, tags, type,
// vendor, category, a product that left "active", a brand-new product) counts: an order that
// lowers a stock number touches the product too, but must not reload a 5,000 product list.
//
// Not seen by this check (they wait for the cache time or "Refresh catalog"): B2B price list
// changes, images, collection membership, products published to the catalog later.

export const CHANGES_QUERY = `#graphql
  query SalesRepCatalogChanges($query: String!) {
    products(first: 50, query: $query, sortKey: UPDATED_AT, reverse: true) {
      nodes { id title handle productType vendor tags status createdAt category { fullName } }
      pageInfo { hasNextPage }
    }
  }
`;

// Shopify and this server may not agree on the second: look a little further back. A change
// found twice is harmless, the comparison is by content.
const MARGIN_MS = 120_000;

const tagKey = (tags) => [...(tags ?? [])].map((tag) => String(tag).toLowerCase()).sort().join("\u0001");

/** Does the product on Shopify differ from the cached card in something the list shows? */
export function cardFieldsDiffer(cached, node) {
  return (
    (cached.title ?? "") !== (node.title ?? "") ||
    (cached.handle ?? "") !== (node.handle ?? "") ||
    (cached.productType ?? "") !== (node.productType ?? "") ||
    (cached.vendor ?? "") !== (node.vendor ?? "") ||
    (cached.category ?? "") !== (node.category?.fullName ?? "") ||
    tagKey(cached.tags) !== tagKey(node.tags)
  );
}

/**
 * @param {(query: string, variables: object) => Promise<any>} graphql
 * @param {{ fetchedAt: string, products: object[] }} catalog the cached catalog
 * @returns {Promise<boolean>} true = reload it
 */
export async function catalogHasChanged(graphql, catalog) {
  const since = Date.parse(catalog.fetchedAt);
  if (!Number.isFinite(since)) return false;
  const from = new Date(since - MARGIN_MS).toISOString();
  const data = await graphql(CHANGES_QUERY, { query: `updated_at:>'${from}'` });
  const connection = data?.products;
  if (!connection) return false;
  if (connection.pageInfo?.hasNextPage) return true; // too many changes to compare: reload
  const cachedById = new Map(catalog.products.map((product) => [product.id, product]));
  for (const node of connection.nodes ?? []) {
    const cached = cachedById.get(node.id);
    if (cached) {
      if (node.status !== "ACTIVE" || cardFieldsDiffer(cached, node)) return true;
    } else if (node.status === "ACTIVE" && Date.parse(node.createdAt) > since - MARGIN_MS) {
      return true; // a new product: it may belong to this catalog
    }
  }
  return false;
}

/**
 * Asks at most once per `cacheMs` for the same catalog version, and only for a catalog that is
 * at least `minAgeSeconds` old. A Shopify error keeps the cached catalog (never throws).
 */
export function createChangeDetector({ minAgeSeconds, now = () => Date.now(), cacheMs = 30_000 }) {
  const answers = new Map(); // key → { at, promise }
  return {
    async isOutdated({ key, graphql, catalog }) {
      if (!(minAgeSeconds > 0) || !catalog?.fetchedAt) return false;
      const age = now() - Date.parse(catalog.fetchedAt);
      if (!(age >= minAgeSeconds * 1000)) return false;
      const id = `${key}|${catalog.fetchedAt}`;
      const known = answers.get(id);
      if (known && now() - known.at < cacheMs) return known.promise;
      for (const [oldId, entry] of answers) if (now() - entry.at >= cacheMs) answers.delete(oldId);
      const promise = catalogHasChanged(graphql, catalog).catch(() => false);
      answers.set(id, { at: now(), promise });
      return promise;
    },
  };
}
