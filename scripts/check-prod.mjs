/* eslint-env node */
// npm run check:prod  (also runs first in npm run deploy)
// Stops a production deploy with a placeholder URL, or with Render env values that do
// not match shopify.app.toml, or when the Render URL does not serve this app.
import { existsSync, readFileSync } from "node:fs";
import { checkProductionConfig } from "./prod-config.mjs";

const path = (file) => new URL(`../${file}`, import.meta.url);
const read = (file) => readFileSync(path(file), "utf8");
const readIfThere = (file) => (existsSync(path(file)) ? read(file) : null);

const webEnv = readIfThere("render-setup/web-service.env");
const { errors, warnings, config } = checkProductionConfig({ toml: read("shopify.app.toml"), webEnv });

console.log(`App: ${config.clientId}  URL: ${config.applicationUrl}`);
console.log(webEnv ? "Checked with render-setup/web-service.env." : "render-setup/ not found: Render env values not checked.");

// The URL must really serve this app; otherwise the admin and the webhooks get 404.
if (!errors.length) {
  const loginUrl = `${config.origin}/auth/login`;
  try {
    const response = await fetch(loginUrl, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
    if (response.headers.get("x-render-routing") === "no-server") {
      errors.push(`No Render service at ${config.origin}. Copy the exact URL from the top of the Render web service page.`);
    } else if (response.status !== 200) {
      errors.push(`${loginUrl} answered HTTP ${response.status}; the app should show its login page (200). Check the Render logs.`);
    } else {
      console.log(`Live: ${loginUrl} → 200`);
    }
  } catch (error) {
    errors.push(`Could not reach ${loginUrl} (${error.message}). Is the Render web service live?`);
  }
}

// The shop session must survive deploys, otherwise the app asks for a fresh admin visit.
if (!errors.length) {
  const healthUrl = `${config.origin}/health`;
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(60_000) });
    if (response.status === 404) {
      warnings.push(`${healthUrl} is not there yet: Render runs older code. Push the app to GitHub so Render deploys it.`);
    } else {
      const health = await response.json();
      if (health.persistentDisk === false) {
        errors.push("Render has no disk at /var/data: every deploy deletes the shop session. Render → web service → Disks → Add disk, mount path /var/data.");
      } else if (!health.ok) {
        errors.push(`${healthUrl} reports a problem: ${JSON.stringify(health)}`);
      } else {
        console.log(`Health: database OK${health.persistentDisk ? ", on the /var/data disk" : ""}`);
      }
    }
  } catch (error) {
    warnings.push(`Could not read ${healthUrl} (${error.message}).`);
  }
}

warnings.forEach((warning) => console.warn(`  ! ${warning}`));
if (errors.length) {
  console.error("\nNot ready to deploy:");
  errors.forEach((error) => console.error(`  ✗ ${error}`));
  process.exit(1);
}
console.log("Config OK.");
