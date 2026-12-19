import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MarketList } from "./MarketList";
import { readMarketListScroll, saveMarketListScroll } from "@/lib/scrollRestoration";
import type { Market } from "@/lib/api";

// Cards are plain links here; the real card is covered by its own tests.
jest.mock("./MarketCard", () => {
  return function DummyMarketCard({ market }: { market: Market }) {
    return <a href={`/markets/${market.id}`}>{market.id}</a>;
  };
});

const market = (id: string): Market => ({
  id,
  contractAddress: id,
  fighterA: { name: `A${id}`, record: "", nationality: "", weightClass: "HW" },
  fighterB: { name: `B${id}`, record: "", nationality: "", weightClass: "HW" },
  scheduledAt: "2026-07-10T20:00:00Z",
  bettingEndsAt: "2026-07-09T20:00:00Z",
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "",
  createdBy: "",
});

// Enough results that the 20th sits well below the fold.
const MANY = Array.from({ length: 20 }, (_, i) => market(`m${i}`));
const KEY = "status=Open";

const scrollTo = jest.fn();
const preventNav = (e: Event) => e.preventDefault();

function setScrollY(y: number) {
  Object.defineProperty(window, "scrollY", { value: y, configurable: true, writable: true });
}

beforeEach(() => {
  sessionStorage.clear();
  scrollTo.mockClear();
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  setScrollY(0);
  // jsdom can't navigate; stop link clicks from trying.
  document.addEventListener("click", preventNav);
});

afterEach(() => document.removeEventListener("click", preventNav));

describe("MarketList scroll restoration (#1680)", () => {
  it("saves the scroll position when opening a below-the-fold market", () => {
    render(<MarketList markets={MANY} isLoading={false} scrollKey={KEY} />);
    setScrollY(1840);
    fireEvent.click(screen.getByRole("link", { name: "m19" }));
    expect(readMarketListScroll(KEY)).toBe(1840);
  });

  it("restores the saved position on return with the same filters, then forgets it", () => {
    saveMarketListScroll(KEY, 1840);
    render(<MarketList markets={MANY} isLoading={false} scrollKey={KEY} />);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1840, left: 0, behavior: "auto" });
    expect(readMarketListScroll(KEY)).toBeNull();
  });

  it("waits until results are rendered before restoring", () => {
    saveMarketListScroll(KEY, 900);
    const { rerender } = render(<MarketList markets={[]} isLoading scrollKey={KEY} />);
    expect(scrollTo).not.toHaveBeenCalled();

    rerender(<MarketList markets={MANY} isLoading={false} scrollKey={KEY} />);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 900 }));
  });

  it("does not restore a position saved for a different filter set", () => {
    saveMarketListScroll("status=Locked", 700);
    render(<MarketList markets={MANY} isLoading={false} scrollKey={KEY} />);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(readMarketListScroll("status=Locked")).toBe(700);
  });

  it("does nothing without a scrollKey", () => {
    saveMarketListScroll("", 500);
    render(<MarketList markets={MANY} isLoading={false} />);
    setScrollY(300);
    fireEvent.click(screen.getByRole("link", { name: "m3" }));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(readMarketListScroll("")).toBe(500);
  });
});
