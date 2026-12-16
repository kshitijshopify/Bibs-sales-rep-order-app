// Storefront: GET/POST /apps/sales-rep/prepared-cart (app proxy → /proxy/prepared-cart).
//
// GET ?location=<company location ID>  → { ok, cart } — the cart the sales rep prepared
//   for that location, or null. Only for a logged-in customer who may buy for it.
// POST { location, id, how: "add" | "replace" } → { ok, used } — the customer added it to
//   their cart; it is not offered again.
//
// Shopify signs every proxied request; authenticate.public.appProxy checks the signature,
// so logged_in_customer_id can be trusted. The location ID comes from the theme and is
// checked against the customer's company roles.

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { graphqlFor } from "../lib/admin-api.server.js";
import { createTtlCache } from "../lib/cache.server.js";
import { config } from "../lib/config.server.js";
import { numericId, toGid } from "../lib/ids.js";
import { logAccess } from "../lib/access-log.server.js";
import { canBuyForLocation, markPreparedCartUsed, openPreparedCart, storefrontAnswer, USE_MODES } from "../lib/prepared-cart.server.js";

const MAX_BODY_BYTES = 2000;
// Company roles change rarely; a storefront visit asks on every page.
const buyerCache = createTtlCache({ ttlMs: 10 * 60 * 1000, maxEntries: 2000 });

const json = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store, private" } });

async function proxyContext(request) {
  const { session, admin } = await authenticate.public.appProxy(request);
  if (!session || !admin) throw json({ ok: false, error: "not_installed" }, 401);
  const customerId = numericId(new URL(request.url).searchParams.get("logged_in_customer_id"));
  if (!customerId) throw json({ ok: false, error: "not_logged_in" }, 401);
  return { shop: session.shop, graphql: graphqlFor(admin), customerId };
}

/** true / false, or null when Shopify could not tell (the reason is in the server log). */
function mayBuy(ctx, locationId) {
  return buyerCache
    .wrap(`${ctx.shop}|${ctx.customerId}|${locationId}`, () => canBuyForLocation(ctx.graphql, { customerId: ctx.customerId, locationId }))
    .catch((error) => {
      if (error instanceof Response) throw error;
      console.warn(`[prepared-cart] ${ctx.shop}: buyer check failed, so the box is not shown: ${error.message}`);
      return null;
    });
}

export const loader = async ({ request }) => {
  const ctx = await proxyContext(request);
  const locationId = toGid("CompanyLocation", new URL(request.url).searchParams.get("location"));
  if (!locationId) return json({ ok: false, error: "no_location" }, 400);

  try {
    // The database first: most visits have no cart, and then Shopify is not asked at all.
    const row = await openPreparedCart(prisma, { shop: ctx.shop, companyLocationId: locationId, maxAgeDays: config.preparedCartDays });
    const allowed = row ? await mayBuy(ctx, locationId) : false;
    if (row) {
      console.log(`[prepared-cart] ${ctx.shop} customer=${ctx.customerId} location=${numericId(locationId)}: open cart, buyer check ${allowed === null ? "failed" : allowed ? "ok" : "refused"}`);
    }
    return json({ ok: true, ...storefrontAnswer(row, allowed) });
  } catch (error) {
    if (error instanceof Response) throw error;
    console.error(`[prepared-cart] ${ctx.shop}: could not read the prepared cart: ${error.message}`);
    return json({ ok: false, error: "server_error" }, 500);
  }
};

export const action = async ({ request }) => {
  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  const ctx = await proxyContext(request);
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return json({ ok: false, error: "too_large" }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }
  const locationId = toGid("CompanyLocation", body?.location);
  const id = String(body?.id ?? "").slice(0, 64);
  if (!locationId || !id) return json({ ok: false, error: "invalid" }, 400);
  if ((await mayBuy(ctx, locationId)) !== true) return json({ ok: false, error: "forbidden" }, 403);

  const how = USE_MODES.includes(body?.how) ? body.how : "add";
  const used = await markPreparedCartUsed(prisma, { shop: ctx.shop, companyLocationId: locationId, id, how });
  if (used) {
    await logAccess(prisma, { shop: ctx.shop, staffUserId: null, action: "use_prepared_cart", companyLocationId: locationId }, {
      retentionDays: config.accessLogRetentionDays,
    });
  }
  return json({ ok: true, used });
};
