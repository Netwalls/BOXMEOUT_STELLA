'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMarketBets } from '@/lib/api';
import type { Bet } from '@/lib/api';

/** How often to re-poll the bet feed while a confirmed bet awaits indexing. */
export const INDEXING_POLL_MS = 4_000;
/** After this long without the bet appearing, indexing is reported as prolonged. */
export const PROLONGED_INDEXING_MS = 30_000;

/**
 * A bet confirmed on-chain that has not yet shown up in the indexed feed.
 * `txHash` is the original transaction reference and never changes, however
 * long indexing takes.
 */
export interface PendingIndexedBet {
  txHash: string;
  /** Epoch ms when the transaction was confirmed. */
  confirmedAt: number;
  /** "delayed" while within the normal window, "prolonged" once it is exceeded. */
  stage: 'delayed' | 'prolonged';
}

export interface UseMarketBetsOptions {
  pollIntervalMs?: number;
  prolongedAfterMs?: number;
}

export interface UseMarketBetsResult {
  /** Bets for the market, sorted most-recent-first by `placedAt`. */
  bets: Bet[];
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
  /** Confirmed bets still waiting to appear in `bets`, oldest first. */
  pendingIndexing: PendingIndexedBet[];
  /**
   * Registers a confirmed transaction so it is reported as pending until the
   * matching bet (whose id is the tx hash) appears in the feed.
   */
  trackPendingBet: (txHash: string) => void;
}

const sameHash = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * #1116 — useMarketBets
 *
 * Fetches all bets for a given market and returns them sorted most-recent-first
 * so the activity feed always shows the latest action at the top.
 *
 * #1676 — also tracks bets that are confirmed but not yet indexed, polling the
 * feed until each one appears.
 *
 * @param market_id  The market whose bets should be fetched.
 */
export function useMarketBets(
  market_id: string,
  options: UseMarketBetsOptions = {},
): UseMarketBetsResult {
  const { pollIntervalMs = INDEXING_POLL_MS, prolongedAfterMs = PROLONGED_INDEXING_MS } = options;

  const [bets, setBets] = useState<Bet[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  // txHash -> confirmedAt (epoch ms). Insertion order = confirmation order.
  const [pending, setPending] = useState<Map<string, number>>(() => new Map());
  const [now, setNow] = useState(() => Date.now());
  const controllerRef = useRef<AbortController | null>(null);
  const betsRef = useRef<Bet[]>([]);

  const doFetch = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setIsLoading(true);
    setError(null);
    try {
      const data = await fetchMarketBets(market_id, undefined, controller.signal);
      if (controller.signal.aborted) return;
      // Sort descending by placedAt so the most-recent bet appears first.
      const sorted = [...data].sort(
        (a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime(),
      );
      betsRef.current = sorted;
      setBets(sorted);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err : new Error('Unknown error'));
    } finally {
      if (!controller.signal.aborted) setIsLoading(false);
    }
  }, [market_id]);

  const refetch = useCallback(() => {
    doFetch();
  }, [doFetch]);

  useEffect(() => {
    doFetch();
    return () => {
      controllerRef.current?.abort();
    };
  }, [doFetch]);

  const trackPendingBet = useCallback((txHash: string) => {
    if (!txHash) return;
    // Already indexed (e.g. a fast indexer beat the confirmation) — nothing to wait for.
    if (betsRef.current.some((b) => sameHash(b.id, txHash))) return;
    const confirmedAt = Date.now();
    setNow(confirmedAt);
    setPending((prev) => {
      // Keep the original confirmation time if the same tx is tracked twice.
      if (Array.from(prev.keys()).some((k) => sameHash(k, txHash))) return prev;
      const next = new Map(prev);
      next.set(txHash, confirmedAt);
      return next;
    });
  }, []);

  // Reconcile: drop pending entries whose bet has appeared in the feed.
  useEffect(() => {
    setPending((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Map(prev);
      for (const hash of prev.keys()) {
        if (bets.some((b) => sameHash(b.id, hash))) {
          next.delete(hash);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [bets]);

  // While anything is pending, poll the feed and advance the clock so the
  // delayed → prolonged transition is reflected.
  const hasPending = pending.size > 0;
  useEffect(() => {
    if (!hasPending) return;
    const handle = setInterval(() => {
      setNow(Date.now());
      doFetch();
    }, pollIntervalMs);
    return () => clearInterval(handle);
  }, [hasPending, pollIntervalMs, doFetch]);

  const pendingIndexing: PendingIndexedBet[] = Array.from(pending.entries()).map(
    ([txHash, confirmedAt]) => ({
      txHash,
      confirmedAt,
      stage: now - confirmedAt >= prolongedAfterMs ? 'prolonged' : 'delayed',
    }),
  );

  return { bets, isLoading, error, refetch, pendingIndexing, trackPendingBet };
}
