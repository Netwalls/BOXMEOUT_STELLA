"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchMarketById, type Market } from "@/lib/api";

/** How often the market is re-fetched while it is mounted. */
export const MARKET_POLL_INTERVAL_MS = 10_000;

interface Snapshot {
  marketId: string;
  market: Market;
  /** Epoch ms of the last successful response for this market. */
  updatedAt: number;
}

interface Failure {
  marketId: string;
  error: Error;
}

export interface UseMarketResult {
  /** Last successful market for `marketId`, or null. Never data from a different market. */
  market: Market | null;
  /** True while a request for `marketId` is in flight. */
  isLoading: boolean;
  /** Error from the most recent request for `marketId`, cleared on the next success. */
  error: Error | null;
  /** Epoch ms of the last successful response, or null if none has arrived for `marketId`. */
  lastUpdatedAt: number | null;
  /** True when a snapshot exists but the most recent refresh failed. */
  isStale: boolean;
  /** Re-fetch the market now and restart the poll interval. */
  refetch: () => void;
}

/**
 * Fetches a market and keeps it fresh by polling. Results are tagged with the
 * market id they were requested for, so a late response for a previous market
 * is never returned for the current one. When a refresh fails, the last good
 * snapshot is kept and `isStale` is set so callers can mark it.
 */
export function useMarket(marketId: string): UseMarketResult {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!marketId) return;

    let active = true;
    let controller: AbortController | null = null;

    const load = () => {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      setPendingId(marketId);

      fetchMarketById(marketId, current.signal)
        .then((data) => {
          if (!active) return;
          setSnapshot({ marketId, market: data, updatedAt: Date.now() });
          setFailure(null);
        })
        .catch((err: unknown) => {
          if (!active || current.signal.aborted) return;
          setFailure({
            marketId,
            error: err instanceof Error ? err : new Error("Unknown error"),
          });
        })
        .finally(() => {
          if (active && controller === current) setPendingId(null);
        });
    };

    load();
    const interval = setInterval(load, MARKET_POLL_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(interval);
      controller?.abort();
    };
  }, [marketId, reloadToken]);

  const refetch = useCallback(() => setReloadToken((t) => t + 1), []);

  const current = snapshot?.marketId === marketId ? snapshot : null;
  const currentFailure = failure?.marketId === marketId ? failure : null;

  return {
    market: current?.market ?? null,
    isLoading: pendingId === marketId,
    error: currentFailure?.error ?? null,
    lastUpdatedAt: current?.updatedAt ?? null,
    isStale: Boolean(current && currentFailure),
    refetch,
  };
}
