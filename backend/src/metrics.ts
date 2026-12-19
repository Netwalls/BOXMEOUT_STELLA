/**
 * B-61: Prometheus metrics
 *
 * Exposes:
 *   - Default Node.js process metrics (prom-client collectDefaultMetrics)
 *   - httpRequestDuration histogram  — HTTP request latency by method/path/status
 *   - indexerLedgerLag gauge         — latest RPC ledger minus last indexed ledger
 *   - indexerRetentionGap counter    — times the indexer detected an RPC retention gap
 *   - indexerConsecutiveFailures gauge — consecutive indexer RPC failures (B-64)
 *   - indexerLastLedger gauge        — last ledger the indexer has checkpointed
 *   - indexerEventProcessSeconds histogram{type} — per-event handler duration
 *   - sorobanRpcRequestSeconds histogram{method} — Soroban RPC call latency
 *   - lockJobSuccess / lockJobFailure counters
 *   - finalizeJobSuccess / finalizeJobFailure counters
 *
 * All metrics are registered on the default prom-client registry.
 * The /metrics route is exported as an Express Router for use in app.ts.
 */

import { Router } from "express";
import client, { Registry } from "prom-client";

// ─── Registry & default metrics ───────────────────────────────────────────────

// Use a dedicated registry so tests can create isolated instances
export const metricsRegistry: Registry = new client.Registry();

client.collectDefaultMetrics({ register: metricsRegistry });

// ─── HTTP request duration histogram ─────────────────────────────────────────

export const httpRequestDuration = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request latency in seconds",
  labelNames: ["method", "path", "status"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

// ─── Indexer lag gauge ────────────────────────────────────────────────────────

/**
 * Tracks the difference between the latest ledger seen from the Soroban RPC
 * and the last ledger the indexer successfully processed.
 * A rising value indicates the indexer is falling behind.
 */
export const indexerLedgerLag = new client.Gauge({
  name: "indexer_ledger_lag",
  help: "Number of ledgers between latest RPC ledger and last indexed ledger",
  registers: [metricsRegistry],
});

// ─── Indexer retention gap counter ────────────────────────────────────────────

/**
 * B-63: Incremented whenever the indexer detects that its last indexed ledger
 * is older than the Soroban RPC's oldest retained ledger. This means events in
 * the gap have been pruned by the RPC and must be backfilled from an archive
 * (e.g. Stellar Hubble / history archives) before indexing can resume safely.
 */
export const indexerRetentionGap = new client.Counter({
  name: "indexer_retention_gap_total",
  help: "Total number of detected Soroban RPC event retention gaps",
  registers: [metricsRegistry],
});

// ─── Indexer consecutive RPC failures gauge ───────────────────────────────────

/**
 * B-64: Tracks the current run of consecutive transient RPC failures in the
 * indexer. Reset to 0 on the first successful RPC call. A rising value means
 * the indexer is retrying with jittered exponential backoff.
 */
export const indexerConsecutiveFailures = new client.Gauge({
  name: "indexer_consecutive_failures",
  help: "Current number of consecutive indexer RPC failures",
  registers: [metricsRegistry],
});

// ─── Indexer last-ledger gauge ────────────────────────────────────────────────

/**
 * B-112: The last ledger the indexer has checkpointed. A value that stops
 * changing while the network advances means the indexer has stalled.
 */
export const indexerLastLedger = new client.Gauge({
  name: "indexer_last_ledger",
  help: "Last ledger sequence the indexer has processed and checkpointed",
  registers: [metricsRegistry],
});

// ─── Indexer per-event processing duration ────────────────────────────────────

/**
 * B-112: Time spent handling one event inside the ledger transaction, labelled
 * by canonical event type so slow handlers can be told apart.
 */
export const indexerEventProcessSeconds = new client.Histogram({
  name: "indexer_event_process_seconds",
  help: "Time spent processing one indexed event, by event type",
  labelNames: ["type"],
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

// ─── Indexer per-event-type outcome counter (B-169 / #1722) ──────────────────

/**
 * B-169: Events by bounded canonical type and outcome.
 *   type    — canonical event name (e.g. "BetPlaced") or "unknown"; never raw
 *             on-chain input, so cardinality stays bounded.
 *   outcome — processed | skipped | quarantined | malformed
 * Incremented only after the ledger transaction commits, so a rolled-back
 * ledger never shows up as processed.
 */
export const indexerEventsTotal = new client.Counter({
  name: "indexer_events_total",
  help: "Indexed events by canonical event type and processing outcome",
  labelNames: ["type", "outcome"] as const,
  registers: [metricsRegistry],
});

// ─── Soroban RPC request latency ──────────────────────────────────────────────

/**
 * B-112: Latency of calls to the Soroban RPC, labelled by method.
 */
export const sorobanRpcRequestSeconds = new client.Histogram({
  name: "soroban_rpc_request_seconds",
  help: "Soroban RPC request latency in seconds, by method",
  labelNames: ["method"],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
  registers: [metricsRegistry],
});

/**
 * B-157: Failed Soroban RPC attempts, labelled by method and reason
 * (timeout | transient | permanent).
 */
export const sorobanRpcErrors = new client.Counter({
  name: "soroban_rpc_errors_total",
  help: "Failed Soroban RPC attempts, by method and reason",
  labelNames: ["method", "reason"],
  registers: [metricsRegistry],
});

/**
 * B-157: Soroban RPC calls retried after a transient failure, by method.
 */
export const sorobanRpcRetries = new client.Counter({
  name: "soroban_rpc_retries_total",
  help: "Soroban RPC calls retried after a transient failure, by method",
  labelNames: ["method"],
  registers: [metricsRegistry],
});

/**
 * Runs a Soroban RPC call and records its duration, whether it succeeds or throws.
 */
export async function observeSorobanRpc<T>(method: string, call: () => Promise<T>): Promise<T> {
  const endTimer = sorobanRpcRequestSeconds.startTimer({ method });
  try {
    return await call();
  } finally {
    endTimer();
  }
}

// ─── Database query duration (B-140) ─────────────────────────────────────────

/** Duration of every Prisma query, labelled by model and action. */
export const dbQueryDuration = new client.Histogram({
  name: "db_query_duration_seconds",
  help: "Prisma query duration in seconds",
  labelNames: ["model", "action"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

// ─── Database connection pool saturation (B-198 #1751) ───────────────────────
//
// These report pool *demand* (how many connections are open/busy/queued), not
// query content: only counts are read from Prisma's metrics API, never query
// text or bound parameters, so there is no risk of leaking sensitive query
// data the way the raw "query" event (see db.ts) could if logged verbatim.

/** Open pool connections, split by state. "state" is "busy" or "idle". */
export const dbPoolConnections = new client.Gauge({
  name: "db_pool_connections",
  help: "Prisma connection pool size by state (busy|idle)",
  labelNames: ["state"],
  registers: [metricsRegistry],
});

/** Queries currently waiting for a free pool connection. */
export const dbPoolQueriesWaiting = new client.Gauge({
  name: "db_pool_queries_waiting",
  help: "Queries queued waiting for a pool connection to free up",
  registers: [metricsRegistry],
});

/**
 * Set to 1 whenever the driver did not report one or more of the above pool
 * metrics on the last sample (e.g. Prisma's metrics preview feature is
 * unavailable), so saturation dashboards can distinguish "pool is healthy"
 * from "pool visibility is broken". Set to 0 on a fully successful sample.
 */
export const dbPoolMetricsUnavailable = new client.Gauge({
  name: "db_pool_metrics_unavailable",
  help: "1 if the last pool metrics sample was partial or failed, else 0",
  registers: [metricsRegistry],
});

// ─── Job outcome counters ─────────────────────────────────────────────────────

export const lockJobSuccess = new client.Counter({
  name: "lock_job_success_total",
  help: "Total number of successful lock-market job executions",
  registers: [metricsRegistry],
});

export const lockJobFailure = new client.Counter({
  name: "lock_job_failure_total",
  help: "Total number of failed lock-market job executions",
  registers: [metricsRegistry],
});

export const finalizeJobSuccess = new client.Counter({
  name: "finalize_job_success_total",
  help: "Total number of successful finalize-market job executions",
  registers: [metricsRegistry],
});

export const finalizeJobFailure = new client.Counter({
  name: "finalize_job_failure_total",
  help: "Total number of failed finalize-market job executions",
  registers: [metricsRegistry],
});

// ─── Retention pruning ────────────────────────────────────────────────────────

/**
 * B-101: Rows deleted by the daily retention job, labelled by table
 * (AuditLog | EventLog).
 */
export const retentionRowsPruned = new client.Counter({
  name: "retention_rows_pruned_total",
  help: "Total number of rows deleted by the retention pruning job",
  labelNames: ["table"],
  registers: [metricsRegistry],
});

// ─── Rate limiter (#1583) ─────────────────────────────────────────────────────

/** Redis failures seen by the rate limiter, labelled by the fail mode applied. */
export const rateLimitRedisErrorsTotal = new client.Counter({
  name: "rate_limit_redis_errors_total",
  help: "Rate limiter Redis failures, by the fail mode that was applied",
  labelNames: ["fail_mode"],
  registers: [metricsRegistry],
});

// ─── Scheduled job single-flight lock (#1582) ─────────────────────────────────

/** A replica did not get the cross-replica lock, so it skipped this tick. */
export const lifecycleLockSkipped = new client.Counter({
  name: "lifecycle_lock_skipped_total",
  help: "Scheduled job runs skipped because another replica holds the lock",
  labelNames: ["job"],
  registers: [metricsRegistry],
});

// ─── Lifecycle job queue lag (#1730) ──────────────────────────────────────────

/**
 * B-177: Time a lifecycle job waited between its scheduled eligibility time
 * and the moment a worker picked it up, labelled by job type.
 */
export const lifecycleJobQueueLagSeconds = new client.Histogram({
  name: "lifecycle_job_queue_lag_seconds",
  help: "Time between a lifecycle job's scheduled eligibility time and its start, by job type",
  labelNames: ["job_type"],
  buckets: [0.1, 0.5, 1, 5, 15, 30, 60, 300],
  registers: [metricsRegistry],
});

/** Records the queue lag (in seconds) for a lifecycle job type. */
export function observeQueueLag(jobType: string, lagSeconds: number): void {
  lifecycleJobQueueLagSeconds.observe({ job_type: jobType }, Math.max(0, lagSeconds));
}

// ─── Outbound webhook deliveries (#1581) ──────────────────────────────────────

/** Terminal webhook outcomes: status is "delivered" or "failed". */
export const webhookDeliveriesTotal = new client.Counter({
  name: "webhook_deliveries_total",
  help: "Outbound webhook deliveries that reached a terminal state",
  labelNames: ["status"],
  registers: [metricsRegistry],
});

// ─── Live market streams (B-165 / B-167) ──────────────────────────────────────

/** Open SSE market streams on this instance. Returns to 0 after shutdown. */
export const sseConnections = new client.Gauge({
  name: "sse_connections",
  help: "Open Server-Sent Events market streams on this instance",
  registers: [metricsRegistry],
});

/**
 * B-167: Market events published on the local bus, by event type. The type set
 * is fixed (MarketEventType), so the label stays low-cardinality.
 */
export const marketEventsPublishedTotal = new client.Counter({
  name: "market_events_published_total",
  help: "Market realtime events published, by event type",
  labelNames: ["type"] as const,
  registers: [metricsRegistry],
});

/**
 * B-167: Realtime market updates that did not reach a subscriber, by reason:
 *   - subscriber_disconnected: the stream had already closed when the event arrived
 *   - publish_failed:          a listener threw, or the Redis fan-out publish failed
 *   - local_limit:             suppressed by a per-stream buffer limit
 *
 * Labels are deliberately limited to `reason`: wallet addresses and market ids
 * must never be used as labels (unbounded cardinality).
 */
export const marketEventsDroppedTotal = new client.Counter({
  name: "market_events_dropped_total",
  help: "Realtime market updates dropped before delivery, by reason",
  labelNames: ["reason"] as const,
  registers: [metricsRegistry],
});

// ─── Graceful shutdown (B-164) ────────────────────────────────────────────────

/** HTTP requests currently being handled (excluding long-lived SSE streams). */
export const httpInFlightRequests = new client.Gauge({
  name: "http_in_flight_requests",
  help: "HTTP requests currently in flight, excluding SSE streams",
  registers: [metricsRegistry],
});

// ─── /metrics router ──────────────────────────────────────────────────────────

/**
 * #1590: Redis failures and timeouts per feature (rate_limit, wallet_challenge,
 * idempotency, market_cache, leaderboard_cache, sse, lifecycle_lock, readiness).
 */
export const redisErrorsTotal = new client.Counter({
  name: "redis_errors_total",
  help: "Redis operations that failed or timed out, by feature",
  labelNames: ["feature"] as const,
  registers: [metricsRegistry],
});

export const metricsRouter = Router();

/**
 * GET /metrics — Prometheus scrape endpoint.
 * Returns all registered metrics in the Prometheus text exposition format.
 */
metricsRouter.get("/metrics", async (_req, res) => {
  try {
    const metrics = await metricsRegistry.metrics();
    res.set("Content-Type", metricsRegistry.contentType);
    res.end(metrics);
  } catch (err) {
    res.status(500).end(String(err));
  }
});
