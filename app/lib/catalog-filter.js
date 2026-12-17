// Search, filter and sort of the location's product list, in the browser.
import { matchesQuickFilter } from "./quick-filters.js";

export const SORT_OPTIONS = [
  { value: "ordered", label: "Previously ordered first" },
  { value: "best_selling", label: "Best selling" },
  { value: "newest", label: "Newest first" },
  { value: "title", label: "Name A–Z" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "price_desc", label: "Price: high to low" },
];

// Season tags such as SS27, AW26, FW25, SS2027.
const SEASON_PATTERN = /^(SS|AW|FW|HW|PS|PF|RS|CS)[-_ ]?(\d{2}|\d{4})$/i;
const SEASON_RANK = { SS: 1, PS: 1, RS: 1, CS: 1, PF: 2, AW: 3, FW: 3, HW: 3 };

export function seasonOf(tag) {
  const match = String(tag ?? "").trim().match(SEASON_PATTERN);
  if (!match) return null;
  const code = match[1].toUpperCase();
  const year = Number(match[2].length === 4 ? match[2].slice(2) : match[2]);
  return { code, year, rank: SEASON_RANK[code] ?? 0 };
}

/** Season tags found on the products, newest season first (SS27, AW26, SS26, …). */
export function seasonTags(products) {
  const tags = new Map(); // tag (as written) → season
  for (const product of products) {
    for (const tag of product.tags ?? []) {
      const season = seasonOf(tag);
      if (season && ![...tags.keys()].some((t) => t.toLowerCase() === tag.toLowerCase())) tags.set(tag, season);
    }
  }
  return [...tags.entries()].sort(([, a], [, b]) => b.year - a.year || b.rank - a.rank).map(([tag]) => tag);
}

/** Every tag with its product count, A–Z (for the tag filter). */
export function allTags(products) {
  const counts = new Map();
  for (const product of products) for (const tag of product.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: "base", numeric: true }));
}

export function productTypes(products) {
  return [...new Set(products.map((p) => p.productType).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** Lower case, accents removed ("Söt" → "sot"); ø/æ/å-style letters stay as they are. */
export function normalizeText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function searchTokens(query) {
  return normalizeText(query)
    .split(/[\s,]+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function haystack(product) {
  if (!product.__haystack) {
    Object.defineProperty(product, "__haystack", {
      value: normalizeText([product.title, product.handle, product.productType, product.vendor, ...(product.tags ?? [])].join(" ")),
      enumerable: false,
    });
  }
  return product.__haystack;
}

/** Every search word must appear in the title, type, vendor, handle or tags. */
export function matchesSearch(product, tokens) {
  if (!tokens.length) return true;
  const text = haystack(product);
  return tokens.every((token) => text.includes(token));
}

const compact = (text) => normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Collections whose title matches the search, best first (max `limit`): every search word
 * must start a word of the title ("ss27" → "SS27", "SS27 Kids"), or the title without
 * spaces/dashes must contain it ("ss27" → "SS-27"). Exact titles come first.
 */
export function matchCollections(collections, search, limit = 3) {
  const tokens = searchTokens(search);
  const whole = compact(search);
  if (!tokens.length || whole.length < 3) return [];
  const matches = [];
  for (const collection of collections ?? []) {
    const words = normalizeText(collection.title).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const title = compact(collection.title);
    const hit = tokens.every((token) => {
      const bare = compact(token);
      return words.some((word) => word.startsWith(token) || (bare && word.startsWith(bare))) || (bare.length >= 4 && title.includes(bare));
    });
    if (!hit) continue;
    const rank = title === whole ? 0 : title.startsWith(whole) ? 1 : 2;
    matches.push({ collection, rank });
  }
  return matches
    .sort((a, b) => a.rank - b.rank || a.collection.title.length - b.collection.title.length || a.collection.title.localeCompare(b.collection.title))
    .slice(0, limit)
    .map((match) => match.collection);
}

const asSet = (ids) => (ids instanceof Set ? ids : new Set(ids ?? []));

/**
 * @param {Array} products
 * @param {{ search?: string, tags?: string[], quick?: object[], productType?: string, onlyOrdered?: boolean, history?: object|null,
 *   skuMatches?: string[], collectionMatches?: Iterable<string>, inCollection?: Iterable<string>|null }} filters
 *  tags: products with ANY of the selected tags. quick: the chosen quick filters (quick-filters.js); a product must match ALL of them. skuMatches: product IDs found by SKU on the server.
 *  collectionMatches: product IDs of collections whose title matches the search (they count as search hits).
 *  inCollection: product IDs of the collection chosen in the "Collection" filter (null = any collection).
 */
export function filterProducts(
  products,
  { search = "", tags = [], quick = [], productType = "", onlyOrdered = false, history = null, skuMatches = [], collectionMatches = [], inCollection = null } = {},
) {
  const tokens = searchTokens(search);
  const wantedTags = tags.map((tag) => tag.toLowerCase());
  const skuSet = asSet(skuMatches);
  const collectionHits = asSet(collectionMatches);
  const collectionSet = inCollection ? asSet(inCollection) : null;
  return products.filter((product) => {
    if (collectionSet && !collectionSet.has(product.id)) return false;
    if (!matchesSearch(product, tokens) && !skuSet.has(product.id) && !collectionHits.has(product.id)) return false;
    if (wantedTags.length && !(product.tags ?? []).some((tag) => wantedTags.includes(tag.toLowerCase()))) return false;
    if (quick.length && !quick.every((filter) => matchesQuickFilter(product, filter))) return false;
    if (productType && product.productType !== productType) return false;
    if (onlyOrdered && !history?.products?.[product.id]) return false;
    return true;
  });
}

const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
const time = (iso) => (iso ? Date.parse(iso) || 0 : 0);
const rankOf = (product) => (Number.isInteger(product.salesRank) ? product.salesRank : Infinity);
/** Shopify's best-selling order (salesRank, 0 = best); products without a rank last, A–Z. */
const bySales = (a, b) => rankOf(a) - rankOf(b) || byTitle(a, b);
/** Does the list have a best-selling ranking (else the "Best selling" sort is hidden)? */
export const hasSalesRank = (products) => (products ?? []).some((product) => Number.isInteger(product.salesRank));

const priceOf = (product, fallback) => (product.minPrice === null || product.minPrice === undefined ? fallback : product.minPrice);

export function sortProducts(products, sort, history = null) {
  const list = [...products];
  switch (sort) {
    case "newest":
      return list.sort((a, b) => time(b.createdAt) - time(a.createdAt) || byTitle(a, b));
    case "title":
      return list.sort(byTitle);
    case "best_selling":
      return list.sort(bySales);
    case "price_asc":
      return list.sort((a, b) => priceOf(a, Infinity) - priceOf(b, Infinity) || byTitle(a, b));
    case "price_desc":
      return list.sort((a, b) => priceOf(b, -Infinity) - priceOf(a, -Infinity) || byTitle(a, b));
    case "ordered":
    default: {
      const stats = history?.products ?? {};
      return list.sort((a, b) => {
        const sa = stats[a.id];
        const sb = stats[b.id];
        if (sa && !sb) return -1;
        if (sb && !sa) return 1;
        if (sa && sb) return sb.orders - sa.orders || time(sb.lastOrderedAt) - time(sa.lastOrderedAt) || byTitle(a, b);
        // "All other products": best selling first (A–Z when the shop has no ranking).
        return bySales(a, b);
      });
    }
  }
}
