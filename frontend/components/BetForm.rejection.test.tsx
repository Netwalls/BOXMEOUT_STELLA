import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BetForm } from "./BetForm";
import { UserRejectedError } from "@/lib/errors";
import type { Market } from "@/lib/api";

const mockPlaceBet = jest.fn();
const mockOnBetPlaced = jest.fn();

jest.mock("@/hooks/usePlaceBet", () => ({
  usePlaceBet: () => ({ placeBet: mockPlaceBet, isLoading: false, error: null, wasRejected: false }),
}));
jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({ address: "GBETTOR" }),
}));

const market: Market = {
  id: "m1",
  contractAddress: "m1",
  fighterA: { name: "Alpha", record: "", nationality: "", weightClass: "HW" },
  fighterB: { name: "Bravo", record: "", nationality: "", weightClass: "HW" },
  scheduledAt: "2099-07-02T12:00:00Z",
  bettingEndsAt: "2099-07-01T12:00:00Z",
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "",
  createdBy: "",
};

const bet = {
  id: "tx-ok",
  marketId: "m1",
  bettor: "GBETTOR",
  side: "FighterB" as const,
  amount: "75000000",
  placedAt: "2099-01-01T00:00:00Z",
  claimed: false,
  payout: null,
};

const amountInput = () => screen.getByLabelText("Amount (XLM)");

function fillDraft() {
  fireEvent.click(screen.getByRole("button", { name: "Bet on Bravo" }));
  fireEvent.change(amountInput(), { target: { value: "7.5" } });
}

beforeEach(() => {
  mockPlaceBet.mockReset();
  mockOnBetPlaced.mockReset();
});

describe("BetForm wallet decline (#1693)", () => {
  it("keeps the stake and pick, shows the reason, and offers a retry", async () => {
    mockPlaceBet.mockRejectedValueOnce(new UserRejectedError("User declined access"));
    render(<BetForm market={market} onBetPlaced={mockOnBetPlaced} />);
    fillDraft();

    fireEvent.click(screen.getByRole("button", { name: "Confirm Bet" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/signature declined/i);
    expect(alert).toHaveTextContent("Reason: User declined access");
    expect(alert).toHaveTextContent(/pick and stake are saved/i);

    // Draft intact
    expect(amountInput()).toHaveValue(7.5);
    expect(screen.getByRole("button", { name: "Bet on Bravo" })).toHaveAttribute("aria-pressed", "true");
    // No failure modal for a deliberate decline
    expect(screen.queryByText("Transaction Failed")).not.toBeInTheDocument();
    expect(mockOnBetPlaced).not.toHaveBeenCalled();

    // Ready for an immediate retry
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry).toBeEnabled();
  });

  it("treats a raw wallet decline message the same way", async () => {
    mockPlaceBet.mockRejectedValueOnce(new Error("Request rejected by user"));
    render(<BetForm market={market} />);
    fillDraft();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Bet" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Request rejected by user");
    expect(amountInput()).toHaveValue(7.5);
  });

  it("retries with the same draft and clears it only after success", async () => {
    mockPlaceBet
      .mockRejectedValueOnce(new UserRejectedError("User rejected the transaction"))
      .mockResolvedValueOnce(bet);
    render(<BetForm market={market} onBetPlaced={mockOnBetPlaced} />);
    fillDraft();

    fireEvent.click(screen.getByRole("button", { name: "Confirm Bet" }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(mockPlaceBet).toHaveBeenNthCalledWith(1, "FighterB", BigInt(75000000));
    expect(mockPlaceBet).toHaveBeenNthCalledWith(2, "FighterB", BigInt(75000000));
    await waitFor(() => expect(mockOnBetPlaced).toHaveBeenCalledWith(bet));

    // Successful completion is the single point where the draft is cleared.
    expect(amountInput()).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Bet on Bravo" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/signature declined/i)).not.toBeInTheDocument();
  });

  it("clears the decline message when the draft is revised", async () => {
    mockPlaceBet.mockRejectedValueOnce(new UserRejectedError("User declined"));
    render(<BetForm market={market} />);
    fillDraft();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Bet" }));
    await screen.findByRole("alert");

    fireEvent.change(amountInput(), { target: { value: "8" } });

    expect(screen.queryByText(/signature declined/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm Bet" })).toBeEnabled();
  });

  it("still uses the failure modal for genuine errors and keeps the draft", async () => {
    mockPlaceBet.mockRejectedValueOnce(new Error("Transaction simulation failed"));
    render(<BetForm market={market} />);
    fillDraft();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Bet" }));

    await waitFor(() => expect(screen.getByText("Transaction Failed")).toBeInTheDocument());
    expect(screen.queryByText(/signature declined/i)).not.toBeInTheDocument();
    expect(amountInput()).toHaveValue(7.5);
  });
});
