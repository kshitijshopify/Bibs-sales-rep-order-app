// Quantity rules and volume prices from the B2B catalog (shared by server and browser).
// Shopify rule: a quantity is valid when it is a multiple of `increment`, at least
// `minimum` and at most `maximum` (when set). 0 means "not in the order".

export function normalizeRule(rule) {
  const minimum = Math.max(1, Math.floor(Number(rule?.minimum) || 1));
  const increment = Math.max(1, Math.floor(Number(rule?.increment) || 1));
  const maximumRaw = Math.floor(Number(rule?.maximum) || 0);
  return { minimum, increment, maximum: maximumRaw > 0 ? maximumRaw : null };
}

const isDefaultRule = (rule) => rule.minimum === 1 && rule.increment === 1 && rule.maximum === null;

/** Nearest valid quantity at or above `quantity` (capped at the maximum). 0 stays 0. */
export function fixQuantity(quantity, rawRule) {
  const rule = normalizeRule(rawRule);
  const value = Math.floor(Number(quantity) || 0);
  if (value <= 0) return 0;
  let fixed = Math.ceil(value / rule.increment) * rule.increment;
  fixed = Math.max(fixed, rule.minimum);
  if (rule.maximum !== null && fixed > rule.maximum) fixed = Math.floor(rule.maximum / rule.increment) * rule.increment;
  return Math.max(0, fixed);
}

/** + / − buttons: one step of `increment`; below the minimum goes to 0, from 0 goes to the minimum. */
export function stepQuantity(current, rawRule, direction) {
  const rule = normalizeRule(rawRule);
  const value = Math.max(0, Math.floor(Number(current) || 0));
  if (direction > 0) {
    const next = value <= 0 ? rule.minimum : fixQuantity(value + rule.increment, rule);
    return rule.maximum !== null && next > rule.maximum ? value : next;
  }
  const next = value - rule.increment;
  return next < rule.minimum ? 0 : fixQuantity(next, rule);
}

/** null when the quantity is fine, else a short reason. */
export function quantityProblem(quantity, rawRule) {
  const rule = normalizeRule(rawRule);
  const value = Math.floor(Number(quantity) || 0);
  if (value <= 0) return null;
  if (value < rule.minimum) return `Minimum ${rule.minimum}`;
  if (rule.maximum !== null && value > rule.maximum) return `Maximum ${rule.maximum}`;
  if (value % rule.increment !== 0) return `Steps of ${rule.increment}`;
  return null;
}

/** "Min 6 · steps of 6 · max 120", or "" for the default rule. */
export function ruleText(rawRule) {
  const rule = normalizeRule(rawRule);
  if (isDefaultRule(rule)) return "";
  const parts = [];
  if (rule.minimum > 1) parts.push(`Min ${rule.minimum}`);
  if (rule.increment > 1) parts.push(`steps of ${rule.increment}`);
  if (rule.maximum !== null) parts.push(`max ${rule.maximum}`);
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Unit price for a quantity: the best volume price break reached, else the catalog price. */
export function unitPriceFor(price, priceBreaks, quantity) {
  let unit = price;
  for (const priceBreak of priceBreaks ?? []) {
    if (quantity >= priceBreak.minimumQuantity && priceBreak.price !== null && priceBreak.price !== undefined) unit = priceBreak.price;
  }
  return unit;
}
