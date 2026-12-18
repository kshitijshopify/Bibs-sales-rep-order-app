// The server's own check of the rule in orderable.js, run before a draft order is calculated
// or saved and before an order is sent to the customer's cart.
//
// The browser already greys out such variants, but its data can be old: a cart kept in the
// browser from yesterday, a product window opened before the last unit was sold, a product
// cached for 15 minutes. So the lines are looked up again at that moment: one `nodes` query for
// up to 250 variants (stock + the product's release date metafield).

import { AdminApiError } from "./admin-api.server.js";
import { DEFAULT_RELEASE_METAFIELD, orderState } from "./orderable.js";
import { releaseDateField } from "./product-detail.server.js";

export function buildStockQuery(releaseMetafield = DEFAULT_RELEASE_METAFIELD) {
  return `#graphql
  query SalesRepStockCheck($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        title
        sku
        availableForSale
        product { id title ${releaseDateField(releaseMetafield)} }
      }
    }
  }
`;
}

const MAX_IDS = 250;
const NAMES_IN_MESSAGE = 5;

/**
 * The lines that cannot be ordered: out of stock and the product has no release date.
 * A variant Shopify does not know any more is left alone (Shopify refuses it by itself).
 *
 * @param {(query: string, variables: object) => Promise<any>} graphql
 * @param {Array<{ variantId: string }>} lines already cleaned (see cleanLines)
 * @returns {Promise<Array<{ variantId: string, productId: string | null, productTitle: string, variantTitle: string | null, sku: string | null }>>}
 */
export async function findBlockedLines(graphql, lines, { releaseMetafield = DEFAULT_RELEASE_METAFIELD, blockOutOfStock = true } = {}) {
  if (!blockOutOfStock) return [];
  const ids = [...new Set(lines.map((line) => line.variantId))].slice(0, MAX_IDS);
  if (!ids.length) return [];
  const data = await graphql(buildStockQuery(releaseMetafield), { ids });
  const blocked = [];
  for (const node of data?.nodes ?? []) {
    if (!node?.id) continue;
    const state = orderState({ availableForSale: node.availableForSale, releaseDate: node.product?.releaseDate?.value });
    if (state.orderable) continue;
    blocked.push({
      variantId: node.id,
      productId: node.product?.id ?? null,
      productTitle: node.product?.title ?? "Product",
      // "Default Title" is the name of a product without options.
      variantTitle: node.title && node.title !== "Default Title" ? node.title : null,
      sku: node.sku || null,
    });
  }
  return blocked;
}

/** "A, B – Blue and 3 more" for a message. */
export function namesText(blocked) {
  const names = blocked.map((line) => (line.variantTitle ? `${line.productTitle} – ${line.variantTitle}` : line.productTitle));
  const shown = names.slice(0, NAMES_IN_MESSAGE).join(", ");
  return names.length > NAMES_IN_MESSAGE ? `${shown} and ${names.length - NAMES_IN_MESSAGE} more` : shown;
}

/** Throws an "out_of_stock" error that carries the variant IDs, so the app can mark those lines. */
export async function assertLinesOrderable(graphql, lines, options) {
  const blocked = await findBlockedLines(graphql, lines, options);
  if (!blocked.length) return;
  throw new AdminApiError(
    `${blocked.length === 1 ? "This product is" : "These products are"} out of stock and ${
      blocked.length === 1 ? "has" : "have"
    } no release date, so ${blocked.length === 1 ? "it" : "they"} cannot be ordered: ${namesText(blocked)}. Remove ${
      blocked.length === 1 ? "it" : "them"
    } from the order and try again.`,
    "out_of_stock",
    { variantIds: blocked.map((line) => line.variantId) },
  );
}
