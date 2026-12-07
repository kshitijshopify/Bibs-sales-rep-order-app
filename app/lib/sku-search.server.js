// SKU search: the product list in the browser has no SKUs (variants load later), so a
// search term that looks like an article number is also looked up here. The browser
// only shows the returned products that are in the location's own product list.

export const SKU_SEARCH_QUERY = `#graphql
  query SalesRepSkuSearch($query: String!) {
    productVariants(first: 30, query: $query) {
      nodes { product { id } }
    }
  }
`;

/** "ab-123" → "sku:ab-123*"; null when the term is too short or has no letter/digit. */
export function buildSkuQuery(term) {
  const clean = String(term ?? "")
    .trim()
    .replace(/[\\:()"'*<>=!{}[\]^~\s]/g, "");
  if (clean.length < 3 || !/[a-z0-9]/i.test(clean)) return null;
  return `sku:${clean.slice(0, 60)}*`;
}

export async function searchSkus(graphql, term) {
  const query = buildSkuQuery(term);
  if (!query) return [];
  const data = await graphql(SKU_SEARCH_QUERY, { query });
  return [...new Set((data?.productVariants?.nodes ?? []).map((node) => node?.product?.id).filter(Boolean))];
}
