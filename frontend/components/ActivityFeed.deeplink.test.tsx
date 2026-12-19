import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActivityFeed, activityAnchorId, activityDeepLink } from "./ActivityFeed";
import type { Bet } from "@/lib/api";

const mockCopy = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/clipboard", () => ({
  copyToClipboard: (text: string) => mockCopy(text),
}));

const TX1 = "aa".repeat(32);
const TX2 = "bb".repeat(32);

const bet = (id: string): Bet => ({
  id,
  marketId: "m1",
  bettor: "G",
  side: "FighterA",
  amount: "10000000",
  placedAt: "2026-07-01T00:00:00Z",
  claimed: false,
  payout: null,
});

const markets = {
  m1: {
    id: "m1",
    fighterA: { name: "Alpha", record: "", nationality: "", weightClass: "" },
    fighterB: { name: "Bravo", record: "", nationality: "", weightClass: "" },
  },
} as never;

function renderFeed(overrides: Partial<React.ComponentProps<typeof ActivityFeed>> = {}) {
  return render(
    <ActivityFeed
      bets={[bet(TX1), bet(TX2)]}
      markets={markets}
      isLoading={false}
      error={null}
      hasMore={false}
      onLoadMore={jest.fn()}
      onRetry={jest.fn()}
      {...overrides}
    />
  );
}

beforeEach(() => {
  mockCopy.mockClear();
  window.history.replaceState(null, "", "/portfolio");
  Element.prototype.scrollIntoView = jest.fn();
});

describe("activityAnchorId", () => {
  it("is stable for a bet id and safe for use as a DOM id", () => {
    expect(activityAnchorId(TX1)).toBe(`activity-${TX1}`);
    expect(activityAnchorId("a b/c")).toBe("activity-a-b-c");
  });
});

describe("ActivityFeed deep links (#1677)", () => {
  it("gives every row a stable anchor id", () => {
    renderFeed();
    expect(document.getElementById(`activity-${TX1}`)).toBeInTheDocument();
    expect(document.getElementById(`activity-${TX2}`)).toBeInTheDocument();
  });

  it("copies a link to the exact row", async () => {
    const user = userEvent.setup();
    renderFeed();
    const row = document.getElementById(`activity-${TX2}`)!;
    await user.click(within(row).getByRole("button", { name: /copy link to alpha vs bravo activity/i }));
    expect(mockCopy).toHaveBeenCalledWith(`${window.location.origin}/portfolio#activity-${TX2}`);
    expect(activityDeepLink(TX2)).toBe(`${window.location.origin}/portfolio#activity-${TX2}`);
  });

  it("supports keyboard activation of the copy control", async () => {
    const user = userEvent.setup();
    renderFeed();
    const row = document.getElementById(`activity-${TX1}`)!;
    within(row).getByRole("button", { name: /copy link/i }).focus();
    await user.keyboard("{Enter}");
    expect(mockCopy).toHaveBeenCalledWith(expect.stringContaining(`#activity-${TX1}`));
  });

  it("highlights and focuses the targeted row when it is loaded", () => {
    window.history.replaceState(null, "", `/portfolio#activity-${TX2}`);
    renderFeed();
    const row = document.getElementById(`activity-${TX2}`)!;
    expect(row).toHaveAttribute("aria-current", "true");
    expect(row).toHaveAttribute("data-highlighted", "true");
    expect(row).toHaveFocus();
    expect(document.getElementById(`activity-${TX1}`)).not.toHaveAttribute("aria-current");
    expect(screen.queryByTestId("activity-target-missing")).not.toBeInTheDocument();
  });

  it("follows hash changes after mount", () => {
    renderFeed();
    act(() => {
      window.history.replaceState(null, "", `/portfolio#activity-${TX1}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(document.getElementById(`activity-${TX1}`)).toHaveAttribute("aria-current", "true");
  });

  it("explains when the linked item is outside the loaded page and more can be loaded", () => {
    window.history.replaceState(null, "", "/portfolio#activity-unknown");
    renderFeed({ hasMore: true });
    expect(screen.getByTestId("activity-target-missing")).toHaveTextContent(/load more/i);
  });

  it("explains when the linked item cannot be found at all", () => {
    window.history.replaceState(null, "", "/portfolio#activity-unknown");
    renderFeed({ hasMore: false });
    expect(screen.getByTestId("activity-target-missing")).toHaveTextContent(/different wallet/i);
  });

  it("does not show the fallback while still loading", () => {
    window.history.replaceState(null, "", "/portfolio#activity-unknown");
    renderFeed({ isLoading: true });
    expect(screen.queryByTestId("activity-target-missing")).not.toBeInTheDocument();
  });

  it("clears the fallback once a later page brings the target in", () => {
    window.history.replaceState(null, "", `/portfolio#activity-${TX2}`);
    const { rerender } = renderFeed({ bets: [bet(TX1)], hasMore: true });
    expect(screen.getByTestId("activity-target-missing")).toBeInTheDocument();

    rerender(
      <ActivityFeed
        bets={[bet(TX1), bet(TX2)]}
        markets={markets}
        isLoading={false}
        error={null}
        hasMore={false}
        onLoadMore={jest.fn()}
        onRetry={jest.fn()}
      />
    );
    expect(screen.queryByTestId("activity-target-missing")).not.toBeInTheDocument();
    expect(document.getElementById(`activity-${TX2}`)).toHaveAttribute("aria-current", "true");
  });

  it("ignores unrelated fragments", () => {
    window.history.replaceState(null, "", "/portfolio#summary-heading");
    renderFeed();
    expect(screen.queryByTestId("activity-target-missing")).not.toBeInTheDocument();
  });
});
