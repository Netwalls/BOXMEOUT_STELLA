/**
 * Cursor checkpointing for the Soroban event poll loop (B-112 / #1410).
 *
 * getEvents returns events only, so the cursor used to advance only on ledgers
 * that contained events. On a quiet chain the persisted cursor fell behind the
 * network head and /ready reported lag that did not exist.
 *
 * A page that is shorter than its limit holds every event up to latestLedger,
 * so the cursor can safely move to latestLedger. A full page may have more
 * events below latestLedger, so the cursor must stay where it is.
 *
 * Also holds the pure helpers for:
 *   - B-168 (#1721): detecting a checkpoint that predates the RPC retention window.
 *   - B-171 (#1724): choosing which ledgers of a full page are safe to commit.
 */

export interface EventsPage {
  latestLedger: number;
  eventCount: number;
}

/**
 * Returns the ledger the cursor may advance to after a getEvents page, or
 * null when it must not move.
 */
export function checkpointLedgerForPage(
  page: EventsPage,
  limit: number,
  fromLedger: number
): number | null {
  if (page.eventCount >= limit) return null;
  if (page.latestLedger <= fromLedger) return null;
  return page.latestLedger;
}

// ─────────────────────────────────────────────────────────────────────────────
// B-168 (#1721): retention gap detection
// ─────────────────────────────────────────────────────────────────────────────

export interface RetentionGap {
  /** Stored cursor: the last ledger the indexer committed. */
  checkpoint: number;
  /** Oldest ledger the RPC still retains (from getHealth.oldestLedger). */
  earliestAvailableLedger: number;
  /** Stellar network the RPC serves, e.g. "testnet" or "mainnet". */
  network: string;
}

/**
 * A retention gap is confirmed when the next ledger the indexer needs
 * (checkpoint + 1) is older than the oldest ledger the RPC still retains.
 * Ordinary lag does not qualify: a checkpoint behind the head but inside the
 * window is normal catch-up. A checkpoint of 0 means no prior state, so there
 * is nothing to preserve and no gap is reported.
 */
export function detectRetentionGap(
  checkpoint: number,
  oldestAvailableLedger: number,
  network: string
): RetentionGap | null {
  if (checkpoint <= 0) return null;
  if (checkpoint + 1 >= oldestAvailableLedger) return null;
  return { checkpoint, earliestAvailableLedger: oldestAvailableLedger, network };
}

// ─────────────────────────────────────────────────────────────────────────────
// B-171 (#1724): mid-page safety
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns the ledgers of a getEvents page that may be committed now, ascending.
 *
 * A full page can cut the highest ledger off part-way through, so when the page
 * spans more than one ledger that last ledger is held back. The cursor stays
 * below it and the next poll returns it whole. Each committed ledger writes its
 * cursor in the same transaction, so a restart resumes from the last whole
 * ledger and never re-applies a committed one.
 *
 * A full page holding a single ledger is returned as is: holding it back would
 * stall the indexer. That case can still lose events past the page limit, and
 * the caller logs it.
 */
export function completeLedgersInPage(
  ledgerSeqs: number[],
  eventCount: number,
  limit: number
): number[] {
  const sorted = [...new Set(ledgerSeqs)].sort((a, b) => a - b);
  if (eventCount < limit || sorted.length <= 1) return sorted;
  return sorted.slice(0, -1);
}
