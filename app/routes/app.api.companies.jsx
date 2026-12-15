// GET /app/api/companies?q=… → { companies, more } for the customer picker.
import { adminContext, describeForUser } from "../lib/app-data.server.js";
import { searchCompanies } from "../lib/companies.server.js";
import { config } from "../lib/config.server.js";

export const loader = async ({ request }) => {
  const ctx = await adminContext(request);
  const text = new URL(request.url).searchParams.get("q") ?? "";
  try {
    const { companies, more } = await searchCompanies(ctx.graphql, text, { currencyRules: config.currencyRules });
    return Response.json({ companies, more, query: text });
  } catch (error) {
    return Response.json({ companies: [], query: text, error: describeForUser(error) });
  }
};
