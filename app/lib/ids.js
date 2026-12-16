// Shopify GID helpers, used on the server and in the browser.

const GID_PATTERN = /^gid:\/\/shopify\/([A-Za-z]+)\/(\d+)$/;

/**
 * "123" or "gid://shopify/Type/123" → "gid://shopify/Type/123".
 * Anything else (another type, junk) → null.
 */
export function toGid(type, value) {
  const text = String(value ?? "").trim();
  const match = text.match(GID_PATTERN);
  if (match) return match[1] === type ? text : null;
  return /^\d+$/.test(text) ? `gid://shopify/${type}/${text}` : null;
}

/** "gid://shopify/Type/123" or "123" → "123"; anything else → null. */
export function numericId(value) {
  const text = String(value ?? "").trim();
  const match = text.match(GID_PATTERN);
  if (match) return match[2];
  return /^\d+$/.test(text) ? text : null;
}

/** "1,2, gid://shopify/Product/3" → valid unique GIDs of the type (max `limit`). */
export function gidList(type, value, limit = 50) {
  const ids = String(value ?? "")
    .split(",")
    .map((part) => toGid(type, part))
    .filter(Boolean);
  return [...new Set(ids)].slice(0, limit);
}

/**
 * Admin page of a company, or of one of its locations ("press the company name").
 * Opened with target="_top" from the embedded app. null without a valid company ID.
 */
export function companyAdminUrl(companyId, locationId = null) {
  const company = numericId(companyId);
  if (!company) return null;
  if (locationId === null || locationId === undefined) return `shopify://admin/companies/${company}`;
  const location = numericId(locationId);
  return location ? `shopify://admin/companies/${company}/locations/${location}` : null;
}
