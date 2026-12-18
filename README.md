# BIBS sales rep ordering app

An embedded Shopify Admin app for BIBS's travelling sales rep. They pick a B2B customer
(company location), browse **that customer's catalog at that customer's prices**, and save the
order as a **draft order** on the customer's behalf.

## How it works

| Step | What happens | Shopify API |
|---|---|---|
| Choose customer | Search companies and locations by name | `companies`, `companyLocations` |
| Customer context | Catalogs (publication + price list), contacts, payment terms, addresses, open drafts | `companyLocation` |
| Product list | Products of the location's catalog publications (or the Online Store when no catalog has a publication), filtered by `publishedInContext(companyLocationId)`, with `contextualPricing` price ranges | `publication.products`, `products` |
| Previously ordered | The location's newest orders, summed per product and variant | `companyLocation.orders` (60 days without `read_all_orders`) |
| Collections | "Collection" filter, and collection names in the search (e.g. SS27). Online Store collections; a collection's product IDs are loaded on demand, and only products already in the customer's list are shown. | `collections`, `collection.products` |
| Product window | Variants with catalog price, quantity rule, volume prices and stock. Variants unpublished from the catalog are hidden. A variant that is out of stock **and** whose product has no release date (`custom.distributor_order_release_date`) cannot be ordered: its quantity field is locked. With a release date it can be ordered (pre-order). | `product.variants.contextualPricing`, `publishedOnPublication`, `product.metafield` |
| Check prices | Shopify's own calculation: catalog prices, tax and totals. Differences from the shown price are flagged. The lines are first checked again for stock and release date (see below). | `nodes` (stock check), `draftOrderCalculate` |
| Save | Draft order for company + contact + location, tagged `sales-rep-app`. No prices are sent: Shopify applies the catalog. | `draftOrderCreate` |

**Out of stock rule.** Out of stock (`availableForSale` is false, as on the storefront; backorder and
untracked stock count as available) and no value in the product's release date metafield → cannot be
ordered. The browser locks those variants, "Add last order" and "Use last ordered quantities" skip them, and
the server checks every line again (one `nodes` query) before "Check prices", "Save as draft order" and
"Send to customer's cart", because a cart kept in the browser or a product window can be old. Settings:
`BLOCK_OUT_OF_STOCK` (`off` = old behaviour) and `RELEASE_DATE_METAFIELD` (`namespace.key`).

The browser searches, filters and sorts the product list instantly. Variants are only loaded
when a product is opened. The order being built is kept in the browser (localStorage) per
customer until it is saved.

## Code map

- `app/routes/app._index.jsx`: customer picker
- `app/routes/app.order.$locationId.jsx`: the shop view, order panel, calculate/save action
- `app/routes/app.api.*.jsx`: JSON endpoints (companies, catalog, collections, products, sku)
- `app/lib/*.server.js`: Admin API logic (testable, takes a `graphql` function)
- `app/lib/{catalog-filter,cart,quantity,money}.js`: shared browser/server logic
- `tests/`: `npm test` (node:test, no network)

## Development

```powershell
npm install
npm run dev      # shopify app dev
npm test
npm run lint
```

The development store needs B2B: companies with locations, contacts and catalogs.

## Production

Render web service with a disk at `/var/data`. See `render-setup/README.md` (local only,
git-ignored) and `docs/DATA-PROTECTION.md`. Deploy with `npm run deploy`, which runs
`check:prod` first.

## Settings (environment variables, all optional)

`ORDER_HISTORY_MAX_ORDERS` (80), `CATALOG_CACHE_MINUTES` (15), `CATALOG_CHANGE_CHECK_SECONDS` (60), `ACCESS_LOG_RETENTION_DAYS` (180),
`DRAFT_ORDER_TAG` (`sales-rep-app`), `BLOCK_OUT_OF_STOCK` (on), `RELEASE_DATE_METAFIELD` (`custom.distributor_order_release_date`).
