// GET /app/api/catalog?location=<id>[&refresh=1]
// → the location's product list (catalog prices) and order history summary.
import { toGid } from "../lib/ids.js";
import { adminContext, describeForUser, getCatalogAndHistory, getLocation } from "../lib/app-data.server.js";

export const loader = async ({ request }) => {
  const ctx = await adminContext(request);
  const url = new URL(request.url);
  const locationId = toGid("CompanyLocation", url.searchParams.get("location"));
  if (!locationId) return Response.json({ error: { code: "invalid", message: "No company location given." } }, { status: 400 });
  const force = url.searchParams.get("refresh") === "1";

  try {
    const location = await getLocation(ctx, locationId, { force });
    const { catalog, history, conversion, priceList, bestSelling } = await getCatalogAndHistory(ctx, location, { force });
    return Response.json(
      {
        products: catalog.products,
        meta: catalog.meta,
        catalogFetchedAt: catalog.fetchedAt ?? null,
        conversion,
        priceList,
        bestSelling,
        history: history.error ? null : history,
        historyError: history.error ?? null,
        historyWindow: ctx.hasAllOrders ? "all" : "60_days",
        loadedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: describeForUser(error) });
  }
};
