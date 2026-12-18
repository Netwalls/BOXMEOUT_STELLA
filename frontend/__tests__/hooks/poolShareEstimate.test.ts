import { renderHook } from "@testing-library/react";
import { estimatePoolShares, formatBps, usePoolShareEstimate } from "@/hooks/usePayoutEstimate";

jest.mock("@/lib/api", () => ({ fetchPayoutEstimate: jest.fn() }));

const B = (n: number) => BigInt(n);

describe("estimatePoolShares (#1690)", () => {
  it("computes the current split and the post-bet split for side A", () => {
    const r = estimatePoolShares({ poolA: B(60), poolB: B(40) }, "FighterA", B(100));
    expect(r.available).toBe(true);
    expect(r.current).toEqual({ aBps: 6000, bBps: 4000 });
    expect(r.afterBet).toEqual({ aBps: 8000, bBps: 2000 }); // 160 / 200
  });

  it("adds the stake to side B", () => {
    const r = estimatePoolShares({ poolA: B(60), poolB: B(40) }, "FighterB", B(100));
    expect(r.afterBet).toEqual({ aBps: 3000, bBps: 7000 });
  });

  it("handles empty pools: no current split, post-bet goes 100% to the chosen side", () => {
    const r = estimatePoolShares({ poolA: B(0), poolB: B(0) }, "FighterB", B(5));
    expect(r.available).toBe(true);
    expect(r.current).toBeNull();
    expect(r.afterBet).toEqual({ aBps: 0, bBps: 10000 });
  });

  it("gives no post-bet estimate without a side or a positive stake", () => {
    const pools = { poolA: B(1), poolB: B(1) };
    expect(estimatePoolShares(pools, null, B(5)).afterBet).toBeNull();
    expect(estimatePoolShares(pools, "FighterA", null).afterBet).toBeNull();
    expect(estimatePoolShares(pools, "FighterA", B(0)).afterBet).toBeNull();
    expect(estimatePoolShares(pools, "FighterA", B(-3)).afterBet).toBeNull();
  });

  it("is unavailable for missing or negative pools", () => {
    expect(estimatePoolShares(null, "FighterA", B(1))).toEqual({
      available: false,
      current: null,
      afterBet: null,
    });
    expect(estimatePoolShares({ poolA: B(-1), poolB: B(2) }, "FighterA", B(1)).available).toBe(false);
  });

  it("always sums to 100% and never yields NaN", () => {
    const r = estimatePoolShares({ poolA: B(1), poolB: B(2) }, "FighterA", B(1));
    for (const s of [r.current!, r.afterBet!]) {
      expect(s.aBps + s.bBps).toBe(10000);
      expect(Number.isNaN(s.aBps)).toBe(false);
    }
    expect(r.current).toEqual({ aBps: 3333, bBps: 6667 });
  });

  it("formats basis points as percentages", () => {
    expect(formatBps(6250)).toBe("62.5%");
    expect(formatBps(0)).toBe("0.0%");
    expect(formatBps(10000)).toBe("100.0%");
  });
});

describe("usePoolShareEstimate", () => {
  it("returns the same result as the pure function", () => {
    const { result } = renderHook(() =>
      usePoolShareEstimate({ poolA: B(3), poolB: B(1) }, "FighterB", B(4))
    );
    expect(result.current).toEqual({
      available: true,
      current: { aBps: 7500, bBps: 2500 },
      afterBet: { aBps: 3750, bBps: 6250 },
    });
  });
});
