import {
  clearAllMarketListScroll,
  clearMarketListScroll,
  marketListScrollKey,
  readMarketListScroll,
  saveMarketListScroll,
} from "./scrollRestoration";

beforeEach(() => sessionStorage.clear());

describe("marketListScrollKey", () => {
  it("ignores empty values and key order", () => {
    expect(marketListScrollKey({ weightClass: "HW", status: "Open", sort: undefined })).toBe(
      "status=Open&weightClass=HW"
    );
    expect(marketListScrollKey({ status: "Open", weightClass: "HW" })).toBe(
      marketListScrollKey({ weightClass: "HW", status: "Open" })
    );
    expect(marketListScrollKey({})).toBe("default");
  });
});

describe("save / read / clear", () => {
  it("round-trips a rounded position per key", () => {
    saveMarketListScroll("status=Open", 1234.6);
    expect(readMarketListScroll("status=Open")).toBe(1235);
    expect(readMarketListScroll("status=Locked")).toBeNull();
  });

  it("ignores invalid positions and corrupt stored values", () => {
    saveMarketListScroll("a", -5);
    saveMarketListScroll("b", Number.NaN);
    expect(readMarketListScroll("a")).toBeNull();
    expect(readMarketListScroll("b")).toBeNull();
    sessionStorage.setItem("boxmeout:market-list-scroll:c", "garbage");
    expect(readMarketListScroll("c")).toBeNull();
  });

  it("clears one key or every saved position, leaving other storage alone", () => {
    saveMarketListScroll("a", 10);
    saveMarketListScroll("b", 20);
    sessionStorage.setItem("unrelated", "keep");

    clearMarketListScroll("a");
    expect(readMarketListScroll("a")).toBeNull();
    expect(readMarketListScroll("b")).toBe(20);

    clearAllMarketListScroll();
    expect(readMarketListScroll("b")).toBeNull();
    expect(sessionStorage.getItem("unrelated")).toBe("keep");
  });

  it("degrades gracefully when storage throws", () => {
    const spy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    expect(() => saveMarketListScroll("a", 10)).not.toThrow();
    spy.mockRestore();
  });
});
