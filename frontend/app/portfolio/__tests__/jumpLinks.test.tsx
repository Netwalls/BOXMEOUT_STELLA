import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PortfolioPage from "../page";

const mockPortfolioState = {
  bets: [] as unknown[],
  summary: {
    totalStaked: "10000000",
    totalWinnings: "20000000",
    pendingClaims: "0",
    activeBets: 0,
    completedBets: 1,
    roi: 1,
  } as unknown,
  isLoading: false,
  refetch: jest.fn(),
};

jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({ address: "GABC", connect: jest.fn() }),
}));
jest.mock("@/hooks/usePortfolio", () => ({
  usePortfolio: () => mockPortfolioState,
}));
jest.mock("@/hooks/useUserBets", () => ({
  useUserBets: () => ({
    bets: [],
    isLoading: false,
    error: null,
    hasMore: false,
    loadMore: jest.fn(),
    retry: jest.fn(),
  }),
}));
jest.mock("@/hooks/useMarkets", () => ({
  useMarkets: () => ({ markets: [], isLoading: false, error: null }),
}));
jest.mock("@/hooks/useClaimWinnings", () => ({
  useClaimWinnings: () => ({ claim: jest.fn() }),
}));
jest.mock("@/hooks/useClaimRefund", () => ({
  useClaimRefund: () => ({ claimRefund: jest.fn() }),
}));
jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ addToast: jest.fn() }),
}));
jest.mock("@/components/WalletConnectButton", () => ({
  WalletConnectButton: () => <button>Connect</button>,
}));
jest.mock("@/components/PortfolioTable", () => ({
  PortfolioTable: () => (
    <table>
      <tbody>
        <tr>
          <td>
            <button>first position action</button>
          </td>
        </tr>
      </tbody>
    </table>
  ),
}));
jest.mock("@/components/ActivityFeed", () => ({
  ActivityFeed: () => <button>first activity action</button>,
}));

const SECTIONS = [
  ["Summary", "portfolio-summary-heading"],
  ["Positions", "portfolio-positions-heading"],
  ["Activity", "activity-heading"],
] as const;

describe("Portfolio section jump links", () => {
  it("renders clearly named links inside a labelled nav", () => {
    render(<PortfolioPage />);
    const nav = screen.getByRole("navigation", { name: /portfolio sections/i });
    for (const [label, id] of SECTIONS) {
      const link = screen.getByRole("link", { name: `Jump to ${label}` });
      expect(nav).toContainElement(link);
      expect(link).toHaveAttribute("href", `#${id}`);
    }
  });

  it.each(SECTIONS)("moves focus to the %s heading on activation", async (label, id) => {
    const user = userEvent.setup();
    render(<PortfolioPage />);
    await user.click(screen.getByRole("link", { name: `Jump to ${label}` }));
    const heading = screen.getByRole("heading", { level: 2, name: label });
    expect(heading).toHaveAttribute("id", id);
    expect(heading).toHaveFocus();
  });

  it("works from the keyboard and Tab continues into the target section", async () => {
    const user = userEvent.setup();
    render(<PortfolioPage />);

    screen.getByRole("link", { name: "Jump to Positions" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Positions" })).toHaveFocus();

    await user.tab();
    expect(screen.getByRole("button", { name: "first position action" })).toHaveFocus();
  });

  it("keeps headings out of the Tab order (tabIndex -1)", () => {
    render(<PortfolioPage />);
    for (const [label] of SECTIONS) {
      expect(screen.getByRole("heading", { level: 2, name: label })).toHaveAttribute(
        "tabindex",
        "-1"
      );
    }
  });

  it("still provides a Summary target when no summary has loaded", async () => {
    mockPortfolioState.summary = null;
    const user = userEvent.setup();
    render(<PortfolioPage />);
    await user.click(screen.getByRole("link", { name: "Jump to Summary" }));
    expect(screen.getByRole("heading", { name: "Summary" })).toHaveFocus();
    expect(screen.getByText(/no summary available/i)).toBeInTheDocument();
  });
});
