import { MarketStatus } from "@prisma/client";
import { Queue, Worker } from "bullmq";
import { db } from "../db";
import { logger } from "../logger";
import { redis } from "../lib/redis";
import { readOnChainMarket } from "../services/market-chain.reader";
import {
  createReconciler,
  DbMarket,
  ReconcilerDeps,
  ResumeMarker,
} from "../services/market-reconciliation.service";

/**
 * B-114 / #1412: nightly reconciliation of database markets against on-chain
 * state. Runs as a BullMQ repeatable job so only one instance fires per
 * schedule, even with several API replicas.
 *
 * Set MARKET_RECONCILE_AUTO_REPAIR=true to overwrite drifted DB rows with the
 * on-chain values. The default is report-only.
 *
 * B-174: each run reconciles at most MARKET_RECONCILE_BATCH markets. When a
 * pass is larger than that, the position is stored in Redis and the next run
 * continues from it; the marker is cleared once a pass reaches the end.
 *
 * B-173: the job result and log line carry scanned / matched / mismatched
 * counts and a per-field mismatch breakdown.
 */

export const RECONCILIATION_QUEUE = "market-reconciliation";
export const RECONCILIATION_SCHEDULE_ID = "market-reconciliation-nightly";
/** 03:00 every day, server time. */
export const RECONCILIATION_CRON = "0 3 * * *";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const OPEN_STATUSES: MarketStatus[] = ["Open", "Locked", "Disputed"];
export const RECONCILIATION_RESUME_KEY = "market-reconciliation:resume";
/** Resume markers older than this are dropped so a stale pass cannot linger. */
const RESUME_MARKER_TTL_SECONDS = 7 * 24 * 60 * 60;
const BATCH_SIZE = parseInt(process.env.MARKET_RECONCILE_BATCH ?? "200", 10);

function isResumeMarker(value: unknown): value is ResumeMarker {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.scheduledAt === "string" &&
    typeof v.since === "string" &&
    !Number.isNaN(Date.parse(v.scheduledAt)) &&
    !Number.isNaN(Date.parse(v.since))
  );
}

function createDbReconcilerDeps(): ReconcilerDeps {
  return {
    async loadMarket(marketId) {
      const market = await db.market.findUnique({ where: { id: marketId } });
      return market as DbMarket | null;
    },
    async sampleMarkets({ since, after, take }) {
      const window = {
        OR: [{ status: { in: OPEN_STATUSES } }, { scheduledAt: { gte: since } }],
      };
      // Keyset cursor on (scheduledAt desc, id desc): stable across equal
      // scheduledAt values, unlike an offset.
      const cursor = after
        ? {
            OR: [
              { scheduledAt: { lt: after.scheduledAt } },
              { scheduledAt: after.scheduledAt, id: { lt: after.id } },
            ],
          }
        : undefined;
      const markets = await db.market.findMany({
        where: cursor ? { AND: [window, cursor] } : window,
        orderBy: [{ scheduledAt: "desc" }, { id: "desc" }],
        take,
      });
      return markets as DbMarket[];
    },
    async repairMarket(marketId, data) {
      await db.market.update({ where: { id: marketId }, data });
    },
    readOnChain: readOnChainMarket,
    async loadResumeMarker() {
      const raw = await redis.get(RECONCILIATION_RESUME_KEY);
      if (!raw) return null;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isResumeMarker(parsed)) return parsed;
      } catch {
        // fall through: a corrupt marker restarts the pass
      }
      logger.warn("discarding invalid market reconciliation resume marker");
      await redis.del(RECONCILIATION_RESUME_KEY);
      return null;
    },
    async saveResumeMarker(marker) {
      if (marker === null) {
        await redis.del(RECONCILIATION_RESUME_KEY);
        return;
      }
      await redis.set(
        RECONCILIATION_RESUME_KEY,
        JSON.stringify(marker),
        "EX",
        RESUME_MARKER_TTL_SECONDS
      );
    },
  };
}

export const reconciler = createReconciler(createDbReconcilerDeps());

export const reconciliationQueue = new Queue(RECONCILIATION_QUEUE, {
  connection: { url: REDIS_URL },
  defaultJobOptions: { attempts: 1, removeOnComplete: 30, removeOnFail: 30 },
});

export const reconciliationWorker = new Worker(
  RECONCILIATION_QUEUE,
  async () => {
    const autoRepair = process.env.MARKET_RECONCILE_AUTO_REPAIR === "true";
    const report = await reconciler.runSweep({ autoRepair, sampleSize: BATCH_SIZE });
    // B-173: BullMQ keeps the return value, so the summary is visible per run.
    return {
      scanned: report.scanned,
      matched: report.matched,
      mismatched: report.mismatched,
      failed: report.failed,
      fieldBreakdown: report.fieldBreakdown,
      complete: report.complete,
      resumed: report.resumedFrom !== null,
      reportsTruncated: report.reportsTruncated,
    };
  },
  { connection: { url: REDIS_URL } }
);

reconciliationWorker.on("failed", (job, err) => {
  logger.error({ jobId: job?.id, err: err.message }, "market reconciliation sweep failed");
});

export async function startMarketReconciliationSchedule(): Promise<void> {
  await reconciliationQueue.add(
    "sweep",
    {},
    { repeat: { pattern: RECONCILIATION_CRON }, jobId: RECONCILIATION_SCHEDULE_ID }
  );
  logger.info({ cron: RECONCILIATION_CRON }, "market reconciliation schedule registered");
}

export async function stopMarketReconciliationSchedule(): Promise<void> {
  await reconciliationWorker.close();
  await reconciliationQueue.close();
}
