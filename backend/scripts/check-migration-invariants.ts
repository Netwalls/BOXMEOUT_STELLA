/**
 * B-197: sanity checks run against a database that was seeded *before* the
 * newest migrations were applied, then migrated forward.
 *
 * Migrating an empty database (what the rest of CI does) never exercises
 * backfills, new NOT NULL columns on existing rows, or foreign keys pointing
 * at rows that already existed. This script asserts a handful of invariants
 * that only a non-empty, pre-existing dataset can violate:
 *
 *  - every Bet still resolves to a real Market (no FK left dangling)
 *  - optional fields on pre-existing rows migrated as expected
 *    (categoryId may be null, but when set must resolve)
 *  - relation links created before the new migrations (OracleResult,
 *    Dispute) are still reachable from their Market
 *  - row counts match what the fixture seed wrote, i.e. nothing was
 *    silently dropped by a migration
 *
 * Exits non-zero (and prints what failed) on any violation.
 */

import { PrismaClient } from "@prisma/client";
import { buildSeedPlan } from "../prisma/seed";

async function main(): Promise<void> {
  const db = new PrismaClient();
  const failures: string[] = [];
  const check = (label: string, ok: boolean) => {
    if (!ok) failures.push(label);
  };

  try {
    const plan = buildSeedPlan("small");

    const marketCount = await db.market.count();
    check(
      `market count >= seeded (${plan.markets.length})`,
      marketCount >= plan.markets.length,
    );

    const betCount = await db.bet.count();
    check(`bet count >= seeded (${plan.bets.length})`, betCount >= plan.bets.length);

    // No bet should point at a market that no longer exists.
    const orphanBets = await db.bet.findMany({
      where: { market: null },
      select: { id: true },
      take: 1,
    });
    check("no bets with a missing market relation", orphanBets.length === 0);

    // categoryId is optional; when present it must still resolve.
    const marketsWithCategory = await db.market.findMany({
      where: { categoryId: { not: null } },
      select: { id: true, category: { select: { id: true } } },
    });
    check(
      "every non-null Market.categoryId resolves to a Category",
      marketsWithCategory.every((m) => m.category !== null),
    );

    // Relation links created before the new migrations must survive them.
    const disputedMarketIds = plan.markets
      .filter((m) => m.status === "Disputed")
      .map((m) => m.id);
    if (disputedMarketIds.length > 0) {
      const disputes = await db.dispute.findMany({
        where: { marketId: { in: disputedMarketIds } },
      });
      check(
        "pre-existing disputes still link to their market",
        disputes.length >= disputedMarketIds.length,
      );
    }

    const resolvedMarketIds = plan.markets.filter((m) => m.outcome !== null).map((m) => m.id);
    if (resolvedMarketIds.length > 0) {
      const results = await db.oracleResult.findMany({
        where: { marketId: { in: resolvedMarketIds } },
      });
      check(
        "pre-existing oracle results still link to their market",
        results.length >= resolvedMarketIds.length,
      );
    }
  } finally {
    await db.$disconnect();
  }

  if (failures.length > 0) {
    console.error("Migration invariant check FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log("Migration invariant check passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
