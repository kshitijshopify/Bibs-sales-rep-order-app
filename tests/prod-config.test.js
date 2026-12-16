/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkProductionConfig, parseEnv, readTomlArray, readTomlString } from "../scripts/prod-config.mjs";
import { resolveDatabaseUrl, missingRenderDisk } from "../app/database-url.js";

const URL_ = "https://bibs-sales-rep-order-app.onrender.com";

const toml = (url = URL_, redirects = [`${url}/api/auth`]) => `
client_id = "abc123"
application_url = "${url}"
[access_scopes]
scopes = "read_products,read_orders"
[auth]
redirect_urls = [
  ${redirects.map((r) => `"${r}"`).join(",\n  ")}
]
`;

const env = (overrides = {}) =>
  Object.entries({
    NODE_VERSION: "22.12.0",
    SHOPIFY_API_KEY: "abc123",
    SHOPIFY_API_SECRET: "secret",
    SHOPIFY_APP_URL: URL_,
    SCOPES: "read_orders,read_products",
    ...overrides,
  })
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

test("a matching toml and Render env pass", () => {
  const { errors, warnings, config } = checkProductionConfig({ toml: toml(), webEnv: `# comment\n${env()}` });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.equal(config.origin, URL_);
});

test("placeholder and tunnel URLs are refused", () => {
  assert.match(checkProductionConfig({ toml: toml("https://example.com") }).errors.join(), /placeholder/);
  assert.match(checkProductionConfig({ toml: toml("https://abc.trycloudflare.com") }).errors.join(), /tunnel/);
  assert.match(checkProductionConfig({ toml: toml("http://bibs.onrender.com") }).errors.join(), /https/);
});

test("redirect URLs must be on the app URL", () => {
  const { errors } = checkProductionConfig({ toml: toml(URL_, ["https://example.com/api/auth"]) });
  assert.match(errors.join(), /redirect URL/);
});

test("Render env mismatches are reported", () => {
  const { errors } = checkProductionConfig({
    toml: toml(),
    webEnv: env({ SHOPIFY_API_SECRET: "", SHOPIFY_API_KEY: "other", SHOPIFY_APP_URL: "https://x.onrender.com", SCOPES: "read_products" }),
  });
  assert.equal(errors.length, 4);
  assert.match(errors.join("\n"), /SHOPIFY_API_SECRET is empty/);
  assert.match(errors.join("\n"), /SHOPIFY_API_KEY/);
  assert.match(errors.join("\n"), /SHOPIFY_APP_URL/);
  assert.match(errors.join("\n"), /SCOPES/);
});

test("the app's own shopify.app.toml has the production URL", () => {
  const appToml = readFileSync(new URL("../shopify.app.toml", import.meta.url), "utf8");
  const { errors, config } = checkProductionConfig({ toml: appToml });
  assert.deepEqual(errors, []);
  assert.equal(config.scopes, "read_products,read_publications,read_inventory,read_customers,read_companies,read_orders,read_draft_orders,write_draft_orders,write_app_proxy");
});

test("toml and env helpers", () => {
  assert.equal(readTomlString('a = "1"\nb = "2"', "b"), "2");
  assert.deepEqual(readTomlArray('redirect_urls = [ "x", "y" ]', "redirect_urls"), ["x", "y"]);
  assert.deepEqual(parseEnv('A=1\n# B=2\n\nC="three"\n'), { A: "1", C: "three" });
});

test("database URL: Render disk, local file or DATABASE_URL", () => {
  assert.equal(resolveDatabaseUrl({}, () => true), "file:/var/data/prod.sqlite");
  assert.equal(resolveDatabaseUrl({}, () => false), "file:dev.sqlite");
  assert.equal(resolveDatabaseUrl({ DATABASE_URL: "file:x.sqlite" }, () => true), "file:x.sqlite");
  assert.equal(missingRenderDisk({ RENDER: "true" }, "file:dev.sqlite"), true);
  assert.equal(missingRenderDisk({ RENDER: "true" }, "file:/var/data/prod.sqlite"), false);
  assert.equal(missingRenderDisk({}, "file:dev.sqlite"), false);
});
