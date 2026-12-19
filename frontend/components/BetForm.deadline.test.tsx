import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { BetForm, formatDeadline } from "./BetForm";
import type { Market } from "@/lib/api";

const mockPlaceBet = jest.fn();

jest.mock("@/hooks/usePlaceBet", () => ({
  usePlaceBet: () => ({ placeBet: mockPlaceBet, isLoading: false, error: null, wasRejected: false }),
}));
jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({ address: "GBETTOR" }),
}));

const START = new Date("2026-07-01T12:00:00Z");

const marketClosingIn = (seconds: number): Market => ({
  id: "m1",
  contractAddress: "m1",
  fighterA: { name: "Alpha", record: "", nationality: "", weightClass: "HW" },
  fighterB: { name: "Bravo", record: "", nationality: "", weightClass: "HW" },
  scheduledAt: "2026-07-02T12:00:00Z",
  bettingEndsAt: new Date(START.getTime() + seconds * 1000).toISOString(),
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "",
  createdBy: "",
});

function openReview() {
  fireEvent.click(screen.getByRole("button", { name: "Bet on Alpha" }));
  fireEvent.change(screen.getByLabelText("Amount (XLM)"), { target: { value: "5" } });
}

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  mockPlaceBet.mockReset();
});

afterEach(() => jest.useRealTimers());

describe("BetForm pre-signing deadline (#1692)", () => {
  it("shows the exact closing time and a countdown once the review opens", () => {
    const market = marketClosingIn(3725);
    render(<BetForm market={market} />);
    expect(screen.queryByTestId("bet-deadline")).not.toBeInTheDocument();

    openReview();

    const panel = screen.getByTestId("bet-deadline");
    const time = within(panel).getByText(formatDeadline(market.bettingEndsAt));
    expect(time.tagName).toBe("TIME");
    expect(time).toHaveAttribute("dateTime", market.bettingEndsAt);
    expect(within(panel).getByRole("timer")).toHaveTextContent("Time left: 01:02:05");
  });

  it("does not announce every countdown tick", () => {
    render(<BetForm market={marketClosingIn(60)} />);
    openReview();
    const status = within(screen.getByTestId("bet-deadline")).getByRole("status");

    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(status).toBeEmptyDOMElement();
    expect(within(screen.getByTestId("bet-deadline")).getByRole("timer")).toHaveTextContent("00:00:55");
  });

  it("disables submission and announces once when the deadline passes during review", () => {
    render(<BetForm market={marketClosingIn(3)} />);
    openReview();

    const confirm = screen.getByRole("button", { name: "Confirm Bet" });
    expect(confirm).toBeEnabled();

    act(() => {
      jest.advanceTimersByTime(3000);
    });

    const closed = screen.getByRole("button", { name: "Betting closed" });
    expect(closed).toBeDisabled();
    expect(screen.getByTestId("deadline-passed")).toHaveTextContent(/can no longer be submitted/i);
    expect(within(screen.getByTestId("bet-deadline")).getByRole("status")).toHaveTextContent(
      "Betting has closed. This bet can no longer be submitted."
    );

    fireEvent.click(closed);
    expect(mockPlaceBet).not.toHaveBeenCalled();
  });

  it("is already closed when the review opens after the deadline", () => {
    render(<BetForm market={marketClosingIn(-10)} />);
    openReview();
    expect(screen.getByRole("button", { name: "Betting closed" })).toBeDisabled();
  });

  it("still submits normally before the deadline", async () => {
    mockPlaceBet.mockResolvedValue({ id: "tx" });
    render(<BetForm market={marketClosingIn(600)} />);
    openReview();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm Bet" }));
    });
    expect(mockPlaceBet).toHaveBeenCalledWith("FighterA", BigInt(50000000));
  });

  it("keeps a far-future deadline (beyond setTimeout's max delay) open", () => {
    const farFuture = 60 * 60 * 24 * 40; // 40 days > 2^31-1 ms
    render(<BetForm market={marketClosingIn(farFuture)} />);
    openReview();
    // A naive setTimeout(fn, >2^31-1) fires immediately; the chained timer must not.
    act(() => {
      jest.advanceTimersByTime(10);
    });
    expect(screen.getByRole("button", { name: "Confirm Bet" })).toBeEnabled();
  });
});

describe("formatDeadline", () => {
  it("reports unparseable deadlines as unavailable", () => {
    expect(formatDeadline("not-a-date")).toBe("Unavailable");
  });
});
