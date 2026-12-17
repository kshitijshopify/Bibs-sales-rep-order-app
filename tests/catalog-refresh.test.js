/* eslint-env node */
// The catalog refreshes by itself after CATALOG_CACHE_MINUTES (default 30) and by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { autoRefreshCheckMs, shouldAutoRefresh } from "../app/lib/auto-refresh.js";
import { readConfig } from "../app/lib/config.server.js";

const MIN = 60_000;
const base = { now: 100 * MIN, lastAttempt: 70 * MIN, intervalMs: 30 * MIN, status: "ready", visible: true };

test("automatic refresh: only when the page is idle, visible and the catalog is old enough", () => {
  assert.equal(shouldAutoRefresh(base), true);
  assert.equal(shouldAutoRefresh({ ...base, now: 99 * MIN }), false); // 29 minutes
  assert.equal(shouldAutoRefresh({ ...base, now: 100 * MIN - 1, lastAttempt: 70 * MIN }), false);
  assert.equal(shouldAutoRefresh({ ...base, visible: false }), false); // another tab is in front
  for (const status of ["loading", "refreshing", "error"]) assert.equal(shouldAutoRefresh({ ...base, status }), false, status);
  assert.equal(shouldAutoRefresh({ ...base, intervalMs: 0 }), false); // cache off = no automatic refresh
  assert.equal(shouldAutoRefresh({ ...base, intervalMs: NaN }), false);
  // a failed try counts as an attempt: the next one comes after another full interval
  assert.equal(shouldAutoRefresh({ ...base, lastAttempt: 99 * MIN }), false);
});

test("the page checks at most once a minute", () => {
  assert.equal(autoRefreshCheckMs(30 * MIN), 60_000);
  assert.equal(autoRefreshCheckMs(30_000), 30_000);
  assert.equal(autoRefreshCheckMs(10), 1000);
});

test("CATALOG_CACHE_MINUTES: 15 by default, also the automatic refresh time", () => {
  assert.equal(readConfig({}).cacheMinutes, 15);
  assert.equal(readConfig({ CATALOG_CACHE_MINUTES: "45" }).cacheMinutes, 45);
  assert.equal(readConfig({ CATALOG_CACHE_MINUTES: "0" }).cacheMinutes, 0);
  assert.equal(readConfig({ CATALOG_CACHE_MINUTES: "9999" }).cacheMinutes, 240);
  assert.equal(readConfig({ CATALOG_CACHE_MINUTES: "abc" }).cacheMinutes, 15);
  assert.equal(readConfig({}).catalogChangeCheckSeconds, 60);
  assert.equal(readConfig({ CATALOG_CHANGE_CHECK_SECONDS: "0" }).catalogChangeCheckSeconds, 0);
  assert.equal(readConfig({ CATALOG_CHANGE_CHECK_SECONDS: "99999" }).catalogChangeCheckSeconds, 3600);
});
