# Data protection: BIBS sales rep ordering app

This page describes how the app handles personal data. It backs the answers in the
Dev Dashboard's protected customer data form. Update it when the app changes.

## What the app does

A BIBS staff member, the travelling sales rep, uses the app inside Shopify Admin. They:

1. pick a B2B company location;
2. browse that location's catalog at its prices;
3. save an order as a **draft order** on the customer's behalf, or send it to the customer's
   cart on the store: when someone of that location logs in, the store shows the products
   and they add them to their own cart (theme app embed "Sales rep cart").

## Personal data processed (minimum needed)

| Data | Why | Where it is kept |
|---|---|---|
| Company contact name and email | Choose who the draft order is for | Not stored by the app. Read from Shopify when the page opens. |
| Company location shipping/billing address (no phone) | Show "ship to" and put it on the draft order | Not stored by the app. Read from Shopify and sent to Shopify. |
| The location's previous orders (product, variant and quantity only) | Show previously ordered products first | Summarised in server memory for at most `CATALOG_CACHE_MINUTES` (default 10). Never written to disk. |
| The order being built (variants, quantities, PO number, note) | The draft order | In the sales rep's browser (localStorage) until it is saved as a draft order in Shopify, then cleared. |
| An order sent to the customer's cart (company location ID, variant IDs, product titles, SKUs, image URLs, quantities) | Offer it to the location on the store | App database (`PreparedCart`). No names, emails or addresses. Offered for `PREPARED_CART_DAYS` (default 30), deleted after `PREPARED_CART_RETENTION_DAYS` (default 180). |
| The logged-in store customer's ID (from Shopify's signed app proxy request) | Check that they buy for that location before showing the cart | Not stored. The yes/no answer is kept in server memory for 10 minutes. |

The app requests no phone numbers and no customer marketing data. It sells or shares no data
and makes no automated decisions about customers.

## Storage, encryption and retention

- **Database:** SQLite on the Render persistent disk (encrypted at rest by Render). It holds:
  - the Shopify session (shop domain, access token);
  - the **access log**: staff user ID, action, company location ID, draft order ID and time. No names, emails or addresses.
  - **prepared carts** (orders sent to a customer's cart): company location ID, products and quantities, status and time. No names, emails or addresses.
- **Retention:** access log rows older than `ACCESS_LOG_RETENTION_DAYS` (default 180) are deleted automatically. Prepared carts older than `PREPARED_CART_RETENTION_DAYS` (default 180) are deleted when the next one is saved. When the app is uninstalled, the shop's sessions, access log and prepared carts are deleted (`app/uninstalled` webhook).
- **In transit:** all traffic is HTTPS (Shopify Admin API, the embedded app, Render).
- **Backups:** Render disk snapshots only; they contain no customer personal data.
- **Test vs production:** development runs against a development store with a local database (`prisma/dev.sqlite`). Production runs on Render against the BIBS store. The two never share data.

## Access control

- Only BIBS staff who have been given access to the app in Shopify Admin can open it. Shopify's login, including 2-step verification, protects it.
- Developer access is limited to the developer's own accounts: Shopify Dev Dashboard, Render and GitHub. These use strong passwords and 2-step verification.
- Secrets (API secret, access tokens) are only in Render environment variables and the database, never in the code repository (`render-setup/` and `.env` are git-ignored).
- **Access log:** every opened company location (`view_location`) and every saved draft order (`create_draft_order`) is recorded. It appears in the Render logs as `[access]` lines and in the `AccessLog` table.

## Data loss prevention

- The app keeps no copy of customer personal data, so there is nothing to export from it.
- Admin API scopes are read-only except `write_draft_orders`.
- The public endpoint `/health` returns no shop or customer data. Every app endpoint that returns shop data needs a valid Shopify session token; webhooks are verified by their Shopify signature.
- Dependencies come from npm with a lock file, and the build runs on Render from the repository.

## Security incident response

1. **Detect:** unusual Render logs, unexpected `[access]` lines, a Shopify notice, or a report from BIBS.
2. **Contain (same day):**
   - rotate the app's client secret in the Dev Dashboard and update Render;
   - restart the Render service, which invalidates the stored sessions;
   - if needed, suspend the service.
3. **Assess:** use the access log and Render logs to establish what was accessed, by whom and when.
4. **Notify:** inform BIBS (the merchant) without undue delay, at the latest within 72 hours of becoming aware. Inform Shopify through the Partner support channel when Shopify data is involved.
5. **Recover and learn:** fix the cause, deploy, and add the incident and its fix to this document.
