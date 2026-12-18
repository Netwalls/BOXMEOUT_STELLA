import React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BettingInterface, PendingIndexingNotice } from "./BettingInterface";
import type { Market } from "@/lib/api";
import type { PendingIndexedBet } from "@/hooks/useMarketBets";

const TX = "ab".repeat(32);

const mockPlaceBet = jest.fn();
const mockTrackPendingBet = jest.fn();
let mockPending: PendingIndexedBet[] = [];

jest.mock("@/hooks/usePlaceBet", () => ({
  usePlaceBet: () => ({ placeBet: mockPlaceBet, isLoading: false, error: null }),
}));
jest.mock("@/hooks/useMarketBets", () => ({
  useMarketBets: () => ({ pendingIndexing: mockPending, trackPendingBet: mockTrackPendingBet }),
}));
jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ addToast: jest.fn() }),
}));
// Keep the amount field trivial so the test is about indexing, not input parsing.
jest.mock("./BetAmountInput", () => ({
  BetAmountInput: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input aria-label="Amount" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const market: Market = {
  id: "market-1",
  contractAddress: "CA1",
  fighterA: { name: "Alice", record: "1-0", nationality: "USA", weightClass: "HW" },
  fighterB: { name: "Bob", record: "1-0", nationality: "USA", weightClass: "HW" },
  scheduledAt: "2026-07-15T20:00:00Z",
  bettingEndsAt: "2026-07-14T20:00:00Z",
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "ORA",
  createdBy: "me",
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPending = [];
});

describe("PendingIndexingNotice", () => {
  it("renders nothing when no bets are pending", () => {
    const { container } = render(<PendingIndexingNotice pending={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the delayed message with the original transaction reference", () => {
    render(<PendingIndexingNotice pending={[{ txHash: TX, confirmedAt: 0, stage: "delayed" }]} />);
    const notice = screen.getByRole("status", { name: /bets awaiting indexing/i });
    expect(notice).toHaveTextContent(/waiting for it to appear/i);
    const ref = within(notice).getByTestId("pending-tx-ref");
    expect(ref).toHaveAttribute("data-tx-hash", TX);
    expect(ref).toHaveAttribute("href", expect.stringContaining(`/tx/${TX}`));
    expect(ref).toHaveTextContent(TX); // full hash available to screen readers
  });

  it("shows the prolonged message and still keeps the same reference", () => {
    render(<PendingIndexingNotice pending={[{ txHash: TX, confirmedAt: 0, stage: "prolonged" }]} />);
    expect(screen.getByText(/taking longer than usual/i)).toBeInTheDocument();
    expect(screen.getByTestId("pending-tx-ref")).toHaveAttribute("data-tx-hash", TX);
  });
});

describe("BettingInterface pending indexing", () => {
  it("registers the confirmed tx for indexing tracking after a successful bet", async () => {
    const user = userEvent.setup();
    const bet = {
      id: TX,
      marketId: market.id,
      bettor: "G",
      side: "FighterA" as const,
      amount: "10000000",
      placedAt: "2026-07-01T00:00:00Z",
      claimed: false,
      payout: null,
    };
    mockPlaceBet.mockResolvedValue(bet);
    const onBetPlaced = jest.fn();

    render(<BettingInterface market={market} onBetPlaced={onBetPlaced} />);
    // jsdom ignores the responsive classes, so the desktop form is the first match.
    await user.click(screen.getAllByRole("button", { name: "Bet on Alice" })[0]!);
    await user.type(screen.getAllByLabelText("Amount")[0]!, "1");
    await user.click(screen.getAllByRole("button", { name: "Confirm Bet" })[0]!);

    expect(mockTrackPendingBet).toHaveBeenCalledWith(TX);
    expect(onBetPlaced).toHaveBeenCalledWith(bet);
  });

  it("does not register anything when the bet fails", async () => {
    const user = userEvent.setup();
    mockPlaceBet.mockRejectedValue(new Error("rejected"));

    render(<BettingInterface market={market} onBetPlaced={jest.fn()} />);
    await user.click(screen.getAllByRole("button", { name: "Bet on Alice" })[0]!);
    await user.type(screen.getAllByLabelText("Amount")[0]!, "1");
    await user.click(screen.getAllByRole("button", { name: "Confirm Bet" })[0]!);

    expect(mockTrackPendingBet).not.toHaveBeenCalled();
  });

  it("renders the pending notice from the hook state", () => {
    mockPending = [{ txHash: TX, confirmedAt: 0, stage: "delayed" }];
    render(<BettingInterface market={market} onBetPlaced={jest.fn()} />);
    expect(screen.getAllByTestId("pending-indexing").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("pending-tx-ref")[0]).toHaveAttribute("data-tx-hash", TX);
  });

  it("removes the notice once the hook reports the bet as indexed", () => {
    mockPending = [{ txHash: TX, confirmedAt: 0, stage: "prolonged" }];
    const { rerender } = render(<BettingInterface market={market} onBetPlaced={jest.fn()} />);
    expect(screen.getAllByTestId("pending-indexing").length).toBeGreaterThan(0);

    mockPending = [];
    rerender(<BettingInterface market={market} onBetPlaced={jest.fn()} />);
    expect(screen.queryByTestId("pending-indexing")).not.toBeInTheDocument();
  });
});
