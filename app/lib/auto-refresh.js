// The open order page re-reads the catalog by itself once it is older than the cache
// lifetime (CATALOG_CACHE_MINUTES, default 30). "Refresh catalog" does it right away.

/**
 * @param {{ now: number, lastAttempt: number, intervalMs: number, status: string, visible: boolean }} state
 *  lastAttempt: when the page last asked for the catalog (a failed try also counts, so a down
 *  server is asked once per interval, not every minute). status: "ready" only; while loading,
 *  refreshing or after a failed first load nothing is started.
 */
export function shouldAutoRefresh({ now, lastAttempt, intervalMs, status, visible }) {
  if (!(intervalMs > 0) || !visible || status !== "ready") return false;
  return now - lastAttempt >= intervalMs;
}

/** How often the page checks (at most once a minute, sooner for very short intervals). */
export const autoRefreshCheckMs = (intervalMs) => Math.max(1000, Math.min(60_000, intervalMs));
