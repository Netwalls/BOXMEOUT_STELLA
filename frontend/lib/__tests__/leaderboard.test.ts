import {
  ALL_TIME_LABEL,
  annotateTies,
  describeStanding,
  formatPeriodRange,
  getPeriodRange,
} from "@/lib/leaderboard";
import type { LeaderboardEntry } from "@/lib/api";

const entry = (rank: number, totalWinnings: string): LeaderboardEntry => ({
  rank,
  address: `G${String(rank).padStart(55, "A")}`,
  totalWinnings,
  totalBets: 10,
  winCount: 5,
  roi: 0.1,
});

describe("annotateTies (F-198)", () => {
  it("keeps canonical ranks and marks ties within the same page", () => {
    const rows = annotateTies([entry(1, "500"), entry(2, "300"), entry(3, "300"), entry(4, "100")]);
    expect(rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(rows.map((r) => r.tied)).toEqual([false, true, true, false]);
    expect(rows.map((r) => r.sharedRank)).toEqual([1, 2, 2, 4]);
    expect(describeStanding(rows[2])).toBe("Rank 3, tied for 2nd on total winnings");
    expect(describeStanding(rows[0])).toBe("Rank 1");
  });

  it("carries a tie group across a page boundary with canonical ranks", () => {
    const previousPageLast = entry(50, "200");
    const page2 = [entry(51, "200"), entry(52, "200"), entry(53, "150")];
    const rows = annotateTies(page2, { previousPageLast });
    expect(rows.map((r) => r.rank)).toEqual([51, 52, 53]);
    expect(rows.map((r) => r.tied)).toEqual([true, true, false]);
    expect(rows[0].sharedRank).toBe(50);
    expect(rows[1].sharedRank).toBe(50);
  });

  it("marks the last row as tied when the group continues on the next page", () => {
    const rows = annotateTies([entry(49, "300"), entry(50, "200")], { nextPageFirst: entry(51, "200") });
    expect(rows[1]).toMatchObject({ rank: 50, sharedRank: 50, tied: true });
    expect(rows[0].tied).toBe(false);
  });
});

describe("period range (F-199)", () => {
  const generatedAt = new Date("2026-12-03T12:00:00Z");

  it("spans a month boundary for the 7d preset", () => {
    const range = getPeriodRange("7d", generatedAt)!;
    expect(range.start.toISOString()).toBe("2026-11-26T12:00:00.000Z");
    expect(range.end.toISOString()).toBe("2026-12-03T12:00:00.000Z");
    const label = formatPeriodRange("7d", generatedAt, { timeZone: "UTC" });
    expect(label).toMatch(/^Nov 26, 2026.* – Dec 3, 2026/);
  });

  it("covers 30 days for the 30d preset", () => {
    const range = getPeriodRange("30d", generatedAt)!;
    expect(range.start.toISOString()).toBe("2026-11-03T12:00:00.000Z");
  });

  it("uses a clear all-time label", () => {
    expect(getPeriodRange("all", generatedAt)).toBeNull();
    expect(formatPeriodRange("all", generatedAt)).toBe(ALL_TIME_LABEL);
  });
});
