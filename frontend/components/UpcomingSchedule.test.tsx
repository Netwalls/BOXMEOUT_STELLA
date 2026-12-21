import React from "react";
import { render, screen, within } from "@testing-library/react";
import { UpcomingSchedule } from "./UpcomingSchedule";
import type { Market } from "@/lib/api";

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

describe("UpcomingSchedule", () => {
  it("shows an empty state when there are no upcoming fights", () => {
    render(<UpcomingSchedule markets={[]} timeZoneMode="utc" now={NOW} />);
    expect(screen.getByTestId("schedule-empty")).toHaveTextContent(/no upcoming fights/i);
  });

  it("shows the empty state when every fight is in the past", () => {
    render(
      <UpcomingSchedule markets={[market("old", "2026-06-01T00:00:00Z")]} timeZoneMode="utc" now={NOW} />
    );
    expect(screen.getByTestId("schedule-empty")).toBeInTheDocument();
  });

  it("groups fights by day in chronological order and links each to its market", () => {
    render(
      <UpcomingSchedule
        markets={[
          market("3", "2026-07-12T20:00:00Z"),
          market("2", "2026-07-10T22:00:00Z"),
          market("1", "2026-07-10T19:00:00Z"),
        ]}
        timeZoneMode="utc"
        now={NOW}
      />
    );

    const groups = screen.getAllByRole("group");
    expect(groups).toHaveLength(2);

    const firstDayLinks = within(groups[0]!).getAllByRole("link");
    expect(firstDayLinks.map((l) => l.getAttribute("href"))).toEqual([
      "/markets/1",
      "/markets/2",
    ]);
    expect(within(groups[1]!).getByRole("link")).toHaveAttribute("href", "/markets/3");
    expect(within(groups[0]!).getAllByText("UTC").length).toBeGreaterThan(0);
  });

  it("splits fights around UTC midnight into separate UTC days", () => {
    render(
      <UpcomingSchedule
        markets={[market("a", "2026-07-10T23:45:00Z"), market("b", "2026-07-11T00:15:00Z")]}
        timeZoneMode="utc"
        now={NOW}
      />
    );
    const dayKeys = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.querySelector("time")?.getAttribute("dateTime"));
    expect(dayKeys).toEqual(["2026-07-10", "2026-07-11"]);
  });
});
