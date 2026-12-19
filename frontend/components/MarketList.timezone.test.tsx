import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MarketList } from "./MarketList";
import type { Market } from "@/lib/api";

// Expose the time-zone mode each card receives so we can assert it is shared.
jest.mock("./MarketCard", () => {
  return function DummyMarketCard({
    market,
    timeZoneMode,
  }: {
    market: Market;
    timeZoneMode?: string;
  }) {
    return (
      <div data-testid={`card-${market.id}`} data-tz={timeZoneMode}>
        {market.fighterA.name}
      </div>
    );
  };
});

jest.mock("./LoadingSkeleton", () => ({
  LoadingSkeleton: () => <div data-testid="loading-skeleton" />,
}));

const market = (id: string, scheduledAt: string): Market => ({
  id,
  contractAddress: `CA${id}`,
  fighterA: { name: `Red ${id}`, record: "1-0", nationality: "USA", weightClass: "HW" },
  fighterB: { name: `Blue ${id}`, record: "1-0", nationality: "USA", weightClass: "HW" },
  scheduledAt,
  bettingEndsAt: scheduledAt,
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "ORA",
  createdBy: "me",
});

const NOW = new Date("2026-07-01T00:00:00Z");
const markets = [market("1", "2026-07-10T23:30:00Z"), market("2", "2026-07-11T00:30:00Z")];

describe("MarketList time-zone toggle", () => {
  it("defaults every card to local time", () => {
    render(<MarketList markets={markets} isLoading={false} />);
    expect(screen.getByRole("button", { name: "Local time" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("card-1")).toHaveAttribute("data-tz", "local");
    expect(screen.getByTestId("card-2")).toHaveAttribute("data-tz", "local");
  });

  it("applies UTC to every card when toggled (uncontrolled)", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={markets} isLoading={false} />);
    await user.click(screen.getByRole("button", { name: "UTC" }));
    expect(screen.getByRole("button", { name: "UTC" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("card-1")).toHaveAttribute("data-tz", "utc");
    expect(screen.getByTestId("card-2")).toHaveAttribute("data-tz", "utc");
  });

  it("reports changes to a controlling parent without touching market data", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    const onLoadMore = jest.fn();
    const snapshot = JSON.stringify(markets);
    render(
      <MarketList
        markets={markets}
        isLoading={false}
        timeZoneMode="local"
        onTimeZoneModeChange={onChange}
        onLoadMore={onLoadMore}
      />
    );
    await user.click(screen.getByRole("button", { name: "UTC" }));
    expect(onChange).toHaveBeenCalledWith("utc");
    // Controlled: stays local until the parent updates the prop.
    expect(screen.getByTestId("card-1")).toHaveAttribute("data-tz", "local");
    // Toggling is display-only: no refetch and timestamps untouched.
    expect(onLoadMore).not.toHaveBeenCalled();
    expect(JSON.stringify(markets)).toBe(snapshot);
  });
});

describe("MarketList upcoming schedule view", () => {
  it("switches to a date-grouped schedule that follows the time-zone toggle", async () => {
    const user = userEvent.setup();
    render(<MarketList markets={markets} isLoading={false} now={NOW} />);

    await user.click(screen.getByRole("button", { name: "Upcoming schedule" }));
    await user.click(screen.getByRole("button", { name: "UTC" }));

    expect(screen.queryByTestId("card-1")).not.toBeInTheDocument();
    const days = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.querySelector("time")?.getAttribute("dateTime"));
    expect(days).toEqual(["2026-07-10", "2026-07-11"]);
    expect(screen.getByRole("link", { name: /Red 1 vs Blue 1/ })).toHaveAttribute(
      "href",
      "/markets/1"
    );
  });

  it("can start in schedule view", () => {
    render(<MarketList markets={[]} isLoading={false} defaultView="schedule" now={NOW} />);
    // An empty market list still shows the list-level empty state.
    expect(screen.getByText(/create the first market/i)).toBeInTheDocument();
  });
});
