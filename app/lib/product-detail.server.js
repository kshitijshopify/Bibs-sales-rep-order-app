// One product with its variants, as the location sees it: catalog price per variant,
// quantity rules (min / max / increment), volume price breaks and stock.
//
// Visibility (checked on a store, see the notes in catalog.server.js):
// - the product must be ACTIVE and on the location's channel: one of its catalog
//   publications (product-level publishedOnPublication), or the Online Store (publishedAt)
//   when no catalog has a publication. publishedInContext alone is not enough: Shopify
//   answers true for every product of a location without catalogs.
// - variants unpublished from all of the location's catalog publications are left out
//   (variant-level publishedOnPublication is true unless a variant was excluded).

import { AdminApiError } from "./admin-api.server.js";
import { DEFAULT_RELEASE_METAFIELD, cleanReleaseDate, orderState } from "./orderable.js";

// Requested cost measured on a store: 250 variants with 8 publication checks ≈ 150 points.
export const VARIANTS_PER_PAGE = 250;
const MAX_PUBLICATION_CHECKS = 8;

/** GraphQL for the product's release date metafield (the names are checked in orderable.js). */
export function releaseDateField(metafield = DEFAULT_RELEASE_METAFIELD, alias = "releaseDate") {
  return `${alias}: metafield(namespace: ${JSON.stringify(metafield.namespace)}, key: ${JSON.stringify(metafield.key)}) { value }`;
}

/** The product query, with one `publishedOnPublication` check per catalog publication. */
export function buildProductQuery(publicationCount, releaseMetafield = DEFAULT_RELEASE_METAFIELD) {
  const count = Math.min(publicationCount, MAX_PUBLICATION_CHECKS);
  const declarations = Array.from({ length: count }, (_, i) => `, $p${i}: ID!`).join("");
  const checks = Array.from({ length: count }, (_, i) => `pub${i}: publishedOnPublication(publicationId: $p${i})`).join("\n          ");
  const productChecks = Array.from({ length: count }, (_, i) => `ppub${i}: publishedOnPublication(publicationId: $p${i})`).join("\n      ");
  return `#graphql
  query SalesRepProduct($id: ID!, $location: ID!, $after: String${declarations}) {
    product(id: $id) {
      id
      title
      handle
      productType
      vendor
      tags
      status
      publishedAt
      ${productChecks}
      hasOnlyDefaultVariant
      ${releaseDateField(releaseMetafield)}
      featuredMedia { preview { image { url(transform: { maxWidth: 640, maxHeight: 640 }) large: url(transform: { maxWidth: 1600, maxHeight: 1600 }) altText } } }
      publishedInContext(context: { companyLocationId: $location })
      variants(first: ${VARIANTS_PER_PAGE}, after: $after) {
        nodes {
          id
          title
          sku
          availableForSale
          inventoryQuantity
          inventoryPolicy
          inventoryItem { tracked }
          selectedOptions { name value }
          media(first: 1) { nodes { preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) large: url(transform: { maxWidth: 1600, maxHeight: 1600 }) altText } } } }
          ${checks}
          contextualPricing(context: { companyLocationId: $location }) {
            price { amount currencyCode }
            compareAtPrice { amount currencyCode }
            quantityRule { minimum maximum increment }
            quantityPriceBreaks(first: 3) { nodes { minimumQuantity price { amount currencyCode } } }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;
}

const toNumber = (amount) => {
  const value = Number(amount);
  return Number.isFinite(value) ? value : null;
};

export function normalizeVariant(node, publicationCount) {
  const pricing = node.contextualPricing ?? {};
  const rule = pricing.quantityRule ?? {};
  const checks = Array.from({ length: Math.min(publicationCount, MAX_PUBLICATION_CHECKS) }, (_, i) => node[`pub${i}`]);
  return {
    id: node.id,
    title: node.title,
    sku: node.sku || null,
    options: (node.selectedOptions ?? []).map((option) => ({ name: option.name, value: option.value })),
    image: node.media?.nodes?.[0]?.preview?.image?.url ?? null,
    imageLarge: node.media?.nodes?.[0]?.preview?.image?.large ?? null,
    availableForSale: node.availableForSale !== false,
    inventoryQuantity: Number.isFinite(node.inventoryQuantity) ? node.inventoryQuantity : null,
    continueSelling: node.inventoryPolicy === "CONTINUE",
    // Untracked stock is always available (its quantity means nothing).
    tracked: node.inventoryItem?.tracked !== false,
    // No publication checks (Online Store mode) → visible.
    visible: checks.length === 0 || checks.some(Boolean),
    price: toNumber(pricing.price?.amount),
    compareAtPrice: toNumber(pricing.compareAtPrice?.amount),
    currency: pricing.price?.currencyCode ?? null,
    rule: {
      minimum: Math.max(1, rule.minimum ?? 1),
      maximum: rule.maximum ?? null,
      increment: Math.max(1, rule.increment ?? 1),
    },
    priceBreaks: (pricing.quantityPriceBreaks?.nodes ?? [])
      .map((b) => ({ minimumQuantity: b.minimumQuantity, price: toNumber(b.price?.amount) }))
      .filter((b) => b.minimumQuantity > 0 && b.price !== null)
      .sort((a, b) => a.minimumQuantity - b.minimumQuantity),
  };
}

/** Product on one of the catalog publications, or (no publications) on the Online Store. */
export function onLocationChannel(node, publicationCount) {
  const count = Math.min(publicationCount, MAX_PUBLICATION_CHECKS);
  if (!count) return Boolean(node.publishedAt);
  return Array.from({ length: count }, (_, i) => node[`ppub${i}`]).some(Boolean);
}

/**
 * @param {(query: string, variables: object) => Promise<any>} graphql
 * @param {{ productId: string, locationId: string, publicationIds: string[], releaseMetafield?: { namespace: string, key: string }, blockOutOfStock?: boolean }} options
 *   blockOutOfStock: variants that are out of stock and have no release date get orderable = false
 */
export async function loadProductDetail(
  graphql,
  { productId, locationId, publicationIds = [], releaseMetafield = DEFAULT_RELEASE_METAFIELD, blockOutOfStock = true },
) {
  const pubs = publicationIds.slice(0, MAX_PUBLICATION_CHECKS);
  const query = buildProductQuery(pubs.length, releaseMetafield);
  const pubVariables = Object.fromEntries(pubs.map((id, i) => [`p${i}`, id]));

  let product = null;
  const variants = [];
  let after = null;
  do {
    const data = await graphql(query, { id: productId, location: locationId, after, ...pubVariables });
    const node = data?.product;
    if (!node) throw new AdminApiError("This product was not found.", "not_found");
    if (!product) {
      const image = node.featuredMedia?.preview?.image;
      product = {
        id: node.id,
        title: node.title,
        handle: node.handle,
        productType: node.productType || "",
        vendor: node.vendor || "",
        tags: node.tags ?? [],
        singleVariant: Boolean(node.hasOnlyDefaultVariant),
        releaseDate: cleanReleaseDate(node.releaseDate?.value),
        image: image?.url ?? null,
        imageLarge: image?.large ?? null,
        imageAlt: image?.altText || node.title,
        visible: node.status === "ACTIVE" && node.publishedInContext !== false && onLocationChannel(node, pubs.length),
      };
    }
    for (const variantNode of node.variants?.nodes ?? []) variants.push(normalizeVariant(variantNode, pubs.length));
    after = node.variants?.pageInfo?.hasNextPage ? node.variants.pageInfo.endCursor : null;
  } while (after && variants.length < 500);

  // The release date belongs to the product; every variant gets what it means for ordering.
  const visibleVariants = (product.visible ? variants.filter((variant) => variant.visible) : []).map((variant) => {
    const state = orderState({ availableForSale: variant.availableForSale, releaseDate: product.releaseDate }, { block: blockOutOfStock });
    return { ...variant, releaseDate: product.releaseDate, orderable: state.orderable, preorder: state.preorder };
  });
  return { ...product, variants: visibleVariants, hiddenVariants: variants.length - visibleVariants.length };
}
