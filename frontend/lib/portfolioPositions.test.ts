import type { Bet, Market } from "./api";
import {
  filterPortfolioBets,
  getPositionResult,
  getRealizedReturn,
  stroopsToXlm,
} from "./portfolioPositions";

const fighter = (name: string) => ({
  name,
  record: "10-0",
  nationality: "USA",
  weightClass: "Heavyweight",
});

function makeMarket(id: string, overrides: Partial<Market> = {}): Market {
  return {
    id,
    contractAddress: `C${id}`,
    fighterA: fighter("Alpha"),
    fighterB: fighter("Bravo"),
    scheduledAt: "2026-12-01T20:00:00Z",
    bettingEndsAt: "2026-12-01T19:00:00Z",
    status: "Open",
    outcome: null,
    poolA: "100000000",
    poolB: "100000000",
    totalPool: "200000000",
    oracleAddress: "GORACLE",
    createdBy: "GCREATOR",
    ...overrides,
  };
}

function makeBet(
  id: string,
  marketId: string,
  side: "FighterA" | "FighterB",
  overrides: Partial<Bet> = {}
): Bet {
  return {
    id,
    marketId,
    bettor: "GBETTOR",
    side,
    amount: "20000000",
    placedAt: "2026-01-01T00:00:00Z",
    claimed: false,
    payout: null,
    ...overrides,
  };
}

describe("getPositionResult", () => {
  it("classifies settled wins, losses, and draws from outcome and bet side", () => {
    const resolvedA = makeMarket("m-win", { status: "Resolved", outcome: "FighterA" });
    const draw = makeMarket("m-draw", { status: "Resolved", outcome: "Draw" });

    expect(getPositionResult(makeBet("b1", "m-win", "FighterA"), resolvedA)).toBe("won");
    expect(getPositionResult(makeBet("b2", "m-win", "FighterB"), resolvedA)).toBe("lost");
    expect(getPositionResult(makeBet("b3", "m-draw", "FighterA"), draw)).toBe("lost");
    expect(getPositionResult(makeBet("b4", "m-draw", "FighterB"), draw)).toBe("lost");
  });

  it("classifies cancelled and NoContest markets as refund", () => {
    const cancelled = makeMarket("m-cancel", { status: "Cancelled", outcome: null });
    const noContest = makeMarket("m-nc", { status: "Resolved", outcome: "NoContest" });

    expect(getPositionResult(makeBet("b1", "m-cancel", "FighterA"), cancelled)).toBe("refund");
    expect(getPositionResult(makeBet("b2", "m-nc", "FighterB"), noContest)).toBe("refund");
  });

  it("classifies open, locked, disputed, outcome-less, and unknown markets as pending", () => {
    const open = makeMarket("m-open", { status: "Open", outcome: null });
    const locked = makeMarket("m-locked", { status: "Locked", outcome: null });
    const disputed = makeMarket("m-disputed", { status: "Disputed", outcome: "FighterB" });
    const resolvedNoOutcome = makeMarket("m-null", { status: "Resolved", outcome: null });

    expect(getPositionResult(makeBet("b1", "m-open", "FighterA"), open)).toBe("pending");
    expect(getPositionResult(makeBet("b2", "m-locked", "FighterA"), locked)).toBe("pending");
    expect(getPositionResult(makeBet("b3", "m-disputed", "FighterA"), disputed)).toBe("pending");
    expect(getPositionResult(makeBet("b4", "m-null", "FighterA"), resolvedNoOutcome)).toBe("pending");
    expect(getPositionResult(makeBet("b5", "missing", "FighterA"), undefined)).toBe("pending");
  });
});

describe("filterPortfolioBets", () => {
  const markets: Record<string, Market> = {
    open: makeMarket("open", { status: "Open", outcome: null }),
    locked: makeMarket("locked", { status: "Locked", outcome: null }),
    disputed: makeMarket("disputed", { status: "Disputed", outcome: "FighterB" }),
    resolved: makeMarket("resolved", { status: "Resolved", outcome: "FighterA" }),
    draw: makeMarket("draw", { status: "Resolved", outcome: "Draw" }),
    cancelled: makeMarket("cancelled", { status: "Cancelled", outcome: null }),
    noContest: makeMarket("noContest", { status: "Resolved", outcome: "NoContest" }),
  };

  const bets: Bet[] = [
    makeBet("b-open", "open", "FighterA"),
    makeBet("b-locked", "locked", "FighterA"),
    makeBet("b-disputed", "disputed", "FighterA"),
    makeBet("b-won", "resolved", "FighterA", { claimed: true, payout: "35000000" }),
    makeBet("b-lost", "resolved", "FighterB"),
    makeBet("b-draw", "draw", "FighterA"),
    makeBet("b-refund-open", "cancelled", "FighterA", { claimed: false }),
    makeBet("b-refund-claimed", "noContest", "FighterB", { claimed: true }),
    makeBet("b-missing", "unknown", "FighterA"),
  ];

  const ids = (filter: Parameters<typeof filterPortfolioBets>[2]) =>
    filterPortfolioBets(bets, markets, filter).map((b) => b.id);

  it("includes all bets for All", () => {
    expect(ids("All")).toEqual(bets.map((b) => b.id));
  });

  it("includes only Open and Locked markets for Open", () => {
    expect(ids("Open")).toEqual(["b-open", "b-locked"]);
  });

  it("includes won, lost, and refunded bets for Settled", () => {
    expect(ids("Settled")).toEqual([
      "b-won",
      "b-lost",
      "b-draw",
      "b-refund-open",
      "b-refund-claimed",
    ]);
  });

  it("includes only winning bets for Won", () => {
    expect(ids("Won")).toEqual(["b-won"]);
  });

  it("includes settled losing and draw bets for Lost and excludes refundable and pending", () => {
    expect(ids("Lost")).toEqual(["b-lost", "b-draw"]);
  });

  it("includes only unclaimed refunds for Refundable", () => {
    expect(ids("Refundable")).toEqual(["b-refund-open"]);
  });
});

describe("getRealizedReturn", () => {
  const resolved = makeMarket("m1", { status: "Resolved", outcome: "FighterA" });
  const cancelled = makeMarket("m2", { status: "Cancelled", outcome: null });
  const open = makeMarket("m3", { status: "Open", outcome: null });

  it("returns paid for claimed winning bets", () => {
    const bet = makeBet("b1", "m1", "FighterA", { claimed: true, payout: "45000000" });
    expect(getRealizedReturn(bet, resolved)).toEqual({
      kind: "paid",
      amount: BigInt("45000000"),
      label: "Payout claimed",
    });
  });

  it("returns unclaimed for unpaid winning bets with a known payout", () => {
    const bet = makeBet("b2", "m1", "FighterA", { claimed: false, payout: "45000000" });
    expect(getRealizedReturn(bet, resolved)).toEqual({
      kind: "unclaimed",
      amount: BigInt("45000000"),
      label: "Payout not claimed yet",
    });
  });

  it("returns awaiting-payout when a winning payout is missing or invalid", () => {
    const missing = makeBet("b3", "m1", "FighterA", { claimed: false, payout: null });
    const invalid = makeBet("b4", "m1", "FighterA", { claimed: false, payout: "not-a-number" });

    expect(getRealizedReturn(missing, resolved)).toEqual({
      kind: "awaiting-payout",
      amount: null,
      label: "Payout not reported yet",
    });
    expect(getRealizedReturn(invalid, resolved)).toEqual({
      kind: "awaiting-payout",
      amount: null,
      label: "Payout not reported yet",
    });
  });

  it("returns refunded and refund-unclaimed using the original stake", () => {
    const claimed = makeBet("b5", "m2", "FighterA", { amount: "30000000", claimed: true });
    const unclaimed = makeBet("b6", "m2", "FighterA", { amount: "30000000", claimed: false });
    const badAmount = makeBet("b7", "m2", "FighterA", { amount: "bad", claimed: true });

    expect(getRealizedReturn(claimed, cancelled)).toEqual({
      kind: "refunded",
      amount: BigInt("30000000"),
      label: "Refund claimed",
    });
    expect(getRealizedReturn(unclaimed, cancelled)).toEqual({
      kind: "refund-unclaimed",
      amount: BigInt("30000000"),
      label: "Refund not claimed yet",
    });
    expect(getRealizedReturn(badAmount, cancelled)).toEqual({
      kind: "refunded",
      amount: BigInt(0),
      label: "Refund claimed",
    });
  });

  it("distinguishes legitimately zero losing payout from pending null amount", () => {
    const lost = makeBet("b8", "m1", "FighterB");
    const pending = makeBet("b9", "m3", "FighterA");

    expect(getRealizedReturn(lost, resolved)).toEqual({
      kind: "zero",
      amount: BigInt(0),
      label: "Lost, no payout",
    });
    expect(getRealizedReturn(pending, open)).toEqual({
      kind: "pending",
      amount: null,
      label: "Result pending",
    });
  });
});

describe("stroopsToXlm", () => {
  it("formats stroops cleanly with truncation and custom decimal places", () => {
    expect(stroopsToXlm(BigInt(0))).toBe("0.00");
    expect(stroopsToXlm(BigInt("12345678"))).toBe("1.23");
    expect(stroopsToXlm(BigInt("12345678"), 7)).toBe("1.2345678");
    expect(stroopsToXlm(BigInt("12345678"), 0)).toBe("1");
    expect(stroopsToXlm(BigInt("-5000000"))).toBe("-0.50");
  });
});
