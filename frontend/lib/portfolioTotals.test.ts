import type { Bet, Market } from "./api";
import {
  classifyPosition,
  computePortfolioTotals,
  estimateReturnIfWon,
  stroopsToXlmString,
} from "./portfolioTotals";

const XLM = (n: number) => BigInt(Math.round(n * 1e7));

const market = (id: string, overrides: Partial<Market>): Market => ({
  id,
  contractAddress: id,
  fighterA: { name: "A", record: "", nationality: "", weightClass: "" },
  fighterB: { name: "B", record: "", nationality: "", weightClass: "" },
  scheduledAt: "2026-07-01T00:00:00Z",
  bettingEndsAt: "2026-06-30T00:00:00Z",
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "",
  createdBy: "",
  ...overrides,
});

const bet = (
  id: string,
  marketId: string,
  side: "FighterA" | "FighterB",
  amountXlm: number,
  extra: Partial<Bet> = {}
): Bet => ({
  id,
  marketId,
  bettor: "G",
  side,
  amount: XLM(amountXlm).toString(),
  placedAt: "2026-06-01T00:00:00Z",
  claimed: false,
  payout: null,
  ...extra,
});

const MARKETS: Record<string, Market> = {
  won: market("won", { status: "Resolved", outcome: "FighterA" }),
  lost: market("lost", { status: "Resolved", outcome: "FighterB" }),
  cancel: market("cancel", { status: "Cancelled" }),
  nc: market("nc", { status: "Resolved", outcome: "NoContest" }),
  open: market("open", { status: "Open", poolA: XLM(60).toString(), poolB: XLM(40).toString() }),
  empty: market("empty", { status: "Locked" }),
};

const BETS: Bet[] = [
  bet("b1", "won", "FighterA", 10, { payout: XLM(25).toString(), claimed: true }), // settled, received
  bet("b2", "won", "FighterA", 4, { payout: XLM(10).toString(), claimed: false }), // settled, awaiting
  bet("b3", "lost", "FighterA", 5), // lost → 0
  bet("b4", "cancel", "FighterB", 3), // refund awaiting
  bet("b5", "nc", "FighterA", 2, { claimed: true }), // refund received
  bet("b6", "open", "FighterB", 10), // unresolved, est. 10 × 100 / 40 = 25
  bet("b7", "empty", "FighterA", 1), // unresolved, empty pools → no estimate
  bet("b8", "missing", "FighterB", 7), // unresolved, market not loaded → no estimate
];

describe("computePortfolioTotals (#1687)", () => {
  const t = computePortfolioTotals(BETS, MARKETS);

  it("counts each position state", () => {
    expect(t.counts).toEqual({ won: 2, lost: 1, refunded: 2, unresolved: 3 });
  });

  it("sums confirmed figures exactly across won, lost and refunded positions", () => {
    expect(t.settledStake).toBe(XLM(10 + 4 + 5 + 3 + 2)); // 24
    expect(t.settledReturns).toBe(XLM(25 + 10 + 0 + 3 + 2)); // 40
    expect(t.receivedReturns).toBe(XLM(25 + 2)); // 27
    expect(t.awaitingClaim).toBe(XLM(10 + 3)); // 13
    expect(t.receivedReturns + t.awaitingClaim).toBe(t.settledReturns);
    expect(t.realizedPnl).toBe(XLM(16));
  });

  it("keeps unresolved positions out of confirmed figures and in pending estimates", () => {
    expect(t.openStake).toBe(XLM(10 + 1 + 7)); // 18
    expect(t.estimatedPendingReturns).toBe(XLM(25));
    expect(t.unestimatedCount).toBe(2);
    expect(t.totalWithEstimates).toBe(XLM(40 + 25));
  });

  it("accounts for every stake exactly once", () => {
    const allStakes = BETS.reduce((sum, b) => sum + BigInt(b.amount), BigInt(0));
    expect(t.settledStake + t.openStake).toBe(allStakes);
  });

  it("returns zeros for an empty portfolio", () => {
    const empty = computePortfolioTotals([], {});
    expect(empty.settledReturns).toBe(BigInt(0));
    expect(empty.totalWithEstimates).toBe(BigInt(0));
    expect(empty.counts).toEqual({ won: 0, lost: 0, refunded: 0, unresolved: 0 });
  });

  it("reports a negative realized P&L when losses outweigh returns", () => {
    const r = computePortfolioTotals([bet("x", "lost", "FighterA", 12)], MARKETS);
    expect(r.realizedPnl).toBe(-XLM(12));
  });
});

describe("classifyPosition", () => {
  it("treats a draw as a refund of the stake", () => {
    const draw = market("d", { status: "Resolved", outcome: "Draw" });
    const p = classifyPosition(bet("x", "d", "FighterB", 6), draw);
    expect(p).toMatchObject({ state: "refunded", confirmedReturn: XLM(6) });
  });

  it("treats a won bet without a reported payout as unconfirmed (estimate only)", () => {
    const m = market("w", {
      status: "Resolved",
      outcome: "FighterA",
      poolA: XLM(5).toString(),
      poolB: XLM(5).toString(),
    });
    const p = classifyPosition(bet("x", "w", "FighterA", 5), m);
    expect(p).toMatchObject({ state: "unresolved", confirmedReturn: null, estimatedReturn: XLM(10) });
  });

  it("treats disputed markets as unresolved", () => {
    const m = market("dis", { status: "Disputed", outcome: "FighterA" });
    expect(classifyPosition(bet("x", "dis", "FighterA", 1, { payout: "5" }), m).state).toBe("won");
    const pending = market("dis2", { status: "Disputed", outcome: null });
    expect(classifyPosition(bet("y", "dis2", "FighterA", 1), pending).state).toBe("unresolved");
  });
});

describe("estimateReturnIfWon", () => {
  it("is null for unreadable pools or amounts", () => {
    expect(estimateReturnIfWon(bet("x", "m", "FighterA", 1), market("m", { poolA: "abc" }))).toBeNull();
    expect(estimateReturnIfWon({ ...bet("x", "m", "FighterA", 1), amount: "1.5" }, MARKETS.open)).toBeNull();
  });

  it("truncates toward zero in stroops", () => {
    const m = market("m", { poolA: "3", poolB: "0" });
    // 1 × 3 / 3 = 1 exactly; and 2 × 10 / 3 = 6.66… → 6
    expect(estimateReturnIfWon({ ...bet("x", "m", "FighterA", 0), amount: "1" }, m)).toBe(BigInt(1));
    const m2 = market("m2", { poolA: "3", poolB: "7" });
    expect(estimateReturnIfWon({ ...bet("x", "m2", "FighterA", 0), amount: "2" }, m2)).toBe(BigInt(6));
  });
});

describe("stroopsToXlmString", () => {
  it("formats exact values with grouping and two decimals", () => {
    expect(stroopsToXlmString(XLM(16))).toBe("16.00 XLM");
    expect(stroopsToXlmString(BigInt("1234567890000000"))).toBe("123,456,789.00 XLM");
    expect(stroopsToXlmString(BigInt(12_345_678))).toBe("1.23 XLM");
  });

  it("handles signs", () => {
    expect(stroopsToXlmString(XLM(16), { signed: true })).toBe("+16.00 XLM");
    expect(stroopsToXlmString(-BigInt(12_345_678))).toBe("-1.23 XLM");
    expect(stroopsToXlmString(BigInt(0), { signed: true })).toBe("0.00 XLM");
  });
});
