/**
 * B-136 (#1572): trending markets, ranked by stake placed in a recent window.
 *
 * Only Open markets are ranked. Volume is the sum of Bet.amount with
 * placedAt inside the window, so a bet is counted once per market it touches.
 * Results are cached in Redis for TRENDING_CACHE_TTL_SECONDS. The logic lives
 * here rather than in market.service.ts so it can be tested in isolation.
 */
import { db } from "../db";
import { redis } from "../lib/redis";
import { logger } from "../logger";

const HOUR_MS = 60 * 60 * 1000;

export const TRENDING_WINDOWS = {
  "1h": HOUR_MS,
  "24h": 24 * HOUR_MS,
  "7d": 7 * 24 * HOUR_MS,
} as const;
export type TrendingWindow = keyof typeof TRENDING_WINDOWS;

export const TRENDING_DEFAULT_WINDOW: TrendingWindow = "24h";
export const TRENDING_DEFAULT_LIMIT = 10;
export const TRENDING_MAX_LIMIT = 50;
export const TRENDING_CACHE_TTL_SECONDS = 15;
// v2: cached values are snapshots ({ markets, windowStart, windowEnd }), not bare arrays.
const CACHE_PREFIX = "markets:trending:v2:";

export interface TrendingOptions {
  window?: TrendingWindow;
  limit?: number;
}

export interface NormalisedTrendingOptions {
  window: TrendingWindow;
  limit: number;
}

/** Applies defaults and clamps limit into [1, TRENDING_MAX_LIMIT]. */
export function normaliseTrendingOptions(options: TrendingOptions = {}): NormalisedTrendingOptions {
  const window = options.window ?? TRENDING_DEFAULT_WINDOW;
  const requested = options.limit ?? TRENDING_DEFAULT_LIMIT;
  const limit = Math.min(Math.max(Math.trunc(requested), 1), TRENDING_MAX_LIMIT);
  return { window, limit };
}

export type TrendingMarket = Record<string, unknown> & { id: string; windowVolume: string };

interface TrendingClient {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  market: {
    findMany(args: { where: { id: { in: string[] } } }): Promise<Array<Record<string, unknown> & { id: string }>>;
  };
}

/**
 * Observation interval used by a ranking (#1739). Both bounds are UTC instants.
 * `start` is inclusive (placedAt >= start) and `end` is the computation time.
 */
export interface TrendingWindowRange {
  start: string;
  end: string;
}

/** Returns the [now - window, now] interval for a window, as ISO 8601 UTC strings. */
export function trendingWindowRange(window: TrendingWindow, now: Date = new Date()): TrendingWindowRange {
  return {
    start: new Date(now.getTime() - TRENDING_WINDOWS[window]).toISOString(),
    end: now.toISOString(),
  };
}

/** A ranking together with the interval it was computed over. */
export interface TrendingSnapshot {
  markets: TrendingMarket[];
  windowStart: string;
  windowEnd: string;
}

/** Computes the ranking against the database, without the cache. */
export async function computeTrendingMarkets(
  options: TrendingOptions = {},
  client: TrendingClient = db as unknown as TrendingClient,
  now: Date = new Date(),
): Promise<TrendingMarket[]> {
  const snapshot = await computeTrendingSnapshot(options, client, now);
  return snapshot.markets;
}

async function computeTrendingSnapshot(
  options: TrendingOptions,
  client: TrendingClient,
  now: Date,
): Promise<TrendingSnapshot> {
  const { window, limit } = normaliseTrendingOptions(options);
  const range = trendingWindowRange(window, now);
  const since = new Date(range.start);

  const ranked = await client.$queryRaw<Array<{ marketId: string; windowVolume: string }>>`
    SELECT b."marketId" AS "marketId", SUM(b."amount")::text AS "windowVolume"
    FROM "Bet" b
    INNER JOIN "Market" m ON m."id" = b."marketId"
    WHERE m."status" = 'Open' AND b."placedAt" >= ${since}
    GROUP BY b."marketId"
    ORDER BY SUM(b."amount") DESC, b."marketId" ASC
    LIMIT ${limit}`;

  if (ranked.length === 0) {
    return { markets: [], windowStart: range.start, windowEnd: range.end };
  }

  const markets = await client.market.findMany({
    where: { id: { in: ranked.map((row) => row.marketId) } },
  });
  const byId = new Map(markets.map((market) => [market.id, market]));

  const result: TrendingMarket[] = [];
  for (const row of ranked) {
    const market = byId.get(row.marketId);
    if (market) {
      result.push({ ...market, id: market.id, windowVolume: row.windowVolume });
    }
  }
  return { markets: result, windowStart: range.start, windowEnd: range.end };
}

function cacheKey(options: NormalisedTrendingOptions): string {
  return `${CACHE_PREFIX}${options.window}:${options.limit}`;
}

/**
 * Cached variant used by the HTTP handler. Returns the ranking and the UTC
 * interval it was computed over (#1739). Cache hits return the stored interval,
 * so the reported window always matches the data. Redis failures fall through to the database.
 */
export async function getTrendingSnapshot(
  options: TrendingOptions = {},
  client?: TrendingClient,
): Promise<TrendingSnapshot> {
  const normalised = normaliseTrendingOptions(options);
  const key = cacheKey(normalised);

  try {
    const cached = await redis.get(key);
    if (cached) return JSON.parse(cached) as TrendingSnapshot;
  } catch (err) {
    logger.warn({ err, key }, "Trending cache read failed");
  }

  const snapshot = await computeTrendingSnapshot(normalised, client ?? (db as unknown as TrendingClient), new Date());

  try {
    // Market rows carry BigInt pool fields, which JSON.stringify rejects. Convert them to strings first.
    const serialised = JSON.stringify(snapshot, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    await redis.set(key, serialised, "EX", TRENDING_CACHE_TTL_SECONDS);
  } catch (err) {
    logger.warn({ err, key }, "Trending cache write failed");
  }

  return snapshot;
}

/** Ranked markets only. Kept for callers that do not need the window. */
export async function getTrendingMarkets(
  options: TrendingOptions = {},
  client?: TrendingClient,
): Promise<TrendingMarket[]> {
  return (await getTrendingSnapshot(options, client)).markets;
}
