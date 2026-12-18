import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BettingInterface } from "./BettingInterface";
import type { Market } from "@/lib/api";

jest.mock("@/hooks/usePlaceBet", () => ({
  usePlaceBet: () => ({ placeBet: jest.fn(), isLoading: false }),
}));
jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ addToast: jest.fn() }),
}));

const market = (poolA: string, poolB: string): Market => ({
  id: "m1",
  contractAddress: "CA1",
  fighterA: { name: "Alice", record: "1-0", nationality: "USA", weightClass: "LW" },
  fighterB: { name: "Bob", record: "1-0", nationality: "CAN", weightClass: "LW" },
  scheduledAt: "2099-07-15T20:00:00Z",
  bettingEndsAt: "2099-07-14T20:00:00Z",
  status: "Open",
  outcome: null,
  poolA,
  poolB,
  totalPool: "0",
  oracleAddress: "ORA",
  createdBy: "x",
});

const firstPanel = () => screen.getAllByTestId("pool-shares")[0];

describe("BettingInterface pool shares (#1690)", () => {
  it("shows the current split and prompts for input before an estimate exists", () => {
    // 60 XLM vs 40 XLM
    render(<BettingInterface market={market("600000000", "400000000")} onBetPlaced={jest.fn()} />);
    const panel = within(firstPanel());
    expect(panel.getByTestId("pool-current")).toHaveTextContent("Alice 60.0% · Bob 40.0%");
    expect(panel.getByTestId("pool-after")).toHaveTextContent(/pick a fighter and enter a stake/i);
    expect(panel.getByText(/\(estimate\)/i)).toBeInTheDocument();
  });

  it("shows an estimated post-bet split once a side and stake are chosen", async () => {
    const user = userEvent.setup();
    render(<BettingInterface market={market("600000000", "400000000")} onBetPlaced={jest.fn()} />);

    await user.click(screen.getAllByRole("button", { name: /Bob/ })[0]);
    await user.type(screen.getAllByLabelText(/amount \(xlm\)/i)[0], "100");

    // 60 vs 140 → 30% / 70%, after the shared input debounce
    await waitFor(() =>
      expect(within(firstPanel()).getByTestId("pool-after")).toHaveTextContent(
        "≈ Alice 30.0% · Bob 70.0%"
      )
    );
    expect(firstPanel()).not.toHaveTextContent("NaN");
  });

  it("handles empty pools without NaN", () => {
    render(<BettingInterface market={market("0", "0")} onBetPlaced={jest.fn()} />);
    expect(within(firstPanel()).getByTestId("pool-current")).toHaveTextContent(/no bets yet/i);
    expect(firstPanel()).not.toHaveTextContent("NaN");
  });

  it("marks the split unavailable when pool data can't be read", () => {
    render(<BettingInterface market={market("n/a", "0")} onBetPlaced={jest.fn()} />);
    const panel = within(firstPanel());
    expect(panel.getByTestId("pool-current")).toHaveTextContent(/unavailable/i);
    expect(panel.getByTestId("pool-after")).toHaveTextContent(/unavailable/i);
  });
});
