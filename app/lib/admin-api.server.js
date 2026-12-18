// A small wrapper around the template's admin.graphql():
// - returns `data` directly,
// - waits and retries when Shopify throttles (THROTTLED / HTTP 429),
// - turns every other failure into an AdminApiError with a short code the UI can explain.
// The lib functions take the returned `graphql(query, variables)` function, so tests can
// pass a fake one.

export class AdminApiError extends Error {
  /**
   * @param {string} message
   * @param {"throttled" | "access_denied" | "not_found" | "admin_api" | "invalid" | "out_of_stock"} code
   * @param {object | null} [details] extra data for the app (e.g. the variants of an out_of_stock error)
   */
  constructor(message, code = "admin_api", details = null) {
    super(message);
    this.name = "AdminApiError";
    this.code = code;
    this.details = details;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads the GraphQL errors out of the error the Shopify client throws. */
export function describeAdminError(error) {
  const body = error?.body;
  const graphQLErrors = Array.isArray(body?.errors?.graphQLErrors)
    ? body.errors.graphQLErrors
    : Array.isArray(body?.errors)
      ? body.errors
      : [];
  const codes = graphQLErrors.map((e) => e?.extensions?.code).filter(Boolean);
  const messages = graphQLErrors.map((e) => e?.message).filter(Boolean);
  const message = messages[0] || error?.message || "Shopify Admin API request failed";
  const lower = `${message} ${codes.join(" ")}`.toLowerCase();

  const throttled =
    codes.includes("THROTTLED") || error?.response?.status === 429 || /throttl/.test(lower) || error?.name === "HttpThrottlingError";
  let code = "admin_api";
  if (throttled) code = "throttled";
  else if (codes.includes("ACCESS_DENIED") || /access denied|not approved|protected customer data/.test(lower)) code = "access_denied";
  return { code, message, throttled, retryAfterMs: Number(error?.retryAfter) > 0 ? Number(error.retryAfter) * 1000 : null };
}

/**
 * @param {{ graphql: (query: string, options?: object) => Promise<Response> }} admin
 * @returns {(query: string, variables?: object) => Promise<any>} resolves to `data`
 */
export function graphqlFor(admin, { tries = 4, sleep = defaultSleep } = {}) {
  return async function graphql(query, variables = {}) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await admin.graphql(query, { variables });
        const json = await response.json();
        if (json?.errors?.length) {
          const info = describeAdminError({ body: { errors: json.errors } });
          throw new AdminApiError(info.message, info.code);
        }
        return json?.data ?? {};
      } catch (error) {
        // The template throws a Response when the admin session must be renewed.
        if (error instanceof Response) throw error;
        if (error instanceof AdminApiError && error.code !== "throttled") throw error;
        const info = error instanceof AdminApiError ? { code: error.code, message: error.message, throttled: true } : describeAdminError(error);
        if (info.throttled && attempt < tries) {
          await sleep(info.retryAfterMs ?? 1000 * attempt);
          continue;
        }
        throw new AdminApiError(info.message, info.code);
      }
    }
  };
}

/** Throws an AdminApiError when a mutation returned userErrors. */
export function assertNoUserErrors(userErrors, what) {
  const errors = (userErrors ?? []).filter(Boolean);
  if (!errors.length) return;
  const message = errors.map((e) => (e.field?.length ? `${e.field.join(".")}: ${e.message}` : e.message)).join("; ");
  throw new AdminApiError(`${what}: ${message}`, "admin_api");
}
