// GET /app/api/products?location=<id>&ids=<id>,<id>…
// → variants with the location's catalog prices, quantity rules and stock.
import { gidList, toGid } from "../lib/ids.js";
import { adminContext, describeForUser, getLocation, getProductDetail } from "../lib/app-data.server.js";

const MAX_IDS = 30;
const PARALLEL = 3;

export const loader = async ({ request }) => {
  const ctx = await adminContext(request);
  const url = new URL(request.url);
  const locationId = toGid("CompanyLocation", url.searchParams.get("location"));
  const productIds = gidList("Product", url.searchParams.get("ids"), MAX_IDS);
  if (!locationId || !productIds.length) {
    return Response.json({ error: { code: "invalid", message: "No location or product given." } }, { status: 400 });
  }

  try {
    const location = await getLocation(ctx, locationId);
    const products = [];
    const errors = [];
    for (let i = 0; i < productIds.length; i += PARALLEL) {
      const batch = productIds.slice(i, i + PARALLEL);
      const results = await Promise.allSettled(batch.map((id) => getProductDetail(ctx, location, id)));
      results.forEach((result, index) => {
        if (result.status === "fulfilled") products.push(result.value);
        else errors.push({ productId: batch[index], ...describeForUser(result.reason) });
      });
    }
    return Response.json({ products, errors }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ products: [], errors: [], error: describeForUser(error) });
  }
};
