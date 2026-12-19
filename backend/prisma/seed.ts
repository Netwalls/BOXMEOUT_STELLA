/**
 * B-139: sample data for local development.
 * B-196: deterministic "small" / "medium" / "large" dataset-size profiles
 * for staging seeding and load testing.
 *
 *   npm run db:seed                  # "small" (default)
 *   npm run db:seed:medium
 *   npm run db:seed:large
 *   ts-node prisma/seed.ts --profile=large
 *
 * Creates categories, an oracle, one market in each status, bets on both
 * sides, one resolved market with claimed payouts and one disputed market.
 * "medium" and "large" additionally generate synthetic Open markets with
 * bets, built from a fixed-seed PRNG so the row counts, ids and timestamps
 * are identical across runs and across machines.
 *
 * Idempotent: every row has a fixed id or unique key and is written with an
 * upsert, so running any profile twice leaves the database unchanged (no
 * duplicates are created on a rerun). Refuses to run when NODE_ENV=production.
 */

import { PrismaClient } from "@prisma/client";

type MarketStatusValue = "Open" | "Locked" | "Resolved" | "Cancelled" | "Disputed";
type OutcomeValue = "FighterA" | "FighterB" | "Draw" | "NoContest";

export interface SeedCategory {
  id: string;
  name: string;
  slug: string;
}

export interface SeedOracle {
  id: string;
  address: string;
  name: string;
}

export interface SeedBet {
  id: string;
  marketId: string;
  bettor: string;
  side: "FighterA" | "FighterB";
  amount: bigint;
  placedAt: Date;
  claimed: boolean;
  payout: bigint | null;
}

export interface SeedMarket {
  id: string;
  contractAddress: string;
  question: string;
  status: MarketStatusValue;
  outcome: OutcomeValue | null;
  categoryId: string;
  oracleAddress: string;
  scheduledAt: Date;
  bettingEndsAt: Date;
  resolvedAt: Date | null;
}

export interface SeedPlan {
  categories: SeedCategory[];
  oracles: SeedOracle[];
  markets: SeedMarket[];
  bets: SeedBet[];
  oracleResults: Array<{ id: string; marketId: string; outcome: OutcomeValue; confirmed: boolean }>;
  disputes: Array<{ id: string; marketId: string; raisedBy: string; reason: string }>;
}

// Fixed reference time so the plan is identical on every run.
const BASE = Date.UTC(2026, 0, 1, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

/** Named dataset-size profiles for staging seeding and load testing (B-196). */
export type SeedProfile = "small" | "medium" | "large";

/** Number of extra synthetic Open markets (and their bets) each profile adds
 * on top of the fixed "small" baseline above. */
const PROFILE_EXTRA_MARKETS: Record<SeedProfile, number> = {
  small: 0,
  medium: 25,
  large: 250,
};

/** Fixed seed for the synthetic-data PRNG, so "medium"/"large" produce byte-
 * identical plans (ids, addresses, amounts, timestamps) on every run. */
const PRNG_SEED = 0x5eed_b196;

/** Deterministic mulberry32 PRNG. Same seed -> same sequence, always. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseProfileArg(argv: readonly string[]): SeedProfile {
  const flag = argv.find((a) => a.startsWith("--profile="));
  const value = flag ? flag.slice("--profile=".length) : process.env.SEED_PROFILE ?? "small";
  if (value === "small" || value === "medium" || value === "large") {
    return value;
  }
  throw new Error(`Unknown seed profile "${value}" (expected small|medium|large)`);
}

/** Builds the extra synthetic Open markets/bets for a given profile, using a
 * fixed-seed PRNG so repeated runs (and reruns against the same or a fresh
 * disposable database) produce identical rows. */
function buildSyntheticExtras(
  profile: SeedProfile,
  categories: SeedCategory[],
): { markets: SeedMarket[]; bets: SeedBet[] } {
  const count = PROFILE_EXTRA_MARKETS[profile];
  const rand = mulberry32(PRNG_SEED);
  const markets: SeedMarket[] = [];
  const bets: SeedBet[] = [];

  for (let i = 0; i < count; i++) {
    const marketId = `seed-market-synthetic-${profile}-${i}`;
    const category = categories[i % categories.length];
    const scheduledAt = new Date(BASE + (i + 10) * DAY);
    const bettingEndsAt = new Date(scheduledAt.getTime() - 60 * 60 * 1000);
    markets.push({
      id: marketId,
      contractAddress: `C${`SYN${profile.toUpperCase()}${i}`.padEnd(55, "X")}`,
      question: `Synthetic load-test market #${i} (${profile})`,
      status: "Open",
      outcome: null,
      categoryId: category.id,
      oracleAddress: ORACLE_ADDRESS,
      scheduledAt,
      bettingEndsAt,
      resolvedAt: null,
    });

    const betsPerMarket = 2 + Math.floor(rand() * 3); // 2-4 bets, deterministic
    for (let n = 0; n < betsPerMarket; n++) {
      const side: "FighterA" | "FighterB" = rand() < 0.5 ? "FighterA" : "FighterB";
      const amount = BigInt(1_000_000 + Math.floor(rand() * 50) * 1_000_000);
      bets.push({
        id: `${marketId}-bet-${n + 1}`,
        marketId,
        bettor: `G${`SYN${profile.toUpperCase()}B${i}N${n}`.padEnd(55, "F")}`,
        side,
        amount,
        placedAt: new Date(scheduledAt.getTime() - (n + 1) * 60 * 1000),
        claimed: false,
        payout: null,
      });
    }
  }

  return { markets, bets };
}

const ORACLE_ADDRESS = `G${"ORACLE".padEnd(55, "A")}`;
const ADMIN_ADDRESS = `G${"ADMIN".padEnd(55, "B")}`;
const BETTORS = [
  `G${"BETTORA".padEnd(55, "C")}`,
  `G${"BETTORB".padEnd(55, "D")}`,
  `G${"BETTORC".padEnd(55, "E")}`,
];

const MARKET_SPECS: Array<{
  key: string;
  status: MarketStatusValue;
  outcome: OutcomeValue | null;
  categoryIndex: number;
  question: string;
}> = [
  { key: "open", status: "Open", outcome: null, categoryIndex: 0, question: "Will Fighter A win by decision?" },
  { key: "locked", status: "Locked", outcome: null, categoryIndex: 1, question: "Will the bout go the distance?" },
  { key: "resolved", status: "Resolved", outcome: "FighterA", categoryIndex: 0, question: "Who wins the title fight?" },
  { key: "disputed", status: "Disputed", outcome: null, categoryIndex: 1, question: "Was the fight stopped early?" },
  { key: "cancelled", status: "Cancelled", outcome: null, categoryIndex: 0, question: "Will the rematch happen this year?" },
];

/** Builds the full seed dataset for the given profile. Pure: no database
 * access. Defaults to "small" (the original fixed baseline). */
export function buildSeedPlan(profile: SeedProfile = "small"): SeedPlan {
  const categories: SeedCategory[] = [
    { id: "seed-cat-heavyweight", name: "Heavyweight", slug: "heavyweight" },
    { id: "seed-cat-welterweight", name: "Welterweight", slug: "welterweight" },
  ];

  const oracles: SeedOracle[] = [
    { id: "seed-oracle-1", address: ORACLE_ADDRESS, name: "Sample Oracle" },
  ];

  const markets: SeedMarket[] = MARKET_SPECS.map((spec, i) => ({
    id: `seed-market-${spec.key}`,
    contractAddress: `C${spec.key.toUpperCase().padEnd(55, "X")}`,
    question: spec.question,
    status: spec.status,
    outcome: spec.outcome,
    categoryId: categories[spec.categoryIndex].id,
    oracleAddress: ORACLE_ADDRESS,
    scheduledAt: new Date(BASE + (i + 1) * DAY),
    bettingEndsAt: new Date(BASE + (i + 1) * DAY - 60 * 60 * 1000),
    resolvedAt: spec.status === "Resolved" ? new Date(BASE + 3 * DAY) : null,
  }));

  // Bets on both sides for every market that accepts or settled bets.
  const bets: SeedBet[] = [];
  const bettable = markets.filter((m) => m.status !== "Cancelled");
  for (const market of bettable) {
    const resolved = market.status === "Resolved";
    const sides: Array<"FighterA" | "FighterB"> = ["FighterA", "FighterB", "FighterA", "FighterB"];
    sides.forEach((side, n) => {
      const amount = BigInt((n + 1) * 10_000_000); // 1, 2, 3, 4 XLM
      const winner = resolved && side === "FighterA";
      bets.push({
        id: `${market.id}-bet-${n + 1}`,
        marketId: market.id,
        bettor: BETTORS[n % BETTORS.length],
        side,
        amount,
        placedAt: new Date(BASE + n * 60 * 1000),
        claimed: winner,
        payout: winner ? amount * 2n : null,
      });
    });
  }

  const oracleResults = markets
    .filter((m) => m.outcome !== null)
    .map((m) => ({
      id: `${m.id}-result`,
      marketId: m.id,
      outcome: m.outcome as OutcomeValue,
      confirmed: m.status === "Resolved",
    }));

  const disputes = markets
    .filter((m) => m.status === "Disputed")
    .map((m) => ({
      id: `${m.id}-dispute-1`,
      marketId: m.id,
      raisedBy: ADMIN_ADDRESS,
      reason: "Sample dispute: result under review",
    }));

  const extras = buildSyntheticExtras(profile, categories);
  markets.push(...extras.markets);
  bets.push(...extras.bets);

  return { categories, oracles, markets, bets, oracleResults, disputes };
}

/** Throws when seeding is attempted in production. */
export function assertSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to seed: NODE_ENV=production");
  }
}

/** Writes the plan with upserts only. Safe to run repeatedly. */
export async function applySeedPlan(db: PrismaClient, plan: SeedPlan): Promise<void> {
  for (const c of plan.categories) {
    await db.category.upsert({ where: { slug: c.slug }, update: { name: c.name }, create: c });
  }
  for (const o of plan.oracles) {
    await db.oracle.upsert({ where: { address: o.address }, update: { name: o.name }, create: o });
  }
  for (const m of plan.markets) {
    const data = {
      fighterA: { name: "Fighter A" },
      fighterB: { name: "Fighter B" },
      question: m.question,
      description: `Sample market (${m.status})`,
      scheduledAt: m.scheduledAt,
      bettingEndsAt: m.bettingEndsAt,
      createdBy: ADMIN_ADDRESS,
      status: m.status,
      outcome: m.outcome,
      resolvedAt: m.resolvedAt,
      oracleAddress: m.oracleAddress,
      categoryId: m.categoryId,
    };
    await db.market.upsert({
      where: { id: m.id },
      update: data,
      create: { id: m.id, contractAddress: m.contractAddress, createdAt: new Date(BASE), ...data },
    });
  }

  // Pool totals are derived from the bets so the market rows stay consistent.
  for (const m of plan.markets) {
    const marketBets = plan.bets.filter((b) => b.marketId === m.id);
    const poolA = marketBets.filter((b) => b.side === "FighterA").reduce((s, b) => s + b.amount, 0n);
    const poolB = marketBets.filter((b) => b.side === "FighterB").reduce((s, b) => s + b.amount, 0n);
    await db.market.update({
      where: { id: m.id },
      data: { poolA, poolB, totalPool: poolA + poolB },
    });
  }

  for (const b of plan.bets) {
    const data = {
      marketId: b.marketId,
      bettor: b.bettor,
      side: b.side,
      amount: b.amount,
      placedAt: b.placedAt,
      claimed: b.claimed,
      claimedAt: b.claimed ? b.placedAt : null,
      payout: b.payout,
    };
    await db.bet.upsert({ where: { id: b.id }, update: data, create: { id: b.id, ...data } });
  }
  for (const r of plan.oracleResults) {
    const data = { marketId: r.marketId, reportedBy: ORACLE_ADDRESS, outcome: r.outcome, source: "seed", confirmed: r.confirmed };
    await db.oracleResult.upsert({ where: { marketId: r.marketId }, update: data, create: { id: r.id, ...data } });
  }
  for (const d of plan.disputes) {
    await db.dispute.upsert({
      where: { id: d.id },
      update: { reason: d.reason },
      create: { id: d.id, marketId: d.marketId, raisedBy: d.raisedBy, reason: d.reason },
    });
  }
}

async function main(): Promise<void> {
  assertSeedAllowed();
  const profile = parseProfileArg(process.argv.slice(2));
  const db = new PrismaClient();
  try {
    await applySeedPlan(db, buildSeedPlan(profile));
    console.log(`Seed complete (profile: ${profile}).`);
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
