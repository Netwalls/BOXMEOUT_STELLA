import React from "react";
import { render, screen } from "@testing-library/react";
import { PortfolioTable } from "./PortfolioTable";

jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ addToast: jest.fn() }),
}));

jest.mock("./ClaimButton", () => ({
  ClaimButton: () => <button>claim</button>,
}));

const fighter = (name: string) => ({
  name,
  record: "10-0",
  nationality: "USA",
  weightClass: "Heavyweight",
});

const markets = {
  m1: {
    id: "m1",
    fighterA: fighter("Charlie"),
    fighterB: fighter("Delta"),
    status: "Resolved",
    outcome: "FighterA",
  },
} as never;

const HASH = "f".repeat(64);

const bet = (id: string, settlementTxHash?: string | null) => ({
  id,
  marketId: "m1",
  bettor: "GABC",
  side: "FighterA" as const,
  amount: "10000000",
  placedAt: "2026-07-01T00:00:00Z",
  claimed: true,
  payout: "20000000",
  settlementTxHash,
});

describe("PortfolioTable settlement explorer links", () => {
  it("adds a Settlement column", () => {
    render(<PortfolioTable bets={[bet("b1", HASH)]} markets={markets} />);
    expect(screen.getByRole("columnheader", { name: /settlement/i })).toBeInTheDocument();
  });

  it("links a settled row with a valid hash to the explorer in a new tab", () => {
    render(<PortfolioTable bets={[bet("b1", HASH)]} markets={markets} />);
    const link = screen.getByRole("link", { name: /view tx for bet b1 on stellar expert/i });
    expect(link).toHaveAttribute("href", `https://stellar.expert/explorer/testnet/tx/${HASH}`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["malformed", "0xdeadbeef"],
  ])("shows the unavailable indicator when the hash is %s", (_label, hash) => {
    render(<PortfolioTable bets={[bet("legacy", hash)]} markets={markets} />);
    expect(screen.getByTestId("settlement-unavailable-legacy")).toHaveTextContent(
      /settlement transaction unavailable/i
    );
    expect(screen.queryByRole("link", { name: /view tx/i })).not.toBeInTheDocument();
  });

  it("renders link and unavailable states side by side", () => {
    render(
      <PortfolioTable bets={[bet("new", HASH), bet("old", null)]} markets={markets} />
    );
    expect(screen.getAllByRole("link", { name: /view tx/i })).toHaveLength(1);
    expect(screen.getByTestId("settlement-unavailable-old")).toBeInTheDocument();
  });
});
