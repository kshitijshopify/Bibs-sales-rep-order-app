/* eslint-disable react/prop-types -- plain JS app; props are documented above each component. */
// Step 2: the customer's "shop": their catalog with their prices, previously ordered
// products first, and the order panel that saves a draft order on their behalf.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  adminContext,
  assertOrderable,
  describeForUser,
  findCreatedDraft,
  forgetLocation,
  getLocation,
  getPreparedCartSummary,
  recordAccess,
  rememberCreatedDraft,
  sendPreparedCart,
  withdrawPreparedCart,
} from "../lib/app-data.server.js";
import { appApiKey, config } from "../lib/config.server.js";
import { buildDraftInput, calculateDraft, createDraft } from "../lib/draft-order.server.js";
import { companyAdminUrl, numericId, toGid } from "../lib/ids.js";
import { themeEmbedUrl } from "../lib/store-embed.js";
import { fetchJson } from "../lib/fetch-json.js";
import { autoRefreshCheckMs, shouldAutoRefresh } from "../lib/auto-refresh.js";
import { formatMoney, shortDate, timeText } from "../lib/money.js";
import { mainPriceCurrency } from "../lib/currency.js";
import {
  SORT_OPTIONS,
  allTags,
  filterProducts,
  hasSalesRank,
  matchCollections,
  productTypes,
  seasonTags,
  sortProducts,
} from "../lib/catalog-filter.js";
import {
  addLines,
  addRecent,
  cartLinesForServer,
  cartStorageKey,
  preparedLinesForServer,
  cartSummary,
  emptyCart,
  lineFromVariant,
  markBlocked,
  priceDifferences,
  readCart,
  readRecent,
  recentStorageKey,
  setLineQuantity,
  syncOrderable,
  unitsByProduct,
  writeCart,
} from "../lib/cart.js";
import { SearchField, SelectField, flag } from "../components/fields.jsx";
import { ProductCard } from "../components/ProductCard.jsx";
import { ProductDialog } from "../components/ProductDialog.jsx";
import { productLabels, quickFilterCounts } from "../lib/quick-filters.js";
import { OrderPanel } from "../components/OrderPanel.jsx";
import styles from "../styles/order.css?url";

export const links = () => [{ rel: "stylesheet", href: styles }];

/** What the browser gets about the location (no billing address, no internal IDs it does not need). */
function clientLocation(location) {
  return {
    id: location.id,
    name: location.name,
    company: location.company,
    currency: location.currency,
    priceListCurrencies: location.priceListCurrencies ?? [],
    shippingLines: location.shippingAddress?.lines ?? [],
    paymentTerms: location.paymentTerms,
    catalogs: location.activeCatalogs.map((catalog) => ({ id: catalog.id, title: catalog.title })),
    visibilityMode: location.visibility.mode,
    contacts: location.contacts,
    defaultContactId: location.defaultContactId,
    openDrafts: location.openDrafts,
  };
}

export const loader = async ({ request, params }) => {
  const ctx = await adminContext(request);
  const locationId = toGid("CompanyLocation", params.locationId);
  if (!locationId) return { shop: ctx.shop, location: null, error: { code: "not_found", message: "This company location was not found." } };
  try {
    const location = await getLocation(ctx, locationId, { force: true });
    await recordAccess(ctx, { action: "view_location", companyLocationId: locationId });
    const preparedCart = await getPreparedCartSummary(ctx, locationId);
    return {
      shop: ctx.shop,
      location: clientLocation(location),
      preparedCart,
      embedUrl: themeEmbedUrl(ctx.shop, appApiKey()),
      defaultShipping: config.defaultShipping,
      quickFilters: config.quickFilters,
      phaseOutTag: config.phaseOutTag,
      catalogRefreshMinutes: config.cacheMinutes,
      error: null,
    };
  } catch (error) {
    return { shop: ctx.shop, location: null, error: describeForUser(error) };
  }
};

export const action = async ({ request, params }) => {
  const ctx = await adminContext(request);
  const locationId = toGid("CompanyLocation", params.locationId);
  const body = await request.json().catch(() => null);
  const intent = body?.intent;
  try {
    if (!locationId || !body) return { intent, error: { code: "invalid", message: "Nothing to save." } };
    const location = await getLocation(ctx, locationId);

    // "Send to the customer's cart": no contact or draft needed (see prepared-cart.server.js).
    if (intent === "send_to_cart") {
      const already = findCreatedDraft(ctx, body.requestId);
      if (already) return { intent, prepared: already, requestId: body.requestId };
      const prepared = await sendPreparedCart(ctx, location, { lines: body.lines });
      rememberCreatedDraft(ctx, body.requestId, prepared);
      await recordAccess(ctx, { action: "send_prepared_cart", companyLocationId: locationId });
      return { intent, prepared, requestId: body.requestId };
    }
    if (intent === "cancel_prepared_cart") {
      const cancelled = await withdrawPreparedCart(ctx, locationId);
      if (cancelled) await recordAccess(ctx, { action: "cancel_prepared_cart", companyLocationId: locationId });
      return { intent, cancelled };
    }

    const input = buildDraftInput({
      location,
      contactId: body.contactId,
      lines: body.lines,
      note: body.note,
      poNumber: body.poNumber,
      tag: config.draftOrderTag,
    });

    // The rep can switch the default shipping off for one order (e.g. pick-up).
    const shipping = { ...config.defaultShipping, enabled: config.defaultShipping.enabled && body.addShipping !== false };
    if (intent === "calculate") {
      await assertOrderable(ctx, input.lineItems);
      return { intent, calculation: await calculateDraft(ctx.graphql, input, { shipping }) };
    }

    if (intent === "create") {
      const already = findCreatedDraft(ctx, body.requestId);
      if (already) return { intent, draft: already, requestId: body.requestId };
      await assertOrderable(ctx, input.lineItems);
      const draft = await createDraft(ctx.graphql, input, { shipping });
      rememberCreatedDraft(ctx, body.requestId, draft);
      forgetLocation(ctx, locationId);
      await recordAccess(ctx, { action: "create_draft_order", companyLocationId: locationId, draftOrderId: draft.id });
      return { intent, draft, requestId: body.requestId };
    }
    return { intent, error: { code: "invalid", message: "Unknown action." } };
  } catch (error) {
    return { intent, error: describeForUser(error) };
  }
};

// "Check prices" must not reload the page data; saving a draft does (open drafts list).
export const shouldRevalidate = ({ actionResult, defaultShouldRevalidate }) =>
  actionResult?.intent === "calculate" ? false : defaultShouldRevalidate;

export default function OrderPage() {
  // Defaults keep the page working when the loader data is older than this code (dev server without a reload).
  const { shop, location, preparedCart, embedUrl, defaultShipping, quickFilters = [], phaseOutTag = "Phase out", catalogRefreshMinutes = 30, error } = useLoaderData();
  if (!location) {
    return (
      <s-page heading="Customer">
        <s-link slot="breadcrumb-actions" href="/app">
          Customers
        </s-link>
        <s-section>
          <s-banner tone="critical" heading="Could not open this customer">
            <s-paragraph>{error?.message}</s-paragraph>
          </s-banner>
        </s-section>
      </s-page>
    );
  }
  return (
    <OrderBuilder
      key={location.id}
      shop={shop}
      location={location}
      preparedCart={preparedCart}
      embedUrl={embedUrl}
      defaultShipping={defaultShipping}
      quickFilters={quickFilters}
      phaseOutTag={phaseOutTag}
      catalogRefreshMinutes={catalogRefreshMinutes}
    />
  );
}

const PAGE_SIZE = 48;
const COLLECTIONS_PER_REQUEST = 3;
const EMPTY_SET = new Set();

/**
 * Online Store collections and, on demand, the product IDs of single collections.
 * entries: collection ID → { status: "loading" | "ready" | "error", title, ids: Set<product GID>, truncated, error }
 */
function useCollections() {
  const [list, setList] = useState({ status: "loading", collections: [], error: null });
  const [entries, setEntries] = useState({});
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const loadList = useCallback(async (refresh = false) => {
    const body = await fetchJson(`/app/api/collections${refresh ? "?refresh=1" : ""}`).catch(() => null);
    if (!body) return;
    setList((current) =>
      body.error
        ? { ...current, status: current.collections.length ? "ready" : "error", error: body.error }
        : { status: "ready", collections: body.collections ?? [], error: null },
    );
  }, []);
  useEffect(() => {
    loadList(false);
  }, [loadList]);

  const ensure = useCallback(async (ids, { refresh = false } = {}) => {
    const wanted = [...new Set(ids)].filter((id) => {
      const entry = entriesRef.current[id];
      return refresh || !entry || entry.status === "error";
    });
    if (!wanted.length) return;
    setEntries((e) => ({ ...e, ...Object.fromEntries(wanted.map((id) => [id, { ...e[id], status: "loading" }])) }));
    for (let i = 0; i < wanted.length; i += COLLECTIONS_PER_REQUEST) {
      const chunk = wanted.slice(i, i + COLLECTIONS_PER_REQUEST);
      const body = await fetchJson(`/app/api/collections?ids=${chunk.map(numericId).join(",")}${refresh ? "&refresh=1" : ""}`).catch(
        () => ({ error: { message: "Request cancelled." } }),
      );
      const update = {};
      for (const collection of body.collections ?? []) {
        update[collection.id] = {
          status: "ready",
          title: collection.title,
          truncated: Boolean(collection.truncated),
          ids: new Set(collection.productIds.map((id) => toGid("Product", id)).filter(Boolean)),
        };
      }
      for (const id of chunk) {
        if (update[id]) continue;
        const failure = (body.errors ?? []).find((e) => e.collectionId === id) ?? body.error ?? { message: "Could not load this collection." };
        update[id] = { status: "error", error: failure };
      }
      setEntries((e) => ({ ...e, ...update }));
    }
  }, []);

  return { list, entries, loadList, ensure };
}

function useCart(shop, location) {
  const key = cartStorageKey(shop, location.id);
  const [cart, setCart] = useState(emptyCart);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setCart(readCart(window.localStorage, key));
    setReady(true);
  }, [key]);

  // The saved contact may have left the company: fall back to the default contact.
  const contactValid = location.contacts.some((contact) => contact.id === cart.contactId);
  useEffect(() => {
    if (ready && !contactValid && location.defaultContactId) setCart((c) => ({ ...c, contactId: location.defaultContactId }));
  }, [ready, contactValid, location.defaultContactId]);

  useEffect(() => {
    if (ready) writeCart(window.localStorage, key, cart);
  }, [ready, key, cart]);

  return [cart, setCart];
}

function OrderBuilder({ shop, location, preparedCart, embedUrl, defaultShipping, quickFilters, phaseOutTag, catalogRefreshMinutes }) {
  const shopify = useAppBridge();
  const locationParam = numericId(location.id);

  // ---- order (cart) ----
  const [cart, setCart] = useCart(shop, location);
  const summary = useMemo(() => cartSummary(cart), [cart]);
  const units = useMemo(() => unitsByProduct(cart), [cart]);
  const [calculation, setCalculation] = useState(null);
  const [panelError, setPanelError] = useState(null);
  const [created, setCreated] = useState(null);
  const [sent, setSent] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const saveRequestId = useRef(null);
  const sendRequestId = useRef(null);

  const updateCart = useCallback((change) => {
    setCart(change);
    setCalculation(null);
    setPanelError(null);
    saveRequestId.current = null;
    sendRequestId.current = null;
  }, [setCart]);

  const onQuantity = useCallback((line, quantity) => updateCart((c) => setLineQuantity(c, line, quantity)), [updateCart]);

  // An error from the server. "Out of stock" errors name the variants: those lines are marked
  // (they stay marked in the saved cart) so the panel can ask to remove them.
  const showPanelError = useCallback(
    (error) => {
      setPanelError(error);
      const variantIds = error?.details?.variantIds;
      if (variantIds?.length) setCart((c) => markBlocked(c, variantIds));
    },
    [setCart],
  );

  // ---- remember this customer under "Recent" ----
  useEffect(() => {
    const key = recentStorageKey(shop);
    const list = addRecent(readRecent(window.localStorage, key), {
      locationId: location.id,
      locationName: location.name,
      companyName: location.company.name,
    });
    try {
      window.localStorage.setItem(key, JSON.stringify(list));
    } catch {
      // ignore
    }
  }, [shop, location.id, location.name, location.company.name]);

  // ---- catalog + order history ----
  const [catalog, setCatalog] = useState({ status: "loading", products: null, history: null });
  const lastCatalogAttempt = useRef(Date.now());
  const loadCatalog = useCallback(
    async (refresh = false, { background = false } = {}) => {
      lastCatalogAttempt.current = Date.now();
      setCatalog((c) => ({ ...c, status: c.products ? "refreshing" : "loading", error: null }));
      const body = await fetchJson(`/app/api/catalog?location=${locationParam}${refresh ? "&refresh=1" : ""}`);
      // An automatic refresh that fails keeps the list on screen without an error banner.
      if (body.error) setCatalog((c) => ({ ...c, status: c.products ? "ready" : "error", error: background && c.products ? null : body.error }));
      else setCatalog({ status: "ready", ...body, error: null });
    },
    [locationParam],
  );
  useEffect(() => {
    loadCatalog(false);
  }, [loadCatalog]);

  const products = useMemo(() => catalog.products ?? [], [catalog.products]);
  const history = catalog.history ?? null;
  const productsById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  // The currency Shopify prices this customer's catalog in (can differ from the order currency).
  const priceCurrency = useMemo(() => mainPriceCurrency(products.map((p) => ({ currency: p.catalogCurrency ?? p.currency }))), [products]);

  // Lines kept in the browser for a product that left the customer's catalog since then.
  const unavailableProductIds = useMemo(() => {
    const ids = new Set();
    if (!catalog.products || catalog.meta?.truncated) return ids;
    for (const line of Object.values(cart.lines)) if (line.productId && !productsById.has(line.productId)) ids.add(line.productId);
    return ids;
  }, [catalog.products, catalog.meta, cart.lines, productsById]);

  // ---- product details (variants), loaded on demand ----
  const [details, setDetails] = useState({});
  const detailsRef = useRef(details);
  detailsRef.current = details;

  // Product windows read stock and release dates fresh: lines of those products follow them.
  useEffect(() => {
    for (const entry of Object.values(details)) {
      if (entry?.status === "ready") setCart((c) => syncOrderable(c, entry.data.variants));
    }
  }, [details, cart.lines, setCart]);

  const loadDetails = useCallback(
    async (ids, { force = false } = {}) => {
      const result = {};
      const wanted = [];
      for (const id of ids) {
        const current = detailsRef.current[id];
        if (!force && current?.status === "ready") result[id] = current.data;
        else wanted.push(id);
      }
      if (!wanted.length) return result;
      setDetails((d) => ({ ...d, ...Object.fromEntries(wanted.map((id) => [id, { status: "loading" }])) }));
      for (let i = 0; i < wanted.length; i += 30) {
        const chunk = wanted.slice(i, i + 30);
        const body = await fetchJson(`/app/api/products?location=${locationParam}&ids=${chunk.map(numericId).join(",")}`);
        const update = {};
        for (const product of body.products ?? []) {
          update[product.id] = { status: "ready", data: product };
          result[product.id] = product;
        }
        for (const id of chunk) {
          if (update[id]) continue;
          const failure = (body.errors ?? []).find((e) => e.productId === id) ?? body.error ?? { message: "Could not load this product." };
          update[id] = { status: "error", error: failure };
        }
        setDetails((d) => ({ ...d, ...update }));
      }
      return result;
    },
    [locationParam],
  );

  const [openId, setOpenId] = useState(null);
  const openProduct = useCallback(
    (id) => {
      setOpenId(id);
      loadDetails([id]);
    },
    [loadDetails],
  );
  const closeProduct = useCallback(() => setOpenId(null), []);

  // ---- "Add last order" ----
  const [addingLastOrder, setAddingLastOrder] = useState(false);
  const addLastOrder = async () => {
    const lastOrder = history?.lastOrder;
    if (!lastOrder) return;
    setAddingLastOrder(true);
    try {
      const productIds = [...new Set(lastOrder.lines.map((line) => line.productId).filter(Boolean))].filter((id) => productsById.has(id));
      const loaded = await loadDetails(productIds);
      const lines = [];
      let skipped = 0;
      let outOfStock = 0;
      for (const orderLine of lastOrder.lines) {
        const product = loaded[orderLine.productId];
        const variant = product?.variants.find((v) => v.id === orderLine.variantId);
        if (!product || !variant) {
          skipped += 1;
          continue;
        }
        // Out of stock and no release date: cannot be ordered again.
        if (variant.orderable === false) {
          outOfStock += 1;
          continue;
        }
        lines.push({ ...lineFromVariant(product, variant), quantity: orderLine.quantity });
      }
      updateCart((c) => addLines(c, lines));
      const notAdded = [
        skipped ? `${skipped} not available any more` : null,
        outOfStock ? `${outOfStock} out of stock (no release date)` : null,
      ].filter(Boolean);
      shopify.toast.show(
        notAdded.length ? `Added ${lines.length} lines. ${notAdded.join(", ")}.` : `Added ${lines.length} lines from ${lastOrder.name}`,
        notAdded.length ? { isError: lines.length === 0 } : undefined,
      );
    } finally {
      setAddingLastOrder(false);
    }
  };

  // ---- filters ----
  const [search, setSearch] = useState("");
  const [selectedTags, setSelectedTags] = useState([]);
  const [selectedQuick, setSelectedQuick] = useState([]);
  const [productType, setProductType] = useState("");
  const [onlyOrdered, setOnlyOrdered] = useState(false);
  const [sort, setSort] = useState("ordered");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [searchKey, setSearchKey] = useState(0);
  const [skuMatches, setSkuMatches] = useState([]);
  const [tagSelectKey, setTagSelectKey] = useState(0);
  const [collectionId, setCollectionId] = useState("");
  const collections = useCollections();

  useEffect(() => {
    const term = search.trim();
    setSkuMatches([]);
    if (term.length < 3 || /\s/.test(term) || !/\d/.test(term)) return undefined;
    const controller = new AbortController();
    fetchJson(`/app/api/sku?q=${encodeURIComponent(term)}`, { signal: controller.signal })
      .then((body) => setSkuMatches(body.productIds ?? []))
      .catch(() => {});
    return () => controller.abort();
  }, [search]);

  useEffect(() => setLimit(PAGE_SIZE), [search, selectedTags, selectedQuick, productType, onlyOrdered, sort, collectionId]);

  // Collection names in the search: "SS27" also finds the products of a collection called SS27.
  const searchCollections = useMemo(() => matchCollections(collections.list.collections, search), [collections.list.collections, search]);
  const searchCollectionKey = searchCollections.map((c) => c.id).join(",");
  const { ensure: ensureCollections } = collections;
  useEffect(() => {
    const ids = [...(collectionId ? [collectionId] : []), ...searchCollectionKey.split(",").filter(Boolean)];
    if (ids.length) ensureCollections(ids);
  }, [collectionId, searchCollectionKey, ensureCollections]);

  const collectionMatches = useMemo(() => {
    const ids = new Set();
    for (const collection of searchCollections) for (const id of collections.entries[collection.id]?.ids ?? []) ids.add(id);
    return ids;
  }, [searchCollections, collections.entries]);
  // Search hint: matching collections that have products for this customer.
  const searchCollectionHits = useMemo(
    () =>
      searchCollections
        .map((collection) => {
          const ids = collections.entries[collection.id]?.ids;
          return ids ? { title: collection.title, count: products.filter((p) => ids.has(p.id)).length } : null;
        })
        .filter((hit) => hit && hit.count > 0),
    [searchCollections, collections.entries, products],
  );

  const selectedCollection = collectionId ? collections.entries[collectionId] : null;
  const inCollection = collectionId ? (selectedCollection?.ids ?? EMPTY_SET) : null;
  const collectionLoading = Boolean(collectionId) && !selectedCollection?.ids && selectedCollection?.status !== "error";
  const collectionOptions = useMemo(
    () => [{ value: "", label: "All collections" }, ...collections.list.collections.map((c) => ({ value: c.id, label: c.title }))],
    [collections.list.collections],
  );

  const seasons = useMemo(() => seasonTags(products).slice(0, 12), [products]);
  const otherTags = useMemo(() => allTags(products).filter((t) => !seasons.includes(t.tag)), [products, seasons]);
  const types = useMemo(() => productTypes(products), [products]);
  const ranked = useMemo(() => hasSalesRank(products), [products]);
  const sortOptions = useMemo(() => (ranked ? SORT_OPTIONS : SORT_OPTIONS.filter((o) => o.value !== "best_selling")), [ranked]);
  const quickCounts = useMemo(() => quickFilterCounts(products, quickFilters), [products, quickFilters]);
  const quick = useMemo(() => quickFilters.filter((filter) => selectedQuick.includes(filter.id)), [quickFilters, selectedQuick]);
  const filtered = useMemo(
    () =>
      sortProducts(
        filterProducts(products, { search, tags: selectedTags, quick, productType, onlyOrdered, history, skuMatches, collectionMatches, inCollection }),
        sort,
        history,
      ),
    [products, search, selectedTags, quick, productType, onlyOrdered, history, skuMatches, collectionMatches, inCollection, sort],
  );
  const orderedCount = useMemo(
    () => (sort === "ordered" && history ? filtered.filter((p) => history.products?.[p.id]).length : 0),
    [filtered, sort, history],
  );
  const visible = filtered.slice(0, limit);
  const filtersActive = Boolean(search || selectedTags.length || selectedQuick.length || productType || onlyOrdered || collectionId);

  const toggleTag = (tag) => setSelectedTags((tags) => (tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag]));
  const toggleQuick = (id) => setSelectedQuick((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const clearFilters = () => {
    setSearch("");
    setSelectedTags([]);
    setSelectedQuick([]);
    setProductType("");
    setOnlyOrdered(false);
    setCollectionId("");
    setSearchKey((k) => k + 1);
    setTagSelectKey((k) => k + 1);
  };

  // ---- calculate / save ----
  const calcFetcher = useFetcher();
  const saveFetcher = useFetcher();
  const payload = (intent) => ({
    intent,
    contactId: cart.contactId,
    lines: cartLinesForServer(cart),
    note: cart.note,
    poNumber: cart.poNumber,
    addShipping: cart.addShipping !== false,
  });
  const onCalculate = () => {
    setPanelError(null);
    calcFetcher.submit(payload("calculate"), { method: "POST", encType: "application/json" });
  };
  const onSave = () => {
    setPanelError(null);
    if (!saveRequestId.current) saveRequestId.current = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    saveFetcher.submit({ ...payload("create"), requestId: saveRequestId.current }, { method: "POST", encType: "application/json" });
  };

  useEffect(() => {
    const data = calcFetcher.data;
    if (!data || calcFetcher.state !== "idle") return;
    if (data.error) showPanelError(data.error);
    else if (data.calculation) setCalculation(data.calculation);
  }, [calcFetcher.data, calcFetcher.state, showPanelError]);

  const handledSave = useRef(null);
  useEffect(() => {
    const data = saveFetcher.data;
    if (!data || saveFetcher.state !== "idle" || handledSave.current === data) return;
    handledSave.current = data;
    if (data.error) {
      showPanelError(data.error);
      return;
    }
    if (data.draft) {
      setCreated(data.draft);
      setSent(null);
      setCalculation(null);
      saveRequestId.current = null;
      setCart((c) => ({ ...emptyCart(), contactId: c.contactId }));
      shopify.toast.show(`Draft order ${data.draft.name} saved`);
    }
  }, [saveFetcher.data, saveFetcher.state, setCart, shopify, showPanelError]);

  // ---- send to the customer's cart on the store ----
  const sendFetcher = useFetcher();
  const cancelFetcher = useFetcher();
  const onSendToCart = () => {
    setPanelError(null);
    if (!sendRequestId.current) sendRequestId.current = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    sendFetcher.submit(
      { intent: "send_to_cart", lines: preparedLinesForServer(cart), requestId: sendRequestId.current },
      { method: "POST", encType: "application/json" },
    );
  };
  const handledSend = useRef(null);
  useEffect(() => {
    const data = sendFetcher.data;
    if (!data || sendFetcher.state !== "idle" || handledSend.current === data) return;
    handledSend.current = data;
    if (data.error) {
      showPanelError(data.error);
      return;
    }
    if (data.prepared) {
      setSent(data.prepared);
      setCreated(null);
      setCalculation(null);
      sendRequestId.current = null;
      setCart((c) => ({ ...emptyCart(), contactId: c.contactId }));
      shopify.toast.show("Sent to the customer's cart");
    }
  }, [sendFetcher.data, sendFetcher.state, setCart, shopify, showPanelError]);
  const onCancelPrepared = () => cancelFetcher.submit({ intent: "cancel_prepared_cart" }, { method: "POST", encType: "application/json" });
  useEffect(() => {
    const data = cancelFetcher.data;
    if (!data || cancelFetcher.state !== "idle") return;
    if (data.error) shopify.toast.show(data.error.message, { isError: true });
    else if (data.cancelled) shopify.toast.show("Taken back from the customer's cart");
  }, [cancelFetcher.data, cancelFetcher.state, shopify]);

  const differences = useMemo(() => (calculation ? priceDifferences(cart, calculation.lines, calculation.currency) : []), [calculation, cart]);

  const panel = (
    <OrderPanel
      location={location}
      cart={cart}
      summary={summary}
      unavailableProductIds={unavailableProductIds}
      onQuantity={onQuantity}
      onContact={(contactId) => updateCart((c) => ({ ...c, contactId }))}
      onNote={(note) => setCart((c) => ({ ...c, note }))}
      onPoNumber={(poNumber) => setCart((c) => ({ ...c, poNumber }))}
      defaultShipping={defaultShipping}
      onAddShipping={(addShipping) => {
        setCart((c) => ({ ...c, addShipping }));
        setCalculation(null);
      }}
      onClear={() => updateCart((c) => ({ ...emptyCart(), contactId: c.contactId }))}
      onCalculate={onCalculate}
      onSave={onSave}
      onSendToCart={onSendToCart}
      sending={sendFetcher.state !== "idle"}
      preparedCart={preparedCart}
      embedUrl={embedUrl}
      sent={sent}
      onDismissSent={() => setSent(null)}
      calculating={calcFetcher.state !== "idle"}
      saving={saveFetcher.state !== "idle"}
      calculation={calculation}
      differences={differences}
      error={panelError}
      created={created}
      onDismissCreated={() => setCreated(null)}
      lastOrder={history?.lastOrder ?? null}
      onAddLastOrder={addLastOrder}
      addingLastOrder={addingLastOrder}
    />
  );

  // ---- refresh the catalog: by hand ("Refresh catalog") and by itself while the page stays open ----
  const openIdRef = useRef(null);
  openIdRef.current = openId;
  const statusRef = useRef(catalog.status);
  statusRef.current = catalog.status;
  const refreshCatalog = ({ background = false } = {}) => {
    // The variants of an open product window stay on screen; they are dropped at the next refresh.
    if (!openIdRef.current) setDetails({});
    loadCatalog(true, { background });
    collections.loadList(true);
    const shown = [...(collectionId ? [collectionId] : []), ...searchCollections.map((c) => c.id)];
    if (shown.length) ensureCollections(shown, { refresh: true });
  };
  const refreshRef = useRef(refreshCatalog);
  refreshRef.current = refreshCatalog;

  const autoRefreshMs = (catalogRefreshMinutes ?? 0) * 60_000;
  useEffect(() => {
    if (!(autoRefreshMs > 0)) return undefined;
    const check = () => {
      const due = shouldAutoRefresh({
        now: Date.now(),
        lastAttempt: lastCatalogAttempt.current,
        intervalMs: autoRefreshMs,
        status: statusRef.current,
        visible: document.visibilityState !== "hidden",
      });
      if (due) refreshRef.current({ background: true });
    };
    const timer = window.setInterval(check, autoRefreshCheckMs(autoRefreshMs));
    // Back on this tab after a long time: do not wait for the next tick.
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [autoRefreshMs]);

  const openCard = openId ? productsById.get(openId) : null;
  const loading = catalog.status === "loading";

  return (
    <s-page heading={location.company.name} inlineSize="large">
      <s-link slot="breadcrumb-actions" href="/app">
        Customers
      </s-link>
      <s-button
        slot="secondary-actions"
        onClick={() => refreshCatalog()}
        {...flag("disabled", loading || catalog.status === "refreshing")}
      >
        Refresh catalog
      </s-button>

      <div className="sro-layout">
        <div className="sro-main">
          <LocationSummary
            location={location}
            catalog={catalog}
            history={history}
            priceCurrency={priceCurrency}
            preparedCart={preparedCart}
            onCancelPrepared={onCancelPrepared}
            cancelling={cancelFetcher.state !== "idle"}
          />

          <div className="sro-toolbar">
            <div className="sro-toolbar__row">
              <div className="sro-toolbar__search">
                <SearchField key={searchKey} label="Search products" placeholder="Search name, tag or collection (e.g. SS27), type or SKU" onChange={setSearch} />
              </div>
              <SelectField label="Sort" hideLabel value={sort} options={sortOptions} onChange={setSort} />
            </div>
            {quickFilters.length ? (
              <div className="sro-toolbar__row sro-toolbar__quick">
                <span className="sro-muted sro-small">Quick search</span>
                {quickFilters.map((filter) => {
                  const on = selectedQuick.includes(filter.id);
                  return (
                    <s-clickable-chip key={filter.id} color={on ? "strong" : "base"} onClick={() => toggleQuick(filter.id)}>
                      {on ? "✓ " : ""}
                      {filter.label}
                      {products.length ? ` (${quickCounts[filter.id] ?? 0})` : ""}
                    </s-clickable-chip>
                  );
                })}
              </div>
            ) : null}
            <div className="sro-toolbar__row sro-toolbar__chips">
              {history && Object.keys(history.products ?? {}).length ? (
                <s-clickable-chip color={onlyOrdered ? "strong" : "base"} onClick={() => setOnlyOrdered((v) => !v)}>
                  {onlyOrdered ? "✓ " : ""}Previously ordered
                </s-clickable-chip>
              ) : null}
              {seasons.map((tag) => (
                <s-clickable-chip key={tag} color={selectedTags.includes(tag) ? "strong" : "base"} onClick={() => toggleTag(tag)}>
                  {selectedTags.includes(tag) ? "✓ " : ""}
                  {tag}
                </s-clickable-chip>
              ))}
              {selectedTags
                .filter((tag) => !seasons.includes(tag))
                .map((tag) => (
                  <s-clickable-chip key={tag} color="strong" onClick={() => toggleTag(tag)}>
                    ✓ {tag} ×
                  </s-clickable-chip>
                ))}
            </div>
            <div className="sro-toolbar__row sro-toolbar__selects">
              {collections.list.collections.length ? (
                <SelectField label="Collection" value={collectionId} options={collectionOptions} onChange={setCollectionId} />
              ) : null}
              {types.length > 1 ? (
                <SelectField
                  label="Product type"
                  value={productType}
                  options={[{ value: "", label: "All product types" }, ...types.map((t) => ({ value: t, label: t }))]}
                  onChange={setProductType}
                />
              ) : null}
              {otherTags.length ? (
                <SelectField
                  key={tagSelectKey}
                  label="Tag"
                  value=""
                  options={[
                    { value: "", label: "Filter by another tag" },
                    ...otherTags.map((t) => ({ value: t.tag, label: `${t.tag} (${t.count})` })),
                  ]}
                  onChange={(tag) => {
                    if (tag) setSelectedTags((tags) => (tags.includes(tag) ? tags : [...tags, tag]));
                    setTagSelectKey((k) => k + 1);
                  }}
                />
              ) : null}
            </div>
            {searchCollectionHits.length ? (
              <div className="sro-muted sro-small">
                Also showing products from {searchCollectionHits.length === 1 ? "collection" : "collections"}{" "}
                {searchCollectionHits.map((hit) => `“${hit.title}” (${hit.count})`).join(", ")}.
              </div>
            ) : null}
            <div className="sro-toolbar__count">
              <span className="sro-muted">
                {loading
                  ? "Loading the customer's catalog…"
                  : collectionLoading
                    ? "Loading the collection…"
                    : `${filtered.length} of ${products.length} products${catalog.status === "refreshing" ? " · refreshing…" : ""}${
                        timeText(catalog.catalogFetchedAt) ? ` · catalog from ${timeText(catalog.catalogFetchedAt)} (${autoRefreshMs > 0 ? `updates itself every ${catalogRefreshMinutes} min; ` : ""}Refresh catalog updates it now)` : ""
                      }`}
                {selectedCollection?.truncated ? " · only the first 5,000 products of this collection are used" : ""}
                {catalog.bestSelling?.error ? ` · best-selling order not available (${catalog.bestSelling.error})` : ""}
              </span>
              {filtersActive ? (
                <s-button variant="tertiary" onClick={clearFilters}>
                  Clear filters
                </s-button>
              ) : null}
            </div>
          </div>

          {catalog.error ? (
            <s-banner tone="critical" heading="Could not load the catalog">
              <s-paragraph>{catalog.error.message}</s-paragraph>
              <s-button onClick={() => loadCatalog(true)}>Try again</s-button>
            </s-banner>
          ) : null}

          {selectedCollection?.status === "error" ? (
            <s-banner tone="critical" heading="Could not load the collection">
              <s-paragraph>{selectedCollection.error?.message}</s-paragraph>
              <s-button onClick={() => ensureCollections([collectionId])}>Try again</s-button>
            </s-banner>
          ) : null}

          {loading || collectionLoading ? (
            <div className="sro-grid" aria-busy="true">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="sro-card sro-card--skeleton" />
              ))}
            </div>
          ) : null}

          {!loading && !collectionLoading && catalog.status !== "error" && !filtered.length ? (
            <div className="sro-empty">
              <p>
                {!products.length
                  ? "This customer's catalog has no products."
                  : collectionId
                    ? "No product of this collection is in this customer's catalog, or none matches the other filters."
                    : "No product matches these filters."}
              </p>
              {filtersActive ? <s-button onClick={clearFilters}>Clear filters</s-button> : null}
            </div>
          ) : null}

          {!loading && !collectionLoading && filtered.length ? (
            <div className="sro-grid">
              {orderedCount > 0 ? <div className="sro-grid__heading">Previously ordered ({orderedCount})</div> : null}
              {visible.map((product, index) => (
                <Fragment key={product.id}>
                  {orderedCount > 0 && index === orderedCount ? <div className="sro-grid__heading">All other products{ranked ? " · best selling first" : ""}</div> : null}
                  <ProductCard
                    product={product}
                    stats={history?.products?.[product.id]}
                    units={units[product.id]}
                    labels={productLabels(product, phaseOutTag)}
                    onOpen={openProduct}
                  />
                </Fragment>
              ))}
            </div>
          ) : null}

          {!collectionLoading && filtered.length > limit ? (
            <div className="sro-more">
              <s-button onClick={() => setLimit((n) => n + PAGE_SIZE * 2)}>Show more ({filtered.length - limit} left)</s-button>
            </div>
          ) : null}
        </div>

        <aside className="sro-aside">{panel}</aside>
      </div>

      <div className="sro-bottom-bar">
        <span>
          {summary.lineCount ? (
            <>
              <strong>{summary.units}</strong> units · {formatMoney(summary.subtotal, summary.currency ?? location.currency)}
            </>
          ) : (
            "Order is empty"
          )}
        </span>
        <s-button variant="primary" onClick={() => setPanelOpen(true)}>
          View order
        </s-button>
      </div>

      {panelOpen ? (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div className="sro-overlay sro-overlay--panel" onClick={(event) => event.target === event.currentTarget && setPanelOpen(false)}>
          <div className="sro-sheet" role="dialog" aria-modal="true" aria-label="Order">
            <div className="sro-sheet__close">
              <button type="button" className="sro-icon-button" aria-label="Close order" onClick={() => setPanelOpen(false)}>
                ×
              </button>
            </div>
            {panel}
          </div>
        </div>
      ) : null}

      {openId ? (
        <ProductDialog
          card={openCard}
          labels={openCard ? productLabels(openCard, phaseOutTag) : []}
          detail={details[openId]}
          history={history}
          cartLines={cart.lines}
          onQuantity={onQuantity}
          onClose={closeProduct}
          onRetry={() => loadDetails([openId], { force: true })}
        />
      ) : null}
    </s-page>
  );
}

/**
 * Order currency ≠ Shopify's catalog price currency (e.g. a Danish store, EUR prices):
 * - the location has a price list in the order currency → info: its prices are shown (exact);
 *   products without a price there are converted (≈) or stay in the catalog currency;
 * - Shopify converted the prices → info: cards are approximate, product window and
 *   "Check prices" are exact (same calculation as the draft order);
 * - conversion not possible → warning with Shopify's reason; catalog prices are shown.
 */
function CurrencyNotice({ location, conversion, priceListInfo, priceCurrency }) {
  if (!priceCurrency || !location.currency || priceCurrency === location.currency) return null;
  const priceList = location.priceListCurrencies.length ? ` (price list in ${location.priceListCurrencies.join(", ")})` : "";
  const converted = Boolean(conversion && !conversion.error && conversion.consistent && conversion.rate);
  if (priceListInfo && !priceListInfo.error && priceListInfo.covered > 0) {
    const rest = priceListInfo.missing
      ? converted
        ? ` ${priceListInfo.missing} product(s) have no price in that price list: their cards show Shopify's converted amount (≈).`
        : ` ${priceListInfo.missing} product(s) have no price in that price list and show ${priceCurrency} prices.`
      : "";
    return (
      <s-banner tone="info" heading={`Prices from the customer's ${location.currency} price list`}>
        <s-paragraph>
          Shopify gives this customer&apos;s catalog prices in {priceCurrency}, so the app shows the prices of their {location.currency}{" "}
          price list directly.{rest} “Check prices” shows the amounts the draft order will have.
        </s-paragraph>
      </s-banner>
    );
  }
  if (converted) {
    return (
      <s-banner tone="info" heading={`Prices shown in ${location.currency}, converted by Shopify from ${priceCurrency}`}>
        <s-paragraph>
          This customer orders in {location.currency}, but their catalog{priceList} has {priceCurrency} prices. Shopify converts them to{" "}
          {location.currency}, the same way as on the draft order. Product cards show approximate amounts (≈); the product window
          and “Check prices” show the exact {location.currency} prices of the draft order.
        </s-paragraph>
      </s-banner>
    );
  }
  const reason = [
    priceListInfo?.error ? `The ${location.currency} price list could not be read: ${priceListInfo.error}.` : "",
    conversion?.error
      ? `Shopify could not give ${location.currency} prices: ${conversion.error}`
      : `Shopify's ${location.currency} prices do not follow the ${priceCurrency} catalog prices.`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <s-banner tone="warning" heading={`Prices are in ${priceCurrency}, the order currency is ${location.currency}`}>
      <s-paragraph>
        This customer orders in {location.currency}, but their catalog{priceList} has {priceCurrency} prices. {reason} Use “Check prices”
        before saving. For fixed {location.currency} prices, give this customer a catalog with a {location.currency} price list in
        Shopify.
      </s-paragraph>
    </s-banner>
  );
}

const PREPARED_STATUS = {
  open: "waiting for the customer to add it",
  used: "added to the cart by the customer",
  expired: "not shown any more (too old)",
  cancelled: "taken back",
  replaced: "replaced",
};

/** The latest order sent to the customer's cart on the store, with "Take back" while it waits. */
function PreparedCartFact({ preparedCart, onCancel, cancelling }) {
  if (!preparedCart) return null;
  const when = preparedCart.status === "used" && preparedCart.usedAt ? `, ${shortDate(preparedCart.usedAt)}` : "";
  const how = preparedCart.status === "used" && preparedCart.usedHow === "replace" ? " (cart emptied first)" : "";
  return (
    <span>
      <span className="sro-muted">Sent to store cart:</span> {shortDate(preparedCart.createdAt)}, {preparedCart.lineCount}{" "}
      {preparedCart.lineCount === 1 ? "line" : "lines"} · {PREPARED_STATUS[preparedCart.status] ?? preparedCart.status}
      {when}
      {how}
      {preparedCart.status === "open" ? (
        <>
          {" "}
          <s-button variant="tertiary" tone="critical" onClick={onCancel} {...flag("loading", cancelling)} {...flag("disabled", cancelling)}>
            Take back
          </s-button>
        </>
      ) : null}
    </span>
  );
}

function LocationSummary({ location, catalog, history, priceCurrency, preparedCart, onCancelPrepared, cancelling }) {
  const historyText = (() => {
    if (catalog.status === "loading") return "Loading…";
    if (catalog.historyError) return `Not available (${catalog.historyError.message})`;
    if (!history) return "—";
    const period = catalog.historyWindow === "all" ? "" : " in the last 60 days";
    if (!history.orderCount) return `No orders${period}`;
    const count = history.limitReached ? `Newest ${history.orderCount} orders` : `${history.orderCount} ${history.orderCount === 1 ? "order" : "orders"}`;
    return `${count}${period}, last ${shortDate(history.newestOrderAt)}`;
  })();
  const companyUrl = companyAdminUrl(location.company?.id);
  const locationUrl = companyAdminUrl(location.company?.id, location.id);

  return (
    <div className="sro-summary">
      <div className="sro-summary__main">
        <div className="sro-summary__title">
          {companyUrl ? (
            <s-link href={companyUrl} target="_top" accessibilityLabel={`Open ${location.company.name} in Shopify`}>
              {location.company.name}
            </s-link>
          ) : (
            location.company.name
          )}
          <span className="sro-muted"> › </span>
          {locationUrl ? (
            <s-link href={locationUrl} target="_top" accessibilityLabel={`Open the location ${location.name} in Shopify`}>
              {location.name}
            </s-link>
          ) : (
            location.name
          )}
        </div>
        <div className="sro-summary__facts">
          <span>
            <span className="sro-muted">Catalog:</span>{" "}
            {location.catalogs.length ? location.catalogs.map((c) => c.title).join(", ") : "none (store prices)"}
          </span>
          <span>
            <span className="sro-muted">Order currency:</span> {location.currency ?? "—"}
          </span>
          {location.paymentTerms ? (
            <span>
              <span className="sro-muted">Payment terms:</span> {location.paymentTerms}
            </span>
          ) : null}
          <span>
            <span className="sro-muted">Order history:</span> {historyText}
          </span>
          {location.shippingLines.length ? (
            <span>
              <span className="sro-muted">Ship to:</span> {location.shippingLines.join(", ")}
            </span>
          ) : null}
          <PreparedCartFact preparedCart={preparedCart} onCancel={onCancelPrepared} cancelling={cancelling} />
        </div>
      </div>
      <CurrencyNotice location={location} conversion={catalog.conversion} priceListInfo={catalog.priceList} priceCurrency={priceCurrency} />
      {location.openDrafts.length ? (
        <div className="sro-summary__drafts">
          <span className="sro-muted">Open draft orders:</span>
          {location.openDrafts.map((draft) => (
            <s-link key={draft.id} href={`shopify://admin/draft_orders/${draft.legacyId}`} target="_top">
              {draft.name}
              {draft.total ? ` (${formatMoney(draft.total.amount, draft.total.currencyCode)})` : ""}
            </s-link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
