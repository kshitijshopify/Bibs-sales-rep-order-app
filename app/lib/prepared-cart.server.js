// "Add to the customer's cart" (client feedback, option B).
//
// The rep sends the order to the company location instead of saving a draft order. The
// app keeps it (PreparedCart table). When someone of that location is logged in on the
// store, the theme app embed (extensions/prepared-cart) asks the app proxy for it and
// shows "Add to cart" / "Clear cart and add products"; the browser fills the cart with
// Shopify's own /cart/add.js, so the customer's catalog prices and rules apply as usual.
//
// Only product data is kept (variant IDs, titles, SKUs, image URLs, quantities).

import { randomUUID } from "node:crypto";
import { AdminApiError } from "./admin-api.server.js";
import { cleanLines } from "./draft-order.server.js";
import { numericId, toGid } from "./ids.js";

export const PREPARED_CART_STATUSES = ["open", "used", "replaced", "cancelled"];
export const USE_MODES = ["add", "replace"];

const clip = (value, max) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, max) : null;
};

// Only Shopify CDN images are shown on the storefront.
const cleanImage = (url) => {
  const text = String(url ?? "").trim();
  return /^https:\/\/cdn\.shopify\.com\/[^\s"'<>]{1,1000}$/.test(text) ? text : null;
};

/**
 * Lines from the browser → stored lines. Quantities and variant IDs are checked like a
 * draft order (whole numbers, max 250 lines); display data is clipped.
 */
export function cleanPreparedLines(lines) {
  const valid = cleanLines(lines); // throws AdminApiError("invalid") for bad input
  const display = new Map();
  for (const line of lines) if (line?.variantId && !display.has(line.variantId)) display.set(line.variantId, line);
  return valid.map(({ variantId, quantity }) => {
    const source = display.get(variantId) ?? {};
    return {
      variantId,
      quantity,
      productTitle: clip(source.productTitle, 255) ?? "Product",
      variantTitle: clip(source.variantTitle, 255),
      sku: clip(source.sku, 100),
      image: cleanImage(source.image),
    };
  });
}

const parseLines = (text) => {
  try {
    const lines = JSON.parse(text);
    return Array.isArray(lines) ? lines : [];
  } catch {
    return [];
  }
};

const days = (n) => n * 24 * 60 * 60 * 1000;

/** What the admin page shows about the latest prepared cart of a location. */
export function toAdminSummary(row, { maxAgeDays, now = Date.now() } = {}) {
  if (!row) return null;
  const expired = row.status === "open" && maxAgeDays && now - new Date(row.createdAt).getTime() > days(maxAgeDays);
  return {
    id: row.id,
    status: expired ? "expired" : row.status,
    lineCount: row.lineCount,
    units: row.units,
    createdAt: new Date(row.createdAt).toISOString(),
    usedAt: row.usedAt ? new Date(row.usedAt).toISOString() : null,
    usedHow: row.usedHow ?? null,
  };
}

/** What the storefront gets: numeric variant IDs (for /cart/add.js) and display data. */
export function toStorefrontCart(row) {
  return {
    id: row.id,
    createdAt: new Date(row.createdAt).toISOString(),
    note: row.note ?? null,
    lines: parseLines(row.lines)
      .map((line) => ({
        id: Number(numericId(line.variantId)),
        quantity: line.quantity,
        title: line.productTitle,
        variantTitle: line.variantTitle ?? null,
        sku: line.sku ?? null,
        image: cleanImage(line.image),
      }))
      .filter((line) => Number.isSafeInteger(line.id) && line.id > 0 && Number.isInteger(line.quantity) && line.quantity > 0),
  };
}

/**
 * What the storefront gets for a GET: the cart, or `cart: null` with a reason.
 * "none" covers both "no open cart" and "not your location" (a customer learns nothing
 * about other locations); "check_failed" means Shopify could not confirm who the customer is
 * (allowed === null): the box stays away and the reason shows in the status line.
 * @param {object|null} row open prepared cart of the location
 * @param {boolean|null} allowed result of the buyer check (only asked when there is a row)
 */
export function storefrontAnswer(row, allowed) {
  if (!row) return { cart: null, reason: "none" };
  if (allowed === null) return { cart: null, reason: "check_failed" };
  if (!allowed) return { cart: null, reason: "none" };
  return { cart: toStorefrontCart(row) };
}

/**
 * Saves a new prepared cart for the location; an open one is marked "replaced".
 * @param {object} db Prisma client (or a fake with preparedCart + $transaction)
 */
export async function savePreparedCart(db, { shop, companyLocationId, lines, note, staffUserId, retentionDays = 180, now = () => Date.now() }) {
  if (!toGid("CompanyLocation", companyLocationId)) throw new AdminApiError("Unknown company location.", "invalid");
  const clean = cleanPreparedLines(lines);
  const data = {
    id: randomUUID(),
    shop: String(shop),
    companyLocationId: toGid("CompanyLocation", companyLocationId),
    lines: JSON.stringify(clean),
    lineCount: clean.length,
    units: clean.reduce((sum, line) => sum + line.quantity, 0),
    note: clip(note, 1000),
    staffUserId: staffUserId ? String(staffUserId) : null,
    status: "open",
  };
  const [, created] = await db.$transaction([
    db.preparedCart.updateMany({
      where: { shop: data.shop, companyLocationId: data.companyLocationId, status: "open" },
      data: { status: "replaced" },
    }),
    db.preparedCart.create({ data }),
    db.preparedCart.deleteMany({ where: { shop: data.shop, createdAt: { lt: new Date(now() - days(retentionDays)) } } }),
  ]);
  return created;
}

/** The newest prepared cart of the location (any status), for the admin page. */
export function latestPreparedCart(db, { shop, companyLocationId }) {
  return db.preparedCart.findFirst({
    where: { shop: String(shop), companyLocationId: String(companyLocationId) },
    orderBy: { createdAt: "desc" },
  });
}

/** The open (not expired) prepared cart of the location, for the storefront. */
export async function openPreparedCart(db, { shop, companyLocationId, maxAgeDays, now = () => Date.now() }) {
  return db.preparedCart.findFirst({
    where: {
      shop: String(shop),
      companyLocationId: String(companyLocationId),
      status: "open",
      ...(maxAgeDays ? { createdAt: { gte: new Date(now() - days(maxAgeDays)) } } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

/** The rep takes the open cart back. Returns true when there was one. */
export async function cancelPreparedCart(db, { shop, companyLocationId }) {
  const result = await db.preparedCart.updateMany({
    where: { shop: String(shop), companyLocationId: String(companyLocationId), status: "open" },
    data: { status: "cancelled" },
  });
  return result.count > 0;
}

/** The customer added it to their cart. Only the open cart with this ID changes. */
export async function markPreparedCartUsed(db, { shop, companyLocationId, id, how, now = () => Date.now() }) {
  const result = await db.preparedCart.updateMany({
    where: { id: String(id), shop: String(shop), companyLocationId: String(companyLocationId), status: "open" },
    data: { status: "used", usedHow: USE_MODES.includes(how) ? how : "add", usedAt: new Date(now()) },
  });
  return result.count > 0;
}

export const BUYER_QUERY = `#graphql
  query SalesRepPreparedCartBuyer($customer: ID!, $location: ID!) {
    customer(id: $customer) {
      id
      companyContactProfiles {
        isMainContact
        company { id }
        roleAssignments(first: 250) { nodes { companyLocation { id } } }
      }
    }
    companyLocation(id: $location) { id company { id } }
  }
`;

/**
 * May this logged-in customer buy for this company location? True when one of their
 * company contact profiles has a role at the location, or is the company's main contact.
 * (The location ID comes from the storefront, so it is never trusted on its own.)
 */
export async function canBuyForLocation(graphql, { customerId, locationId }) {
  const customer = toGid("Customer", customerId);
  const location = toGid("CompanyLocation", locationId);
  if (!customer || !location) return false;
  const data = await graphql(BUYER_QUERY, { customer, location });
  const companyId = data?.companyLocation?.company?.id;
  if (!data?.customer || !companyId) return false;
  return (data.customer.companyContactProfiles ?? []).some(
    (profile) =>
      (profile?.roleAssignments?.nodes ?? []).some((node) => node?.companyLocation?.id === location) ||
      (profile?.isMainContact && profile?.company?.id === companyId),
  );
}
