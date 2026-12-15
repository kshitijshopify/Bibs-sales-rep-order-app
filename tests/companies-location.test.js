/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchQuery, mergeCompanyResults, searchCompanies } from "../app/lib/companies.server.js";
import { defaultContactId, loadLocation, normalizeLocation, visibilityPlan } from "../app/lib/location.server.js";

test("search text becomes a safe query without wildcards (Shopify matches name starts itself)", () => {
  assert.equal(buildSearchQuery(""), null);
  assert.equal(buildSearchQuery("   "), null);
  assert.equal(buildSearchQuery("baby sh"), "baby sh");
  assert.equal(buildSearchQuery("Pow"), "Pow");
  assert.equal(buildSearchQuery('name:"x" OR (y)'), "name x y");
  assert.equal(buildSearchQuery("Pow*"), "Pow");
  assert.equal(buildSearchQuery("Søstrene"), "Søstrene");
});

test("companies and location matches are merged per company", async () => {
  const data = {
    companies: {
      nodes: [
        {
          id: "C2",
          name: "Zebra Kids",
          locationsCount: { count: 1 },
          locations: { nodes: [{ id: "L3", name: "Zebra Aarhus", currency: "DKK", shippingAddress: { city: "Aarhus", countryCode: "DK" } }] },
        },
        { id: "C9", name: "No locations", locationsCount: { count: 0 }, locations: { nodes: [] } },
      ],
    },
    companyLocations: {
      nodes: [
        { id: "L1", name: "Baby Shop Oslo", currency: "NOK", shippingAddress: null, company: { id: "C1", name: "Baby Shop", locationsCount: { count: 4 } } },
        { id: "L3", name: "Zebra Aarhus", currency: "DKK", shippingAddress: null, company: { id: "C2", name: "Zebra Kids" } },
      ],
    },
  };
  const merged = mergeCompanyResults(data);
  assert.deepEqual(
    merged.map((c) => [c.name, c.locations.map((l) => l.id), c.locationsTotal]),
    [
      ["Baby Shop", ["L1"], 4],
      ["Zebra Kids", ["L3"], 1],
    ],
  );
  assert.equal(merged[1].locations[0].city, "Aarhus");

  const calls = [];
  const result = await searchCompanies(async (query, variables) => {
    calls.push(variables);
    return data;
  }, "");
  assert.deepEqual(calls[0], { query: null, withQuery: false });
  assert.equal(result.more, false);
  assert.ok(Array.isArray(result.companies));
  const more = await searchCompanies(async () => ({ ...data, companies: { ...data.companies, pageInfo: { hasNextPage: true } } }), "Pow");
  assert.equal(more.more, true);
});

const locationNode = (overrides = {}) => ({
  id: "gid://shopify/CompanyLocation/1",
  name: "Copenhagen store",
  currency: "DKK",
  company: { id: "gid://shopify/Company/1", name: "Baby Shop", mainContact: { id: "CC2", isMainContact: true, customer: { displayName: "Bo" } } },
  shippingAddress: { address1: "Street 1", city: "København", zip: "1000", countryCode: "DK", companyName: "Baby Shop" },
  billingAddress: null,
  buyerExperienceConfiguration: { checkoutToDraft: false, paymentTermsTemplate: { name: "Net 30" } },
  catalogs: {
    nodes: [
      { id: "Cat1", title: "EU Retail B2B", status: "ACTIVE", publication: { id: "P1" }, priceList: { id: "PL1", name: "EU", currency: "EUR" } },
      { id: "Cat2", title: "Old", status: "ARCHIVED", publication: { id: "P2" }, priceList: null },
      { id: "Cat3", title: "Prices only", status: "ACTIVE", publication: null, priceList: { id: "PL3", currency: "EUR" } },
    ],
  },
  roleAssignments: {
    nodes: [
      { role: { name: "Ordering only" }, companyContact: { id: "CC1", title: null, isMainContact: false, customer: { displayName: "Anna", defaultEmailAddress: { emailAddress: "a@x.dk" } } } },
      { role: { name: "Location admin" }, companyContact: { id: "CC2", title: "Owner", isMainContact: true, customer: { displayName: "Bo" } } },
      { role: { name: "Ordering only" }, companyContact: { id: "CC2", title: "Owner", isMainContact: true, customer: { displayName: "Bo" } } },
    ],
  },
  draftOrders: { nodes: [{ id: "D1", legacyResourceId: "991", name: "#D1", updatedAt: "2026-12-01", tags: [], totalPriceSet: { presentmentMoney: { amount: "10.0", currencyCode: "EUR" } } }] },
  ...overrides,
});

test("location: contacts merged, main contact first, catalogs and prices currency", () => {
  const location = normalizeLocation(locationNode());
  assert.deepEqual(
    location.contacts.map((c) => [c.id, c.name, c.roles]),
    [
      ["CC2", "Bo", ["Location admin", "Ordering only"]],
      ["CC1", "Anna", ["Ordering only"]],
    ],
  );
  assert.equal(location.defaultContactId, "CC2");
  // A Danish store on the EUR "EU Retail B2B" catalog orders in DKK (BIBS rule).
  assert.equal(location.currency, "DKK");
  assert.equal(location.locationCurrency, "DKK");
  assert.deepEqual(location.priceListCurrencies, ["EUR"]);
  const swedish = normalizeLocation(locationNode({ shippingAddress: { address1: "Gata 1", city: "Malmö", countryCode: "SE" }, currency: "SEK" }));
  assert.equal(swedish.currency, "EUR");
  const noAddress = normalizeLocation(locationNode({ shippingAddress: null, billingAddress: null, currency: "DKK" }));
  assert.equal(noAddress.currency, "DKK");
  const custom = normalizeLocation(locationNode({ shippingAddress: { address1: "Gata 1", countryCode: "SE" } }), {
    currencyRules: { byCountry: { SE: "SEK" }, fallback: "EUR" },
  });
  assert.equal(custom.currency, "SEK");
  assert.equal(location.paymentTerms, "Net 30");
  assert.deepEqual(location.visibility, { mode: "publications", publicationIds: ["P1"] });
  assert.deepEqual(location.activeCatalogs.map((c) => c.id), ["Cat1", "Cat3"]);
  assert.deepEqual(location.shippingAddress.lines, ["Baby Shop", "Street 1", "1000 København", "DK"]);
  assert.equal(location.openDrafts[0].legacyId, "991");
});

test("location: main contact is the fallback when nobody has a role", () => {
  const location = normalizeLocation(locationNode({ roleAssignments: { nodes: [] } }));
  assert.deepEqual(location.contacts.map((c) => c.id), ["CC2"]);
  assert.equal(location.defaultContactId, "CC2");
  assert.equal(normalizeLocation(locationNode({ roleAssignments: { nodes: [] }, company: { id: "C", name: "X", mainContact: null } })).defaultContactId, null);
});

test("visibility: publications when any active catalog has one, else the Online Store", () => {
  assert.deepEqual(visibilityPlan([{ status: "ACTIVE", publicationId: null }]), { mode: "online_store", publicationIds: [] });
  assert.deepEqual(visibilityPlan([]), { mode: "online_store", publicationIds: [] });
  assert.deepEqual(visibilityPlan([{ status: "DRAFT", publicationId: "P" }]), { mode: "online_store", publicationIds: [] });
  assert.deepEqual(
    visibilityPlan([
      { status: "ACTIVE", publicationId: "P1" },
      { status: "ACTIVE", publicationId: "P1" },
      { status: "ACTIVE", publicationId: "P2" },
    ]),
    { mode: "publications", publicationIds: ["P1", "P2"] },
  );
  assert.equal(defaultContactId([{ id: "A" }, { id: "B", isMainContact: true }], "X"), "B");
});

test("loadLocation: unknown location is not_found", async () => {
  await assert.rejects(loadLocation(async () => ({ companyLocation: null }), "gid://shopify/CompanyLocation/5"), (error) => error.code === "not_found");
});
