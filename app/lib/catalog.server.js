// The location's product list ("catalog snapshot"): every product the customer would
// see when logged in on the storefront, with their catalog price range. Light fields
// only (variants are loaded when a product is opened), so the browser can search,
// filter and sort it instantly.
//
// Visibility: products of the location's catalog publications (or the Online Store
// when no catalog has a publication); `publishedInContext(companyLocationId)` can only
// remove products. Seen on a store: for a location without catalogs it answers true for
// every product (even archived ones), so it is never the only check.

const PRODUCT_CARD_FIELDS = `
  id
  title
  handle
  productType
  vendor
  tags
  category { fullName }
  createdAt
  hasOnlyDefaultVariant
  variantsCount { count }
  featuredMedia { preview { image { url(transform: { maxWidth: 400, maxHeight: 400 }) altText } } }
  publishedInContext(context: { companyLocationId: $location })
  contextualPricing(context: { companyLocationId: $location }) {
    priceRange {
      minVariantPrice { amount currencyCode }
      maxVariantPrice { amount currencyCode }
    }
  }
`;

export const PUBLICATION_PRODUCTS_QUERY = `#graphql
  query SalesRepPublicationProducts($publication: ID!, $location: ID!, $first: Int!, $after: String, $query: String) {
    publication(id: $publication) {
      products(first: $first, after: $after, query: $query, sortKey: TITLE) {
        nodes { ${PRODUCT_CARD_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

export const STORE_PRODUCTS_QUERY = `#graphql
  query SalesRepStoreProducts($location: ID!, $first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: TITLE) {
      nodes { ${PRODUCT_CARD_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

// Requested cost measured on a store: 60 products ≈ 59 points, 250 ≈ 80 points (limit 1000
// per query), so the biggest page Shopify allows means the fewest round trips.
export const CATALOG_PAGE_SIZE = 250;

const toNumber = (amount) => {
  const value = Number(amount);
  return Number.isFinite(value) ? value : null;
};

export function normalizeProduct(node) {
  const range = node.contextualPricing?.priceRange;
  const image = node.featuredMedia?.preview?.image;
  return {
    id: node.id,
    title: node.title,
    handle: node.handle,
    productType: node.productType || "",
    vendor: node.vendor || "",
    tags: node.tags ?? [],
    category: node.category?.fullName ?? "",
    createdAt: node.createdAt ?? null,
    image: image?.url ?? null,
    imageAlt: image?.altText || node.title,
    variantsCount: node.variantsCount?.count ?? 1,
    singleVariant: Boolean(node.hasOnlyDefaultVariant),
    minPrice: toNumber(range?.minVariantPrice?.amount),
    maxPrice: toNumber(range?.maxVariantPrice?.amount),
    currency: range?.minVariantPrice?.currencyCode ?? null,
  };
}

async function loadSource(graphql, source, { locationId, pageSize, state, maxProducts }) {
  let after = null;
  do {
    const variables = { location: locationId, first: pageSize, after, query: source.query };
    const data =
      source.kind === "publication"
        ? await graphql(PUBLICATION_PRODUCTS_QUERY, { ...variables, publication: source.id })
        : await graphql(STORE_PRODUCTS_QUERY, variables);
    const connection = source.kind === "publication" ? data?.publication?.products : data?.products;
    if (!connection) {
      state.missingSources += 1; // e.g. a publication deleted since the catalog was read
      return;
    }
    for (const node of connection.nodes ?? []) {
      state.scanned += 1;
      if (!node?.id || state.products.has(node.id)) continue;
      if (node.publishedInContext === false) {
        state.hidden.add(node.id);
        continue;
      }
      state.products.set(node.id, normalizeProduct(node));
    }
    if (state.products.size >= maxProducts) {
      state.truncated = true;
      return;
    }
    after = connection.pageInfo?.hasNextPage ? connection.pageInfo.endCursor : null;
  } while (after);
}

/**
 * @param {(query: string, variables: object) => Promise<any>} graphql
 * @param {{ locationId: string, visibility: { mode: "publications" | "online_store", publicationIds: string[] } }} options
 */
export async function loadCatalog(graphql, { locationId, visibility, pageSize = CATALOG_PAGE_SIZE, maxProducts = 5000 }) {
  const sources =
    visibility?.mode === "publications" && visibility.publicationIds?.length
      ? visibility.publicationIds.map((id) => ({ kind: "publication", id, query: "status:active" }))
      : [{ kind: "online_store", query: "status:active published_status:published" }];

  const state = { products: new Map(), hidden: new Set(), scanned: 0, missingSources: 0, truncated: false };
  // A location rarely has more than a few publications; load them side by side.
  await Promise.all(sources.map((source) => loadSource(graphql, source, { locationId, pageSize, state, maxProducts })));

  for (const id of state.products.keys()) state.hidden.delete(id);
  const products = [...state.products.values()].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  return {
    products,
    meta: {
      mode: sources[0].kind === "publication" ? "publications" : "online_store",
      sources: sources.length,
      missingSources: state.missingSources,
      scanned: state.scanned,
      hiddenByContext: state.hidden.size,
      truncated: state.truncated,
    },
  };
}
