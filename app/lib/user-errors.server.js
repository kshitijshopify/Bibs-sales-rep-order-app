// Which errors the sales rep sees, and in which words.
import { AdminApiError } from "./admin-api.server.js";

const USER_MESSAGES = {
  access_denied:
    "Shopify refused access. Check that the app's scopes are approved and that protected customer data access is set up in the Dev Dashboard.",
  throttled: "Shopify is busy (rate limit). Wait a few seconds and try again.",
  not_found: null,
  invalid: null,
  out_of_stock: null,
};

/** { code, message } safe to show in the app. Responses (re-auth) are re-thrown. */
export function describeForUser(error) {
  if (error instanceof Response) throw error;
  if (error instanceof AdminApiError) {
    const fixed = USER_MESSAGES[error.code];
    const described = { code: error.code, message: fixed ? `${fixed} (${error.message})` : error.message };
    return error.details ? { ...described, details: error.details } : described;
  }
  console.error("[app] unexpected error", error);
  return { code: "unexpected", message: error?.message || "Something went wrong." };
}
