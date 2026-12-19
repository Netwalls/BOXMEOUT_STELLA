/**
 * Indexer entry point.
 *
 * Starts the Soroban RPC event subscription loop and handles graceful shutdown
 * on SIGINT / SIGTERM so the process exits cleanly without leaving the cursor
 * or Prisma connection in an inconsistent state.
 *
 * Run as a separate process:
 *   npm run indexer        # compiled JS (production)
 *   npm run indexer:dev    # ts-node-dev with hot-reload (development)
 *
 * Environment variables required:
 *   STELLAR_RPC_URL            - Soroban RPC endpoint
 *   MARKET_FACTORY_CONTRACT_ID - MarketFactory contract address
 *   TREASURY_CONTRACT_ID       - Treasury contract address
 *   DATABASE_URL               - PostgreSQL connection string
 *   REDIS_URL                  - Redis connection URL
 *
 * Optional:
 *   INDEXER_METRICS_PORT       - Port for the Prometheus /metrics endpoint (default 9100)
 *
 * Backfill (B-172 / #1725):
 *   npm run indexer -- --backfill --from=<ledger> --to=<ledger> [--dry-run]
 *
 *   Replays a bounded ledger range without moving the live cursor. With
 *   --dry-run it prints the plan (network, requested/effective range,
 *   provider history, supported event classes) and writes nothing.
 */
import express from "express";
import type { Server } from "http";
import { runBackfill, startIndexer, stopIndexer } from "../services/indexer.service";
import { db } from "../db";
import { redis } from "../lib/redis";
import { logger } from "../logger";
import { metricsRouter } from "../metrics";

// ─── Backfill mode (B-172) ────────────────────────────────────────────────────

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

async function runBackfillCli(): Promise<never> {
  const fromLedger = Number(argValue("from"));
  const toLedger = Number(argValue("to"));
  const dryRun = process.argv.includes("--dry-run");
  let exitCode = 0;
  try {
    const result = await runBackfill({ fromLedger, toLedger, dryRun });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (err) {
    logger.error({ err }, "Backfill failed");
    exitCode = 1;
  } finally {
    await db.$disconnect().catch(() => undefined);
    await redis.quit().catch(() => undefined);
  }
  process.exit(exitCode);
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

let metricsServer: Server | null = null;

function bootIndexer(): void {
  // B-112: the indexer runs in its own process, so it serves its own /metrics for
  // Prometheus. Without this the lag gauges and histograms are not scrapeable.
  const METRICS_PORT = parseInt(process.env.INDEXER_METRICS_PORT ?? "9100", 10);
  metricsServer = express()
    .use(metricsRouter)
    .listen(METRICS_PORT, () => {
      logger.info({ port: METRICS_PORT }, "Indexer metrics endpoint listening");
    });

  startIndexer().catch((err) => {
    logger.fatal({ err }, "Indexer crashed");
    process.exit(1);
  });

  // B-55: Deduplicated signal handlers.
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

// ─── Graceful shutdown ────────────────────────────────────────────────────────

/**
 * Configurable forced-exit timeout (ms).
 * Override via SHUTDOWN_TIMEOUT_MS env var.
 */
const SHUTDOWN_TIMEOUT_MS = parseInt(process.env.SHUTDOWN_TIMEOUT_MS ?? "10000", 10);

let shutdownInProgress = false;

async function shutdown(signal: string): Promise<void> {
  if (shutdownInProgress) return;
  shutdownInProgress = true;

  logger.info({ signal }, "Indexer shutdown signal received — closing gracefully");

  const forceExitTimer = setTimeout(() => {
    logger.error(
      `Indexer graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS} ms — forcing exit`
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  try {
    // 1. Signal the polling loop to stop and wait for it to exit.
    await stopIndexer();
    logger.info("Indexer loop stopped");

    // 2. Stop serving metrics.
    const server = metricsServer;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));

    // 3. Close Prisma connection pool.
    await db.$disconnect();
    logger.info("Prisma disconnected");

    // 4. Close the shared Redis connection.
    await redis.quit();
    logger.info("Redis connection closed");

    clearTimeout(forceExitTimer);
    logger.info("Indexer shutdown complete");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error during indexer shutdown");
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

// ─── Entry ────────────────────────────────────────────────────────────────────

if (process.argv.includes("--backfill")) {
  void runBackfillCli();
} else {
  bootIndexer();
}
