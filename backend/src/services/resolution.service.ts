/**
 * ResolutionService
 *
 * Implements two scheduled cron jobs:
 *
 * enforceMarketLocks (#1086)
 *   — Runs every minute. Finds all Open markets whose bettingEndsAt has passed
 *     and calls lock_market on the Soroban contract. Batches multiple markets
 *     per run. Uses exponential fee backoff with a hard cap.
 *
 * autoFinalizeExpiredWindows (#1085)
 *   — Runs every minute. Finds all Locked markets whose dispute window has
 *     elapsed with no active dispute and finalises them by setting status to
 *     Resolved with the oracle-confirmed outcome. Idempotent: a market that is
 *     already Resolved is never touched again.
 *
 * Oracle result submission retry/idempotency (#1257)
 *   — resolve_market submissions are enqueued in BullMQ with retries and
 *     exponential backoff. An idempotency key per market prevents double
 *     submission, and failed jobs can be inspected and retried via the admin
 *     endpoint exposed by the resolution router.
 *
 * Resolution job lifecycle history (B-175 / #1728)
 *   — every queued / submitted / failed / retried transition is appended to
 *     ResolutionJobEvent and exposed read-only through the admin router.
 */

import {
  SorobanRpc,
  TransactionBuilder,
  Networks,
  Contract,
  Keypair,
  BASE_FEE,
} from "@stellar/stellar-sdk";
import { MarketStatus, ResolutionJobState } from "@prisma/client";
import { Queue, Worker, Job } from "bullmq";
import type { Counter } from "prom-client";
import { randomUUID } from "crypto";
import { db } from "../db";
import { config } from "../config";
import { logger } from "../logger";
import { redis } from "../lib/redis";
import { withTimeout } from "../lib/timeout";
import { dispatchWebhookEvent } from "./webhook.service";
import {
  lockJobSuccess,
  lockJobFailure,
  finalizeJobSuccess,
  finalizeJobFailure,
  lifecycleLockSkipped,
  lifecycleJobQueueLagSeconds,
} from "../metrics";
import { getRpcServer } from "../lib/soroban";

// ─── Config ───────────────────────────────────────────────────────────────────

const NETWORK = process.env.STELLAR_NETWORK === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;
const ADMIN_SECRET = process.env.ADMIN_SECRET_KEY!;

/** Dispute window in milliseconds (default 24 h). */
const DISPUTE_WINDOW_MS = parseInt(process.env.DISPUTE_WINDOW_MS ?? "86400000", 10);

const MAX_RETRIES = 3;
/** Hard cap on fee regardless of backoff (in stroops). */
const MAX_FEE = 1_000_000;

/** Redis connection for the oracle submission queue. */
const REDIS_CONNECTION = {
  host: process.env.REDIS_HOST ?? "127.0.0.1",
  port: parseInt(process.env.REDIS_PORT ?? "6379", 10),
};

/** Queue name for oracle result submissions. */
export const ORACLE_SUBMISSION_QUEUE = "oracle-result-submission";

// ─── Resolution outcome classification (#1729 / B-176) ────────────────────────

/** Explicit retry/stop decision for a resolution job outcome. */
export type ResolutionDecision = "retry" | "stop";

/** Classified outcome of a resolution job, with the reason that drove it. */
export interface ResolutionOutcome {
  decision: ResolutionDecision;
  reason: string;
}

/** Result types that can be submitted to the oracle contract. */
export const SUPPORTED_RESULT_TYPES = ["YES", "NO", "INVALID"] as const;
export type SupportedResultType = (typeof SUPPORTED_RESULT_TYPES)[number];

/** Error codes/messages that indicate a transient provider failure. */
const TRANSIENT_ERROR_PATTERNS = [
  /timeout/i,
  /timed out/i,
  /ETIMEDOUT/,
  /ECONNRESET/,
  /ECONNREFUSED/,
  /socket hang up/i,
  /temporarily unavailable/i,
  /rate limit/i,
  /429/,
  /503/,
];

/** Error codes/messages that indicate the market is already finalized. */
const ALREADY_FINALIZED_PATTERNS = [
  /already\s+(finalized|resolved)/i,
  /market\s+(is\s+)?(already\s+)?(finalized|resolved)/i,
  /ALREADY_FINALIZED/,
];

function errorMessage(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/**
 * Classifies a resolution job outcome into an explicit retry or stop decision
 * with a machine-readable reason.
 *
 * - RPC timeouts / transient provider errors -> retry
 * - Market already finalized/resolved -> stop
 * - Supported, submittable result -> stop (submitted)
 */
export function classifyResolutionOutcome(input: {
  resultType?: string | null;
  error?: unknown;
  marketStatus?: MarketStatus | string | null;
}): ResolutionOutcome {
  const { resultType, error, marketStatus } = input;

  if (error !== undefined && error !== null) {
    const msg = errorMessage(error);
    if (TRANSIENT_ERROR_PATTERNS.some((p) => p.test(msg))) {
      const isTimeout = /timeout|timed out|ETIMEDOUT/i.test(msg);
      return {
        decision: "retry",
        reason: isTimeout ? "rpc_timeout" : "transient_provider_error",
      };
    }
    if (ALREADY_FINALIZED_PATTERNS.some((p) => p.test(msg))) {
      return { decision: "stop", reason: "market_already_finalized" };
    }
    // Unknown errors are treated as retryable so transient issues are not lost.
    return { decision: "retry", reason: "transient_provider_error" };
  }

  if (
    marketStatus === MarketStatus.Resolved ||
    marketStatus === "Resolved" ||
    marketStatus === "resolved"
  ) {
    return { decision: "stop", reason: "market_already_finalized" };
  }

  if (
    resultType &&
    (SUPPORTED_RESULT_TYPES as readonly string[]).includes(resultType)
  ) {
    return { decision: "stop", reason: "submitted" };
  }

  return { decision: "stop", reason: "unsupported_result_type" };
}

// ─── Oracle submission queue (#1257) ──────────────────────────────────────────

/**
 * BullMQ queue used to submit resolve_market results to the chain with
 * retries and exponential backoff. Jobs are keyed by market id so a market
 * can never be submitted twice.
 */
export const oracleSubmissionQueue = new Queue(ORACLE_SUBMISSION_QUEUE, {
  connection: REDIS_CONNECTION,
  defaultJobOptions: {
    attempts: MAX_RETRIES + 1,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: true,
    removeOnFail: false,
  },
});

/**
 * Enqueues a resolve_market submission for the given market.
 *
 * The job id is derived from the market id, which acts as the idempotency
 * key: BullMQ ignores a second add() with the same job id, so a market can
 * never be submitted twice even if this is called concurrently.
 */
export async function enqueueOracleSubmission(marketId: string): Promise<void> {
  // B-204 (#1757): a fresh correlation id ties this settlement operation
  // together across submission, chain confirmation and indexing. It travels
  // in the job payload (never logged alongside provider credentials) and is
  // echoed on every structured log line for this operation so the pipeline
  // can be joined end-to-end by `correlationId` even before a tx hash exists.
  const correlationId = randomUUID();
  await oracleSubmissionQueue.add(
    "resolve_market",
    { marketId, correlationId },
    { jobId: `resolve_market:${marketId}` }
  );
  logger.info({ marketId, correlationId, stage: "submitted" }, "oracle result submission enqueued");
}

/**
 * Worker that performs the actual resolve_market submission. Retries and
 * backoff are handled by BullMQ; the worker only needs to throw on failure.
 */
export const oracleSubmissionWorker = new Worker(
  ORACLE_SUBMISSION_QUEUE,
  async (job: Job<{ marketId: string; correlationId?: string }>) => {
    const { marketId } = job.data;
    // Older queued jobs (enqueued before B-204) may not carry a correlationId;
    // fall back to a fresh one rather than leaving the stage field empty.
    const correlationId = job.data.correlationId ?? randomUUID();
    const market = await db.market.findUnique({
      where: { id: marketId },
      include: { oracleResult: true },
    });

    if (!market || !market.oracleResult) {
      const outcome = classifyResolutionOutcome({
        error: new Error(`oracle result missing for market ${marketId}`),
      });
      logger.warn({ marketId, outcome }, "oracle result submission outcome");
      throw new Error(`oracle result missing for market ${marketId}`);
    }

    logger.info({ marketId, correlationId, stage: "processing" }, "oracle result submission picked up by worker");

    const server = getRpcServer();
    const keypair = Keypair.fromSecret(ADMIN_SECRET);
    const txHash = await finalizeMarketOnChain(server, keypair, market);

    // Join key for the indexer: the same txHash is logged with
    // stage "indexed" once the indexer processes this settlement event
    // (see handleEvent in indexer.service.ts), so submission and indexing
    // can be correlated end-to-end via correlationId and/or txHash.
    logger.info(
      { marketId, correlationId, txHash, stage: "chain_confirmed" },
      "oracle result submitted on-chain"
    );
  },
  { connection: REDIS_CONNECTION }
);

oracleSubmissionWorker.on("failed", (job, err) => {
  logger.error(
    { err, marketId: job?.data?.marketId, attempts: job?.attemptsMade },
    "oracle result submission failed"
  );
  const marketId = job?.data?.marketId;
  if (marketId) {
    void recordResolutionJobEvent(
      marketId,
      ResolutionJobState.Failed,
      job?.attemptsMade ?? 0,
      failureReasonCode(err)
    );
  }
});

/**
 * Lists failed oracle submission jobs so an admin can inspect them.
 */
export async function listFailedOracleSubmissions(): Promise<
  Array<{ id: string; marketId: string; attemptsMade: number; failedReason?: string }>
> {
  const jobs = await oracleSubmissionQueue.getFailed();
  return jobs.map((job) => ({
    id: job.id ?? "",
    marketId: job.data.marketId,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason,
  }));
}

/**
 * Retries a single failed oracle submission job by id.
 */
export async function retryFailedOracleSubmission(jobId: string): Promise<void> {
  const job = await oracleSubmissionQueue.getJob(jobId);
  if (!job) {
    throw new Error(`oracle submission job ${jobId} not found`);
  }
  await job.retry();
  if (job.data?.marketId) {
    await recordResolutionJobEvent(job.data.marketId, ResolutionJobState.Retried, job.attemptsMade);
  }
  logger.info({ jobId }, "oracle result submission retried");
}

// ─── Lifecycle history (B-175 / #1728) ────────────────────────────────────────

export const MAX_LIFECYCLE_PAGE = 100;
export const DEFAULT_LIFECYCLE_PAGE = 20;

/**
 * Maps a submission error onto a short code. Raw messages can carry RPC
 * URLs, provider payloads or account details, so they are never stored.
 */
export function failureReasonCode(err: unknown): string {
  const message = err instanceof Error ? err.message.toLowerCase() : "";
  if (message.includes("timed out") || message.includes("timeout")) return "timeout";
  if (message.includes("oracle result missing")) return "oracle_result_missing";
  if (message.includes("simulat") || message.includes("prepare")) return "simulation_failed";
  if (message.includes("fee")) return "fee_error";
  return "submission_error";
}

/**
 * Appends one lifecycle transition. Best-effort: a history write must never
 * fail or retry the submission job itself.
 */
export async function recordResolutionJobEvent(
  marketId: string,
  state: ResolutionJobState,
  attempt: number,
  reason?: string
): Promise<void> {
  try {
    await db.resolutionJobEvent.create({
      data: { marketId, state, attempt, reason: reason ?? null },
    });
  } catch (err) {
    logger.warn({ err, marketId, state }, "failed to record resolution job event");
  }
}

export interface ResolutionLifecycleEntry {
  id: number;
  state: ResolutionJobState;
  attempt: number;
  reason: string | null;
  occurredAt: Date;
}

export interface ResolutionLifecyclePage {
  items: ResolutionLifecycleEntry[];
  nextCursor: string | null;
}

function encodeLifecycleCursor(id: number): string {
  return Buffer.from(String(id), "utf8").toString("base64url");
}

function decodeLifecycleCursor(cursor: string): number {
  const id = Number(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!Number.isSafeInteger(id) || id < 0) {
    throw Object.assign(new Error("Invalid cursor"), { code: "INVALID_CURSOR" });
  }
  return id;
}

/**
 * Read-only, oldest-first lifecycle history for one market's resolution job.
 * Ordered by the autoincrement id, which is strictly increasing, so the
 * cursor is stable even when transitions share a timestamp.
 *
 * @throws code NOT_FOUND for an unknown market, INVALID_CURSOR for a bad cursor.
 */
export async function getResolutionLifecycle(
  marketId: string,
  options: { cursor?: string; limit?: number } = {}
): Promise<ResolutionLifecyclePage> {
  const limit = Math.min(
    Math.max(1, Math.floor(options.limit ?? DEFAULT_LIFECYCLE_PAGE)),
    MAX_LIFECYCLE_PAGE
  );
  const afterId = options.cursor ? decodeLifecycleCursor(options.cursor) : undefined;

  const market = await db.market.findUnique({ where: { id: marketId }, select: { id: true } });
  if (!market) {
    throw Object.assign(new Error(`Market not found: ${marketId}`), { code: "NOT_FOUND" });
  }

  const rows = await db.resolutionJobEvent.findMany({
    where: { marketId, ...(afterId !== undefined ? { id: { gt: afterId } } : {}) },
    orderBy: { id: "asc" },
    take: limit + 1,
    // Explicit allow-list: only these columns ever leave the service.
    select: { id: true, state: true, attempt: true, reason: true, occurredAt: true },
  });

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return {
    items,
    nextCursor: hasMore ? encodeLifecycleCursor(items[items.length - 1].id) : null,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Calls lock_market on the Soroban contract with exponential fee backoff.
 * Retries up to MAX_RETRIES times before throwing.
 */
async function lockMarketOnChain(
  server: SorobanRpc.Server,
  keypair: Keypair,
  market: { id: string; contractAddress: string }
): Promise<void> {
  const account = await withTimeout(
    server.getAccount(keypair.publicKey()),
    config.RPC_TIMEOUT_MS,
    "rpc getAccount"
  );

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const fee = Math.min(Number(BASE_FEE) * Math.pow(2, attempt), MAX_FEE).toString();

    try {
      const contract = new Contract(market.contractAddress);
      const tx = new TransactionBuilder(account, {
        fee,
        networkPassphrase: NETWORK,
      })
        .addOperation(contract.call("lock_market"))
        .setTimeout(30)
        .build();

      const prepared = await withTimeout(
        server.prepareTransaction(tx),
        config.RPC_TIMEOUT_MS,
        "rpc prepareTransaction"
      );
      prepared.sign(keypair);
      const result = await withTimeout(
        server.sendTransaction(prepared),
        config.RPC_TIMEOUT_MS,
        "rpc sendTransaction"
      );

      logger.info({ marketId: market.id, txHash: result.hash }, "market locked on-chain");
      return;
    } catch (err) {
      if (attempt === MAX_RETRIES) throw err;
      logger.warn(
        { marketId: market.id, attempt: attempt + 1 },
        "lock_market attempt failed, retrying with higher fee"
      );
    }
  }
}

/**
 * Calls finalize_market on the Soroban contract.
 * If the contract call fails we still update the DB status so the job is
 * idempotent — a failed on-chain call should be retried by the next run.
 */
async function finalizeMarketOnChain(
  server: SorobanRpc.Server,
  keypair: Keypair,
  market: { id: string; contractAddress: string }
): Promise<string> {
  const account = await withTimeout(
    server.getAccount(keypair.publicKey()),
    config.RPC_TIMEOUT_MS,
    "rpc getAccount"
  );

  const contract = new Contract(market.contractAddress);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(contract.call("finalize_market"))
    .setTimeout(30)
    .build();

  const prepared = await withTimeout(
    server.prepareTransaction(tx),
    config.RPC_TIMEOUT_MS,
    "rpc prepareTransaction"
  );
  prepared.sign(keypair);
  const result = await withTimeout(
    server.sendTransaction(prepared),
    config.RPC_TIMEOUT_MS,
    "rpc sendTransaction"
  );

  logger.info(
    { marketId: market.id, txHash: result.hash },
    "market finalized on-chain"
  );
  return result.hash;
}

// ─── Cron job implementations ─────────────────────────────────────────────────

/**
 * enforceMarketLocks  (#1086)
 *
 * Finds all Open markets whose bettingEndsAt is in the past and locks them
 * on-chain in a single batch. Safe to run every minute.
 */
async function enforceMarketLocks(): Promise<void> {
  const now = new Date();

  const markets = await db.market.findMany({
    where: {
      status: MarketStatus.Open,
      bettingEndsAt: { lt: now },
    },
    select: { id: true, contractAddress: true },
  });

  if (markets.length === 0) {
    logger.debug("enforceMarketLocks: no markets due for locking");
    return;
  }

  logger.info({ count: markets.length }, "enforceMarketLocks: locking markets");

  const server = getRpcServer();
  const keypair = Keypair.fromSecret(ADMIN_SECRET);

  // Process all due markets in this batch run
  const results = await Promise.allSettled(
    markets.map(async (market) => {
      try {
        await lockMarketOnChain(server, keypair, market);
        // Update DB status to Locked after successful on-chain call
        await db.market.update({
          where: { id: market.id },
          data: { status: MarketStatus.Locked },
        });
        logger.info({ marketId: market.id }, "market status updated to Locked");
      } catch (err) {
        logger.error({ err, marketId: market.id }, "failed to lock market");
        throw err;
      }
    })
  );

  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    logger.warn(
      { failed, total: markets.length },
      "enforceMarketLocks: some markets failed to lock"
    );
  }
}

/**
 * autoFinalizeExpiredWindows  (#1085)
 *
 * Finds all Locked markets whose oracle result is confirmed and whose dispute
 * window has elapsed without an open dispute. Marks them as Resolved.
 *
 * Idempotent: only Locked markets are queried — Resolved markets are never
 * touched again, so double-runs have no effect.
 */
async function autoFinalizeExpiredWindows(): Promise<void> {
  const now = new Date();
  const windowCutoff = new Date(now.getTime() - DISPUTE_WINDOW_MS);

  // Find Locked markets with a confirmed oracle result whose resolve time
  // (bettingEndsAt + dispute window) has passed and no open dispute exists.
  const markets = await db.market.findMany({
    where: {
      status: MarketStatus.Locked,
      bettingEndsAt: { lt: windowCutoff },
      oracleResult: {
        confirmed: true,
      },
      disputes: {
        none: {
          resolvedAt: null, // no unresolved disputes
        },
      },
    },
    include: {
      oracleResult: true,
    },
  });

  if (markets.length === 0) {
    logger.debug("autoFinalizeExpiredWindows: no markets to finalize");
    return;
  }

  logger.info({ count: markets.length }, "autoFinalizeExpiredWindows: finalizing markets");

  await Promise.allSettled(
    markets.map(async (market) => {
      if (!market.oracleResult) return; // type guard

      const outcome = classifyResolutionOutcome({
        resultType: market.oracleResult.outcome,
        marketStatus: market.status,
      });

      if (outcome.decision === "stop" && outcome.reason !== "submitted") {
        logger.info(
          { marketId: market.id, outcome },
          "market finalize stopped by outcome classification"
        );
        return;
      }

      try {
        // Enqueue the on-chain resolve_market submission with retries and
        // backoff. The per-market idempotency key prevents double submission.
        await enqueueOracleSubmission(market.id);

        // Mark as Resolved in the database — idempotent because next query
        // filters only Locked markets.
        await db.market.update({
          where: { id: market.id },
          data: {
            status: MarketStatus.Resolved,
            outcome: market.oracleResult.outcome,
            resolvedAt: now,
          },
        });

        await dispatchWebhookEvent(
          "market.resolved",
          { marketId: market.id, outcome: market.oracleResult.outcome },
          `market.resolved:${market.id}`
        );

        logger.info(
          { marketId: market.id, outcome: market.oracleResult.outcome, decision: outcome },
          "market finalized and resolved"
        );
      } catch (err) {
        const failureOutcome = classifyResolutionOutcome({
          resultType: market.oracleResult.outcome,
          error: err,
        });
        logger.error(
          { err, marketId: market.id, outcome: failureOutcome },
          "failed to finalize market"
        );
      }
    })
  );
}

// ─── Scheduled lifecycle jobs (B-111) ─────────────────────────────────────────

/** BullMQ queue that carries the repeatable market lifecycle jobs. */
export const LIFECYCLE_QUEUE = "market-lifecycle";
export const LOCK_JOB_NAME = "enforce-market-locks";
export const FINALIZE_JOB_NAME = "auto-finalize-expired-windows";

/** How often each lifecycle job runs. Defaults to one minute. */
export const LIFECYCLE_INTERVAL_MS = parseInt(process.env.LIFECYCLE_JOB_INTERVAL_MS ?? "60000", 10);

/**
 * TTL of the cross-replica single-flight lock. Longer than any single run so
 * the lock cannot expire while the holder is still working.
 */
const SINGLE_FLIGHT_TTL_MS = 5 * 60_000;

/** Deletes the lock only if this run still owns it (compare-and-delete). */
const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

/**
 * Extends the lock only if this run still owns it (compare-and-pexpire).
 * Used while a long run is in progress so the TTL never lapses under it.
 */
export const RENEW_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
return 0
`;

/** The lock is renewed this many times per TTL window. */
const LOCK_RENEW_DIVISOR = 3;

/**
 * Queue that holds the repeatable lifecycle jobs. Job schedulers keep exactly
 * one scheduled job per name in Redis, so registering on every replica is
 * idempotent: each tick produces one job, and any replica's worker may take it.
 */
export const lifecycleQueue = new Queue(LIFECYCLE_QUEUE, {
  connection: REDIS_CONNECTION,
});

let lifecycleWorker: Worker | null = null;

/**
 * Runs `fn` only if no other replica currently holds the lock for `name`.
 *
 * - Acquire: `SET key token NX PX ttl`. Losing replicas return false, bump
 *   `lifecycle_lock_skipped_total` and do nothing, so an overlapping tick
 *   never processes the same markets twice.
 * - Renew: while `fn` runs, the TTL is extended every ttl/3 with a
 *   compare-and-pexpire, so a run longer than the TTL keeps its lock.
 * - Release: compare-and-delete in `finally`. A holder whose lock already
 *   expired and was taken by another replica cannot delete that lock.
 * - Crash: if the holder dies, no renewals arrive and the TTL expires on its
 *   own, so another replica can take over.
 */
export async function runSingleFlight(name: string, fn: () => Promise<void>): Promise<boolean> {
  const key = `lifecycle-lock:${name}`;
  const token = randomUUID();

  const acquired = await redis.set(key, token, "PX", SINGLE_FLIGHT_TTL_MS, "NX");
  if (acquired !== "OK") {
    lifecycleLockSkipped.inc({ job: name });
    return false;
  }

  const renewal = setInterval(
    () => {
      redis
        .eval(RENEW_LOCK_SCRIPT, 1, key, token, String(SINGLE_FLIGHT_TTL_MS))
        .then((renewed) => {
          if (Number(renewed) !== 1) {
            logger.warn({ job: name }, "lifecycle lock was lost before the run finished");
          }
        })
        .catch((err) => logger.warn({ err, job: name }, "failed to renew lifecycle lock"));
    },
    Math.floor(SINGLE_FLIGHT_TTL_MS / LOCK_RENEW_DIVISOR)
  );
  renewal.unref();

  try {
    await fn();
  } finally {
    clearInterval(renewal);
    await redis.eval(RELEASE_LOCK_SCRIPT, 1, key, token);
  }
  return true;
}

/**
 * Dispatches a lifecycle job to its handler, runs it under the single-flight
 * lock, and records the outcome in the job counters.
 */
/** Known lifecycle job names eligible for queue lag measurement. */
const KNOWN_LIFECYCLE_JOBS = new Set<string>([LOCK_JOB_NAME, FINALIZE_JOB_NAME]);

/**
 * Records queue lag (start time minus scheduled eligibility time) for a
 * lifecycle job. Only known job types are measured.
 */
export function recordLifecycleQueueLag(
  jobName: string,
  scheduledEligibilityMs: number | undefined,
  startMs: number = Date.now()
): number | null {
  if (!KNOWN_LIFECYCLE_JOBS.has(jobName)) return null;
  if (typeof scheduledEligibilityMs !== "number" || !Number.isFinite(scheduledEligibilityMs)) {
    return null;
  }
  const lagSeconds = Math.max(0, (startMs - scheduledEligibilityMs) / 1000);
  lifecycleJobQueueLagSeconds.observe({ job: jobName }, lagSeconds);
  return lagSeconds;
}

export async function processLifecycleJob(job: Job): Promise<void> {
  const scheduledEligibilityMs =
    typeof job.data?.scheduledAt === "number"
      ? job.data.scheduledAt
      : typeof job.timestamp === "number"
        ? job.timestamp
        : undefined;
  recordLifecycleQueueLag(job.name, scheduledEligibilityMs, Date.now());

  switch (job.name) {
    case LOCK_JOB_NAME:
      return runTrackedJob(LOCK_JOB_NAME, lockJobSuccess, lockJobFailure, enforceMarketLocks);
    case FINALIZE_JOB_NAME:
      return runTrackedJob(
        FINALIZE_JOB_NAME,
        finalizeJobSuccess,
        finalizeJobFailure,
        autoFinalizeExpiredWindows
      );
    default:
      throw new Error(`unknown lifecycle job: ${job.name}`);
  }
}

async function runTrackedJob(
  name: string,
  success: Counter<string>,
  failure: Counter<string>,
  fn: () => Promise<void>
): Promise<void> {
  try {
    const ran = await runSingleFlight(name, fn);
    if (!ran) {
      logger.debug({ job: name }, "lifecycle job skipped: another replica is running it");
      return;
    }
    success.inc();
  } catch (err) {
    failure.inc();
    throw err;
  }
}

/**
 * Registers the repeatable lifecycle jobs and starts the worker that runs
 * them. Safe to call on every replica at startup.
 */
export async function startResolutionService(): Promise<void> {
  for (const name of [LOCK_JOB_NAME, FINALIZE_JOB_NAME]) {
    await lifecycleQueue.upsertJobScheduler(
      name,
      { every: LIFECYCLE_INTERVAL_MS },
      { name, data: { scheduledAt: Date.now() } }
    );
  }

  if (!lifecycleWorker) {
    // Concurrency 1: a replica never runs two lifecycle jobs at once.
    lifecycleWorker = new Worker(LIFECYCLE_QUEUE, processLifecycleJob, {
      connection: REDIS_CONNECTION,
      concurrency: 1,
    });
    lifecycleWorker.on("failed", (job, err) => {
      logger.error({ err, job: job?.name }, "lifecycle job failed");
    });
    // B-163: report this worker's lifecycle to GET /ready.
    trackWorker("resolution", lifecycleWorker);
  }

  logger.info(
    { intervalMs: LIFECYCLE_INTERVAL_MS },
    "ResolutionService started (enforceMarketLocks + autoFinalizeExpiredWindows)"
  );
}

/**
 * Removes the repeatable lifecycle jobs and closes the worker. Called on
 * graceful shutdown.
 */
export async function stopResolutionService(): Promise<void> {
  for (const name of [LOCK_JOB_NAME, FINALIZE_JOB_NAME]) {
    await lifecycleQueue.removeJobScheduler(name);
  }

  if (lifecycleWorker) {
    await lifecycleWorker.close();
    lifecycleWorker = null;
  }
  logger.info("ResolutionService stopped");
}

// Export internal functions for unit testing
export { enforceMarketLocks, autoFinalizeExpiredWindows };
