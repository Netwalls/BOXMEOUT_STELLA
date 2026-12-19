import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HomeContent } from "./HomeContent";
import { readMarketListScroll, saveMarketListScroll } from "@/lib/scrollRestoration";

let mockQuery = "";
const mockPush = jest.fn();
const mockScrollKeys: (string | undefined)[] = [];

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(mockQuery),
}));

jest.mock("@/hooks/useMarkets", () => ({
  useMarkets: () => ({ markets: [], isLoading: false, error: null }),
}));

jest.mock("@/components/MarketList", () => ({
  MarketList: ({ scrollKey }: { scrollKey?: string }) => {
    mockScrollKeys.push(scrollKey);
    return <div data-testid="list" data-scroll-key={scrollKey} />;
  },
}));

beforeEach(() => {
  sessionStorage.clear();
  mockQuery = "";
  mockScrollKeys.length = 0;
  jest.clearAllMocks();
});

describe("HomeContent scroll key (#1680)", () => {
  it("passes a key derived from the active filters", () => {
    mockQuery = "status=Open&weightClass=HW";
    render(<HomeContent />);
    expect(screen.getByTestId("list")).toHaveAttribute(
      "data-scroll-key",
      "status=Open&weightClass=HW"
    );
  });

  it("keeps a saved position on mount (returning from a market page)", () => {
    mockQuery = "status=Open";
    saveMarketListScroll("status=Open", 1500);
    render(<HomeContent />);
    expect(readMarketListScroll("status=Open")).toBe(1500);
  });

  it("clears saved positions when the filters change", () => {
    mockQuery = "status=Open";
    saveMarketListScroll("status=Open", 1500);
    const { rerender } = render(<HomeContent />);

    mockQuery = "status=Locked";
    rerender(<HomeContent />);

    expect(screen.getByTestId("list")).toHaveAttribute("data-scroll-key", "status=Locked");
    expect(readMarketListScroll("status=Open")).toBeNull();
  });

  it("clears saved positions when the sort changes", async () => {
    const user = userEvent.setup();
    saveMarketListScroll("default", 800);
    render(<HomeContent />);

    await user.selectOptions(screen.getByRole("combobox", { name: /sort markets/i }), "pool_size");

    expect(screen.getByTestId("list")).toHaveAttribute("data-scroll-key", "sort=pool_size");
    expect(readMarketListScroll("default")).toBeNull();
  });
});
