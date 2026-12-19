import React from "react";
import { act, render, screen } from "@testing-library/react";
import { CountdownTimer } from "./CountdownTimer";

const START = new Date("2026-01-01T00:00:00Z");
const nowSecs = Math.floor(START.getTime() / 1000);

beforeEach(() => jest.useFakeTimers({ now: START }));
afterEach(() => jest.useRealTimers());

describe("CountdownTimer quietTicks / onExpire (#1692)", () => {
  it("keeps ticks out of the live region", () => {
    render(<CountdownTimer targetTimestamp={nowSecs + 10} label="Time left" quietTicks />);
    const status = screen.getByRole("status");
    expect(screen.getByRole("timer")).toHaveTextContent("Time left: 00:00:10");
    expect(status).toBeEmptyDOMElement();

    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(screen.getByRole("timer")).toHaveTextContent("00:00:07");
    expect(status).toBeEmptyDOMElement();
  });

  it("announces once on expiry with the custom message", () => {
    render(
      <CountdownTimer
        targetTimestamp={nowSecs + 2}
        label="Time left"
        expiredLabel="Closed"
        quietTicks
        expiredAnnouncement="Betting has closed."
      />
    );
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Betting has closed.");
    expect(screen.getByRole("timer")).toHaveTextContent("Closed");
  });

  it("calls onExpire exactly once when the target passes", () => {
    const onExpire = jest.fn();
    render(<CountdownTimer targetTimestamp={nowSecs + 1} label="L" onExpire={onExpire} />);
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("calls onExpire immediately for a target already in the past", () => {
    const onExpire = jest.fn();
    render(<CountdownTimer targetTimestamp={nowSecs - 5} label="L" onExpire={onExpire} />);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("keeps the default live behavior when quietTicks is off", () => {
    render(<CountdownTimer targetTimestamp={nowSecs + 5} label="Closes" />);
    expect(screen.getByRole("status")).toHaveTextContent("Closes: 00:00:05");
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });
});
