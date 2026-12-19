import { PrismaClient } from "@prisma/client";
import { config } from "./config";
import { logger } from "./logger";
import { withTimeout } from "./lib/timeout";
import { timeQuery, type QueryTimingDeps } from "./lib/query-timing";
import {
  dbQueryDuration,
  dbPoolConnections,
  dbPoolQueriesWaiting,
  dbPoolMetricsUnavailable,
} from "./metrics";

// Singleton guard: in development, ts-node-dev hot-reloads modules which would
// create a new PrismaClient on every reload, exhausting the connection pool.
// Storing the instance on globalThis ensures only one client exists per process.

declare global {
  // eslint-disable-next-line no-var
  var __prisma: PrismaClient | undefined;
}

/**
 * B-100: Prisma logs are routed through pino in event mode instead of Prisma's
 * own stdout logger, which prints query parameters (wallet addresses, request
 * fields) verbatim. Only the SQL template, duration and error target are logged.
 */
function createPrismaClient(): PrismaClient {
  const client = new PrismaClient({
    log: [
      { emit: "event", level: "query" },
      { emit: "event", level: "warn" },
      { emit: "event", level: "error" },
    ],
  });

  client.$on("query", (e) => {
    logger.debug({ query: e.query, durationMs: e.duration }, "prisma query");
  });
  client.$on("warn", (e) => {
    logger.warn({ target: e.target }, "prisma warning");
  });
  client.$on("error", (e) => {
    logger.error({ target: e.target }, "prisma error");
  });

  // B-102: every query gets an upper bound so a stuck database call cannot hold
  // a request open indefinitely. The query itself keeps running in the engine;
  // only the caller stops waiting for it.
  // B-140: every query is timed; slow ones are logged with model and action only.
  const timing: QueryTimingDeps = {
    slowMs: config.SLOW_QUERY_MS,
    observe: (labels, seconds) => dbQueryDuration.observe(labels, seconds),
    warn: (fields, message) => logger.warn(fields, message),
  };

  const timed = client.$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        return timeQuery(
          { model, action: operation },
          () =>
            withTimeout(
              query(args),
              config.DB_QUERY_TIMEOUT_MS,
              `prisma ${model ?? "raw"}.${operation}`,
            ),
          timing,
        );
      },
    },
  });

  // The extended client exposes the same API; the cast keeps existing
  // `PrismaClient` type annotations (including transaction clients) valid.
  return timed as unknown as PrismaClient;
}

export const db: PrismaClient = globalThis.__prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalThis.__prisma = db;
}

// ─── Pool saturation sampling (B-198 #1751) ───────────────────────────────────

/** How often the pool metrics gauges are refreshed. */
const POOL_METRICS_INTERVAL_MS = parseInt(
  process.env.DB_POOL_METRICS_INTERVAL_MS ?? "15000",
  10,
);

/**
 * Finds a named counter/gauge value in Prisma's $metrics.json() payload.
 * Returns undefined if the driver did not report this metric — callers must
 * treat that as "unknown", never as 0.
 */
function readMetricValue(
  metrics: { counters: Array<{ key: string; value: number }>; gauges: Array<{ key: string; value: number }> },
  key: string,
): number | undefined {
  const gauge = metrics.gauges.find((g) => g.key === key);
  if (gauge) return gauge.value;
  const counter = metrics.counters.find((c) => c.key === key);
  return counter?.value;
}

/**
 * Samples Prisma's internal connection pool metrics and republishes them as
 * documented, bounded gauges (open/busy/idle counts and queries waiting for
 * a connection). Only counts are read — never query text or parameters —
 * so this cannot leak sensitive query data into metrics or logs.
 *
 * If the driver/engine does not expose one of these metrics (e.g. the
 * "metrics" preview feature is unavailable on this Prisma version, or the
 * sample call itself throws), the corresponding gauge is left at its last
 * known value and `dbPoolMetricsUnavailable` is set to 1 so dashboards can
 * tell "pool is healthy" apart from "pool visibility is broken".
 */
export async function samplePoolMetrics(client: PrismaClient = db): Promise<void> {
  try {
    // $metrics is only present when the "metrics" preview feature is active;
    // guarded defensively in case it's missing on an older engine at runtime.
    const metricsApi = (client as unknown as { $metrics?: { json(): Promise<unknown> } }).$metrics;
    if (!metricsApi) {
      dbPoolMetricsUnavailable.set(1);
      return;
    }

    const snapshot = await metricsApi.json() as {
      counters: Array<{ key: string; value: number }>;
      gauges: Array<{ key: string; value: number }>;
    };

    const busy = readMetricValue(snapshot, "prisma_pool_connections_busy");
    const idle = readMetricValue(snapshot, "prisma_pool_connections_idle");
    const waiting = readMetricValue(snapshot, "prisma_client_queries_wait");

    let missing = false;
    if (busy !== undefined) {
      dbPoolConnections.set({ state: "busy" }, busy);
    } else {
      missing = true;
    }
    if (idle !== undefined) {
      dbPoolConnections.set({ state: "idle" }, idle);
    } else {
      missing = true;
    }
    if (waiting !== undefined) {
      dbPoolQueriesWaiting.set(waiting);
    } else {
      missing = true;
    }

    dbPoolMetricsUnavailable.set(missing ? 1 : 0);
  } catch (err) {
    logger.warn({ err }, "failed to sample database pool metrics");
    dbPoolMetricsUnavailable.set(1);
  }
}

let poolMetricsTimer: ReturnType<typeof setInterval> | null = null;

/** Starts the periodic pool-saturation sampler. Safe to call once at startup. */
export function startPoolMetricsSampler(): void {
  if (poolMetricsTimer) return;
  poolMetricsTimer = setInterval(() => void samplePoolMetrics(), POOL_METRICS_INTERVAL_MS);
  poolMetricsTimer.unref();
}

/** Stops the periodic sampler. Called on graceful shutdown. */
export function stopPoolMetricsSampler(): void {
  if (poolMetricsTimer) {
    clearInterval(poolMetricsTimer);
    poolMetricsTimer = null;
  }
}

startPoolMetricsSampler();
