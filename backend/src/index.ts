// Validate environment variables before starting (throws on missing vars)
import { config } from "./config";
import { createApp } from "./app";
import { logger } from "./logger";
import { db } from "./db";
import { redis } from "./lib/redis";
import { applyServerTimeouts } from "./lib/timeout";
import {
  startResolutionService,
  stopResolutionService,
} from "./services/resolution.service";
import {
  startWebhookWorker,
  stopWebhookWorker,
} from "./services/webhook.service";
import {
  startRetentionService,
  stopRetentionService,
} from "./services/retention.service";
import {
  configuredWorkerRoles,
  markWorkerStarting,
  markWorkerStopped,
} from "./lib/worker-registry";

// ─── Boot ─────────────────────────────────────────────────────────────────────

const PORT = config.PORT;

const app = createApp();

// B-163: background worker roles this process runs (WORKER_ROLES). GET /ready
// reports each one as starting, running or stopped; an empty list means an
// API-only deployment with no required workers.
const workerRoles = configuredWorkerRoles();
for (const role of workerRoles) markWorkerStarting(role);
logger.info(
  { workerRoles: workerRoles.length ? workerRoles : "none (API-only)" },
  "Configured background worker roles"
);

function startWorkers(): void {
  if (workerRoles.includes("resolution")) {
    startResolutionService().catch((err) => {
      markWorkerStopped("resolution", err);
      logger.error({ err }, "Failed to start resolution service");
    });
  }
  if (workerRoles.includes("webhook")) {
    try {
      startWebhookWorker();
    } catch (err) {
      markWorkerStopped("webhook", err);
      logger.error({ err }, "Failed to start webhook worker");
    }
  }
  if (workerRoles.includes("retention")) {
    startRetentionService().catch((err) => {
      markWorkerStopped("retention", err);
      logger.error({ err }, "Failed to start retention service");
    });
  }
}

const server = app.listen(PORT, () => {
  logger.info(`Server running on port ${PORT}`);
  startWorkers();
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────

/**
 * Configurable forced-exit timeout (ms).
 * If the shutdown sequence hasn't finished by this deadline the process
 * exits with code 1 so it is never left dangling.
 * Override via SHUTDOWN_TIMEOUT_MS env var.
 */
const SHUTDOWN_TIMEOUT_MS = parseInt(
  process.env.SHUTDOWN_TIMEOUT_MS ?? "10000",
  10
);

let shutdownInProgress = false;

async function shutdown(signal: string): Promise<void> {
  // Deduplicate: ignore a second signal while already shutting down.
  if (shutdownInProgress) return;
  shutdownInProgress = true;

  logger.info({ signal }, "Shutdown signal received — closing gracefully");

  // Arm a forced-exit timer so the process cannot hang forever.
  const forceExitTimer = setTimeout(() => {
    logger.error(
      `Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS} ms — forcing exit`
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  try {
    // 1. Stop accepting new HTTP connections.
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    logger.info("HTTP server closed");

    // 2. Remove the repeatable lifecycle jobs and close their worker.
    if (workerRoles.includes("resolution")) {
      await stopResolutionService();
      logger.info("Resolution service stopped");
    }

    // 2a. Stop the outbound webhook worker (in-flight deliveries finish first).
    await stopWebhookWorker();
    logger.info("Webhook worker stopped");

    // 2b. Stop the daily retention job (waits for an in-flight prune to finish).
    await stopRetentionService();

    // 3. Close Prisma connection pool.
    await db.$disconnect();
    logger.info("Prisma disconnected");

    // 4. Close the shared Redis connection.
    await redis.quit();
    logger.info("Redis connection closed");

    clearTimeout(forceExitTimer);
    logger.info("Graceful shutdown complete");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error during graceful shutdown");
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

// B-55: Deduplicated signal handlers — both call the same `shutdown` routine.
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
