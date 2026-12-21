import React from "react";
import { render, screen } from "@testing-library/react";
import MarketCard from "./MarketCard";
import type { Market } from "@/lib/api";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

const market: Market = {
  id: "m1",
  contractAddress: "CA1",
  fighterA: { name: "Maya Chen", record: "19-1", nationality: "USA", weightClass: "Lightweight" },
  fighterB: { name: "Rico Alvarez", record: "20-2", nationality: "Mexico", weightClass: "Lightweight" },
  scheduledAt: "2026-07-10T23:30:00Z",
  bettingEndsAt: "2026-07-10T22:00:00Z",
  status: "Resolved",
  outcome: "FighterA",
  poolA: "1",
  poolB: "1",
  totalPool: "2",
  oracleAddress: "ORA",
  createdBy: "me",
};

describe("MarketCard time zone", () => {
  it("labels times as UTC in utc mode", () => {
    render(<MarketCard market={market} timeZoneMode="utc" />);
    expect(screen.getByTestId("market-card-tz")).toHaveTextContent("UTC");
    expect(screen.getByText(/bets close/i)).toHaveTextContent("UTC");
  });

  it("shows a zone label in local mode by default", () => {
    render(<MarketCard market={market} />);
    expect(screen.getByTestId("market-card-tz").textContent).toMatch(/\S+/);
  });

  it("keeps the original ISO timestamps in the time elements", () => {
    const { container } = render(<MarketCard market={market} timeZoneMode="utc" />);
    const stamps = Array.from(container.querySelectorAll("time")).map((t) =>
      t.getAttribute("dateTime")
    );
    expect(stamps).toEqual([market.scheduledAt, market.bettingEndsAt]);
  });
});
