// Access log for protected customer data: which staff user opened which company
// location and which draft orders were saved. IDs only (no names, emails or
// addresses), kept ACCESS_LOG_RETENTION_DAYS days.

export const ACCESS_ACTIONS = ["view_location", "create_draft_order", "send_prepared_cart", "cancel_prepared_cart", "use_prepared_cart"];

const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
let lastPrune = 0;

/**
 * @param {{ accessLog: { create: Function, deleteMany: Function } }} db Prisma client (or a fake)
 * @param {{ shop: string, staffUserId?: string|null, action: string, companyLocationId?: string|null, draftOrderId?: string|null }} entry
 */
export async function logAccess(db, entry, { retentionDays = 180, now = () => Date.now(), log = console.log } = {}) {
  const data = {
    shop: String(entry.shop),
    staffUserId: entry.staffUserId ? String(entry.staffUserId) : null,
    action: String(entry.action),
    companyLocationId: entry.companyLocationId ?? null,
    draftOrderId: entry.draftOrderId ?? null,
  };
  log(
    `[access] ${data.shop} staff=${data.staffUserId ?? "-"} ${data.action}` +
      (data.companyLocationId ? ` location=${data.companyLocationId}` : "") +
      (data.draftOrderId ? ` draft=${data.draftOrderId}` : ""),
  );
  try {
    await db.accessLog.create({ data });
    if (now() - lastPrune > PRUNE_EVERY_MS) {
      lastPrune = now();
      await pruneAccessLog(db, retentionDays, now);
    }
  } catch (error) {
    // The log must never stop the sales rep from working.
    console.warn(`[access] could not write the access log: ${error.message}`);
  }
}

export async function pruneAccessLog(db, retentionDays, now = () => Date.now()) {
  const cutoff = new Date(now() - retentionDays * 24 * 60 * 60 * 1000);
  const { count } = await db.accessLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return count;
}

/** For tests: the prune timer starts again. */
export function resetPruneTimer() {
  lastPrune = 0;
}
