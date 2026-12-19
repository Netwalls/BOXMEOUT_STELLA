import { render, screen, fireEvent, within } from "@testing-library/react";
import { PortfolioTable } from "./PortfolioTable";
import type { Bet, Market } from "@/lib/api";
import { buildPortfolioCsv, escapeCsvCell } from "@/lib/portfolioCsv";
import { filterPortfolioBets, getPositionResult } from "@/lib/portfolioPositions";

jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ addToast: jest.fn() }),
}));
jest.mock("./ClaimButton", () => ({
  ClaimButton: () => <span>claim</span>,
}));

const fighter = (name: string) => ({ name, record: "1-0", nationality: "USA", weightClass: "LW" });
const market = (id: string, status: Market["status"], outcome: Market["outcome"]): Market => ({
  id,
  contractAddress: id,
  fighterA: fighter(`${id}-A`),
  fighterB: fighter(`${id}-B`),
  scheduledAt: "2026-07-01T00:00:00Z",
  bettingEndsAt: "2026-06-30T00:00:00Z",
  status,
  outcome,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "",
  createdBy: "",
});

const MARKETS: Record<string, Market> = {
  open: market("open", "Open", null),
  locked: market("locked", "Locked", null),
  wonA: market("wonA", "Resolved", "FighterA"),
  draw: market("draw", "Resolved", "Draw"),
  cancelled: market("cancelled", "Cancelled", null),
  nc: market("nc", "Resolved", "NoContest"),
  disputed: market("disputed", "Disputed", "FighterA"),
};

const bet = (id: string, marketId: string, side: Bet["side"], extra: Partial<Bet> = {}): Bet => ({
  id,
  marketId,
  bettor: "G",
  side,
  amount: "20000000", // 2 XLM
  placedAt: `2026-01-${id.slice(1).padStart(2, "0")}T00:00:00Z`,
  claimed: false,
  payout: null,
  ...extra,
});

const BETS: Bet[] = [
  bet("b1", "open", "FighterA"), // pending (open)
  bet("b2", "locked", "FighterB"), // pending (locked)
  bet("b3", "wonA", "FighterA", { payout: "55000000", claimed: true }), // won, claimed
  bet("b4", "wonA", "FighterA", { payout: "45000000" }), // won, unpaid
  bet("b5", "wonA", "FighterB"), // settled loss
  bet("b6", "draw", "FighterA"), // settled loss (draw, no refund)
  bet("b7", "cancelled", "FighterB"), // refundable
  bet("b8", "nc", "FighterA", { claimed: true }), // refunded
  bet("b9", "disputed", "FighterA"), // pending (disputed)
];

const visibleIds = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.getAttribute("data-bet-id"));

const csvIds = (csv: string) =>
  csv
    .split("\n")
    .slice(1)
    .map((line) => JSON.parse(line.split(",")[0]!) as string);

// ─── #1685 ────────────────────────────────────────────────────────────────────

describe("stake vs. realized payout (#1685)", () => {
  beforeEach(() => render(<PortfolioTable bets={BETS} markets={MARKETS} />));

  const realized = (id: string) => screen.getByTestId(`realized-${id}`);

  it("labels the stake and realized payout columns separately", () => {
    expect(screen.getByRole("columnheader", { name: /^Stake/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Realized payout \/ refund/ })).toBeInTheDocument();
    expect(screen.getByTestId("stake-b3")).toHaveTextContent("2.00 XLM");
  });

  it("shows a claimed payout", () => {
    expect(realized("b3")).toHaveAttribute("data-kind", "paid");
    expect(realized("b3")).toHaveTextContent("5.50 XLM");
    expect(realized("b3")).toHaveTextContent("Payout claimed");
  });

  it("shows an unpaid (unclaimed) payout", () => {
    expect(realized("b4")).toHaveAttribute("data-kind", "unclaimed");
    expect(realized("b4")).toHaveTextContent("4.50 XLM");
    expect(realized("b4")).toHaveTextContent("Payout not claimed yet");
  });

  it("shows refunds as the stake, claimed or not", () => {
    expect(realized("b8")).toHaveAttribute("data-kind", "refunded");
    expect(realized("b8")).toHaveTextContent("2.00 XLM");
    expect(realized("b8")).toHaveTextContent("Refund claimed");
    expect(realized("b7")).toHaveAttribute("data-kind", "refund-unclaimed");
    expect(realized("b7")).toHaveTextContent("Refund not claimed yet");
  });

  it("shows a settled loss as a real zero, distinct from a pending result", () => {
    expect(realized("b5")).toHaveAttribute("data-kind", "zero");
    expect(realized("b5")).toHaveTextContent("0.00 XLM");
    expect(realized("b5")).toHaveTextContent("Lost, no payout");

    expect(realized("b1")).toHaveAttribute("data-kind", "pending");
    expect(realized("b1")).toHaveTextContent("—");
    expect(realized("b1")).toHaveTextContent("Result pending");
    expect(realized("b1")).not.toHaveTextContent("0.00");
  });
});

// ─── #1684 ────────────────────────────────────────────────────────────────────

describe("losing-position filter (#1684)", () => {
  it("derives results from the canonical outcome and bet side", () => {
    expect(getPositionResult(BETS[4]!, MARKETS.wonA)).toBe("lost"); // other fighter won
    expect(getPositionResult(BETS[6]!, MARKETS.cancelled)).toBe("refund");
    expect(getPositionResult(BETS[0]!, MARKETS.open)).toBe("pending");
    expect(getPositionResult(BETS[8]!, MARKETS.disputed)).toBe("pending");
    expect(getPositionResult(BETS[0]!, undefined)).toBe("pending");
  });

  it("shows only settled losing bets, excluding refundable and pending ones", () => {
    render(<PortfolioTable bets={BETS} markets={MARKETS} />);
    fireEvent.click(screen.getByRole("tab", { name: /Lost/ }));

    expect(visibleIds()).toEqual(expect.arrayContaining(["b5", "b6"]));
    expect(visibleIds()).toHaveLength(2);
    // refundable (b7, b8) and pending (b1, b2, b9) are excluded
    for (const id of ["b7", "b8", "b1", "b2", "b9"]) expect(visibleIds()).not.toContain(id);
  });

  it("shows a count on the Lost tab", () => {
    render(<PortfolioTable bets={BETS} markets={MARKETS} />);
    expect(within(screen.getByRole("tab", { name: /Lost/ })).getByText("2")).toBeInTheDocument();
  });

  it("reports the active filter to a controlling parent", () => {
    const onFilterChange = jest.fn();
    render(
      <PortfolioTable bets={BETS} markets={MARKETS} filter="All" onFilterChange={onFilterChange} />
    );
    fireEvent.click(screen.getByRole("tab", { name: /Lost/ }));
    expect(onFilterChange).toHaveBeenCalledWith("Lost");
  });
});

// ─── #1686 ────────────────────────────────────────────────────────────────────

describe("CSV export matches the active tab (#1686)", () => {
  it.each([
    ["All", 9, /all loaded positions/],
    ["Open", 2, /open positions/],
    ["Settled", 6, /settled positions \(won, lost or refunded\)/],
    ["Lost", 2, /settled losing positions/],
  ] as const)("exports exactly the visible rows for %s", (tab, count, scope) => {
    const onExportCsv = jest.fn();
    render(<PortfolioTable bets={BETS} markets={MARKETS} onExportCsv={onExportCsv} />);
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${tab}`) }));

    expect(screen.getByText(new RegExp(`Exports ${count} rows?:`))).toHaveTextContent(scope);

    fireEvent.click(screen.getByRole("button", { name: /export csv/i }));
    const [csv, filename] = onExportCsv.mock.calls[0]!;

    expect(csvIds(csv)).toEqual(visibleIds()); // same rows, same order
    expect(csvIds(csv)).toHaveLength(count);
    expect(filename).toBe(tab === "All" ? "boxmeout-positions.csv" : `boxmeout-positions-${tab.toLowerCase()}.csv`);
  });

  it("follows the table's sort order", () => {
    const onExportCsv = jest.fn();
    render(<PortfolioTable bets={BETS} markets={MARKETS} onExportCsv={onExportCsv} />);
    fireEvent.click(screen.getByRole("columnheader", { name: /Date/ })); // ascending
    fireEvent.click(screen.getByRole("button", { name: /export csv/i }));
    expect(csvIds(onExportCsv.mock.calls[0]![0])).toEqual(BETS.map((b) => b.id));
  });

  it("disables export when the filter has no rows", () => {
    render(<PortfolioTable bets={[BETS[0]!]} markets={MARKETS} onExportCsv={jest.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /Lost/ }));
    expect(screen.getByRole("button", { name: /export csv/i })).toBeDisabled();
    expect(screen.getByText(/Exports 0 rows/)).toBeInTheDocument();
  });

  it("writes separate stake and realized columns with exact amounts", () => {
    const csv = buildPortfolioCsv(filterPortfolioBets(BETS, MARKETS, "Settled"), MARKETS);
    const [header, first] = csv.split("\n");
    expect(header).toContain('"Stake (XLM)","Result","Realized payout/refund (XLM)","Payout status"');
    expect(first).toContain('"2.0000000","won","5.5000000","Payout claimed"');
    expect(csv).toContain('"2.0000000","lost","0.0000000","Lost, no payout"');
  });

  it("escapes quotes and neutralises formula-looking cells", () => {
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(escapeCsvCell("@cmd")).toBe(`"'@cmd"`);
    expect(escapeCsvCell("2.0000000")).toBe('"2.0000000"');
  });
});
