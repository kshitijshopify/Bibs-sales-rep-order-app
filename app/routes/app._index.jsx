// Step 1: choose the customer (company location) to order for.
import { useCallback, useEffect, useRef, useState } from "react";
import { useLoaderData, useNavigate } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { SearchField } from "../components/fields.jsx";
import { fetchJson } from "../lib/fetch-json.js";
import { numericId } from "../lib/ids.js";
import { readRecent, recentStorageKey } from "../lib/cart.js";
import styles from "../styles/order.css?url";

export const links = () => [{ rel: "stylesheet", href: styles }];

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const scopes = String(session.scope ?? "").split(",");
  return { shop: session.shop, hasAllOrders: scopes.includes("read_all_orders") };
};

function placeText(location) {
  return [location.city, location.countryCode].filter(Boolean).join(", ");
}

export default function CustomerPicker() {
  const { shop, hasAllOrders } = useLoaderData();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [state, setState] = useState({ status: "loading", companies: [], more: false, error: null });
  const [recent, setRecent] = useState([]);
  const request = useRef(null);

  useEffect(() => {
    setRecent(readRecent(window.localStorage, recentStorageKey(shop)));
  }, [shop]);

  const search = useCallback(async (text) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState((s) => ({ ...s, status: "loading" }));
    try {
      const body = await fetchJson(`/app/api/companies?q=${encodeURIComponent(text)}`, { signal: controller.signal });
      setState({ status: body.error ? "error" : "ready", companies: body.companies ?? [], more: Boolean(body.more), error: body.error ?? null });
    } catch (error) {
      if (error?.name !== "AbortError") setState({ status: "error", companies: [], more: false, error: { message: error.message } });
    }
  }, []);

  useEffect(() => {
    search(query);
  }, [query, search]);

  const open = (locationId) => navigate(`/app/order/${numericId(locationId)}`);

  return (
    <s-page heading="New order">
      <s-section heading="Who are you ordering for?">
        <s-stack gap="base">
          <SearchField label="Search customers" placeholder="Company or store name" onChange={setQuery} delay={250} />

          {recent.length && !query ? (
            <s-stack gap="small-200">
              <s-text color="subdued">Recent</s-text>
              <div className="sro-recent">
                {recent.map((item) => (
                  <button key={item.locationId} type="button" className="sro-chip-button" onClick={() => open(item.locationId)}>
                    <strong>{item.companyName}</strong>
                    {item.locationName && item.locationName !== item.companyName ? <span> · {item.locationName}</span> : null}
                  </button>
                ))}
              </div>
            </s-stack>
          ) : null}

          {state.status === "error" ? (
            <s-banner tone="critical" heading="Could not load customers">
              <s-paragraph>{state.error?.message}</s-paragraph>
            </s-banner>
          ) : null}

          <div className="sro-company-list" aria-busy={state.status === "loading"}>
            {state.status === "loading" && !state.companies.length ? (
              <div className="sro-center">
                <s-spinner accessibilityLabel="Loading customers" />
              </div>
            ) : null}
            {state.status === "ready" && !state.companies.length ? (
              <p className="sro-muted sro-pad">{query ? `No B2B customer matches “${query}”.` : "No B2B companies found in this store."}</p>
            ) : null}
            {state.companies.map((company) => (
              <div key={company.id} className="sro-company">
                <div className="sro-company__name">{company.name}</div>
                <div className="sro-company__locations">
                  {company.locations.map((location) => (
                    <button key={location.id} type="button" className="sro-location-button" onClick={() => open(location.id)}>
                      <span className="sro-location-button__name">{location.name}</span>
                      <span className="sro-muted">
                        {[placeText(location), location.currency].filter(Boolean).join(" · ")}
                      </span>
                      <span className="sro-location-button__arrow" aria-hidden="true">
                        →
                      </span>
                    </button>
                  ))}
                  {company.locationsTotal > company.locations.length && !query ? (
                    <span className="sro-muted sro-small">
                      Showing {company.locations.length} of {company.locationsTotal} locations. Search for the store name to find the others.
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
            {state.status === "ready" && state.more ? (
              <p className="sro-muted sro-small">
                {query ? "More customers match. Type more of the name to narrow it down." : "Showing the first 20 customers A–Z. Search to find the others."}
              </p>
            ) : null}
          </div>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="How it works">
        <s-ordered-list>
          <s-list-item>Choose the customer&apos;s store (company location).</s-list-item>
          <s-list-item>Browse their catalog with their own prices. Previously ordered products come first. Search by name, tag, collection (e.g. SS27) or SKU.</s-list-item>
          <s-list-item>Open a product and set quantities per variant.</s-list-item>
          <s-list-item>Check prices and save the order as a draft order.</s-list-item>
        </s-ordered-list>
      </s-section>
      {!hasAllOrders ? (
        <s-section slot="aside" heading="Order history">
          <s-paragraph>
            <s-text color="subdued">
              &quot;Previously ordered&quot; uses the last 60 days of orders until Shopify approves full order history
              (read_all_orders) for this app.
            </s-text>
          </s-paragraph>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
