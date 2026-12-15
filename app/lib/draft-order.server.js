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
  return { payload, currencyFallback };
}

const fallbackText = (fallback, currency) =>
  fallback ? `Shopify did not accept ${fallback.wanted} for this customer (${fallback.reason}), so the amounts are in ${currency ?? "the store currency"}.` : null;

export async function calculateDraft(graphql, input) {
  const { payload, currencyFallback } = await runInOrderCurrency(graphql, CALCULATE_MUTATION, "draftOrderCalculate", input, "Shopify could not calculate the order");
  if (!payload?.calculatedDraftOrder) throw new AdminApiError("Shopify returned no calculation.", "admin_api");
  const calculation = normalizeCalculation(payload.calculatedDraftOrder);
  const note = fallbackText(currencyFallback, calculation.currency);
  return note ? { ...calculation, warnings: [note, ...calculation.warnings] } : calculation;
}

export async function createDraft(graphql, input) {
  const { payload, currencyFallback } = await runInOrderCurrency(graphql, CREATE_MUTATION, "draftOrderCreate", input, "Shopify could not save the draft order");
  const draft = payload?.draftOrder;
  if (!draft?.id) throw new AdminApiError("Shopify returned no draft order.", "admin_api");
  const currency = draft.totalPriceSet?.presentmentMoney?.currencyCode ?? null;
  return {
    id: draft.id,
    legacyId: String(draft.legacyResourceId ?? ""),
    name: draft.name,
    total: money(draft.totalPriceSet),
    currency,
    warning: fallbackText(currencyFallback, currency),
  };
}
