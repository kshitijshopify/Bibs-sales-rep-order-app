/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { AdminApiError, assertNoUserErrors, describeAdminError, graphqlFor } from "../app/lib/admin-api.server.js";

const ok = (data) => ({ json: async () => ({ data }) });
const graphqlError = (message, code) => {
  const error = new Error(message);
  error.body = { errors: { graphQLErrors: [{ message, extensions: code ? { code } : {} }] } };
  return error;
};

test("returns data", async () => {
  const graphql = graphqlFor({ graphql: async (query, { variables }) => ok({ echo: variables.x }) });
  assert.deepEqual(await graphql("query", { x: 1 }), { echo: 1 });
});

test("retries when throttled, then succeeds", async () => {
  let calls = 0;
  const waits = [];
  const admin = {
    graphql: async () => {
      calls += 1;
      if (calls < 3) throw graphqlError("Throttled", "THROTTLED");
      return ok({ fine: true });
    },
  };
  const graphql = graphqlFor(admin, { sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(await graphql("q"), { fine: true });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1000, 2000]);
});

test("gives up after the last try with code throttled", async () => {
  const graphql = graphqlFor({ graphql: async () => Promise.reject(graphqlError("Throttled", "THROTTLED")) }, { tries: 2, sleep: async () => {} });
  await assert.rejects(graphql("q"), (error) => error instanceof AdminApiError && error.code === "throttled");
});

test("access problems and other errors get a code, Responses pass through", async () => {
  const denied = graphqlFor({ graphql: async () => Promise.reject(graphqlError("Access denied for companies field.", "ACCESS_DENIED")) });
  await assert.rejects(denied("q"), (error) => error.code === "access_denied" && /Access denied/.test(error.message));

  const pcd = graphqlFor({ graphql: async () => Promise.reject(graphqlError("This app is not approved to access the Customer object.")) });
  await assert.rejects(pcd("q"), (error) => error.code === "access_denied");

  const other = graphqlFor({ graphql: async () => Promise.reject(new Error("socket hang up")) });
  await assert.rejects(other("q"), (error) => error.code === "admin_api" && error.message === "socket hang up");

  const reauth = new Response(null, { status: 401 });
  const auth = graphqlFor({ graphql: async () => Promise.reject(reauth) });
  await assert.rejects(auth("q"), (error) => error === reauth);
});

test("describeAdminError reads HTTP 429 and Retry-After", () => {
  const info = describeAdminError({ name: "HttpThrottlingError", message: "Shopify is throttling requests", retryAfter: 2 });
  assert.equal(info.code, "throttled");
  assert.equal(info.retryAfterMs, 2000);
});

test("userErrors become one readable error", () => {
  assert.doesNotThrow(() => assertNoUserErrors([], "x"));
  assert.throws(
    () => assertNoUserErrors([{ field: ["input", "lineItems"], message: "is invalid" }, { message: "Other" }], "Save failed"),
    /Save failed: input\.lineItems: is invalid; Other/,
  );
});
