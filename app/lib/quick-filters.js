// Quick filters (the chips under the search box) and product labels. Both are driven by
// product tags (or, for a filter set up that way, the product category), so the shop's team
// controls them in Shopify.
// Plain JS used by the browser and by the server settings (config.server.js).

const fold = (text) =>
  String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
/** "Qty:Flow-Pack" → "qty flow pack" (letters and digits only, single spaces). */
const words = (text) => fold(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const squash = (text) => words(text).replace(/ /g, "");

/**
 * Does the text contain the term as whole words? "Qty:Flow Pack", "flow-pack" and
 * "label:Flow Pack" contain "Flow Pack"; "FlowPack" equals it (spaces ignored);
 * "Overflow Package" does not.
 */
export function textHasTerm(text, term) {
  const wanted = words(term);
  if (!wanted || !text) return false;
  if (` ${words(text)} `.includes(` ${wanted} `)) return true;
  const value = String(text).split(":").pop();
  return squash(value) === squash(term);
}

/**
 * Is the tag exactly this tag? Upper/lower case, accents, spaces and dashes do not matter
 * ("Qty:Flow Pack" = "qty:flow-pack"), and the storefront's "label:" prefix is allowed
 * ("label:Glow" = "Glow"). "Qty:Glow Pack" is not "Glow".
 */
export function tagIs(tag, term) {
  const wanted = squash(term);
  if (!wanted || !tag) return false;
  const have = squash(tag);
  return have === wanted || have === `label${wanted}`;
}

export const productHasTag = (product, term) => (product.tags ?? []).some((tag) => tagIs(tag, term));

/**
 * Looser than tagIs, for labels: the tag is the term or has it as whole words ("label:Phase out",
 * "Phase out SS26", "phase-out", "PHASEOUT"). A label that is missed is worse than one too many.
 */
export const tagMentions = (tag, term) => tagIs(tag, term) || textHasTerm(tag, term);

/** Shopify product category (its full path, so "Colour" also finds sub-categories) or the product type. */
export const productInCategory = (product, term) => textHasTerm(product.category, term) || textHasTerm(product.productType, term);

/** @param {{ tag?: string, category?: string }} filter */
export function matchesQuickFilter(product, filter) {
  if (filter.tag) return productHasTag(product, filter.tag);
  if (filter.category) return productInCategory(product, filter.category);
  return false;
}

/** How many products each quick filter finds (shown on its chip). */
export const quickFilterCounts = (products, filters) =>
  Object.fromEntries(filters.map((filter) => [filter.id, products.filter((product) => matchesQuickFilter(product, filter)).length]));

// BIBS tags: "Qty:Flow Pack", "Glow", "Type:Colour".
export const DEFAULT_QUICK_FILTERS = [
  { id: "q0-flowpack", label: "Flow Pack", tag: "Qty:Flow Pack" },
  { id: "q1-glow", label: "Glow", tag: "Glow" },
  { id: "q2-colour", label: "Colour", tag: "Type:Colour" },
];
const MAX_QUICK_FILTERS = 8;

const clean = (value) => String(value ?? "").trim().slice(0, 60);

/**
 * QUICK_FILTERS → the chips. Empty = the defaults above; "off" = no chips; otherwise JSON like
 * [{"label":"Flow Pack","tag":"Qty:Flow Pack"},{"label":"Hats","category":"Hats"}] (tag = exact tag,
 * category = Shopify product category or product type).
 */
export function parseQuickFilters(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return DEFAULT_QUICK_FILTERS;
  if (/^(off|none|no|false|0)$/i.test(text)) return [];
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return DEFAULT_QUICK_FILTERS;
  }
  if (!Array.isArray(list)) return DEFAULT_QUICK_FILTERS;
  if (!list.length) return [];
  const filters = [];
  for (const item of list.slice(0, MAX_QUICK_FILTERS)) {
    const tag = clean(item?.tag);
    const category = clean(item?.category);
    const label = clean(item?.label) || tag || category;
    if (!label || (!tag && !category)) continue;
    filters.push({ id: `q${filters.length}-${squash(label)}`, label, ...(tag ? { tag } : { category }) });
  }
  return filters.length ? filters : DEFAULT_QUICK_FILTERS;
}

/** PHASE_OUT_TAG → the tag that shows the "Phase out" label ("off" = no label). */
export function phaseOutTagSetting(raw) {
  const text = String(raw ?? "").trim();
  if (/^(off|none|no|false|0)$/i.test(text)) return null;
  return text ? text.slice(0, 60) : "Phase out";
}

/** Labels on a product tile, like the storefront's "PHASE OUT". */
export function productLabels(product, phaseOutTag) {
  const labels = [];
  if (phaseOutTag && (product.tags ?? []).some((tag) => tagMentions(tag, phaseOutTag))) labels.push({ id: "phase-out", text: "Phase out" });
  return labels;
}
