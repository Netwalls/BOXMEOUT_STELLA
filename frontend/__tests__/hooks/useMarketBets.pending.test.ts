import { act, renderHook } from "@testing-library/react";
import { useMarketBets } from "@/hooks/useMarketBets";
import { BET, mockFetchMarketBets } from "./mockApiClient";

jest.mock("@/lib/api");

const TX = "ab".repeat(32);
const OPTIONS = { pollIntervalMs: 1_000, prolongedAfterMs: 3_000 };
const indexedBet = { ...BET, id: TX };

/** Lets pending fetch promises resolve and React flush the resulting state. */
async function flush() {
  await act(async () => {});
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-07-01T00:00:00Z"));
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe("useMarketBets — pending indexing (#1676)", () => {
  it("starts with nothing pending", async () => {
    mockFetchMarketBets.mockResolvedValue([]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();
    expect(result.current.pendingIndexing).toEqual([]);
  });

  it("reports a confirmed-but-unindexed bet as delayed with its tx reference", async () => {
    mockFetchMarketBets.mockResolvedValue([BET]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX));

    expect(result.current.pendingIndexing).toEqual([
      { txHash: TX, confirmedAt: Date.now(), stage: "delayed" },
    ]);
  });

  it("keeps the original tx reference while indexing is delayed and then prolonged", async () => {
    mockFetchMarketBets.mockResolvedValue([BET]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX));
    const confirmedAt = result.current.pendingIndexing[0]!.confirmedAt;

    await advance(1_000);
    expect(result.current.pendingIndexing[0]).toMatchObject({ txHash: TX, stage: "delayed" });

    await advance(2_000); // 3s total — crosses the prolonged threshold
    expect(result.current.pendingIndexing).toEqual([
      { txHash: TX, confirmedAt, stage: "prolonged" },
    ]);

    await advance(10_000); // still waiting, reference unchanged
    expect(result.current.pendingIndexing).toEqual([
      { txHash: TX, confirmedAt, stage: "prolonged" },
    ]);
  });

  it("polls the feed while pending and clears the status once the bet is indexed", async () => {
    mockFetchMarketBets.mockResolvedValue([BET]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();
    const initialCalls = mockFetchMarketBets.mock.calls.length;

    act(() => result.current.trackPendingBet(TX));

    // First poll: indexer hasn't caught up yet.
    await advance(1_000);
    expect(mockFetchMarketBets.mock.calls.length).toBe(initialCalls + 1);
    expect(result.current.pendingIndexing).toHaveLength(1);

    // Second poll: the bet appears.
    mockFetchMarketBets.mockResolvedValue([indexedBet, BET]);
    await advance(1_000);

    expect(result.current.pendingIndexing).toEqual([]);
    expect(result.current.bets.map((b) => b.id)).toContain(TX);

    // Polling stops once nothing is pending.
    const callsAfterReconcile = mockFetchMarketBets.mock.calls.length;
    await advance(5_000);
    expect(mockFetchMarketBets.mock.calls.length).toBe(callsAfterReconcile);
  });

  it("reconciles even after a prolonged delay", async () => {
    mockFetchMarketBets.mockResolvedValue([]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX));
    await advance(5_000);
    expect(result.current.pendingIndexing[0]?.stage).toBe("prolonged");

    mockFetchMarketBets.mockResolvedValue([indexedBet]);
    await advance(1_000);
    expect(result.current.pendingIndexing).toEqual([]);
  });

  it("matches the indexed bet case-insensitively", async () => {
    mockFetchMarketBets.mockResolvedValue([]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX.toUpperCase()));
    mockFetchMarketBets.mockResolvedValue([indexedBet]);
    await advance(1_000);

    expect(result.current.pendingIndexing).toEqual([]);
  });

  it("does nothing when the bet is already in the feed", async () => {
    mockFetchMarketBets.mockResolvedValue([indexedBet]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX));
    expect(result.current.pendingIndexing).toEqual([]);
  });

  it("keeps the first confirmation time when the same tx is tracked twice", async () => {
    mockFetchMarketBets.mockResolvedValue([]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX));
    const first = result.current.pendingIndexing[0]!.confirmedAt;
    await advance(500);
    act(() => result.current.trackPendingBet(TX));

    expect(result.current.pendingIndexing).toHaveLength(1);
    expect(result.current.pendingIndexing[0]!.confirmedAt).toBe(first);
  });

  it("tracks several pending bets independently", async () => {
    const TX2 = "cd".repeat(32);
    mockFetchMarketBets.mockResolvedValue([]);
    const { result } = renderHook(() => useMarketBets("mkt-1", OPTIONS));
    await flush();

    act(() => result.current.trackPendingBet(TX));
    act(() => result.current.trackPendingBet(TX2));
    expect(result.current.pendingIndexing.map((p) => p.txHash)).toEqual([TX, TX2]);

    mockFetchMarketBets.mockResolvedValue([indexedBet]);
    await advance(1_000);
    expect(result.current.pendingIndexing.map((p) => p.txHash)).toEqual([TX2]);
  });
});
