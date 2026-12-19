/**
 * B-60: Readiness check controller
 *
 * GET /ready — verifies all external dependencies:
 *   - PostgreSQL (via Prisma $queryRaw)
 *   - Redis (via ioredis PING)
 *   - Soroban RPC (via SorobanRpc.Server.getHealth)
 *   - Indexer (B-112): the persisted cursor must be within INDEXER_MAX_LEDGER_LAG
 *     ledgers of the RPC head. The indexer runs in its own process, so its lag
 *     is read from the shared IndexerState row rather than in-process metrics.
 *
 * Each check runs with an individual timeout (5 s by default) so a hung
 * dependency does not stall the entire probe indefinitely.
 *
 * B-164: while the instance is shutting down it answers 503
 * { status: "shutting_down" } without running the dependency checks.
 *
 * B-160: the response also includes `maintenance`, the current read-only mode
 * state. Maintenance does not make the service "not ready", since reads still work.
 *
 * Returns 200 with { status: "ok", checks: { ... } } when all pass.
 * Redis is non-essential: features that use it fall back (see
 * docs/redis-failure-modes.md), so a Redis failure is reported as
 * `redis.status = "degraded"` and the overall status becomes "degraded" with
 * HTTP 200. The instance stays in rotation (#1590).
 * Returns 503 with { status: "not_ready", checks: { ... } } if db, RPC or the
 * indexer fails, including per-dependency status and (in non-production) the
 * error message.
 *
 * B-163: worker readiness by role. `workers` reports every background worker
 * role this process is configured to run (WORKER_ROLES, see
 * lib/worker-registry.ts) with a per-role state of starting, running or stopped,
 * and an aggregate status:
 *   - healthy:  all required roles are running, or the deployment is API-only
 *               (`workers.mode = "api-only"`): no effect on the response.
 *   - starting: a required role has not started yet → 503 with status "starting".
 *   - degraded: a required role is stopped → 503 with status "degraded", since
 *               the jobs that role owns are no longer being processed.
 * `checks.workers` mirrors the aggregate as ok / starting / error so clients
 * that only read `checks` still see the failure.
 */

import type { Request, Response } from "express";
import Redis from "ioredis";
import { db } from "../../db";
import { getRpcServer } from "../../lib/soroban";
import { ok } from "../response";
import { redisErrorsTotal } from "../../metrics";
import { getWorkerReadiness, type WorkerReadiness } from "../../lib/worker-registry";

const CHECK_TIMEOUT_MS = 5_000;

/** Default maximum indexer lag, in ledgers (about 10 minutes at ~5 s per ledger). */
const DEFAULT_MAX_INDEXER_LAG_LEDGERS = 120;

type CheckStatus = "ok" | "degraded" | "starting" | "error";

interface DependencyResult {
  status: CheckStatus;
  error?: string;
  lagLedgers?: number;
}

function maxIndexerLagLedgers(): number {
  const parsed = parseInt(process.env.INDEXER_MAX_LEDGER_LAG ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_INDEXER_LAG_LEDGERS;
}

/** Races a promise against a timeout. Rejects with a timeout error if the
 *  promise does not settle within `ms` milliseconds. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} check timed out after ${ms}ms`)), ms)
    ),
  ]);
}

async function checkDb(): Promise<DependencyResult> {
  try {
    await withTimeout(db.$queryRaw`SELECT 1`, CHECK_TIMEOUT_MS, "db");
    return { status: "ok" };
  } catch (err) {
    return { status: "error", error: errorMessage(err) };
  }
}

async function checkRedis(): Promise<DependencyResult> {
  let client: Redis | null = null;
  try {
    // Create a short-lived client for the probe rather than reusing a shared
    // instance — avoids interfering with connection pool state on failure.
    client = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
      // Disable auto-reconnect for the probe client
      lazyConnect: true,
      maxRetriesPerRequest: 0,
    });
    await withTimeout(
      (async () => {
        await client!.connect();
        await client!.ping();
      })(),
      CHECK_TIMEOUT_MS,
      "redis"
    );
    return { status: "ok" };
  } catch (err) {
    redisErrorsTotal.inc({ feature: "readiness" });
    return { status: "degraded", error: errorMessage(err) };
  } finally {
    if (client) {
      client.disconnect();
    }
  }
}

async function checkRpc(): Promise<DependencyResult> {
  try {
    const server = getRpcServer();
    await withTimeout(server.getHealth(), CHECK_TIMEOUT_MS, "rpc");
    return { status: "ok" };
  } catch (err) {
    return { status: "error", error: errorMessage(err) };
  }
}

async function checkIndexer(): Promise<DependencyResult> {
  try {
    const server = getRpcServer();
    const [state, latest] = await withTimeout(
      Promise.all([db.indexerState.findUnique({ where: { id: 1 } }), server.getLatestLedger()]),
      CHECK_TIMEOUT_MS,
      "indexer"
    );
    const lagLedgers = latest.sequence - (state?.lastLedger ?? 0);
    const threshold = maxIndexerLagLedgers();
    if (lagLedgers > threshold) {
      return {
        status: "error",
        lagLedgers,
        error: `indexer lag ${lagLedgers} ledgers exceeds ${threshold}`,
      };
    }
    return { status: "ok", lagLedgers };
  } catch (err) {
    return { status: "error", error: errorMessage(err) };
  }
}

function checkWorkers(workers: WorkerReadiness): DependencyResult {
  if (workers.status === "healthy") return { status: "ok" };
  const affected = Object.entries(workers.roles)
    .filter(([, role]) => role?.state !== "running")
    .map(([name, role]) => `${name} ${role?.state}`)
    .join(", ");
  return workers.status === "starting"
    ? { status: "starting", error: `workers starting: ${affected}` }
    : { status: "error", error: `required workers not running: ${affected}` };
}

function errorMessage(err: unknown): string {
  if (process.env.NODE_ENV === "production") {
    // Do not leak internal error details in production
    return "check failed";
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * GET /ready
 */
export async function readinessHandler(req: Request, res: Response): Promise<void> {
  // B-164: once shutdown begins, report not ready without probing dependencies
  // so the load balancer takes this instance out of rotation immediately.
  if (isShuttingDown()) {
    ok(res, { status: "shutting_down" }, { status: 503 });
    return;
  }

  const [dbResult, redisResult, rpcResult, indexerResult] = await Promise.all([
    checkDb(),
    checkRedis(),
    checkRpc(),
    checkIndexer(),
  ]);

  const workers = getWorkerReadiness();

  const checks = {
    db: dbResult,
    redis: redisResult,
    rpc: rpcResult,
    indexer: indexerResult,
    workers: checkWorkers(workers),
  };

  const coreOk = [checks.db, checks.rpc, checks.indexer].every((c) => c.status === "ok");
  if (!coreOk) {
    ok(res, { status: "not_ready", checks, workers }, { status: 503 });
    return;
  }

  if (workers.status !== "healthy") {
    ok(res, { status: workers.status, checks, workers }, { status: 503 });
    return;
  }

  ok(res, { status: checks.redis.status === "ok" ? "ok" : "degraded", checks, workers });
}
