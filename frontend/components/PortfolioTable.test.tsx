import { render, screen, fireEvent, within } from "@testing-library/react";
import { PortfolioTable } from "./PortfolioTable";

const mockAddToast = jest.fn();

jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));

// The real ClaimButton needs wallet hooks; these tests only care about the table.
jest.mock("./ClaimButton", () => ({
  ClaimButton: ({ bet, onClaimed }: { bet: { id: string }; onClaimed: (receipt: unknown) => void }) => (
    <button onClick={() => onClaimed({ betId: bet.id })}>claim-{bet.id}</button>
  ),
}));

const fighter = (name: string) => ({ name, record: "10-0", nationality: "USA", weightClass: "Heavyweight" });

const markets = {
  m1: {
    id: "m1",
    fighterA: fighter("Alpha"),
    fighterB: fighter("Bravo"),
    status: "Open",
    outcome: null,
  },
  m2: {
    id: "m2",
    fighterA: fighter("Charlie"),
    fighterB: fighter("Delta"),
    status: "Resolved",
    outcome: "FighterA",
  },
  m3: {
    id: "m3",
    fighterA: fighter("Echo"),
    fighterB: fighter("Foxtrot"),
    status: "Cancelled",
    outcome: null,
  },
} as never;

const makeBet = (
  id: string,
  marketId: string,
  side: "FighterA" | "FighterB",
  overrides: Partial<{
    amount: string;
    claimed: boolean;
    placedAt: string;
    payout: string | null;
  }> = {}
) => ({
  id,
  marketId,
  bettor: "GBETTOR",
  side,
  amount: "10000000",
  placedAt: "2026-01-01T00:00:00Z",
  claimed: false,
  payout: null,
  ...overrides,
});

// b1: open, b2: lost, b3: won and claimed, b4: refundable
const bets = [
  makeBet("b1", "m1", "FighterA", { amount: "30000000", placedAt: "2026-01-03T00:00:00Z" }),
  makeBet("b2", "m2", "FighterB", { amount: "20000000", placedAt: "2026-01-02T00:00:00Z" }),
  makeBet("b3", "m2", "FighterA", { amount: "50000000", claimed: true, placedAt: "2026-01-01T00:00:00Z" }),
  makeBet("b4", "m3", "FighterA", { amount: "10000000", placedAt: "2026-01-04T00:00:00Z" }),
];

function dataRows() {
  return screen.getAllByRole("row").slice(1);
}

describe("PortfolioTable", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("shows an empty state with a link to browse markets", () => {
    render(<PortfolioTable bets={[]} markets={{}} />);

    expect(screen.getByText(/No bets yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse markets" })).toHaveAttribute("href", "/");
  });

  it("lists every bet with its fight name", () => {
    render(<PortfolioTable bets={bets} markets={markets} />);

    expect(dataRows()).toHaveLength(4);
    expect(screen.getByText("Alpha vs Bravo")).toBeInTheDocument();
    expect(screen.getByText("Charlie vs Delta")).toBeInTheDocument();
  });

  it("falls back to the market id when the market is unknown", () => {
    render(<PortfolioTable bets={[makeBet("b9", "unknown-market", "FighterA")]} markets={{}} />);

    expect(screen.getByText("unknown-market")).toBeInTheDocument();
  });

  it("shows Claimed for a claimed bet and Pending for the rest", () => {
    render(<PortfolioTable bets={bets} markets={markets} />);

    expect(screen.getByText("Claimed")).toBeInTheDocument();
    expect(screen.getAllByText("Pending")).toHaveLength(3);
  });

  it("filters to won bets", () => {
    render(<PortfolioTable bets={bets} markets={markets} />);

    fireEvent.click(screen.getByRole("tab", { name: /Won/ }));

    expect(dataRows()).toHaveLength(1);
    expect(screen.getByText("claim-b3")).toBeInTheDocument();
  });

  it("filters to lost bets", () => {
    render(<PortfolioTable bets={bets} markets={markets} />);

    fireEvent.click(screen.getByRole("tab", { name: /Lost/ }));

    expect(dataRows()).toHaveLength(1);
    expect(screen.getByText("claim-b2")).toBeInTheDocument();
  });

  it("filters to refundable bets", () => {
    render(<PortfolioTable bets={bets} markets={markets} />);

    fireEvent.click(screen.getByRole("tab", { name: /Refundable/ }));

    expect(dataRows()).toHaveLength(1);
    expect(screen.getByText("claim-b4")).toBeInTheDocument();
  });

  it("explains an empty filter result", () => {
    render(<PortfolioTable bets={[makeBet("b2", "m2", "FighterB")]} markets={markets} />);

    fireEvent.click(screen.getByRole("tab", { name: /Open/ }));

    expect(screen.getByText(/No bets match the “Open” filter/)).toBeInTheDocument();
  });

  it("sorts by stake ascending on first click and descending on the second", () => {
    render(<PortfolioTable bets={bets} markets={markets} />);
    const stake = screen.getByRole("columnheader", { name: /Stake/ });

    fireEvent.click(stake);
    expect(stake).toHaveTextContent("↑");
    expect(within(dataRows()[0]).getByTestId("stake-b4")).toHaveTextContent("1.00 XLM");

    fireEvent.click(stake);
    expect(stake).toHaveTextContent("↓");
    expect(within(dataRows()[0]).getByTestId("stake-b3")).toHaveTextContent("5.00 XLM");
  });

  it("toasts and notifies the parent after a successful claim", () => {
    const onClaimSuccess = jest.fn();
    render(<PortfolioTable bets={bets} markets={markets} onClaimSuccess={onClaimSuccess} />);

    fireEvent.click(screen.getByText("claim-b1"));

    expect(mockAddToast).toHaveBeenCalledWith("Bet claimed successfully!", "success");
    expect(onClaimSuccess).toHaveBeenCalledTimes(1);
  });

  describe("stake vs realized payout columns (#1685)", () => {
    const richMarkets = {
      open: {
        id: "open",
        fighterA: fighter("OpenA"),
        fighterB: fighter("OpenB"),
        status: "Open",
        outcome: null,
      },
      resolved: {
        id: "resolved",
        fighterA: fighter("ResA"),
        fighterB: fighter("ResB"),
        status: "Resolved",
        outcome: "FighterA",
      },
      cancelled: {
        id: "cancelled",
        fighterA: fighter("CanA"),
        fighterB: fighter("CanB"),
        status: "Cancelled",
        outcome: null,
      },
      noContest: {
        id: "noContest",
        fighterA: fighter("NcA"),
        fighterB: fighter("NcB"),
        status: "Resolved",
        outcome: "NoContest",
      },
    } as never;

    const richBets = [
      makeBet("paid", "resolved", "FighterA", {
        amount: "20000000",
        claimed: true,
        payout: "42000000",
        placedAt: "2026-01-07T00:00:00Z",
      }),
      makeBet("unpaid", "resolved", "FighterA", {
        amount: "30000000",
        claimed: false,
        payout: "65000000",
        placedAt: "2026-01-06T00:00:00Z",
      }),
      makeBet("awaiting", "resolved", "FighterA", {
        amount: "10000000",
        claimed: false,
        payout: null,
        placedAt: "2026-01-05T00:00:00Z",
      }),
      makeBet("refunded", "cancelled", "FighterA", {
        amount: "40000000",
        claimed: true,
        placedAt: "2026-01-04T00:00:00Z",
      }),
      makeBet("refund-open", "noContest", "FighterB", {
        amount: "25000000",
        claimed: false,
        placedAt: "2026-01-03T00:00:00Z",
      }),
      makeBet("lost-zero", "resolved", "FighterB", {
        amount: "15000000",
        claimed: false,
        payout: null,
        placedAt: "2026-01-02T00:00:00Z",
      }),
      makeBet("pending", "open", "FighterA", {
        amount: "50000000",
        claimed: false,
        payout: null,
        placedAt: "2026-01-01T00:00:00Z",
      }),
    ];

    it("renders separate Stake and Realized payout / refund columns for every state", () => {
      render(<PortfolioTable bets={richBets} markets={richMarkets} />);

      expect(screen.getByRole("columnheader", { name: /^Stake/ })).toBeInTheDocument();
      expect(
        screen.getByRole("columnheader", { name: /Realized payout \/ refund/ })
      ).toBeInTheDocument();

      expect(screen.getByTestId("stake-paid")).toHaveTextContent("2.00 XLM");
      expect(screen.getByTestId("realized-paid")).toHaveAttribute("data-kind", "paid");
      expect(screen.getByTestId("realized-paid")).toHaveTextContent("4.20 XLM");
      expect(screen.getByTestId("realized-paid")).toHaveTextContent("Payout claimed");

      expect(screen.getByTestId("stake-unpaid")).toHaveTextContent("3.00 XLM");
      expect(screen.getByTestId("realized-unpaid")).toHaveAttribute("data-kind", "unclaimed");
      expect(screen.getByTestId("realized-unpaid")).toHaveTextContent("6.50 XLM");
      expect(screen.getByTestId("realized-unpaid")).toHaveTextContent("Payout not claimed yet");

      expect(screen.getByTestId("stake-awaiting")).toHaveTextContent("1.00 XLM");
      expect(screen.getByTestId("realized-awaiting")).toHaveAttribute(
        "data-kind",
        "awaiting-payout"
      );
      expect(screen.getByTestId("realized-awaiting")).toHaveTextContent("—");
      expect(screen.getByTestId("realized-awaiting")).toHaveTextContent("Payout not reported yet");

      expect(screen.getByTestId("stake-refunded")).toHaveTextContent("4.00 XLM");
      expect(screen.getByTestId("realized-refunded")).toHaveAttribute("data-kind", "refunded");
      expect(screen.getByTestId("realized-refunded")).toHaveTextContent("4.00 XLM");
      expect(screen.getByTestId("realized-refunded")).toHaveTextContent("Refund claimed");

      expect(screen.getByTestId("stake-refund-open")).toHaveTextContent("2.50 XLM");
      expect(screen.getByTestId("realized-refund-open")).toHaveAttribute(
        "data-kind",
        "refund-unclaimed"
      );
      expect(screen.getByTestId("realized-refund-open")).toHaveTextContent("2.50 XLM");
      expect(screen.getByTestId("realized-refund-open")).toHaveTextContent(
        "Refund not claimed yet"
      );

      expect(screen.getByTestId("stake-lost-zero")).toHaveTextContent("1.50 XLM");
      expect(screen.getByTestId("realized-lost-zero")).toHaveAttribute("data-kind", "zero");
      expect(screen.getByTestId("realized-lost-zero")).toHaveTextContent("0.00 XLM");
      expect(screen.getByTestId("realized-lost-zero")).toHaveTextContent("Lost, no payout");

      expect(screen.getByTestId("stake-pending")).toHaveTextContent("5.00 XLM");
      expect(screen.getByTestId("realized-pending")).toHaveAttribute("data-kind", "pending");
      expect(screen.getByTestId("realized-pending")).toHaveTextContent("—");
      expect(screen.getByTestId("realized-pending")).toHaveTextContent("Result pending");
    });

    it("sorts unknown realized payouts below confirmed zero payouts", () => {
      render(<PortfolioTable bets={richBets} markets={richMarkets} />);
      const payoutHeader = screen.getByRole("columnheader", { name: /Realized payout \/ refund/ });

      fireEvent.click(payoutHeader);
      expect(payoutHeader).toHaveAttribute("aria-sort", "ascending");
      const ascIds = dataRows().map((r) => r.getAttribute("data-bet-id"));
      expect(ascIds.indexOf("pending")).toBeLessThan(ascIds.indexOf("lost-zero"));
      expect(ascIds.indexOf("awaiting")).toBeLessThan(ascIds.indexOf("lost-zero"));
      expect(ascIds.indexOf("lost-zero")).toBeLessThan(ascIds.indexOf("paid"));
    });
  });

  describe("losing-position filter (#1684)", () => {
    const filterMarkets = {
      resolved: {
        id: "resolved",
        fighterA: fighter("Alpha"),
        fighterB: fighter("Bravo"),
        status: "Resolved",
        outcome: "FighterA",
      },
      cancelled: {
        id: "cancelled",
        fighterA: fighter("CanA"),
        fighterB: fighter("CanB"),
        status: "Cancelled",
        outcome: null,
      },
      noContest: {
        id: "noContest",
        fighterA: fighter("NcA"),
        fighterB: fighter("NcB"),
        status: "Resolved",
        outcome: "NoContest",
      },
      disputed: {
        id: "disputed",
        fighterA: fighter("DisA"),
        fighterB: fighter("DisB"),
        status: "Disputed",
        outcome: "FighterA",
      },
      open: {
        id: "open",
        fighterA: fighter("OpenA"),
        fighterB: fighter("OpenB"),
        status: "Open",
        outcome: null,
      },
    } as never;

    const filterBets = [
      makeBet("settled-loss", "resolved", "FighterB"),
      makeBet("refund-cancelled", "cancelled", "FighterA"),
      makeBet("refund-nc", "noContest", "FighterB"),
      makeBet("pending-disputed", "disputed", "FighterB"),
      makeBet("pending-open", "open", "FighterA"),
    ];

    it("includes settled losses and excludes refundable and still-pending positions", () => {
      render(<PortfolioTable bets={filterBets} markets={filterMarkets} />);

      fireEvent.click(screen.getByRole("tab", { name: /Lost/ }));

      const visibleIds = dataRows().map((r) => r.getAttribute("data-bet-id"));
      expect(visibleIds).toEqual(["settled-loss"]);
    });

    it("supports controlled filter state via props", () => {
      const onFilterChange = jest.fn();
      render(
        <PortfolioTable
          bets={filterBets}
          markets={filterMarkets}
          filter="Lost"
          onFilterChange={onFilterChange}
        />
      );

      expect(screen.getByRole("tab", { name: /Lost/ })).toHaveAttribute("aria-selected", "true");
      expect(dataRows().map((r) => r.getAttribute("data-bet-id"))).toEqual(["settled-loss"]);

      fireEvent.click(screen.getByRole("tab", { name: /Open/ }));
      expect(onFilterChange).toHaveBeenCalledWith("Open");
    });
  });

  describe("filter-matched CSV export (#1686)", () => {
    function csvBetIds(csv: string): string[] {
      return csv
        .split("\n")
        .slice(1)
        .map((line) => line.split(",")[0]?.replace(/^"|"$/g, "") ?? "");
    }

    it("exports the exact visible rows and updates scope text for All, Open, and Settled", () => {
      const onExportCsv = jest.fn();
      render(<PortfolioTable bets={bets} markets={markets} onExportCsv={onExportCsv} />);

      const exportBtn = screen.getByRole("button", { name: /Export CSV/ });
      expect(exportBtn).toHaveAttribute("aria-describedby", "portfolio-export-scope");

      // All
      expect(screen.getByText(/Exports 4 rows: all loaded positions/)).toBeInTheDocument();
      fireEvent.click(exportBtn);
      expect(onExportCsv).toHaveBeenLastCalledWith(
        expect.any(String),
        "boxmeout-positions.csv"
      );
      expect(csvBetIds(onExportCsv.mock.calls[0][0])).toEqual(
        dataRows().map((r) => r.getAttribute("data-bet-id"))
      );

      // Open
      fireEvent.click(screen.getByRole("tab", { name: /Open/ }));
      expect(
        screen.getByText(/Exports 1 row: open positions \(betting open or locked\)/)
      ).toBeInTheDocument();
      fireEvent.click(exportBtn);
      expect(onExportCsv).toHaveBeenLastCalledWith(
        expect.any(String),
        "boxmeout-positions-open.csv"
      );
      expect(csvBetIds(onExportCsv.mock.calls[1][0])).toEqual(
        dataRows().map((r) => r.getAttribute("data-bet-id"))
      );

      // Settled
      fireEvent.click(screen.getByRole("tab", { name: /Settled/ }));
      expect(
        screen.getByText(/Exports 3 rows: settled positions \(won, lost or refunded\)/)
      ).toBeInTheDocument();
      fireEvent.click(exportBtn);
      expect(onExportCsv).toHaveBeenLastCalledWith(
        expect.any(String),
        "boxmeout-positions-settled.csv"
      );
      expect(csvBetIds(onExportCsv.mock.calls[2][0])).toEqual(
        dataRows().map((r) => r.getAttribute("data-bet-id"))
      );
    });

    it("disables Export CSV when the active filter matches no rows", () => {
      render(<PortfolioTable bets={[makeBet("b2", "m2", "FighterB")]} markets={markets} />);

      fireEvent.click(screen.getByRole("tab", { name: /Open/ }));

      expect(screen.getByRole("button", { name: /Export CSV/ })).toBeDisabled();
      expect(
        screen.getByText(/Exports 0 rows: open positions \(betting open or locked\)/)
      ).toBeInTheDocument();
    });
  });
});
