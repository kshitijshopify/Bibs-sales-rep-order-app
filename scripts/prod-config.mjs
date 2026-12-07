/* eslint-env node */
// Checks the production config before `shopify app deploy` (see check-prod.mjs, deploy.mjs).
// Pure functions, so tests/prod-config.test.js can run them on sample files.

const PLACEHOLDER_HOSTS = ["example.com", "localhost", "127.0.0.1"];

/** A top-level `key = "value"` from shopify.app.toml. */
export function readTomlString(toml, key) {
  const match = String(toml).match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"));
  return match ? match[1] : "";
}

/** `key = [ "a", "b" ]` (one line or several) from shopify.app.toml. */
export function readTomlArray(toml, key) {
  const match = String(toml).match(new RegExp(`^\\s*${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m"));
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
}

/** KEY=value lines of a .env file; comments and blank lines are skipped. */
export function parseEnv(text) {
  const env = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2").trim();
  }
  return env;
}

const normalizeScopes = (value) =>
  String(value || "")
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean)
    .sort()
    .join(",");

/**
 * @param {{ toml: string, webEnv?: string | null }} input
 * @returns {{ errors: string[], warnings: string[], config: { clientId: string, applicationUrl: string, origin: string, scopes: string, redirectUrls: string[] } }}
 */
export function checkProductionConfig({ toml, webEnv = null }) {
  const errors = [];
  const warnings = [];
  const config = {
    clientId: readTomlString(toml, "client_id"),
    applicationUrl: readTomlString(toml, "application_url"),
    origin: "",
    scopes: readTomlString(toml, "scopes"),
    redirectUrls: readTomlArray(toml, "redirect_urls"),
  };

  let url = null;
  try {
    url = new URL(config.applicationUrl);
  } catch {
    errors.push(`shopify.app.toml: application_url "${config.applicationUrl}" is not a URL.`);
  }

  if (url) {
    config.origin = url.origin;
    if (url.protocol !== "https:") errors.push("shopify.app.toml: application_url must use https.");
    if (PLACEHOLDER_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
      errors.push(`shopify.app.toml: application_url is still a placeholder (${url.hostname}). Put the Render URL there.`);
    }
    if (url.hostname.endsWith(".trycloudflare.com")) {
      errors.push("shopify.app.toml: application_url is a dev tunnel. Put the Render URL there.");
    }
    if (config.redirectUrls.length === 0) {
      errors.push("shopify.app.toml: [auth] redirect_urls is empty.");
    }
    for (const redirect of config.redirectUrls) {
      if (!redirect.startsWith(`${url.origin}/`)) {
        errors.push(`shopify.app.toml: redirect URL ${redirect} is not on ${url.origin}.`);
      }
    }
  }

  if (webEnv != null) {
    const env = parseEnv(webEnv);
    const file = "render-setup/web-service.env";
    if (!env.SHOPIFY_API_SECRET) errors.push(`${file}: SHOPIFY_API_SECRET is empty (Dev Dashboard → app → Settings → Client secret).`);
    if (env.SHOPIFY_API_KEY !== config.clientId) {
      errors.push(`${file}: SHOPIFY_API_KEY (${env.SHOPIFY_API_KEY || "empty"}) is not the client_id in shopify.app.toml (${config.clientId}).`);
    }
    if (config.origin && String(env.SHOPIFY_APP_URL || "").replace(/\/+$/, "") !== config.origin) {
      errors.push(`${file}: SHOPIFY_APP_URL (${env.SHOPIFY_APP_URL || "empty"}) differs from application_url (${config.origin}).`);
    }
    if (normalizeScopes(env.SCOPES) !== normalizeScopes(config.scopes)) {
      errors.push(`${file}: SCOPES (${env.SCOPES || "empty"}) differs from shopify.app.toml (${config.scopes}).`);
    }
    if (!env.NODE_VERSION) warnings.push(`${file}: NODE_VERSION is not set; Render may pick a Node version older than 22.12.`);
  }

  return { errors, warnings, config };
}
