import { Request, Response, NextFunction } from "express";
import { BetSide } from "@prisma/client";
import { z } from "zod";
import { logger } from "../../logger";
import * as betService from "../../services/bet.service";
import { ok, fail, toAtomicString } from "../response";
import { pageQuerySchema } from "../schemas/pagination";

// ─── Validation schemas ───────────────────────────────────────────────────────

// Stellar public keys: start with G, 56 chars, base32
const stellarAddressSchema = z
  .string()
  .regex(/^G[A-Z0-9]{55}$/, "Invalid Stellar address");

const betsByAddressQuerySchema = pageQuerySchema.extend({
  status: z.enum(["pending", "won", "lost", "claimed"]).optional(),
  marketId: z.string().optional(),
});

const positionsQuerySchema = pageQuerySchema;

// ─── Handlers ─────────────────────────────────────────────────────────────────

/**
 * GET /api/bets/:address
 * Returns all bets for a Stellar address with optional filtering and pagination.
 */
export async function getBetsByAddressHandler(req: Request, res: Response): Promise<void> {
  const addressParsed = stellarAddressSchema.safeParse(req.params.address);
  if (!addressParsed.success) {
    fail(res, 400, "INVALID_ADDRESS", "Invalid Stellar address");
    return;
  }

  const parsed = betsByAddressQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: parsed.error.flatten() });
    return;
  }

  try {
    const { status, marketId, page, limit } = parsed.data;
    const bets = await betService.getBetsByAddress(addressParsed.data, { status, marketId });
    // Apply pagination after filtering (consistent with leaderboard pattern)
    const skip = (page - 1) * limit;
    const paginated = bets.slice(skip, skip + limit);
    ok(res, paginated, { meta: { page, limit, total: bets.length } });
  } catch (err) {
    logger.error({ err }, "getBetsByAddressHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}

/**
 * GET /api/bets/:address/portfolio  (issue #907)
 * Returns portfolio summary (total staked, winnings, ROI) for an address.
 * Returns zero-value summary (never 404) for unknown addresses.
 */
export async function getPortfolioHandler(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const addressParsed = stellarAddressSchema.safeParse(req.params.address);
    if (!addressParsed.success) {
      fail(res, 400, "VALIDATION_ERROR", "Invalid Stellar address format");
      return;
    }

    const portfolio = await betService.getPortfolioSummary(addressParsed.data);
    ok(res, portfolio);
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/users/:address/positions  (#1088)
 * Returns open/active bet positions for a user with pagination.
 */
export async function getUserPositionsHandler(req: Request, res: Response): Promise<void> {
  const addressParsed = stellarAddressSchema.safeParse(req.params.address);
  if (!addressParsed.success) {
    fail(res, 400, "INVALID_ADDRESS", "Invalid Stellar address");
    return;
  }

  const parsed = positionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: parsed.error.flatten() });
    return;
  }

  try {
    const { page, limit } = parsed.data;
    // Positions = active (unclaimed) bets
    const bets = await betService.getBetsByAddress(addressParsed.data, { status: "pending" });
    const skip = (page - 1) * limit;
    const paginated = bets.slice(skip, skip + limit);
    ok(res, paginated, { meta: { page, limit, total: bets.length } });
  } catch (err) {
    logger.error({ err }, "getUserPositionsHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}

/**
 * GET /api/bets/payout-estimate
 */
export async function getPayoutEstimateHandler(req: Request, res: Response): Promise<void> {
  const { market_id, side, amount } = req.query as Record<string, string>;

  if (!market_id || !side || !amount) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: { required: ["market_id", "side", "amount"] } });
    return;
  }

  if (!["FighterA", "FighterB"].includes(side)) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: { side: "must be FighterA or FighterB" } });
    return;
  }

  const parsedAmount = parseInt(amount, 10);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: { amount: "must be a positive integer" } });
    return;
  }

  try {
    const estimatedPayout = await betService.calculatePotentialPayout(
      market_id,
      side as BetSide,
      BigInt(parsedAmount)
    );
    ok(res, { estimatedPayout: estimatedPayout.toString() });
  } catch (err) {
    logger.error({ err }, "getPayoutEstimateHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}

const leaderboardWindowSchema = z.enum(["7d", "30d", "all"]);

const leaderboardQuerySchema = z.object({
  // `window` is the canonical name; `period` is kept for existing clients.
  window: leaderboardWindowSchema.optional(),
  period: leaderboardWindowSchema.optional(),
  limit: z.coerce.number().int().positive().optional(),
  // Omitted means the service default (LEADERBOARD_DEFAULT_MIN_BETS).
  minBets: z.coerce.number().int().min(1).max(betService.LEADERBOARD_MAX_MIN_BETS).optional(),
  sort: z.enum(["profit", "roi", "winRate"]).default("profit"),
  cursor: z.string().max(256).optional(),
});

/**
 * GET /api/leaderboard?window=7d|30d|all&sort=profit|roi|winRate&minBets=3&limit=&cursor=
 * Ranks bettors for the requested window. Responds with the ranked entries array
 * (see frontend/lib/api.ts fetchLeaderboard). When another page exists the
 * `X-Next-Cursor` response header carries the cursor to pass back as `cursor`.
 *
 * Ranking (#1737): `rank` is unique and ordinal. Equal primary scores are ordered
 * by the secondary keys in bet.service.ts, then by bettor address. The
 * `X-Rank-Tie-Policy` header states the policy ("ordinal").
 *
 * Serialization (#1740): realisedProfit, totalStaked and totalPayout are atomic
 * units. They are sent as exact decimal strings, because they can exceed the
 * JavaScript safe integer range and realisedProfit can be negative.
 */
export async function getLeaderboardHandler(req: Request, res: Response): Promise<void> {
  const parsed = leaderboardQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: parsed.error.flatten(),
    });
    return;
  }

  const offset = betService.decodeLeaderboardCursor(parsed.data.cursor);
  if (offset === null) {
    res.status(400).json({
      error: "Invalid cursor",
      code: "VALIDATION_ERROR",
    });
    return;
  }

  try {
    const { window, period, limit, minBets, sort } = parsed.data;
    const result = await betService.getLeaderboard({
      period: window ?? period ?? "all",
      limit,
      minBets,
      sort,
      offset,
    });
    if (result.nextCursor) {
      res.setHeader("X-Next-Cursor", result.nextCursor);
    }
    res.setHeader("X-Rank-Tie-Policy", result.tiePolicy);
    // bigint values cannot go through JSON.stringify, so money fields are sent as strings.
    res.status(200).json(
      result.entries.map((entry) => ({
        ...entry,
        realisedProfit: toAtomicString(entry.realisedProfit),
        totalStaked: toAtomicString(entry.totalStaked),
        totalPayout: toAtomicString(entry.totalPayout),
      })),
    );
  } catch (err) {
    logger.error({ err }, "getLeaderboardHandler failed");
    res.status(500).json({ error: "Internal server error" });
  }
}

// ─── Own-wallet leaderboard rank (F-197) ──────────────────────────────────────

const leaderboardRankQuerySchema = z.object({
  period: leaderboardWindowSchema.default("all"),
});

/**
 * GET /api/leaderboard/rank/:address?period=7d|30d|all
 * Returns the wallet's position among all qualifying bettors for the period.
 * `entry` is null when the wallet is unranked (no claimed bets, or fewer than
 * the minimum). Bigints are sent as decimal strings. Per-wallet, so not cacheable.
 */
export async function getLeaderboardRankHandler(req: Request, res: Response): Promise<void> {
  const addressParsed = stellarAddressSchema.safeParse(req.params.address);
  const queryParsed = leaderboardRankQuerySchema.safeParse(req.query);
  if (!addressParsed.success || !queryParsed.success) {
    fail(res, 400, "VALIDATION_ERROR", "Invalid address or period");
    return;
  }

  try {
    const result = await betService.getLeaderboardRank(addressParsed.data, queryParsed.data.period);
    const entry = result.entry;
    res.setHeader("Cache-Control", "private, no-store");
    ok(res, {
      period: result.period,
      minBets: result.minBets,
      rankedBettors: result.rankedBettors,
      entry: entry
        ? {
            rank: entry.rank,
            bettor: entry.bettor,
            realisedProfit: entry.realisedProfit.toString(),
            totalStaked: entry.totalStaked.toString(),
            totalPayout: entry.totalPayout.toString(),
            settledBets: entry.settledBets,
            wonBets: entry.wonBets,
            winRate: entry.winRate,
            roi: entry.roi,
          }
        : null,
    });
  } catch (err) {
    logger.error({ err }, "getLeaderboardRankHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}
