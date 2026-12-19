import { renderHook, waitFor, act } from "@testing-library/react";
import { renderHook, waitFor, act } from "@testing-library/react";
import { usePayoutEstimate, QUOTE_STALE_AFTER_MS } from "@/hooks/usePayoutEstimate";
import * as api from "@/lib/api";

jest.mock("@/lib/api", () => ({
  fetchPayoutEstimate: jest.fn(),
}));

const mockFetchPayoutEstimate = api.fetchPayoutEstimate as jest.MockedFunction<typeof api.fetchPayoutEstimate>;

describe("usePayoutEstimate", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    act(() => { jest.runOnlyPendingTimers(); });
    jest.useRealTimers();
  });

  // ── Original contract tests ──────────────────────────────────────────────

  it("does not call API when side is null", async () => {
    renderHook(() => usePayoutEstimate("market-1", null, 100n));
    act(() => { jest.advanceTimersByTime(300); });
    expect(mockFetchPayoutEstimate).not.toHaveBeenCalled();
  });

  it("does not call API when amount is 0", async () => {
    renderHook(() => usePayoutEstimate("market-1", "FighterA", 0n));
    act(() => { jest.advanceTimersByTime(300); });
    expect(mockFetchPayoutEstimate).not.toHaveBeenCalled();
  });

  it("does not call API when amount is null", async () => {
    renderHook(() => usePayoutEstimate("market-1", "FighterA", null));
    act(() => { jest.advanceTimersByTime(300); });
    expect(mockFetchPayoutEstimate).not.toHaveBeenCalled();
  });

  it("calls API after 300ms debounce with valid inputs", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(150n);

    const { result } = renderHook(() =>
      usePayoutEstimate("market-1", "FighterA", 100n)
    );

    expect(result.current.isLoading).toBe(true);
    expect(result.current.estimate).toBe(null);

    act(() => { jest.advanceTimersByTime(300); });

    expect(mockFetchPayoutEstimate).toHaveBeenCalledWith("market-1", "FighterA", 100n);

    await waitFor(() => {
      expect(result.current.estimate).toBe(150n);
      expect(result.current.isLoading).toBe(false);
    });
  });

  it("cancels previous request when inputs change before debounce completes", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(150n);

    const { rerender } = renderHook(
      ({ side, amount }: { side: "FighterA" | "FighterB"; amount: bigint }) =>
        usePayoutEstimate("market-1", side, amount),
      { initialProps: { side: "FighterA" as const, amount: 100n } }
    );

    act(() => { jest.advanceTimersByTime(150); });
    rerender({ side: "FighterB" as const, amount: 200n });
    act(() => { jest.advanceTimersByTime(300); });

    expect(mockFetchPayoutEstimate).toHaveBeenCalledTimes(1);
    expect(mockFetchPayoutEstimate).toHaveBeenCalledWith("market-1", "FighterB", 200n);
  });

  it("debounces multiple rapid changes", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(150n);

    const { rerender } = renderHook(
      ({ amount }: { amount: bigint }) => usePayoutEstimate("market-1", "FighterA", amount),
      { initialProps: { amount: 100n } }
    );

    act(() => { jest.advanceTimersByTime(100); });
    rerender({ amount: 150n });
    act(() => { jest.advanceTimersByTime(100); });
    rerender({ amount: 200n });
    act(() => { jest.advanceTimersByTime(300); });

    expect(mockFetchPayoutEstimate).toHaveBeenCalledTimes(1);
    expect(mockFetchPayoutEstimate).toHaveBeenCalledWith("market-1", "FighterA", 200n);
  });

  it("handles API errors gracefully", async () => {
    mockFetchPayoutEstimate.mockRejectedValueOnce(new Error("API error"));

    const { result } = renderHook(() =>
      usePayoutEstimate("market-1", "FighterA", 100n)
    );

    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => {
      expect(result.current.estimate).toBe(null);
      expect(result.current.isLoading).toBe(false);
    });
  });

  it("resets estimate when side becomes null", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(150n);

    const { result, rerender } = renderHook(
      ({ side }: { side: "FighterA" | null }) => usePayoutEstimate("market-1", side, 100n),
      { initialProps: { side: "FighterA" as "FighterA" | null } }
    );

    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => {
      expect(result.current.estimate).toBe(150n);
    });

    rerender({ side: null });
    expect(result.current.estimate).toBe(null);
  });

  it("resets estimate when amount becomes 0", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(150n);

    const { result, rerender } = renderHook(
      ({ amount }: { amount: bigint }) => usePayoutEstimate("market-1", "FighterA", amount),
      { initialProps: { amount: 100n } }
    );

    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => {
      expect(result.current.estimate).toBe(150n);
    });

    rerender({ amount: 0n });
    expect(result.current.estimate).toBe(null);
  });

  // ── New: quotedAt / isStale / error / refresh (F-180 / Issue #1691) ──────

  it("quotedAt is null before the first successful fetch", () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(100n);
    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));
    expect(result.current.quotedAt).toBeNull();
  });

  it("quotedAt is set to an ISO string after a successful fetch", async () => {
    const before = new Date().toISOString();
    mockFetchPayoutEstimate.mockResolvedValueOnce(100n);
    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => {
      expect(result.current.quotedAt).not.toBeNull();
    });

    const after = new Date().toISOString();
    expect(result.current.quotedAt! >= before).toBe(true);
    expect(result.current.quotedAt! <= after).toBe(true);
  });

  it("isStale is false immediately after a successful fetch", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(100n);
    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => { expect(result.current.isLoading).toBe(false); });

    expect(result.current.isStale).toBe(false);
  });

  it(`isStale becomes true after ${QUOTE_STALE_AFTER_MS}ms`, async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(100n);
    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    act(() => { jest.advanceTimersByTime(300); });
    await waitFor(() => { expect(result.current.isLoading).toBe(false); });

    expect(result.current.isStale).toBe(false);

    act(() => { jest.advanceTimersByTime(QUOTE_STALE_AFTER_MS); });
    expect(result.current.isStale).toBe(true);
  });

  it("error is set and isStale is true when fetch fails", async () => {
    mockFetchPayoutEstimate.mockRejectedValueOnce(new Error("Network error"));

    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).not.toBeNull();
      expect(result.current.isStale).toBe(true);
    });

    expect(result.current.error?.message).toBe("Network error");
  });

  it("error is cleared and isStale resets after a subsequent successful fetch", async () => {
    mockFetchPayoutEstimate
      .mockRejectedValueOnce(new Error("first fail"))
      .mockResolvedValueOnce(200n);

    const { result, rerender } = renderHook(
      ({ amount }: { amount: bigint }) => usePayoutEstimate("market-1", "FighterA", amount),
      { initialProps: { amount: 100n } }
    );

    act(() => { jest.advanceTimersByTime(300); });
    await waitFor(() => { expect(result.current.error).not.toBeNull(); });

    // Trigger a new fetch by changing inputs
    rerender({ amount: 200n });
    act(() => { jest.advanceTimersByTime(300); });

    await waitFor(() => {
      expect(result.current.error).toBeNull();
      expect(result.current.isStale).toBe(false);
      expect(result.current.estimate).toBe(200n);
    });
  });

  it("failed refresh retains the last good estimate and surfaces the error", async () => {
    mockFetchPayoutEstimate
      .mockResolvedValueOnce(150n)         // first auto-fetch succeeds
      .mockRejectedValueOnce(new Error("refresh failed")); // manual refresh fails

    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    act(() => { jest.advanceTimersByTime(300); });
    await waitFor(() => { expect(result.current.estimate).toBe(150n); });

    // Manually refresh
    act(() => { result.current.refresh(); });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Previous estimate is preserved
    expect(result.current.estimate).toBe(150n);
    // Error is surfaced
    expect(result.current.error?.message).toBe("refresh failed");
  });

  it("refresh is callable immediately without waiting for the debounce", async () => {
    mockFetchPayoutEstimate.mockResolvedValueOnce(99n);
    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    // Don't advance timers — call refresh immediately
    act(() => { result.current.refresh(); });

    await waitFor(() => {
      expect(mockFetchPayoutEstimate).toHaveBeenCalledTimes(1);
      expect(result.current.estimate).toBe(99n);
    });
  });

  it("refresh resets isStale and updates quotedAt", async () => {
    mockFetchPayoutEstimate
      .mockResolvedValueOnce(100n)
      .mockResolvedValueOnce(110n);

    const { result } = renderHook(() => usePayoutEstimate("market-1", "FighterA", 100n));

    act(() => { jest.advanceTimersByTime(300); });
    await waitFor(() => { expect(result.current.estimate).toBe(100n); });

    // Advance to make it stale
    act(() => { jest.advanceTimersByTime(QUOTE_STALE_AFTER_MS); });
    expect(result.current.isStale).toBe(true);
    const firstQuotedAt = result.current.quotedAt;

    // Manual refresh
    act(() => { result.current.refresh(); });
    await waitFor(() => { expect(result.current.isLoading).toBe(false); });

    expect(result.current.isStale).toBe(false);
    expect(result.current.quotedAt).not.toBe(firstQuotedAt);
    expect(result.current.estimate).toBe(110n);
  });

  // ── Race-condition guard ──────────────────────────────────────────────────

  it("a late response from an older request does not overwrite the newer quote", async () => {
    let resolveFirst!: (v: bigint) => void;
    let resolveSecond!: (v: bigint) => void;

    // First request resolves late; second resolves quickly
    mockFetchPayoutEstimate
      .mockImplementationOnce(
        () => new Promise<bigint>((res) => { resolveFirst = res; })
      )
      .mockImplementationOnce(
        () => new Promise<bigint>((res) => { resolveSecond = res; })
      );

    const { result, rerender } = renderHook(
      ({ amount }: { amount: bigint }) => usePayoutEstimate("market-1", "FighterA", amount),
      { initialProps: { amount: 100n } }
    );

    // First debounce fires
    act(() => { jest.advanceTimersByTime(300); });

    // Before the first resolves, change the input so a second request starts
    rerender({ amount: 200n });
    act(() => { jest.advanceTimersByTime(300); });

    // Resolve the second (newer) request first
    act(() => { resolveSecond(999n); });
    await waitFor(() => { expect(result.current.estimate).toBe(999n); });

    // Now resolve the first (stale) request — its value must be ignored
    act(() => { resolveFirst(111n); });

    // Estimate stays at 999n (the newer response)
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current.estimate).toBe(999n);
  });
});
