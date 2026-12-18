import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HomeContent, sortMarkets } from "./HomeContent";
import type { Market } from "@/lib/api";

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockQuery = "";
const mockUseMarkets = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(mockQuery),
}));

jest.mock("@/hooks/useMarkets", () => ({
  useMarkets: (filters: unknown) => mockUseMarkets(filters),
}));

// The grid itself is covered elsewhere; expose the order it receives.
jest.mock("@/components/MarketList", () => ({
  MarketList: ({ markets }: { markets: Market[] }) => (
    <ol data-testid="list">
      {markets.map((m) => (
        <li key={m.id}>{m.id}</li>
      ))}
    </ol>
  ),
}));

const market = (id: string, scheduledAt: string, totalPool: string): Market => ({
  id,
  contractAddress: id,
  fighterA: { name: "A", record: "", nationality: "", weightClass: "HW" },
  fighterB: { name: "B", record: "", nationality: "", weightClass: "HW" },
  scheduledAt,
  bettingEndsAt: scheduledAt,
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool,
  oracleAddress: "",
  createdBy: "",
});

const MARKETS = [
  market("m1", "2026-08-01T00:00:00Z", "10"),
  market("m2", "2026-07-01T00:00:00Z", "300"),
  market("m3", "2026-09-01T00:00:00Z", "20"),
];

const listOrder = () => Array.from(screen.getByTestId("list").children).map((li) => li.textContent);

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery = "";
  mockUseMarkets.mockReturnValue({ markets: MARKETS, isLoading: false, error: null });
});

describe("sortMarkets", () => {
  it("keeps API order for newest and does not mutate input", () => {
    const input = [...MARKETS];
    expect(sortMarkets(input, "newest")).toBe(input);
    sortMarkets(input, "fight_date");
    expect(input).toEqual(MARKETS);
  });

  it("orders by fight date ascending and pool size descending", () => {
    expect(sortMarkets(MARKETS, "fight_date").map((m) => m.id)).toEqual(["m2", "m1", "m3"]);
    expect(sortMarkets(MARKETS, "pool_size").map((m) => m.id)).toEqual(["m2", "m3", "m1"]);
  });
});

describe("HomeContent URL-synced filters (#1678)", () => {
  it("restores filters and sort from a direct link", () => {
    mockQuery = "status=Open&weightClass=HW&sort=fight_date";
    render(<HomeContent />);

    expect(mockUseMarkets).toHaveBeenLastCalledWith({ status: "Open", weightClass: "HW" });
    expect(screen.getByRole("button", { name: "Open" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: /sort markets/i })).toHaveValue("fight_date");
    expect(listOrder()).toEqual(["m2", "m1", "m3"]);
    expect(mockReplace).not.toHaveBeenCalled(); // already canonical
  });

  it("pushes a history entry with the new sort, keeping other filters", async () => {
    const user = userEvent.setup();
    mockQuery = "status=Open";
    render(<HomeContent />);

    await user.selectOptions(screen.getByRole("combobox", { name: /sort markets/i }), "pool_size");

    expect(mockPush).toHaveBeenCalledWith("/?status=Open&sort=pool_size", { scroll: false });
  });

  it("pushes status changes as history entries", async () => {
    const user = userEvent.setup();
    render(<HomeContent />);
    await user.click(screen.getByRole("button", { name: "Locked" }));
    expect(mockPush).toHaveBeenCalledWith("/?status=Locked", { scroll: false });
  });

  it("re-renders from the URL on Back/Forward (search params change)", () => {
    mockQuery = "sort=pool_size";
    const { rerender } = render(<HomeContent />);
    expect(listOrder()).toEqual(["m2", "m3", "m1"]);

    // Simulate the router restoring an earlier URL.
    mockQuery = "status=Resolved";
    rerender(<HomeContent />);
    expect(screen.getByRole("button", { name: "Resolved" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: /sort markets/i })).toHaveValue("newest");
    expect(listOrder()).toEqual(["m1", "m2", "m3"]);
    expect(mockUseMarkets).toHaveBeenLastCalledWith({ status: "Resolved" });
  });

  it("rewrites unsupported values in place without adding history", () => {
    mockQuery = "status=bogus&sort=nope&weightClass=HW";
    render(<HomeContent />);
    expect(mockReplace).toHaveBeenCalledWith("/?weightClass=HW", { scroll: false });
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockUseMarkets).toHaveBeenLastCalledWith({ weightClass: "HW" });
  });

  it("clears to a clean URL via Clear all", async () => {
    const user = userEvent.setup();
    mockQuery = "status=Open&sort=pool_size";
    render(<HomeContent />);
    await user.click(screen.getByRole("button", { name: /clear all filters/i }));
    expect(mockPush).toHaveBeenCalledWith("/", { scroll: false });
  });

  it("removing a chip updates the URL for that filter only", async () => {
    const user = userEvent.setup();
    mockQuery = "status=Open&sort=pool_size";
    render(<HomeContent />);
    await user.click(screen.getByRole("button", { name: "Remove filter Sort: Pool Size" }));
    expect(mockPush).toHaveBeenCalledWith("/?status=Open", { scroll: false });
  });
});
