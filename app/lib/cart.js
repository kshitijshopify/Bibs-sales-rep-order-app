// The order being built, kept in the browser (localStorage) per shop and company
// location until it is saved as a draft order. Shopify recalculates every price when
// the draft is checked or saved; the prices here are for the running total only.

import { fixQuantity, normalizeRule, quantityProblem, unitPriceFor } from "./quantity.js";

const STORAGE_PREFIX = "bibs-sro";
export const MAX_CART_LINES = 250;

export const emptyCart = () => ({ lines: {}, contactId: null, note: "", poNumber: "", addShipping: true });
export const cartStorageKey = (shop, locationId) => `${STORAGE_PREFIX}:cart:${shop}:${locationId}`;
export const recentStorageKey = (shop) => `${STORAGE_PREFIX}:recent:${shop}`;

const isVariantId = (id) => /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(String(id));

function cleanLine(line) {
  if (!line || !isVariantId(line.variantId)) return null;
  const quantity = Math.floor(Number(line.quantity) || 0);
  if (quantity <= 0) return null;
  return {
    variantId: line.variantId,
    productId: line.productId ?? null,
    productTitle: String(line.productTitle ?? ""),
    variantTitle: line.variantTitle ? String(line.variantTitle) : null,
    sku: line.sku ?? null,
    image: line.image ?? null,
    price: Number.isFinite(Number(line.price)) && line.price !== null ? Number(line.price) : null,
    currency: line.currency ?? null,
    rule: normalizeRule(line.rule),
    priceBreaks: Array.isArray(line.priceBreaks) ? line.priceBreaks : [],
    // false = out of stock and no release date: cannot be ordered (see orderable.js). Lines saved
    // before this rule existed have no flag and count as orderable until the server checks them.
    orderable: line.orderable !== false,
    quantity,
    addedAt: line.addedAt ?? Date.now(),
  };
}

/** Reads a saved cart; anything broken is dropped instead of breaking the page. */
export function readCart(storage, key) {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return emptyCart();
    const data = JSON.parse(raw);
    const lines = {};
    for (const line of Object.values(data?.lines ?? {})) {
      const clean = cleanLine(line);
      if (clean) lines[clean.variantId] = clean;
    }
    return {
      lines,
      contactId: typeof data?.contactId === "string" ? data.contactId : null,
      note: typeof data?.note === "string" ? data.note : "",
      poNumber: typeof data?.poNumber === "string" ? data.poNumber : "",
      addShipping: data?.addShipping !== false,
    };
  } catch {
    return emptyCart();
  }
}

export function writeCart(storage, key, cart) {
  try {
    if (!Object.keys(cart.lines).length && !cart.note && !cart.poNumber) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(cart));
  } catch {
    // Storage full or blocked: the cart still works for this visit.
  }
}

/**
 * Sets one variant's quantity (0 removes it). `line` carries the display data
 * (titles, image, price, rule) from the product window.
 */
export function setLineQuantity(cart, line, quantity) {
  const lines = { ...cart.lines };
  const value = Math.max(0, Math.floor(Number(quantity) || 0));
  if (value === 0) {
    delete lines[line.variantId];
  } else {
    if (!lines[line.variantId] && Object.keys(lines).length >= MAX_CART_LINES) return cart;
    const clean = cleanLine({ ...lines[line.variantId], ...line, quantity: value, addedAt: lines[line.variantId]?.addedAt });
    if (!clean) return cart;
    lines[line.variantId] = clean;
  }
  return { ...cart, lines };
}

/** Cart line data for a variant from the product window (see product-detail.server.js). */
export function lineFromVariant(product, variant) {
  return {
    variantId: variant.id,
    productId: product.id,
    productTitle: product.title,
    variantTitle: product.singleVariant ? null : variant.title,
    sku: variant.sku ?? null,
    image: variant.image ?? product.image ?? null,
    price: variant.price,
    currency: variant.currency,
    rule: variant.rule,
    priceBreaks: variant.priceBreaks ?? [],
    orderable: variant.orderable !== false,
  };
}

/** Lines that cannot be ordered (out of stock, no release date). */
export const blockedLines = (cart) => Object.values(cart.lines).filter((line) => line.orderable === false);

/**
 * Marks lines as not orderable after the server said so (their stock changed since they were added).
 * Returns the same cart object when nothing changes.
 */
export function markBlocked(cart, variantIds) {
  let lines = null;
  for (const id of variantIds ?? []) {
    const line = cart.lines[id];
    if (!line || line.orderable === false) continue;
    lines ??= { ...cart.lines };
    lines[id] = { ...line, orderable: false };
  }
  return lines ? { ...cart, lines } : cart;
}

/**
 * Brings the stock flags of the cart lines of one product up to date with freshly loaded
 * variants (the product window). Returns the same cart object when nothing changes.
 */
export function syncOrderable(cart, variants) {
  let lines = null;
  for (const variant of variants ?? []) {
    const line = cart.lines[variant.id];
    if (!line) continue;
    const orderable = variant.orderable !== false;
    if (line.orderable === orderable) continue;
    lines ??= { ...cart.lines };
    lines[variant.id] = { ...line, orderable };
  }
  return lines ? { ...cart, lines } : cart;
}

/** Adds lines (e.g. "add last order"): quantities are added and fixed to each variant's rule. */
export function addLines(cart, lines) {
  let next = cart;
  for (const line of lines) {
    const current = next.lines[line.variantId]?.quantity ?? 0;
    next = setLineQuantity(next, line, fixQuantity(current + line.quantity, line.rule));
  }
  return next;
}

export function lineTotal(line) {
  const unit = unitPriceFor(line.price, line.priceBreaks, line.quantity);
  return unit === null || unit === undefined ? null : unit * line.quantity;
}

export function cartSummary(cart) {
  const lines = Object.values(cart.lines);
  let subtotal = 0;
  let unknownPrices = 0;
  let problems = 0;
  let blocked = 0;
  for (const line of lines) {
    if (line.orderable === false) blocked += 1;
    const total = lineTotal(line);
    if (total === null) unknownPrices += 1;
    else subtotal += total;
    if (quantityProblem(line.quantity, line.rule)) problems += 1;
  }
  // Lines added before the customer's prices changed currency: no single total.
  const currencies = new Set(lines.map((line) => line.currency).filter(Boolean));
  return {
    lineCount: lines.length,
    units: lines.reduce((sum, line) => sum + line.quantity, 0),
    subtotal: currencies.size > 1 ? null : subtotal,
    mixedCurrencies: currencies.size > 1,
    unknownPrices,
    problems,
    blocked,
    currency: lines.find((line) => line.currency)?.currency ?? null,
  };
}

/** Lines grouped per product (for the order panel), in the order they were added. */
export function linesByProduct(cart) {
  const groups = new Map();
  const lines = Object.values(cart.lines).sort((a, b) => a.addedAt - b.addedAt);
  for (const line of lines) {
    const key = line.productId ?? line.variantId;
    if (!groups.has(key)) groups.set(key, { productId: line.productId, productTitle: line.productTitle, image: line.image, lines: [] });
    groups.get(key).lines.push(line);
  }
  return [...groups.values()];
}

/** Units per product in the cart (badge on product cards). */
export function unitsByProduct(cart) {
  const units = {};
  for (const line of Object.values(cart.lines)) if (line.productId) units[line.productId] = (units[line.productId] ?? 0) + line.quantity;
  return units;
}

/**
 * Lines where Shopify's calculated unit price differs from the catalog price shown
 * in the app (more than half a cent).
 * @param {Array<{ variantId: string, unitPrice: number|null }>} calculatedLines
 */
export function priceDifferences(cart, calculatedLines, calculatedCurrency = null) {
  const differences = [];
  for (const calculated of calculatedLines ?? []) {
    const line = cart.lines[calculated.variantId];
    if (!line || calculated.unitPrice === null || calculated.unitPrice === undefined) continue;
    // EUR catalog price vs a DKK calculation: not comparable (Shopify converted it).
    if (calculatedCurrency && line.currency && line.currency !== calculatedCurrency) continue;
    const expected = unitPriceFor(line.price, line.priceBreaks, line.quantity);
    if (expected === null || expected === undefined) continue;
    if (Math.abs(expected - calculated.unitPrice) > 0.005) {
      differences.push({ variantId: line.variantId, title: [line.productTitle, line.variantTitle].filter(Boolean).join(" – "), expected, actual: calculated.unitPrice });
    }
  }
  return differences;
}

/** The cart as plain { variantId, quantity } lines for the server. */
export const cartLinesForServer = (cart) => Object.values(cart.lines).map((line) => ({ variantId: line.variantId, quantity: line.quantity }));

/** Lines for "Send to customer's cart": also what the store shows (title, variant, SKU, image). */
export const preparedLinesForServer = (cart) =>
  Object.values(cart.lines).map((line) => ({
    variantId: line.variantId,
    quantity: line.quantity,
    productTitle: line.productTitle,
    variantTitle: line.variantTitle,
    sku: line.sku,
    image: line.image,
  }));

/** Recently opened locations (newest first, max 8). */
export function addRecent(list, entry, max = 8) {
  const clean = (Array.isArray(list) ? list : []).filter((item) => item && item.locationId && item.locationId !== entry.locationId);
  return [{ ...entry, at: Date.now() }, ...clean].slice(0, max);
}

export function readRecent(storage, key) {
  try {
    const list = JSON.parse(storage?.getItem(key) ?? "[]");
    return Array.isArray(list) ? list.filter((item) => item && typeof item.locationId === "string") : [];
  } catch {
    return [];
  }
}
