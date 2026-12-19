import React, { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  DEFAULT_MARKET_FILTERS,
  MarketFilterBar,
  MarketFilters,
  activeFilterChips,
  parseMarketFilters,
  serializeMarketFilters,
} from "./MarketFilterBar";

const params = (qs: string) => new URLSearchParams(qs);

describe("parseMarketFilters (#1678)", () => {
  it("returns defaults for an empty query", () => {
    expect(parseMarketFilters(params(""))).toEqual(DEFAULT_MARKET_FILTERS);
  });

  it("reads supported values from a direct link", () => {
    expect(parseMarketFilters(params("status=Open&weightClass=Heavyweight&sort=pool_size"))).toEqual({
      status: "Open",
      weightClass: "Heavyweight",
      sort: "pool_size",
    });
  });

  it("normalizes case for status and sort", () => {
    expect(parseMarketFilters(params("status=locked&sort=FIGHT_DATE"))).toMatchObject({
      status: "Locked",
      sort: "fight_date",
    });
  });

  it("falls back to defaults for unsupported values", () => {
    expect(
      parseMarketFilters(params("status=Cancelled&sort=random&weightClass=<script>"))
    ).toEqual(DEFAULT_MARKET_FILTERS);
  });

  it("rejects over-long weight classes", () => {
    expect(parseMarketFilters(params(`weightClass=${"x".repeat(41)}`)).weightClass).toBe("");
  });
});

describe("serializeMarketFilters (#1678)", () => {
  it("omits defaults so a cleared state has an empty query", () => {
    expect(serializeMarketFilters(DEFAULT_MARKET_FILTERS)).toBe("");
  });

  it("round-trips through parse", () => {
    const filters: MarketFilters = { status: "Resolved", weightClass: "Light Heavyweight", sort: "fight_date" };
    expect(parseMarketFilters(params(serializeMarketFilters(filters)))).toEqual(filters);
  });

  it("keeps unrelated params and drops stale filter params", () => {
    const qs = serializeMarketFilters(DEFAULT_MARKET_FILTERS, params("ref=tweet&status=Open&sort=pool_size"));
    expect(qs).toBe("ref=tweet");
  });
});

describe("activeFilterChips", () => {
  it("lists only non-default filters, in a fixed order", () => {
    expect(activeFilterChips(DEFAULT_MARKET_FILTERS)).toEqual([]);
    expect(
      activeFilterChips({ status: "Open", weightClass: "HW", sort: "pool_size" }).map((c) => c.label)
    ).toEqual(["Status: Open", "Weight class: HW", "Sort: Pool Size"]);
  });
});

/** Stateful harness standing in for HomeContent's URL-backed state. */
function Harness({ initial, withClearAll = true }: { initial: MarketFilters; withClearAll?: boolean }) {
  const [f, setF] = useState(initial);
  return (
    <>
      <MarketFilterBar
        statusTab={f.status}
        weightClass={f.weightClass}
        weightClasses={["HW", "LW"]}
        sort={f.sort}
        onStatusChange={(status) => setF((p) => ({ ...p, status }))}
        onWeightClassChange={(weightClass) => setF((p) => ({ ...p, weightClass }))}
        onSortChange={(sort) => setF((p) => ({ ...p, sort }))}
        onClearAll={withClearAll ? () => setF(DEFAULT_MARKET_FILTERS) : undefined}
      />
      <output data-testid="state">{JSON.stringify(f)}</output>
    </>
  );
}

const ALL_ACTIVE: MarketFilters = { status: "Open", weightClass: "HW", sort: "pool_size" };
const state = () => JSON.parse(screen.getByTestId("state").textContent!) as MarketFilters;

describe("MarketFilterBar chips (#1679)", () => {
  it("shows no chips region when all filters are default", () => {
    render(<Harness initial={DEFAULT_MARKET_FILTERS} />);
    expect(screen.queryByRole("region", { name: /applied filters/i })).not.toBeInTheDocument();
  });

  it("renders one removable chip per active filter", () => {
    render(<Harness initial={ALL_ACTIVE} />);
    expect(screen.getByRole("button", { name: "Remove filter Status: Open" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove filter Weight class: HW" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove filter Sort: Pool Size" })).toBeInTheDocument();
  });

  it("shows Clear all only when more than one filter is active", () => {
    const { unmount } = render(<Harness initial={{ ...DEFAULT_MARKET_FILTERS, status: "Open" }} />);
    expect(screen.queryByRole("button", { name: /clear all/i })).not.toBeInTheDocument();
    unmount();
    render(<Harness initial={ALL_ACTIVE} />);
    expect(screen.getByRole("button", { name: /clear all filters/i })).toBeInTheDocument();
  });

  it("removing a chip resets just that filter and focuses the next chip", async () => {
    const user = userEvent.setup();
    render(<Harness initial={ALL_ACTIVE} />);

    await user.click(screen.getByRole("button", { name: "Remove filter Weight class: HW" }));

    expect(state()).toEqual({ ...ALL_ACTIVE, weightClass: "" });
    expect(screen.getByRole("button", { name: "Remove filter Sort: Pool Size" })).toHaveFocus();
  });

  it("removing the last chip in the list focuses the previous chip", async () => {
    const user = userEvent.setup();
    render(<Harness initial={ALL_ACTIVE} />);

    await user.click(screen.getByRole("button", { name: "Remove filter Sort: Pool Size" }));

    expect(state().sort).toBe("newest");
    expect(screen.getByRole("button", { name: "Remove filter Weight class: HW" })).toHaveFocus();
  });

  it("removing the only chip moves focus to the active status tab", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...DEFAULT_MARKET_FILTERS, status: "Locked" }} />);

    await user.click(screen.getByRole("button", { name: "Remove filter Status: Locked" }));

    expect(state()).toEqual(DEFAULT_MARKET_FILTERS);
    const allTab = screen.getByRole("button", { name: "All" });
    expect(allTab).toHaveAttribute("aria-pressed", "true");
    expect(allTab).toHaveFocus();
  });

  it("Clear all resets everything in one update and focuses the status tabs", async () => {
    const user = userEvent.setup();
    render(<Harness initial={ALL_ACTIVE} />);

    await user.click(screen.getByRole("button", { name: /clear all filters/i }));

    expect(state()).toEqual(DEFAULT_MARKET_FILTERS);
    expect(screen.queryByRole("region", { name: /applied filters/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All" })).toHaveFocus();
  });

  it("Clear all falls back to individual resets without onClearAll", async () => {
    const user = userEvent.setup();
    render(<Harness initial={ALL_ACTIVE} withClearAll={false} />);
    await user.click(screen.getByRole("button", { name: /clear all filters/i }));
    expect(state()).toEqual(DEFAULT_MARKET_FILTERS);
  });

  it("chip removal works from the keyboard", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...ALL_ACTIVE, sort: "newest" }} />);
    screen.getByRole("button", { name: "Remove filter Status: Open" }).focus();
    await user.keyboard("{Enter}");
    expect(state().status).toBe("All");
    expect(screen.getByRole("button", { name: "Remove filter Weight class: HW" })).toHaveFocus();
  });

  it("keeps a URL-supplied weight class selectable before markets load", () => {
    render(<Harness initial={{ ...DEFAULT_MARKET_FILTERS, weightClass: "Flyweight" }} />);
    expect(screen.getByRole("combobox", { name: /filter by weight class/i })).toHaveValue("Flyweight");
  });
});
