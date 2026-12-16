// Everything the order page needs to know about one company location:
// the company, the location's catalogs (publication = visible products, price list =
// prices), the ordering contacts, payment terms, addresses and open draft orders.

import { AdminApiError } from "./admin-api.server.js";
import { DEFAULT_CURRENCY_RULES, orderCurrencyFor } from "./currency.js";

// No phone: the app does not request the protected "Phone" field.
const ADDRESS_FIELDS = `
  address1 address2 city zip countryCode zoneCode companyName recipient firstName lastName
`;

export const LOCATION_QUERY = `#graphql
  query SalesRepLocation($id: ID!) {
    companyLocation(id: $id) {
      id
      name
      currency
      company {
        id
        name
        mainContact { id title customer { id displayName defaultEmailAddress { emailAddress } } }
      }
      shippingAddress { ${ADDRESS_FIELDS} }
      billingAddress { ${ADDRESS_FIELDS} }
      buyerExperienceConfiguration { checkoutToDraft paymentTermsTemplate { name } }
      catalogs(first: 20) {
        nodes {
          id
          title
          status
          publication { id }
          priceList { id name currency }
        }
      }
      roleAssignments(first: 50) {
        nodes {
          role { name }
          companyContact { id title isMainContact customer { id displayName defaultEmailAddress { emailAddress } } }
        }
      }
      draftOrders(first: 5, query: "status:open", sortKey: UPDATED_AT, reverse: true) {
        nodes {
          id
          legacyResourceId
          name
          updatedAt
          tags
          totalPriceSet { presentmentMoney { amount currencyCode } }
        }
      }
    }
  }
`;

const contactFrom = (node) => ({
  id: node.id,
  name: node.customer?.displayName || "Unnamed contact",
  email: node.customer?.defaultEmailAddress?.emailAddress ?? null,
  title: node.title ?? null,
  isMainContact: Boolean(node.isMainContact),
  roles: [],
});

function addressFrom(address) {
  if (!address) return null;
  const lines = [
    address.companyName,
    address.recipient || [address.firstName, address.lastName].filter(Boolean).join(" ") || null,
    address.address1,
    address.address2,
    [address.zip, address.city].filter(Boolean).join(" ") || null,
    address.countryCode,
  ].filter(Boolean);
  return { ...address, lines };
}

/**
 * Which products the location sees (Shopify B2B rules):
 * - catalogs with a publication: products in at least one of those publications;
 * - only catalogs without a publication (or none at all): the sales channel decides,
 *   i.e. products published on the Online Store.
 * Only ACTIVE catalogs count.
 */
export function visibilityPlan(catalogs) {
  const active = (catalogs ?? []).filter((catalog) => catalog.status === "ACTIVE");
  const publicationIds = [...new Set(active.map((catalog) => catalog.publicationId).filter(Boolean))];
  return publicationIds.length ? { mode: "publications", publicationIds } : { mode: "online_store", publicationIds: [] };
}

/** The contact the draft order is placed for: main contact if they can order here, else the first one. */
export function defaultContactId(contacts, mainContactId) {
  if (!contacts.length) return null;
  return (contacts.find((contact) => contact.id === mainContactId) ?? contacts.find((c) => c.isMainContact) ?? contacts[0]).id;
}

export function normalizeLocation(node, { currencyRules = DEFAULT_CURRENCY_RULES } = {}) {
  const contacts = new Map();
  for (const assignment of node.roleAssignments?.nodes ?? []) {
    const contactNode = assignment?.companyContact;
    if (!contactNode?.id) continue;
    if (!contacts.has(contactNode.id)) contacts.set(contactNode.id, contactFrom(contactNode));
    const role = assignment.role?.name;
    if (role && !contacts.get(contactNode.id).roles.includes(role)) contacts.get(contactNode.id).roles.push(role);
  }
  const mainContact = node.company?.mainContact;
  // A main contact without a role at this location is still offered, as a fallback.
  if (!contacts.size && mainContact?.id) contacts.set(mainContact.id, contactFrom({ ...mainContact, isMainContact: true }));
  const contactList = [...contacts.values()].sort(
    (a, b) => Number(b.isMainContact) - Number(a.isMainContact) || a.name.localeCompare(b.name),
  );

  const catalogs = (node.catalogs?.nodes ?? []).map((catalog) => ({
    id: catalog.id,
    title: catalog.title,
    status: catalog.status,
    publicationId: catalog.publication?.id ?? null,
    priceListId: catalog.priceList?.id ?? null,
    priceListName: catalog.priceList?.name ?? null,
    priceListCurrency: catalog.priceList?.currency ?? null,
  }));
  const activeCatalogs = catalogs.filter((catalog) => catalog.status === "ACTIVE");
  const plan = visibilityPlan(catalogs);

  return {
    id: node.id,
    name: node.name,
    company: { id: node.company?.id ?? null, name: node.company?.name ?? "" },
    // BIBS rule: the order currency follows the customer's country (DK → DKK, others → EUR).
    // The draft order is created in it; Shopify converts when the price list is in another one.
    currency: orderCurrencyFor(
      { countryCode: node.shippingAddress?.countryCode ?? node.billingAddress?.countryCode, locationCurrency: node.currency },
      currencyRules,
    ),
    locationCurrency: node.currency ?? null,
    priceListCurrencies: [...new Set(activeCatalogs.map((catalog) => catalog.priceListCurrency).filter(Boolean))],
    shippingAddress: addressFrom(node.shippingAddress),
    billingAddress: addressFrom(node.billingAddress),
    paymentTerms: node.buyerExperienceConfiguration?.paymentTermsTemplate?.name ?? null,
    checkoutToDraft: Boolean(node.buyerExperienceConfiguration?.checkoutToDraft),
    catalogs,
    activeCatalogs,
    visibility: plan,
    contacts: contactList,
    defaultContactId: defaultContactId(contactList, mainContact?.id),
    openDrafts: (node.draftOrders?.nodes ?? []).map((draft) => ({
      id: draft.id,
      legacyId: String(draft.legacyResourceId ?? ""),
      name: draft.name,
      updatedAt: draft.updatedAt,
      tags: draft.tags ?? [],
      total: draft.totalPriceSet?.presentmentMoney ?? null,
    })),
  };
}

export async function loadLocation(graphql, locationId, options = {}) {
  const data = await graphql(LOCATION_QUERY, { id: locationId });
  if (!data?.companyLocation) throw new AdminApiError("This company location was not found.", "not_found");
  return normalizeLocation(data.companyLocation, options);
}
