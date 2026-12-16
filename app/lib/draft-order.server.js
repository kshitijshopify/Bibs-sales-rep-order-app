// Draft orders for the company location: check prices (draftOrderCalculate) and save
// (draftOrderCreate). Line prices are NOT sent: Shopify applies the location's B2B
// catalog prices, quantity price breaks and payment terms itself.

import { AdminApiError, assertNoUserErrors } from "./admin-api.server.js";

const MONEY = "presentmentMoney { amount currencyCode }";

export const CALCULATE_MUTATION = `#graphql
  mutation SalesRepCalculateDraft($input: DraftOrderInput!) {
    draftOrderCalculate(input: $input) {
      calculatedDraftOrder {
        presentmentCurrencyCode
        taxesIncluded
        totalQuantityOfLineItems
        subtotalPriceSet { ${MONEY} }
        totalDiscountsSet { ${MONEY} }
        totalShippingPriceSet { ${MONEY} }
        totalTaxSet { ${MONEY} }
        totalPriceSet { ${MONEY} }
        lineItems {
          quantity
          variant { id }
          originalUnitPriceSet { ${MONEY} }
          approximateDiscountedUnitPriceSet { ${MONEY} }
          discountedTotalSet { ${MONEY} }
        }
        warnings { message }
        alerts { title }
        shippingLine { title shippingRateHandle originalPriceSet { ${MONEY} } }
        availableShippingRates { handle title price { amount currencyCode } }
      }
      userErrors { field message }
    }
  }
`;

export const CREATE_MUTATION = `#graphql
  mutation SalesRepCreateDraft($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) {
      draftOrder {
        id
        legacyResourceId
        name
        totalPriceSet { ${MONEY} }
        shippingLine { title originalPriceSet { ${MONEY} } }
      }
      userErrors { field message }
    }
  }
`;

const MAX_LINES = 250;
const MAX_QUANTITY = 100000;

/** Validates and merges the lines sent by the browser: [{ variantId, quantity }]. */
export function cleanLines(lines) {
  if (!Array.isArray(lines)) throw new AdminApiError("The order has no lines.", "invalid");
  const merged = new Map();
  for (const line of lines) {
    const variantId = String(line?.variantId ?? "");
    const quantity = Number(line?.quantity);
    if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variantId)) throw new AdminApiError("The order has an unknown product line.", "invalid");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw new AdminApiError(`Every line needs a whole quantity from 1 to ${MAX_QUANTITY.toLocaleString("en-GB")}.`, "invalid");
    }
    merged.set(variantId, (merged.get(variantId) ?? 0) + quantity);
  }
  if (!merged.size) throw new AdminApiError("The order has no lines.", "invalid");
  if (merged.size > MAX_LINES) throw new AdminApiError(`An order can have at most ${MAX_LINES} lines.`, "invalid");
  return [...merged.entries()].map(([variantId, quantity]) => ({ variantId, quantity }));
}

/** CompanyAddress → MailingAddressInput (null when there is no usable address). */
export function toMailingAddress(address) {
  if (!address?.address1 || !address?.countryCode) return null;
  const input = {
    address1: address.address1,
    address2: address.address2 || undefined,
    city: address.city || undefined,
    zip: address.zip || undefined,
    countryCode: address.countryCode,
    provinceCode: address.zoneCode || undefined,
    company: address.companyName || undefined,
    firstName: address.firstName || undefined,
    lastName: address.lastName || address.recipient || undefined,
  };
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

const clip = (text, max) => {
  const value = String(text ?? "").trim();
  return value ? value.slice(0, max) : undefined;
};

/**
 * @param {{ location: ReturnType<import("./location.server.js").normalizeLocation>, contactId: string, lines: Array, note?: string, poNumber?: string, tag?: string }} options
 */
export function buildDraftInput({ location, contactId, lines, note, poNumber, tag = "sales-rep-app" }) {
  const contact = location.contacts.find((c) => c.id === contactId);
  if (!contact) throw new AdminApiError("Choose who the order is for (a contact of this location).", "invalid");
  if (!location.company?.id) throw new AdminApiError("The location's company is missing.", "invalid");

  const input = {
    purchasingEntity: {
      purchasingCompany: { companyId: location.company.id, companyContactId: contact.id, companyLocationId: location.id },
    },
    lineItems: cleanLines(lines).map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
    tags: [tag],
  };
  if (location.currency) input.presentmentCurrencyCode = location.currency;
  const shipping = toMailingAddress(location.shippingAddress);
  const billing = toMailingAddress(location.billingAddress) ?? shipping;
  if (shipping) input.shippingAddress = shipping;
  if (billing) input.billingAddress = billing;
  const cleanNote = clip(note, 5000);
  const cleanPo = clip(poNumber, 255);
  if (cleanNote) input.note = cleanNote;
  if (cleanPo) input.poNumber = cleanPo;
  return input;
}

const money = (set) => {
  const amount = Number(set?.presentmentMoney?.amount);
  return Number.isFinite(amount) ? amount : null;
};

export function normalizeCalculation(calculated) {
  return {
    currency: calculated.presentmentCurrencyCode ?? null,
    taxesIncluded: Boolean(calculated.taxesIncluded),
    units: calculated.totalQuantityOfLineItems ?? null,
    subtotal: money(calculated.subtotalPriceSet),
    discounts: money(calculated.totalDiscountsSet),
    shipping: money(calculated.totalShippingPriceSet),
    tax: money(calculated.totalTaxSet),
    total: money(calculated.totalPriceSet),
    lines: (calculated.lineItems ?? []).map((line) => ({
      variantId: line.variant?.id ?? null,
      quantity: line.quantity,
      originalUnitPrice: money(line.originalUnitPriceSet),
      unitPrice: money(line.approximateDiscountedUnitPriceSet) ?? money(line.originalUnitPriceSet),
      total: money(line.discountedTotalSet),
    })),
    shippingLine: calculated.shippingLine
      ? { title: calculated.shippingLine.title, handle: calculated.shippingLine.shippingRateHandle ?? null, amount: money(calculated.shippingLine.originalPriceSet) }
      : null,
    shippingRates: (calculated.availableShippingRates ?? [])
      .map((rate) => ({ handle: rate?.handle, title: rate?.title ?? "", amount: Number(rate?.price?.amount), currency: rate?.price?.currencyCode ?? null }))
      .filter((rate) => rate.handle && Number.isFinite(rate.amount)),
    warnings: [
      ...(calculated.warnings ?? []).map((w) => w?.message),
      ...(calculated.alerts ?? []).map((a) => a?.title),
    ].filter(Boolean),
  };
}

const isCurrencyError = (errors) =>
  (errors ?? []).some((e) => (e?.field ?? []).join(".").toLowerCase().includes("currency") || /currenc/i.test(e?.message ?? ""));

/**
 * Runs a draft mutation in the customer's order currency (DKK / EUR). If Shopify refuses
 * that currency for this customer, it runs once more without it (Shopify's own currency),
 * so the rep can still save, and says so in `currencyFallback`.
 */
async function runInOrderCurrency(graphql, mutation, key, input, what) {
  let payload = (await graphql(mutation, { input }))?.[key];
  let currencyFallback = null;
  if (payload?.userErrors?.length && input.presentmentCurrencyCode && isCurrencyError(payload.userErrors)) {
    const { presentmentCurrencyCode, ...withoutCurrency } = input;
    currencyFallback = { wanted: presentmentCurrencyCode, reason: payload.userErrors.map((e) => e?.message).filter(Boolean).join("; ") };
    payload = (await graphql(mutation, { input: withoutCurrency }))?.[key];
  }
  assertNoUserErrors(payload?.userErrors, what);
  const used = currencyFallback ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== "presentmentCurrencyCode")) : input;
  return { payload, currencyFallback, input: used };
}

const fallbackText = (fallback, currency) =>
  fallback ? `Shopify did not accept ${fallback.wanted} for this customer (${fallback.reason}), so the amounts are in ${currency ?? "the store currency"}.` : null;

// ---- default shipping ----
// BIBS: standard shipping was often forgotten on drafts, so every draft gets a shipping
// rate from the store's shipping settings for the location's address (the same list as
// "Shipping rates" on the draft order page). The rep can change it in Shopify afterwards.

/**
 * The rate a draft gets by default: the cheapest rate whose title contains `match`
 * ("standard" finds "Danmark - Standard fragt"), else the cheapest rate. null = no rates.
 * @param {Array<{ handle: string, title: string, amount: number }>} rates
 */
export function chooseShippingRate(rates, match = "standard") {
  const list = (rates ?? []).filter((rate) => rate?.handle && Number.isFinite(rate.amount));
  if (!list.length) return null;
  const text = String(match ?? "").trim().toLowerCase();
  const matching = text ? list.filter((rate) => String(rate.title ?? "").toLowerCase().includes(text)) : [];
  const pool = matching.length ? matching : list;
  return [...pool].sort((a, b) => a.amount - b.amount || String(a.title).localeCompare(String(b.title)))[0];
}

/** { enabled, match } → should this draft get a default shipping rate? */
const wantsShipping = (input, shipping) => Boolean(shipping?.enabled) && !input.shippingLine;

const NO_ADDRESS = "No shipping was added: the location has no shipping address. Add shipping on the draft order in Shopify.";
const NO_RATE = "No shipping was added: Shopify has no shipping rate for this address and these products. Add shipping on the draft order in Shopify.";

/** Looks up the rates for the draft and picks the default one: { rate, note }. */
function pickRate(input, calculation, shipping) {
  if (!input.shippingAddress) return { rate: null, note: NO_ADDRESS };
  const rate = chooseShippingRate(calculation.shippingRates, shipping.match);
  return rate ? { rate, note: null } : { rate: null, note: NO_RATE };
}

async function calculateOnce(graphql, input) {
  const { payload, currencyFallback, input: used } = await runInOrderCurrency(
    graphql,
    CALCULATE_MUTATION,
    "draftOrderCalculate",
    input,
    "Shopify could not calculate the order",
  );
  if (!payload?.calculatedDraftOrder) throw new AdminApiError("Shopify returned no calculation.", "admin_api");
  const calculation = normalizeCalculation(payload.calculatedDraftOrder);
  return { calculation, currencyFallback, input: used };
}

const withNotes = (calculation, notes) => {
  const extra = notes.filter(Boolean);
  return extra.length ? { ...calculation, warnings: [...extra, ...calculation.warnings] } : calculation;
};

/**
 * "Check prices". With `shipping.enabled`, the default shipping rate is added and the
 * totals include it (shipping and its tax), like the draft that "Save" creates.
 * @param {{ shipping?: { enabled: boolean, match: string } }} [options]
 */
export async function calculateDraft(graphql, input, { shipping } = {}) {
  const first = await calculateOnce(graphql, input);
  const notes = [fallbackText(first.currencyFallback, first.calculation.currency)];
  if (!wantsShipping(input, shipping)) return withNotes({ ...first.calculation, defaultShipping: null }, notes);

  const { rate, note } = pickRate(input, first.calculation, shipping);
  if (!rate) return withNotes({ ...first.calculation, defaultShipping: null }, [...notes, note]);
  try {
    const second = await calculateOnce(graphql, { ...first.input, shippingLine: { shippingRateHandle: rate.handle } });
    return withNotes({ ...second.calculation, defaultShipping: { title: rate.title, amount: rate.amount } }, notes);
  } catch (error) {
    if (error instanceof Response) throw error;
    const reason = error?.message ? ` (${error.message})` : "";
    return withNotes({ ...first.calculation, defaultShipping: null }, [...notes, `Shopify could not add the shipping rate “${rate.title}”${reason}. Add shipping on the draft order in Shopify.`]);
  }
}

const isShippingError = (error) => error instanceof AdminApiError && /shipping/i.test(error.message ?? "");

/**
 * "Save": creates the draft order. With `shipping.enabled`, the draft gets the default
 * shipping rate; if Shopify refuses it, the draft is saved without shipping and `warning` says so.
 * @param {{ shipping?: { enabled: boolean, match: string } }} [options]
 */
export async function createDraft(graphql, input, { shipping } = {}) {
  const notes = [];
  let createInput = input;
  let chosen = null;
  if (wantsShipping(input, shipping)) {
    try {
      const { calculation } = await calculateOnce(graphql, input);
      const { rate, note } = pickRate(input, calculation, shipping);
      if (rate) {
        chosen = rate;
        createInput = { ...input, shippingLine: { shippingRateHandle: rate.handle } };
      } else notes.push(note);
    } catch (error) {
      if (error instanceof Response) throw error;
      notes.push(`No shipping was added: Shopify could not list the shipping rates (${error?.message ?? "unknown error"}). Add shipping on the draft order in Shopify.`);
    }
  }

  let result;
  try {
    result = await runInOrderCurrency(graphql, CREATE_MUTATION, "draftOrderCreate", createInput, "Shopify could not save the draft order");
  } catch (error) {
    // A refused shipping rate must not stop the order: no draft was created, so save it without.
    if (!chosen || !isShippingError(error)) throw error;
    notes.push(`Shopify did not accept the shipping rate “${chosen.title}” (${error.message}). Add shipping on the draft order in Shopify.`);
    chosen = null;
    result = await runInOrderCurrency(graphql, CREATE_MUTATION, "draftOrderCreate", input, "Shopify could not save the draft order");
  }
  const draft = result.payload?.draftOrder;
  if (!draft?.id) throw new AdminApiError("Shopify returned no draft order.", "admin_api");
  const currency = draft.totalPriceSet?.presentmentMoney?.currencyCode ?? null;
  const warnings = [fallbackText(result.currencyFallback, currency), ...notes].filter(Boolean);
  return {
    id: draft.id,
    legacyId: String(draft.legacyResourceId ?? ""),
    name: draft.name,
    total: money(draft.totalPriceSet),
    currency,
    shipping: draft.shippingLine ? { title: draft.shippingLine.title, amount: money(draft.shippingLine.originalPriceSet) } : null,
    warning: warnings.length ? warnings.join(" ") : null,
  };
}
