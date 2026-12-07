// GET /app/api/collections
//   → { collections: [{ id, title, handle, productsCount }], truncated }   (Online Store collections)
// GET /app/api/collections?ids=<id>,<id>…  (max 3)
//   → { collections: [{ id, title, productIds (numeric), truncated }], errors }
// refresh=1 skips the server cache.
import { gidList } from "../lib/ids.js";
import { adminContext, describeForUser, getCollectionProducts, getCollections } from "../lib/app-data.server.js";

const MAX_IDS = 3;
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export const loader = async ({ request }) => {
  const ctx = await adminContext(request);
  const url = new URL(request.url);
  const force = url.searchParams.get("refresh") === "1";

  if (!url.searchParams.has("ids")) {
    try {
      const { collections, truncated } = await getCollections(ctx, { force });
      return Response.json({ collections, truncated }, NO_STORE);
    } catch (error) {
      return Response.json({ collections: [], truncated: false, error: describeForUser(error) }, NO_STORE);
    }
  }

  const ids = gidList("Collection", url.searchParams.get("ids"), MAX_IDS);
  if (!ids.length) return Response.json({ error: { code: "invalid", message: "No collection given." } }, { status: 400 });

  const results = await Promise.allSettled(ids.map((id) => getCollectionProducts(ctx, id, { force })));
  const collections = [];
  const errors = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") collections.push(result.value);
    else errors.push({ collectionId: ids[index], ...describeForUser(result.reason) });
  });
  return Response.json({ collections, errors }, NO_STORE);
};
