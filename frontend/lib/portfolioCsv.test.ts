import type { Bet, Market } from "./api";
import {
  PORTFOLIO_CSV_HEADER,
  buildPortfolioCsv,
  escapeCsvCell,
  portfolioCsvRow,
} from "./portfolioCsv";
import { filterPortfolioBets } from "./portfolioPositions";

const fighter = (name: string) => ({
  name,
  record: "10-0",
  nationality: "USA",
  weightClass: "Heavyweight",
});

const markets: Record<string, Market> = {
  m1: {
    id: "m1",
    contractAddress: "Cm1",
    fighterA: fighter('Alpha "The Ace"'),
    fighterB: fighter("Bravo"),
    scheduledAt: "2026-12-01T20:00:00Z",
    bettingEndsAt: "2026-12-01T19:00:00Z",
    status: "Resolved",
    outcome: "FighterA",
    poolA: "100000000",
    poolB: "100000000",
    totalPool: "200000000",
    oracleAddress: "GORACLE",
    createdBy: "GCREATOR",
  },
  m2: {
    id: "m2",
    contractAddress: "Cm2",
    fighterA: fighter("=SUM(A1)"),
    fighterB: fighter("Delta"),
    scheduledAt: "2026-12-02T20:00:00Z",
    bettingEndsAt: "2026-12-02T19:00:00Z",
    status: "Open",
    outcome: null,
    poolA: "50000000",
    poolB: "50000000",
    totalPool: "100000000",
    oracleAddress: "GORACLE",
    createdBy: "GCREATOR",
  },
};

const bets: Bet[] = [
  {
    id: "b1",
    marketId: "m1",
    bettor: "GBETTOR",
    side: "FighterA",
    amount: "20000000",
    placedAt: "2026-01-01T12:00:00Z",
    claimed: true,
    payout: "35000000",
  },
  {
    id: "b2",
    marketId: "m1",
    bettor: "GBETTOR",
    side: "FighterB",
    amount: "15000000",
    placedAt: "2026-01-02T12:00:00Z",
    claimed: false,
    payout: null,
  },
  {
    id: "b3",
    marketId: "m2",
    bettor: "GBETTOR",
    side: "FighterA",
    amount: "10000000",
    placedAt: "not-a-date",
    claimed: false,
    payout: null,
  },
];

describe("escapeCsvCell", () => {
  it("quotes values and doubles embedded quotes", () => {
    expect(escapeCsvCell('Alpha "The Ace"')).toBe('"Alpha ""The Ace"""');
  });

  it("prefixes spreadsheet formula triggers with an apostrophe", () => {
    expect(escapeCsvCell("=1+1")).toBe('"\'=1+1"');
    expect(escapeCsvCell("+cmd")).toBe('"\'+cmd"');
    expect(escapeCsvCell("-10")).toBe('"\'-10"');
    expect(escapeCsvCell("@SUM")).toBe('"\'@SUM"');
    expect(escapeCsvCell("\tfoo")).toBe('"\'\tfoo"');
    expect(escapeCsvCell("\rbar")).toBe('"\'\rbar"');
  });
});

describe("portfolioCsvRow", () => {
  it("writes stake and confirmed realized payout separately for claimed wins", () => {
    expect(portfolioCsvRow(bets[0]!, markets.m1)).toEqual([
      "b1",
      "m1",
      'Alpha "The Ace" vs Bravo',
      "FighterA",
      "2.0000000",
      "won",
      "3.5000000",
      "Payout claimed",
      "2026-01-01T12:00:00.000Z",
    ]);
  });

  it("writes 0.0000000 for settled losses and blank for pending returns", () => {
    const lost = portfolioCsvRow(bets[1]!, markets.m1);
    expect(lost[4]).toBe("1.5000000");
    expect(lost[5]).toBe("lost");
    expect(lost[6]).toBe("0.0000000");
    expect(lost[7]).toBe("Lost, no payout");

    const pending = portfolioCsvRow(bets[2]!, markets.m2);
    expect(pending[4]).toBe("1.0000000");
    expect(pending[5]).toBe("pending");
    expect(pending[6]).toBe("");
    expect(pending[7]).toBe("Result pending");
    expect(pending[8]).toBe("not-a-date");
  });

  it("handles missing markets gracefully", () => {
    const row = portfolioCsvRow(bets[0]!, undefined);
    expect(row[2]).toBe("");
    expect(row[5]).toBe("pending");
    expect(row[6]).toBe("");
  });
});

describe("buildPortfolioCsv", () => {
  it("builds header plus only the supplied filtered rows in order", () => {
    const settled = filterPortfolioBets(bets, markets, "Settled");
    const lines = buildPortfolioCsv(settled, markets).split("\n");

    expect(lines[0]).toBe(PORTFOLIO_CSV_HEADER.map(escapeCsvCell).join(","));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"b1"');
    expect(lines[2]).toContain('"b2"');
  });

  it("escapes formula injection in fighter names", () => {
    const open = filterPortfolioBets(bets, markets, "Open");
    const lines = buildPortfolioCsv(open, markets).split("\n");

    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"\'=SUM(A1) vs Delta"');
  });
});
