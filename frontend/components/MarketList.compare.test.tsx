import React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MarketList } from "./MarketList";
import { impliedOdds } from "./MarketComparison";
import type { Market } from "@/lib/api";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

const market = (id: string, overrides: Partial<Market> = {}): Market => ({
  id,
  contractAddress: id,
  fighterA: { name: `Red${id}`, record: "", nationality: "", weightClass: "Heavyweight" },
  fighterB: { name: `Blue${id}`, record: "", nationality: "", weightClass: "Heavyweight" },
  scheduledAt: "2099-07-10T20:00:00Z",
  bettingEndsAt: "2099-07-09T20:00:00Z",
  status: "Resolved",
  outcome: "FighterA",
  poolA: "30000000",
  poolB: "10000000",
  totalPool: "40000000",
  oracleAddress: "",
  createdBy: "",
  ...overrides,
});

const MARKETS = [
  market("1"),
  market("2", { poolA: "0", poolB: "0", totalPool: "" }),
  market("3"),
];

/** The card's toggle (it carries aria-pressed; the table's remove button doesn't). */
const compareButton = (id: string) => {
  const button = screen
    .getAllByRole("button", { name: new RegExp(`^(Compare|Remove) Red${id} vs Blue${id}`) })
    .find((b) => b.hasAttribute("aria-pressed"));
  if (!button) throw new Error(`No compare toggle for market ${id}`);
  return button;
};

describe("impliedOdds", () => {
  it("derives percentages from the pools", () => {
    expect(impliedOdds(market("x"))).toEqual({ a: 75, b: 25 });
  });

  it("is unavailable for empty or unreadable pools", () => {
    expect(impliedOdds(market("x", { poolA: "0", poolB: "0" }))).toBeNull();
    expect(impliedOdds(market("x", { poolA: "abc" }))).toBeNull();
  });
});

describe("MarketList comparison (#1683)", () => {
  it("shows no comparison until a market is selected", () => {
    render(<MarketList markets={MARKETS} isLoading={false} />);
    expect(screen.queryByRole("region", { name: /compare markets/i })).not.toBeInTheDocument();
    expect(compareButton("1")).toHaveAttribute("aria-pressed", "false");
  });

  it("prompts for a second market after the first selection", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("1"));
    expect(screen.getByRole("region", { name: /compare markets/i })).toBeInTheDocument();
    expect(screen.getByText(/select one more market/i)).toBeInTheDocument();
    expect(screen.getByTestId("compare-status")).toHaveTextContent("1 of 2");
  });

  it("compares schedule, status, odds and liquidity side by side", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("1"));
    await user.click(compareButton("3"));

    const table = within(screen.getByRole("region", { name: /compare markets/i })).getByRole("table");
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers.join(" ")).toMatch(/Red1 vs Blue1.*Red3 vs Blue3/);

    for (const label of ["Fight date", "Betting closes", "Status", "Implied odds", "Total liquidity"]) {
      expect(within(table).getByRole("rowheader", { name: label })).toBeInTheDocument();
    }
    const oddsRow = within(table).getByRole("rowheader", { name: "Implied odds" }).closest("tr")!;
    expect(oddsRow).toHaveTextContent("Red1 75%");
    const liquidityRow = within(table).getByRole("rowheader", { name: "Total liquidity" }).closest("tr")!;
    expect(liquidityRow).toHaveTextContent("4 XLM");
  });

  it("shows a consistent placeholder for unavailable figures", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("2"));

    const table = screen.getByRole("table");
    const oddsRow = within(table).getByRole("rowheader", { name: "Implied odds" }).closest("tr")!;
    expect(within(oddsRow).getByTestId("compare-unavailable")).toHaveTextContent("Not available");
    const liquidityRow = within(table).getByRole("rowheader", { name: "Total liquidity" }).closest("tr")!;
    expect(within(liquidityRow).getByTestId("compare-unavailable")).toBeInTheDocument();
  });

  it("limits selection to two and explains why a third is blocked", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("1"));
    await user.click(compareButton("2"));

    const third = compareButton("3");
    expect(third).toHaveAttribute("aria-disabled", "true");
    expect(third).toHaveAccessibleDescription(/two markets are already selected/i);
    expect(screen.getByTestId("compare-status")).toHaveTextContent("2 of 2");

    await user.click(third);
    expect(third).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByRole("columnheader")).toHaveLength(3); // label column + 2 markets
  });

  it("lets the user deselect from the card or the table, and clear everything", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("1"));
    await user.click(compareButton("3"));

    await user.click(compareButton("1")); // card toggle
    expect(compareButton("1")).toHaveAttribute("aria-pressed", "false");

    await user.click(
      within(screen.getByRole("table")).getByRole("button", {
        name: "Remove Red3 vs Blue3 from comparison",
      })
    );
    expect(screen.queryByRole("region", { name: /compare markets/i })).not.toBeInTheDocument();

    await user.click(compareButton("1"));
    await user.click(compareButton("2"));
    await user.click(screen.getByRole("button", { name: /clear comparison/i }));
    expect(screen.queryByRole("region", { name: /compare markets/i })).not.toBeInTheDocument();
  });

  it("drops a compared market that is filtered out", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("1"));
    await user.click(compareButton("3"));

    rerender(<MarketList markets={[MARKETS[0]!, MARKETS[1]!]} isLoading={false} />);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers.join(" ")).not.toMatch(/Red3/);
    // A slot is free again.
    expect(compareButton("2")).not.toHaveAttribute("aria-disabled");
  });

  it("keeps the table horizontally scrollable for narrow screens", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={MARKETS} isLoading={false} />);
    await user.click(compareButton("1"));
    expect(screen.getByTestId("comparison-scroll")).toHaveClass("overflow-x-auto");
  });
});
