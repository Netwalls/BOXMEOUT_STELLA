import { fireEvent, render, screen } from "@testing-library/react";
import { HomeContent } from "./HomeContent";

const push = jest.fn();
let params = new URLSearchParams("status=Open&watchlist=1");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => params,
}));

jest.mock("@/hooks/useMarkets", () => ({
  useMarkets: () => ({ markets: [], isLoading: false, error: null }),
}));

jest.mock("@/hooks/useWatchlist", () => ({
  useWatchlist: () => ({ watchlist: [], toggle: jest.fn(), isWatched: () => false }),
}));

jest.mock("@/lib/config", () => ({ STELLAR_NETWORK: "testnet" }));

describe("Watchlist empty state (F-201)", () => {
  beforeEach(() => {
    push.mockClear();
    params = new URLSearchParams("status=Open&watchlist=1");
  });

  it("explains the empty watchlist and clears only the watchlist filter", () => {
    const { rerender } = render(<HomeContent />);
    expect(screen.getByTestId("watchlist-empty")).toHaveTextContent(/no watched markets/i);

    fireEvent.click(screen.getByRole("button", { name: /browse all markets/i }));
    expect(push).toHaveBeenCalledWith("/?status=Open", { scroll: false });

    // Simulate the router applying the new URL
    params = new URLSearchParams("status=Open");
    rerender(<HomeContent />);
    expect(screen.getByRole("heading", { name: "Markets" })).toHaveFocus();
  });
});
