// Who can be ordered: client rule (round 3 follow-up).
//
//   A variant can be ordered when it is available (in stock, backorder allowed or stock not
//   tracked) OR when its product has a release date in the metafield
//   `custom.distributor_order_release_date` (the field the planned-order app uses).
//   Out of stock AND no release date → it cannot be ordered, neither in the product window
//   nor in a draft order, nor in the customer's cart.
//
// Shared by the server (checks the lines again before a draft is calculated / saved) and the
// browser (greys the quantity out and warns). No Node or browser APIs here.

export const DEFAULT_RELEASE_METAFIELD = { namespace: "custom", key: "distributor_order_release_date" };

const NAME = /^[A-Za-z0-9_-]{1,255}$/;

/** RELEASE_DATE_METAFIELD "namespace.key" → { namespace, key }; empty or invalid → the default. */
export function releaseMetafieldSetting(raw) {
  const text = String(raw ?? "").trim();
  const dot = text.indexOf(".");
  if (dot <= 0) return { ...DEFAULT_RELEASE_METAFIELD };
  const namespace = text.slice(0, dot);
  const key = text.slice(dot + 1);
  return NAME.test(namespace) && NAME.test(key) ? { namespace, key } : { ...DEFAULT_RELEASE_METAFIELD };
}

/** BLOCK_OUT_OF_STOCK: on unless it says off / no / false / 0. */
export function blockOutOfStockSetting(raw) {
  return !/^(off|no|none|false|0)$/i.test(String(raw ?? "").trim());
}

/** The metafield value as saved: a trimmed, non-empty string, else null (empty = no release date). */
export function cleanReleaseDate(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, 100);
  return text || null;
}

/** "2026-09-01" or "2026-09-01T00:00:00Z" → "01/09/2026"; anything else is shown as it is. */
export function releaseDateText(value) {
  const text = cleanReleaseDate(value);
  if (!text) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(text);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text;
}

/**
 * @param {{ availableForSale?: boolean, releaseDate?: string | null }} variant
 * @param {{ block?: boolean }} [options] block=false: the rule is switched off, everything can be ordered
 * @returns {{ orderable: boolean, outOfStock: boolean, preorder: boolean }}
 *   preorder = out of stock but has a release date (can be ordered)
 */
export function orderState(variant, { block = true } = {}) {
  const outOfStock = variant?.availableForSale === false;
  const hasRelease = Boolean(cleanReleaseDate(variant?.releaseDate));
  return {
    outOfStock,
    preorder: outOfStock && hasRelease,
    orderable: !block || !outOfStock || hasRelease,
  };
}

/** A cart line saved before this rule existed has no flag: it counts as orderable until checked. */
export const lineIsBlocked = (line) => line?.orderable === false;

/** "The Out of Stock Snowboard – Blue" for messages. */
export function lineName(line) {
  const title = String(line?.productTitle ?? "").trim() || "Product";
  const variant = String(line?.variantTitle ?? "").trim();
  return variant ? `${title} – ${variant}` : title;
}
