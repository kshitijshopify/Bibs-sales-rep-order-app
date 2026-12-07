// GET /app/api/sku?q=… → { productIds } of variants whose SKU starts with the term.
import { adminContext, describeForUser } from "../lib/app-data.server.js";
import { searchSkus } from "../lib/sku-search.server.js";

export const loader = async ({ request }) => {
  const ctx = await adminContext(request);
  const term = new URL(request.url).searchParams.get("q") ?? "";
  try {
    return Response.json({ productIds: await searchSkus(ctx.graphql, term), term });
  } catch (error) {
    return Response.json({ productIds: [], term, error: describeForUser(error) });
  }
};
