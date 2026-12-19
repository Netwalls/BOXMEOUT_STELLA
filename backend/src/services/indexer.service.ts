import { PrismaClient } from "@prisma/client";
import pino from "pino";

import * as marketService from "./market.service";
import * as betService from "./bet.service";
import * as notificationService from "./notification.service";
import { markBetClaimed } from "./bet.service";
import { publishMarketEvent, type MarketEventType } from "../events/marketEvents";
import {
  indexerLedgerLag,
  indexerLastLedger,
  indexerEventProcessSeconds,
  indexerEventsTotal,
  indexerRetentionGap,
  observeSorobanRpc,
} from "../metrics";
import {
  checkpointLedgerForPage,
  completeLedgersInPage,
  detectRetentionGap,
} from "./indexer.checkpoint";
import { getRpcServer } from "../lib/soroban";
import { db } from "../db";

/** Maximum events returned by one getEvents call. */
const EVENTS_PAGE_LIMIT = 100;

/**
 * B-168 (#1721): how long to wait before re-checking the RPC retention window
 * while a gap is open. Polling stays paused, so the checkpoint is not moved.
 */
const RETENTION_GAP_RECHECK_MS = 60_000;

/**
 * B-170 (#1723): highest event schema version this decoder understands.
 * Events declaring a newer version are quarantined rather than decoded.
 */
export const SUPPORTED_EVENT_SCHEMA_VERSION = 1;

/**
 * B-170 (#1723): maximum quarantined rows kept. Beyond this, the oldest rows
 * are evicted so the table cannot grow without bound. Eviction is logged.
 */
export const QUARANTINE_MAX_ROWS = 1_000;

const logger = pino({ name: "indexer" });

// ─────────────────────────────────────────────────────────────────────────────
// #1228 B-50 — Contract topic → canonical handler name mapping
//
// On-chain topics emitted by the Soroban contracts use different casing than
// the original switch/case. This single mapping table is the authoritative
// source of truth — shared with C-60/C-61 naming conventions.
//
// Canonical name    ← on-chain topic(s)
// ─────────────────────────────────────
// MarketCreated     ← market_created
// BetPlaced         ← bet_placed
// MarketResolved    ← market_resolved
// MarketCancelled   ← market_cancelled
// WinningsClaimed   ← winnings_claimed
// RefundClaimed     ← refund_claimed
// MarketLocked      ← MarketLocked (already PascalCase on-chain)
// DisputeRaised     ← DisputeRaised
// DisputeResolved   ← DisputeResolved
// FeesWithdrawn     ← FeesWithdrawn  (logged + stored; no handler yet)
// EmrgDrain         ← EmrgDrain      (logged + stored; no handler yet)
// ─────────────────────────────────────────────────────────────────────────────
export const CONTRACT_TOPIC_MAP: Record<string, string> = {
  // snake_case on-chain topics
  market_created: "MarketCreated",
  bet_placed: "BetPlaced",
  market_resolved: "MarketResolved",
  market_cancelled: "MarketCancelled",
  winnings_claimed: "WinningsClaimed",
  refund_claimed: "RefundClaimed",
  market_locked: "MarketLocked",
  dispute_raised: "DisputeRaised",
  dispute_resolved: "DisputeResolved",
  fees_withdrawn: "FeesWithdrawn",
  emrg_drain: "EmrgDrain",
  // PascalCase on-chain topics (already correct, mapped to canonical name)
  MarketCreated: "MarketCreated",
  BetPlaced: "BetPlaced",
  MarketResolved: "MarketResolved",
  MarketCancelled: "MarketCancelled",
  WinningsClaimed: "WinningsClaimed",
  RefundClaimed: "RefundClaimed",
  MarketLocked: "MarketLocked",
  DisputeRaised: "DisputeRaised",
  DisputeResolved: "DisputeResolved",
  FeesWithdrawn: "FeesWithdrawn",
  EmrgDrain: "EmrgDrain",
};

/**
 * Normalise an on-chain event topic to its canonical handler name.
 * Returns the canonical name if known, or undefined if unknown.
 */
export function normaliseEventType(rawType: string): string | undefined {
  // Own-property check: a plain lookup would return Object.prototype members
  // (e.g. "constructor") for unknown topics.
  return Object.prototype.hasOwnProperty.call(CONTRACT_TOPIC_MAP, rawType)
    ? CONTRACT_TOPIC_MAP[rawType]
    : undefined;
}

/**
 * B-169 (#1722): bounded metric label for a raw on-chain topic. Returns the
 * canonical name for known topics and "unknown" otherwise, so raw input never
 * reaches a metric label.
 */
function eventTypeLabel(rawType: unknown): string {
  if (typeof rawType !== "string") return "unknown";
  return normaliseEventType(rawType) ?? "unknown";
}

// ─────────────────────────────────────────────────────────────────────────────
// #1246 B-68 — Cache invalidation on chain events
//
// The frontend polls /api/markets/:id/stats every 4s per viewer, and the
// market list is read on every page load. Both are cached in Redis with a
// short TTL (see market.service). Whenever the indexer applies a write that
// changes a market's state (a bet, a status transition, a claim), the
// corresponding cache keys must be dropped so the next read repopulates them
// with fresh data instead of serving a stale snapshot for up to the TTL.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Canonical event types that mutate a market's stats and/or list entry.
 * Any of these invalidates the per-market stats key and the list keys.
 */
const MARKET_MUTATING_EVENTS = new Set<string>([
  "BetPlaced",
  "MarketCreated",
  "MarketResolved",
  "MarketCancelled",
  "MarketLocked",
  "WinningsClaimed",
  "RefundClaimed",
  "DisputeRaised",
  "DisputeResolved",
]);

/**
 * Best-effort cache invalidation for a single processed event.
 * Never throws — a Redis hiccup must not roll back the ledger transaction
 * or stall the indexer. Failures are logged and the short TTL bounds staleness.
 */
async function invalidateMarketCacheForEvent(
  canonicalType: string,
  marketId: string | undefined
): Promise<void> {
  if (!MARKET_MUTATING_EVENTS.has(canonicalType)) return;
  try {
    await marketService.invalidateMarketCache(marketId);
    logger.debug({ canonicalType, marketId }, "Invalidated market cache");
  } catch (err) {
    logger.warn({ err, canonicalType, marketId }, "Market cache invalidation failed");
  }
}

/**
 * Extracts the market id from a decoded event body. Contract events carry the
 * market id under a few different field names depending on the emitter; we
 * check the common ones and fall back to undefined (which invalidates the
 * list keys only).
 */
function extractMarketId(body: Record<string, unknown>): string | undefined {
  const candidate = body.marketId ?? body.market_id ?? body.id;
  return typeof candidate === "string" ? candidate : undefined;
}

/**
 * B-166: Maps an indexed contract event onto the realtime bus event type that
 * live market streams forward. Events not listed here are not streamed.
 */
const REALTIME_EVENT_TYPES: Record<string, MarketEventType> = {
  BetPlaced: "pool_updated",
  MarketLocked: "status_changed",
  MarketResolved: "status_changed",
  MarketCancelled: "status_changed",
};

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface SorobanEvent {
  type: string;
  contractId: string;
  ledger: number;
  ledgerClosedAt: string;
  body: Record<string, unknown>;
  txHash: string;
}

export interface LedgerData {
  sequence: number;
  closedAt: string;
  events: SorobanEvent[];
}

// ─────────────────────────────────────────────────────────────────────────────
// startIndexer: Subscribe to Soroban RPC events for all three contracts
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Bootstraps the blockchain event listener.
 * Connects to Stellar Soroban RPC from env config.
 * Subscribes to ALL contract events — the event handlers (switch/case)
 * filter what's relevant. This ensures Market contract events are never
 * missed, even across restarts (no in-memory registry to lose).
 * Writes raw events to EventLog before any downstream processing.
 * Reconnects with exponential backoff on RPC disconnect.
 * Long-lived process — run as a background worker.
 */
// ─────────────────────────────────────────────────────────────────────────────
// B-55: Graceful-shutdown support
// ─────────────────────────────────────────────────────────────────────────────

/** Set to true by stopIndexer() to break the polling loop cleanly. */
let _stopRequested = false;

/** Promise that resolves once the indexer loop has fully exited. */
let _stopResolve: (() => void) | null = null;
let _stopPromise: Promise<void> | null = null;

/**
 * Signal the indexer loop to stop after the current poll completes.
 * Returns a promise that resolves once the loop has fully exited.
 */
export function stopIndexer(): Promise<void> {
  if (!_stopPromise) {
    _stopPromise = new Promise<void>((resolve) => {
      _stopResolve = resolve;
    });
    _stopRequested = true;
    logger.info("Indexer stop requested");
  }
  return _stopPromise;
}

export async function startIndexer(): Promise<void> {
  _stopRequested = false;
  _stopPromise = null;

  const server = getRpcServer();

  let backoff = 1000; // ms
  const MAX_BACKOFF = 30_000;

  let fromLedger = await getLastIndexedLedger();
  logger.info({ fromLedger }, "Indexer starting");

  const network = process.env.STELLAR_NETWORK === "mainnet" ? "mainnet" : "testnet";

  while (!_stopRequested) {
    try {
      logger.debug({ fromLedger }, "Polling for events");

      // B-168 (#1721): before polling, confirm the checkpoint is still inside the
      // RPC retention window. If the RPC has pruned the ledgers we need, ordinary
      // polling cannot close the gap. Pause, leave the checkpoint untouched for
      // investigation, and re-check on a slower interval.
      const health = await observeSorobanRpc("getHealth", () => server.getHealth());
      const gap = detectRetentionGap(fromLedger, health.oldestLedger, network);
      if (gap) {
        indexerRetentionGap.inc();
        logger.error(
          { ...gap, requiredFromLedger: gap.checkpoint + 1 },
          "Retention gap: checkpoint precedes the RPC's earliest retained ledger. " +
            "Indexing paused; checkpoint preserved. Backfill from an archive before resuming."
        );
        backoff = 1000;
        await sleep(RETENTION_GAP_RECHECK_MS);
        continue;
      }

      // Subscribe to ALL events — no contractIds filter.
      // The processLedger switch/case routes known event types and
      // logs warnings for unknowns. This avoids losing events from
      // dynamically deployed Market contracts on restart.
      const eventsResponse = await observeSorobanRpc("getEvents", () =>
        server.getEvents({
          startLedger: fromLedger + 1,
          filters: [],
          limit: EVENTS_PAGE_LIMIT,
        })
      );

      // B-61: update the ledger lag gauge after each RPC poll
      // getLatestLedger() is inexpensive and returns the head ledger sequence
      try {
        const latestLedger = await observeSorobanRpc("getLatestLedger", () =>
          server.getLatestLedger()
        );
        indexerLedgerLag.set(Math.max(0, latestLedger.sequence - fromLedger));
      } catch {
        // Non-fatal — metrics update is best-effort
      }

      const byLedger = new Map<number, SorobanEvent[]>();
      for (const raw of eventsResponse.events) {
        const ledger = raw.ledger;
        if (!byLedger.has(ledger)) byLedger.set(ledger, []);
        byLedger.get(ledger)!.push({
          type: raw.type,
          contractId: raw.contractId as unknown as string,
          ledger: raw.ledger,
          ledgerClosedAt: raw.ledgerClosedAt,
          body: raw.value as unknown as Record<string, unknown>,
          txHash: raw.txHash,
        });
      }

      // B-171 (#1724): a full page can cut its highest ledger short. Commit only
      // the ledgers that are whole; the cut one is refetched on the next poll.
      const pageLedgers = completeLedgersInPage(
        [...byLedger.keys()],
        eventsResponse.events.length,
        EVENTS_PAGE_LIMIT
      );
      if (
        eventsResponse.events.length >= EVENTS_PAGE_LIMIT &&
        pageLedgers.length === 1
      ) {
        logger.warn(
          { ledger: pageLedgers[0] },
          "Full events page holds a single ledger; it may be truncated at the page limit"
        );
      }

      for (const ledgerSeq of pageLedgers) {
        const events = byLedger.get(ledgerSeq)!;
        // B-62: All writes (raw event persist, handler effects, cursor update)
        // happen inside a single processLedger transaction.
        await processLedger({ sequence: ledgerSeq, closedAt: events[0].ledgerClosedAt, events });
        indexerLastLedger.set(ledgerSeq);

        // B-68: Invalidate market cache AFTER the ledger transaction commits,
        // so we never drop a key for a write that later rolls back. This runs
        // outside the transaction and is best-effort (see helper above).
        for (const event of events) {
          const canonicalType = normaliseEventType(event.type);
          if (!canonicalType) continue;
          await invalidateMarketCacheForEvent(canonicalType, extractMarketId(event.body));
        }

        fromLedger = ledgerSeq;
      }

      // Move the cursor over ledgers without events, so lag tracks the head.
      const checkpoint = checkpointLedgerForPage(
        { latestLedger: eventsResponse.latestLedger, eventCount: eventsResponse.events.length },
        EVENTS_PAGE_LIMIT,
        fromLedger
      );
      if (checkpoint !== null) {
        await saveLastIndexedLedger(checkpoint);
        fromLedger = checkpoint;
      }
      indexerLastLedger.set(fromLedger);

      backoff = 1000;
      await sleep(5_000);
    } catch (err) {
      logger.error({ err, backoff }, "Indexer connection error — retrying with backoff");
      await sleep(backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF);
    }
  }

  logger.info("Indexer loop exited cleanly");
  if (_stopResolve) _stopResolve();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─────────────────────────────────────────────────────────────────────────────
// IndexerState helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Reads the last successfully processed ledger from IndexerState table.
 * Returns 0 on a fresh start with no prior indexed state.
 */
export async function getLastIndexedLedger(): Promise<number> {
  const state = await db.indexerState.findUnique({ where: { id: 1 } });
  return state?.lastLedger ?? 0;
}

/**
 * Persists the latest processed ledger to IndexerState table.
 * Uses upsert on the singleton row (id=1) — atomic and safe across restarts.
 */
export async function saveLastIndexedLedger(ledger: number): Promise<void> {
  await db.indexerState.upsert({
    where: { id: 1 },
    update: { lastLedger: ledger },
    create: { id: 1, lastLedger: ledger },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// processLedger: single atomic DB transaction (B-62)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * B-62: Processes all contract events in a single ledger inside ONE
 * prisma.$transaction, so that:
 *   - raw EventLog upserts
 *   - all handler writes (market creates, bet records, status updates, etc.)
 *   - processedAt timestamps on EventLog rows
 *   - IndexerState cursor advance
 * all commit atomically or all roll back.
 *
 * A crash between any two of these steps leaves the DB in a consistent state:
 * on restart the indexer re-polls the same ledger, the handler upserts are
 * idempotent, and the cursor only advances on full success.
 *
 * Idempotency guarantee: each event is skipped if its EventLog row already has
 * a non-null processedAt, so retries are safe.
 */
export async function processLedger(data: LedgerData): Promise<void> {
  // Outcomes are collected inside the transaction and published only after it
  // commits. A rolled-back ledger therefore never increments a success counter.
  const outcomes: EventOutcome[] = [];

  await db.$transaction(async (tx) => {
    outcomes.length = 0;

    for (const event of data.events) {
      const label = eventTypeLabel(event.type);

      // B-170 (#1723) / B-169: events missing identity or a usable schema version
      // are malformed. They are not persisted or decoded.
      if (!isWellFormedEvent(event)) {
        outcomes.push({ type: label, outcome: "malformed" });
        logger.warn({ ledger: data.sequence }, "Malformed event skipped");
        continue;
      }

      const existing = await tx.eventLog.findUnique({
        where: { txHash_eventType: { txHash: event.txHash, eventType: event.type } },
      });
      if (existing?.processedAt) {
        outcomes.push({ type: label, outcome: "skipped" });
        continue;
      }

      const schemaVersion = readSchemaVersion(event.body) as number;
      if (schemaVersion > SUPPORTED_EVENT_SCHEMA_VERSION) {
        // Raw event is kept, but it is NOT marked processed, so a replay after a
        // decoder update still picks it up. The quarantine row deduplicates replays.
        await tx.eventLog.upsert({
          where: { txHash_eventType: { txHash: event.txHash, eventType: event.type } },
          update: {},
          create: rawEventLogCreate(event, null),
        });
        await quarantineEvent(tx, event, schemaVersion);
        outcomes.push({ type: label, outcome: "quarantined" });
        logger.warn(
          { txHash: event.txHash, eventType: event.type, schemaVersion, supported: SUPPORTED_EVENT_SCHEMA_VERSION },
          "Event schema version is newer than supported; quarantined for review"
        );
        continue;
      }

      await tx.eventLog.upsert({
        where: { txHash_eventType: { txHash: event.txHash, eventType: event.type } },
        update: { processedAt: new Date() },
        create: rawEventLogCreate(event, new Date()),
      });

      if (!normaliseEventType(event.type)) {
        // Unknown topic: stored and marked, but no handler runs.
        outcomes.push({ type: label, outcome: "skipped" });
        await handleEvent(event, tx);
        continue;
      }

      // B-112: time each event, labelled by canonical type ("unknown" if unmapped).
      const endTimer = indexerEventProcessSeconds.startTimer({ type: label });
      try {
        await handleEvent(event, tx);
      } finally {
        endTimer();
      }
      outcomes.push({ type: label, outcome: "processed" });
    }

    // B-172: backfills replay older ledgers and must not move the live cursor.
    if (!updateCheckpoint) return;
    await tx.indexerState.upsert({
      where: { id: 1 },
      update: { lastLedger: data.sequence },
      create: { id: 1, lastLedger: data.sequence },
    });
  });

  for (const o of outcomes) {
    indexerEventsTotal.inc({ type: o.type, outcome: o.outcome });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// B-169 (#1722) / B-170 (#1723): event outcomes and quarantine helpers
// ─────────────────────────────────────────────────────────────────────────────

interface EventOutcome {
  /** Bounded label: canonical event name or "unknown". */
  type: string;
  outcome: "processed" | "skipped" | "quarantined" | "malformed";
}

/** Only a positive integer schema version is accepted. Absent means version 1. */
function readSchemaVersion(body: Record<string, unknown>): number | null {
  const raw = body.schema_version ?? body.schemaVersion;
  if (raw === undefined) return 1;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 ? raw : null;
}

function isWellFormedEvent(event: SorobanEvent): boolean {
  return (
    typeof event.type === "string" &&
    event.type.length > 0 &&
    typeof event.txHash === "string" &&
    event.txHash.length > 0 &&
    typeof event.body === "object" &&
    event.body !== null &&
    !Array.isArray(event.body) &&
    readSchemaVersion(event.body) !== null
  );
}

function rawEventLogCreate(event: SorobanEvent, processedAt: Date | null) {
  return {
    txHash: event.txHash,
    eventType: event.type,
    contractId: event.contractId,
    ledger: event.ledger,
    ledgerClosedAt: new Date(event.ledgerClosedAt),
    body: event.body as object,
    processedAt,
  };
}

/**
 * B-170 (#1723): records a future-version event for inspection. Replays of the
 * same (txHash, eventType) leave the first row untouched. The table is capped at
 * QUARANTINE_MAX_ROWS; the oldest rows are evicted beyond that and the eviction
 * is logged. Runs inside the ledger transaction, so it rolls back with it.
 */
async function quarantineEvent(
  tx: PrismaClient,
  event: SorobanEvent,
  schemaVersion: number
): Promise<void> {
  await tx.quarantinedEvent.upsert({
    where: { txHash_eventType: { txHash: event.txHash, eventType: event.type } },
    update: {},
    create: {
      txHash: event.txHash,
      eventType: event.type,
      contractId: event.contractId,
      ledger: event.ledger,
      schemaVersion,
      supportedVersion: SUPPORTED_EVENT_SCHEMA_VERSION,
      body: event.body as object,
    },
  });

  const overflow = (await tx.quarantinedEvent.count()) - QUARANTINE_MAX_ROWS;
  if (overflow > 0) {
    const stale = await tx.quarantinedEvent.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
      take: overflow,
    });
    await tx.quarantinedEvent.deleteMany({
      where: { id: { in: stale.map((row) => row.id) } },
    });
    logger.warn({ evicted: stale.length, maxRows: QUARANTINE_MAX_ROWS }, "Quarantine cap reached; oldest rows evicted");
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// handleEvent: routes a single event to its handler
// ─────────────────────────────────────────────────────────────────────────────

async function handleEvent(event: SorobanEvent, tx: PrismaClient): Promise<void> {
  const canonicalType = normaliseEventType(event.type);
  if (!canonicalType) {
    logger.warn({ type: event.type }, "Unknown event type — stored but not handled");
    return;
  }

  switch (canonicalType) {
    case "MarketCreated":
      await marketService.handleMarketCreated(event.body, tx);
      break;
    case "BetPlaced":
      await betService.handleBetPlaced(event.body, tx);
      recordBetPlaced(event.body);
      break;
    case "MarketResolved":
    case "MarketCancelled":
    case "MarketLocked":
      await marketService.handleMarketStatusChange(canonicalType, event.body, tx);
      if (canonicalType === "MarketResolved") {
        // B-204 (#1757): settlement end-to-end correlation. The same txHash
        // was logged with stage "chain_confirmed" by the oracle submission
        // worker (resolution.service.ts), so joining on txHash links
        // submission -> chain confirmation -> this indexing step. No
        // provider credentials are logged here.
        logger.info(
          { txHash: event.txHash, marketId: extractMarketId(event.body), stage: "indexed" },
          "settlement operation indexed"
        );
      }
      break;
    case "WinningsClaimed":
      await markBetClaimed(event.body, tx);
      break;
    case "RefundClaimed":
      await betService.handleRefundClaimed(event.body, tx);
      break;
    case "DisputeRaised":
    case "DisputeResolved":
      await marketService.handleDisputeEvent(canonicalType, event.body, tx);
      break;
    case "FeesWithdrawn":
    case "EmrgDrain":
      logger.info({ canonicalType, txHash: event.txHash }, "Admin event observed");
      break;
    default:
      logger.warn({ canonicalType }, "Unhandled canonical event type");
  }

  // B-133 (#1569): notify every bettor of a resolved, cancelled or disputed
  // market. Runs in the same transaction as the event, so it commits with it.
  const notificationType = notificationService.toNotificationType(canonicalType);
  if (notificationType) {
    const marketId = extractMarketId(event.body);
    if (marketId) {
      await notificationService.fanOutMarketNotifications(tx, {
        type: notificationType,
        marketId,
        txHash: event.txHash,
        payload: { marketId, ledger: event.ledger },
      });
    }
  }

  // Notify live market streams of the indexed update (B-166).
  const realtimeType = REALTIME_EVENT_TYPES[canonicalType];
  const streamMarketId = extractMarketId(event.body);
  if (realtimeType && streamMarketId) {
    publishMarketEvent(streamMarketId, realtimeType, { ...event.body, ledger: event.ledger });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// B-172 (#1725) — Backfills with a dry-run plan
//
// A backfill replays a bounded ledger range through processLedger without
// touching the live cursor. With dryRun the range is only inspected: the
// plan reports the network, the requested and effective ledger range, the
// provider's retained history and the supported event classes, and nothing
// is written (no EventLog rows, no projections, no checkpoint).
// ─────────────────────────────────────────────────────────────────────────────

export interface BackfillRequest {
  fromLedger: number;
  toLedger: number;
  dryRun?: boolean;
}

/**
 * - empty:          the range holds no ledgers (from > to)
 * - out_of_history: no part of the range is inside the provider's history
 * - partial:        only part of the range is inside the provider's history
 * - ready:          the whole range can be read from the provider
 */
export type BackfillRangeStatus = "empty" | "out_of_history" | "partial" | "ready";

export interface BackfillPlan {
  dryRun: boolean;
  network: string;
  requested: { fromLedger: number; toLedger: number; ledgerCount: number };
  /** The part of the requested range the provider can serve, or null. */
  effective: { fromLedger: number; toLedger: number; ledgerCount: number } | null;
  providerHistory: { oldestLedger: number | null; latestLedger: number };
  status: BackfillRangeStatus;
  /** Canonical event classes the indexer projects. Others are stored only. */
  supportedEventClasses: string[];
}

export interface BackfillResult extends BackfillPlan {
  ledgersProcessed: number;
  eventsProcessed: number;
}

/** Provider history window: oldest/latest ledger the RPC can still serve. */
export async function getProviderHistory(): Promise<{
  oldestLedger: number | null;
  latestLedger: number;
}> {
  const server = getRpcServer();
  const latest = await observeSorobanRpc("getLatestLedger", () => server.getLatestLedger());
  let oldestLedger: number | null = null;
  try {
    // Newer RPCs report the retained window on getHealth; older ones do not.
    const health = (await observeSorobanRpc("getHealth", () => server.getHealth())) as unknown as {
      oldestLedger?: number;
      ledgerRetentionWindow?: number;
    };
    if (typeof health.oldestLedger === "number") {
      oldestLedger = health.oldestLedger;
    } else if (typeof health.ledgerRetentionWindow === "number") {
      oldestLedger = Math.max(1, latest.sequence - health.ledgerRetentionWindow + 1);
    }
  } catch (err) {
    logger.warn({ err }, "getHealth failed; provider history lower bound unknown");
  }
  return { oldestLedger, latestLedger: latest.sequence };
}

/** Distinct canonical event classes the indexer routes to a handler or logs. */
export function supportedEventClasses(): string[] {
  return [...new Set(Object.values(CONTRACT_TOPIC_MAP))].sort();
}

function stellarNetworkName(): string {
  return process.env.STELLAR_NETWORK === "mainnet" ? "mainnet" : "testnet";
}

function assertValidBackfillRange({ fromLedger, toLedger }: BackfillRequest): void {
  if (!Number.isSafeInteger(fromLedger) || !Number.isSafeInteger(toLedger) || fromLedger < 1) {
    throw Object.assign(new Error("fromLedger and toLedger must be positive integers"), {
      code: "INVALID_RANGE",
    });
  }
}

/**
 * Pure planner: clamps the requested range to the provider's history.
 * Validates input shape; never performs I/O.
 */
export function planBackfill(
  request: BackfillRequest,
  history: { oldestLedger: number | null; latestLedger: number },
  network: string = stellarNetworkName()
): BackfillPlan {
  assertValidBackfillRange(request);
  const { fromLedger, toLedger } = request;

  const requestedCount = Math.max(0, toLedger - fromLedger + 1);
  const base = {
    dryRun: !!request.dryRun,
    network,
    requested: { fromLedger, toLedger, ledgerCount: requestedCount },
    providerHistory: history,
    supportedEventClasses: supportedEventClasses(),
  };

  if (requestedCount === 0) {
    return { ...base, effective: null, status: "empty" };
  }

  const lower = Math.max(fromLedger, history.oldestLedger ?? fromLedger);
  const upper = Math.min(toLedger, history.latestLedger);
  if (lower > upper) {
    return { ...base, effective: null, status: "out_of_history" };
  }

  const effective = { fromLedger: lower, toLedger: upper, ledgerCount: upper - lower + 1 };
  const status: BackfillRangeStatus =
    effective.ledgerCount === requestedCount ? "ready" : "partial";
  return { ...base, effective, status };
}

/**
 * Plans and, unless dryRun is set, runs a backfill over [fromLedger, toLedger].
 * A dry run only reads the provider's history bounds: it fetches no events
 * and writes nothing. A real run replays events through processLedger with
 * the live checkpoint left untouched.
 */
export async function runBackfill(request: BackfillRequest): Promise<BackfillResult> {
  assertValidBackfillRange(request);
  const history = await getProviderHistory();
  const plan = planBackfill(request, history);
  const result: BackfillResult = { ...plan, ledgersProcessed: 0, eventsProcessed: 0 };

  logger.info(
    {
      status: plan.status,
      requested: plan.requested,
      effective: plan.effective,
      dryRun: plan.dryRun,
    },
    "Backfill planned"
  );

  if (plan.dryRun || !plan.effective) return result;

  const server = getRpcServer();
  const { fromLedger, toLedger } = plan.effective;
  let startLedger = fromLedger;

  while (startLedger <= toLedger) {
    const page = await observeSorobanRpc("getEvents", () =>
      server.getEvents({ startLedger, filters: [], limit: EVENTS_PAGE_LIMIT })
    );

    const byLedger = new Map<number, SorobanEvent[]>();
    for (const raw of page.events) {
      if (raw.ledger > toLedger) continue;
      if (!byLedger.has(raw.ledger)) byLedger.set(raw.ledger, []);
      byLedger.get(raw.ledger)!.push({
        type: raw.type,
        contractId: raw.contractId as unknown as string,
        ledger: raw.ledger,
        ledgerClosedAt: raw.ledgerClosedAt,
        body: raw.value as unknown as Record<string, unknown>,
        txHash: raw.txHash,
      });
    }

    const ledgers = [...byLedger.entries()].sort((a, b) => a[0] - b[0]);
    for (const [sequence, events] of ledgers) {
      await processLedger(
        { sequence, closedAt: events[0].ledgerClosedAt, events },
        { updateCheckpoint: false }
      );
      result.ledgersProcessed += 1;
      result.eventsProcessed += events.length;
    }

    const lastSeen = page.events.length ? page.events[page.events.length - 1].ledger : null;
    if (page.events.length < EVENTS_PAGE_LIMIT || lastSeen === null || lastSeen > toLedger) break;
    // A full page may stop mid-ledger; re-reading that ledger is safe because
    // processLedger skips events whose EventLog row is already processed. If
    // one ledger alone fills a page, step past it to guarantee progress.
    startLedger = lastSeen === startLedger ? lastSeen + 1 : lastSeen;
  }

  logger.info(
    { ledgersProcessed: result.ledgersProcessed, eventsProcessed: result.eventsProcessed },
    "Backfill finished"
  );
  return result;
}
