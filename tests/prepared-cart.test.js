/* eslint-env node */
// "Send to the customer's cart" (option B): stored lines, storefront answer, buyer check.
import test from "node:test";
import assert from "node:assert/strict";
import {
  canBuyForLocation,
  cancelPreparedCart,
  cleanPreparedLines,
  markPreparedCartUsed,
  openPreparedCart,
  savePreparedCart,
  storefrontAnswer,
  toAdminSummary,
  toStorefrontCart,
} from "../app/lib/prepared-cart.server.js";
import { readConfig } from "../app/lib/config.server.js";
import { themeEmbedUrl } from "../app/lib/store-embed.js";
import { emptyCart, lineFromVariant, preparedLinesForServer, setLineQuantity } from "../app/lib/cart.js";

const V = (n) => `gid://shopify/ProductVariant/${n}`;
const LOC = "gid://shopify/CompanyLocation/77";
const IMG = "https://cdn.shopify.com/s/files/1/0001/products/a.jpg";

/** Minimal in-memory stand-in for prisma.preparedCart (only what the module uses). */
function fakeDb() {
  const rows = [];
  const matches = (row, where = {}) =>
    Object.entries(where).every(([key, value]) => {
      if (value && typeof value === "object" && !(value instanceof Date)) {
        if ("lt" in value) return row[key] < value.lt;
        if ("gte" in value) return row[key] >= value.gte;
      }
      return row[key] === value;
    });
  const preparedCart = {
    rows,
    create: async ({ data }) => {
      const row = { createdAt: new Date(), usedAt: null, usedHow: null, ...data };
      rows.push(row);
      return row;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of rows) if (matches(row, where)) Object.assign(row, data), (count += 1);
      return { count };
    },
    deleteMany: async ({ where }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) if (matches(rows[i], where)) rows.splice(i, 1);
      return { count: before - rows.length };
    },
    findFirst: async ({ where }) => [...rows].filter((row) => matches(row, where)).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
  };
  return { preparedCart, $transaction: (operations) => Promise.all(operations) };
}

test("prepared cart lines: validated like a draft, display data clipped", () => {
  const lines = cleanPreparedLines([
    { variantId: V(1), quantity: 12, productTitle: "Pacifier", variantTitle: "Rose / 1", sku: "12032101", image: IMG },
    { variantId: V(1), quantity: 6, productTitle: "Pacifier (again)" },
    { variantId: V(2), quantity: 1, productTitle: "x".repeat(400), image: "javascript:alert(1)" },
  ]);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { variantId: V(1), quantity: 18, productTitle: "Pacifier", variantTitle: "Rose / 1", sku: "12032101", image: IMG });
  assert.equal(lines[1].productTitle.length, 255);
  assert.equal(lines[1].image, null);
  assert.throws(() => cleanPreparedLines([]), /no lines/);
  assert.throws(() => cleanPreparedLines([{ variantId: V(1), quantity: 0 }]), /whole quantity/);
  assert.throws(() => cleanPreparedLines([{ variantId: "gid://shopify/Product/1", quantity: 1 }]), /unknown product line/);
});

test("save replaces the open cart; storefront and admin views", async () => {
  const db = fakeDb();
  const first = await savePreparedCart(db, { shop: "s", companyLocationId: LOC, lines: [{ variantId: V(1), quantity: 2, productTitle: "A" }], staffUserId: 9 });
  const second = await savePreparedCart(db, {
    shop: "s",
    companyLocationId: "77",
    lines: [
      { variantId: V(1), quantity: 2, productTitle: "A", sku: "S1", image: IMG },
      { variantId: V(3), quantity: 60, productTitle: "B", variantTitle: "Candy Apple" },
    ],
  });
  assert.equal(first.status, "replaced");
  assert.equal(second.status, "open");
  assert.equal(second.companyLocationId, LOC);
  assert.equal(second.lineCount, 2);
  assert.equal(second.units, 62);
  assert.equal(first.staffUserId, "9");

  const open = await openPreparedCart(db, { shop: "s", companyLocationId: LOC, maxAgeDays: 30 });
  assert.equal(open.id, second.id);
  const storefront = toStorefrontCart(open);
  assert.deepEqual(storefront.lines, [
    { id: 1, quantity: 2, title: "A", variantTitle: null, sku: "S1", image: IMG },
    { id: 3, quantity: 60, title: "B", variantTitle: "Candy Apple", sku: null, image: null },
  ]);
  assert.equal(JSON.stringify(storefront).includes("gid://"), false);

  // Another shop or location sees nothing.
  assert.equal(await openPreparedCart(db, { shop: "other", companyLocationId: LOC, maxAgeDays: 30 }), null);
  // Too old for the storefront.
  assert.equal(await openPreparedCart(db, { shop: "s", companyLocationId: LOC, maxAgeDays: 30, now: () => Date.now() + 31 * 86400000 }), null);
  assert.equal(toAdminSummary(open, { maxAgeDays: 30, now: Date.now() + 31 * 86400000 }).status, "expired");
  assert.equal(toAdminSummary(open, { maxAgeDays: 30 }).status, "open");
  assert.equal(toAdminSummary(null), null);

  // Used once: wrong id or location changes nothing.
  assert.equal(await markPreparedCartUsed(db, { shop: "s", companyLocationId: LOC, id: first.id, how: "add" }), false);
  assert.equal(await markPreparedCartUsed(db, { shop: "s", companyLocationId: "gid://shopify/CompanyLocation/1", id: second.id }), false);
  assert.equal(await markPreparedCartUsed(db, { shop: "s", companyLocationId: LOC, id: second.id, how: "replace" }), true);
  assert.equal(second.status, "used");
  assert.equal(second.usedHow, "replace");
  assert.ok(second.usedAt instanceof Date);
  assert.equal(await markPreparedCartUsed(db, { shop: "s", companyLocationId: LOC, id: second.id, how: "add" }), false);
  assert.equal(await openPreparedCart(db, { shop: "s", companyLocationId: LOC, maxAgeDays: 30 }), null);

  // Take back.
  const third = await savePreparedCart(db, { shop: "s", companyLocationId: LOC, lines: [{ variantId: V(4), quantity: 1 }] });
  assert.equal(third.lines.includes('"productTitle":"Product"'), true);
  assert.equal(await cancelPreparedCart(db, { shop: "s", companyLocationId: LOC }), true);
  assert.equal(third.status, "cancelled");
  assert.equal(await cancelPreparedCart(db, { shop: "s", companyLocationId: LOC }), false);

  await assert.rejects(savePreparedCart(db, { shop: "s", companyLocationId: "junk", lines: [{ variantId: V(1), quantity: 1 }] }), /Unknown company location/);
});

test("old prepared carts are deleted when a new one is saved", async () => {
  const db = fakeDb();
  await db.preparedCart.create({ data: { id: "old", shop: "s", companyLocationId: LOC, status: "used", createdAt: new Date(Date.now() - 200 * 86400000) } });
  await db.preparedCart.create({ data: { id: "other-shop", shop: "t", companyLocationId: LOC, status: "used", createdAt: new Date(Date.now() - 200 * 86400000) } });
  await savePreparedCart(db, { shop: "s", companyLocationId: LOC, lines: [{ variantId: V(1), quantity: 1 }], retentionDays: 180 });
  assert.deepEqual(db.preparedCart.rows.map((row) => row.id).filter((id) => id === "old" || id === "other-shop"), ["other-shop"]);
});

test("storefront cart drops broken stored lines", () => {
  const cart = toStorefrontCart({
    id: "c",
    createdAt: new Date("2026-12-15T10:00:00Z"),
    note: null,
    lines: JSON.stringify([{ variantId: V(5), quantity: 3, productTitle: "Ok" }, { variantId: "junk", quantity: 1 }, { variantId: V(6), quantity: -1 }]),
  });
  assert.deepEqual(cart.lines.map((line) => line.id), [5]);
  assert.deepEqual(toStorefrontCart({ id: "c", createdAt: new Date(), lines: "not json" }).lines, []);
});

test("buyer check: role at the location or main contact of its company", async () => {
  const answer = (profiles, companyId = "gid://shopify/Company/1") => async (query, variables) => {
    assert.equal(variables.customer, "gid://shopify/Customer/5");
    assert.equal(variables.location, LOC);
    return { customer: { id: variables.customer, companyContactProfiles: profiles }, companyLocation: { id: LOC, company: { id: companyId } } };
  };
  const role = (locationId) => ({ isMainContact: false, company: { id: "gid://shopify/Company/1" }, roleAssignments: { nodes: [{ companyLocation: { id: locationId } }] } });
  assert.equal(await canBuyForLocation(answer([role(LOC)]), { customerId: "5", locationId: "77" }), true);
  assert.equal(await canBuyForLocation(answer([role("gid://shopify/CompanyLocation/8")]), { customerId: "5", locationId: "77" }), false);
  assert.equal(
    await canBuyForLocation(answer([{ isMainContact: true, company: { id: "gid://shopify/Company/1" }, roleAssignments: { nodes: [] } }]), { customerId: "5", locationId: "77" }),
    true,
  );
  assert.equal(
    await canBuyForLocation(answer([{ isMainContact: true, company: { id: "gid://shopify/Company/2" }, roleAssignments: { nodes: [] } }]), { customerId: "5", locationId: "77" }),
    false,
  );
  assert.equal(await canBuyForLocation(async () => ({ customer: null, companyLocation: null }), { customerId: "5", locationId: "77" }), false);
  assert.equal(await canBuyForLocation(async () => assert.fail("not asked"), { customerId: "x", locationId: "77" }), false);
});

test("prepared cart settings", () => {
  const defaults = readConfig({});
  assert.equal(defaults.preparedCartDays, 30);
  assert.equal(defaults.preparedCartRetentionDays, 180);
  assert.equal(readConfig({ PREPARED_CART_DAYS: "999" }).preparedCartDays, 365);
});

test("the admin sends titles, SKUs and images with the lines (the store shows them)", () => {
  const product = { id: "gid://shopify/Product/1", title: "BIBS x Moomin Colour 2 pack", singleVariant: false, image: IMG };
  const variant = { id: V(9), title: "Candy Apple mix / Round / 2", sku: "12032101", price: 5, currency: "EUR", rule: { minimum: 1, increment: 1 } };
  const cart = setLineQuantity(emptyCart(), lineFromVariant(product, variant), 60);
  const lines = preparedLinesForServer(cart);
  assert.deepEqual(lines, [
    { variantId: V(9), quantity: 60, productTitle: "BIBS x Moomin Colour 2 pack", variantTitle: "Candy Apple mix / Round / 2", sku: "12032101", image: IMG },
  ]);
  assert.deepEqual(cleanPreparedLines(lines)[0], lines[0]);
});

test("storefront answer: a reason when no cart is shown", () => {
  const row = { id: "c", createdAt: new Date("2026-12-15T10:00:00Z"), note: null, lines: JSON.stringify([{ variantId: V(5), quantity: 3, productTitle: "Ok" }]) };
  assert.equal(storefrontAnswer(row, true).cart.lines.length, 1);
  assert.deepEqual(storefrontAnswer(null, false), { cart: null, reason: "none" });
  // Not the customer's location: indistinguishable from "no cart".
  assert.deepEqual(storefrontAnswer(row, false), { cart: null, reason: "none" });
  // Shopify could not tell who the customer is: the box stays away, the status line says why.
  assert.deepEqual(storefrontAnswer(row, null), { cart: null, reason: "check_failed" });
  assert.equal("reason" in storefrontAnswer(row, true), false);
});

test("theme embed deep link", () => {
  const key = "0dee0e5033c5b45d2f979108bff082e8";
  assert.equal(
    themeEmbedUrl("bibs-eu.myshopify.com", key),
    `https://bibs-eu.myshopify.com/admin/themes/current/editor?context=apps&activateAppId=${key}/prepared-cart`,
  );
  assert.equal(themeEmbedUrl("bibs.com", key), null);
  assert.equal(themeEmbedUrl("bibs-eu.myshopify.com", ""), null);
  assert.equal(themeEmbedUrl("bibs-eu.myshopify.com", "not a key/../x"), null);
});
