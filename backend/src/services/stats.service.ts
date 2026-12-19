/**
 * B-135 (#1571): platform-wide totals for GET /api/stats.
 *
 * Totals are computed with aggregate queries, not by paging through markets.
 * The result is cached in Redis for STATS_CACHE_TTL_SECONDS, so the endpoint
 * costs at most one set of aggregates per TTL. BigInt values are returned as
 * decimal strings.
 *
 * Index notes: openMarkets uses Market(status, scheduledAt) and the
 * distinct-bettor count uses Bet(bettor, placedAt). Market and Bet sums scan
 * the table, which the cache amortises.
 */
import { db } from "../db";
import { logger } from "../logger";
import { redis } from "../lib/redis";

// v2: snapshots include updatedAt. The new key keeps v1 entries from being read back without it.
export const STATS_CACHE_KEY = "stats:platform:v2";
export const STATS_CACHE_TTL_SECONDS = 30;

/**
 * Platform totals. `updatedAt` is the UTC ISO 8601 instant the aggregates were
 * computed (#1738). A cache hit returns the stored value unchanged, so the
 * timestamp is the same for every read until the cache is rebuilt.
 */
export interface PlatformStats {
  totalVolume: string;
  totalPaidOut: string;
  totalMarkets: number;
  openMarkets: number;
  uniqueBettors: number;
  updatedAt: string;
}

interface StatsClient {
  market: {
    aggregate(args: unknown): Promise<{
      _sum: { totalPool: bigint | null };
      _count: { _all: number };
    }>;
    count(args: { where: { status: "Open" } }): Promise<number>;
  };
  bet: {
    aggregate(args: unknown): Promise<{ _sum: { payout: bigint | null } }>;
  };
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

/** Runs the aggregates directly against the database, bypassing the cache. */
export async function computePlatformStats(client: StatsClient = db as unknown as StatsClient): Promise<PlatformStats> {
  const [marketTotals, openMarkets, betTotals, bettorRows] = await Promise.all([
    client.market.aggregate({ _sum: { totalPool: true }, _count: { _all: true } }),
    client.market.count({ where: { status: "Open" } }),
    client.bet.aggregate({ _sum: { payout: true } }),
    client.$queryRaw<Array<{ count: number }>>`SELECT COUNT(DISTINCT "bettor")::int AS count FROM "Bet"`,
  ]);

  return {
    totalVolume: (marketTotals._sum.totalPool ?? 0n).toString(),
    totalPaidOut: (betTotals._sum.payout ?? 0n).toString(),
    totalMarkets: marketTotals._count._all,
    openMarkets,
    uniqueBettors: Number(bettorRows[0]?.count ?? 0),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Returns cached platform stats when present, otherwise computes and caches them.
 *
 * Freshness (#1738):
 * - Cache hit: returns the stored snapshot as-is, including its original updatedAt.
 * - Cache miss (or expired entry): recomputes the aggregates, stamps a new updatedAt, and caches the result.
 * - Redis read or write failure: logged, then served from the database. The request does not fail.
 * - Failed aggregate query: the error propagates and the controller returns 500
 *   INTERNAL_ERROR. Nothing is written to the cache, so the last cached
 *   snapshot is not replaced by a partial result, and the next request retries.
 *   No stale value is served once the TTL has expired.
 */
export async function getPlatformStats(client?: StatsClient): Promise<PlatformStats> {
  try {
    const cached = await redis.get(STATS_CACHE_KEY);
    if (cached) return JSON.parse(cached) as PlatformStats;
  } catch (err) {
    logger.warn({ err }, "Platform stats cache read failed");
  }

  const stats = await computePlatformStats(client);

  try {
    await redis.set(STATS_CACHE_KEY, JSON.stringify(stats), "EX", STATS_CACHE_TTL_SECONDS);
  } catch (err) {
    logger.warn({ err }, "Platform stats cache write failed");
  }

  return stats;
}
