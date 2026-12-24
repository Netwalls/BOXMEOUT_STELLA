"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { BetSide, fetchPayoutEstimate } from "@/lib/api";

// A quote is considered stale after this many milliseconds without a successful refresh.
export const QUOTE_STALE_AFTER_MS = 30_000;

export interface UsePayoutEstimateResult {
  estimate: bigint | null;
  isLoading: boolean;
  /** ISO string of the most recent successful fetch, or null if no quote yet. */
  quotedAt: string | null;
  /** True when the last successful quote is older than QUOTE_STALE_AFTER_MS. */
  isStale: boolean;
  /** Error from the most recent failed fetch attempt, or null. */
  error: Error | null;
  /**
   * Trigger an immediate refresh of the payout quote.
   * Safe to call concurrently — a stale response from an older request cannot
   * overwrite a newer one (guarded by a monotonic request counter).
   */
  refresh: () => void;
}

/**
 * Debounced hook (300ms) that calls the payout estimate API whenever
 * side or amount changes. Returns null while inputs are invalid or loading.
 *
 * Extends the original hook with:
 * - `quotedAt`  — timestamp of the last successful fetch.
 * - `isStale`   — true when the quote is older than QUOTE_STALE_AFTER_MS.
 * - `error`     — error from the last failed fetch (preserved until a
 *                 successful fetch or until inputs clear).
 * - `refresh`   — imperative handle for an immediate manual refresh.
 *
 * Race-condition safety: each fetch carries a monotonic sequence number.
 * A response arriving for an older request (because a newer one has already
 * started) is silently discarded, so a late network response can never
 * overwrite a fresher quote.
 */
export function usePayoutEstimate(
  market_id: string,
  side: BetSide | null,
  amount: bigint | null,
  pools: MarketPools | null = null
): UsePayoutEstimateResult {
  const [estimate, setEstimate] = useState<bigint | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [quotedAt, setQuotedAt] = useState<string | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Monotonic counter — increments on every new fetch attempt.
  // A response is accepted only when its seq matches the latest seq.
  const seqRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const staleTimerRef = useRef<ReturnType<typeof setTimeout>>();

  /** Core fetch logic shared by the debounced effect and the manual refresh. */
  const doFetch = useCallback(
    async (seq: number) => {
      if (!side || !amount || amount === 0n) return;

      setIsLoading(true);
      try {
        const result = await fetchPayoutEstimate(market_id, side, amount);
        // Discard late responses from older requests
        if (seq !== seqRef.current) return;
        setEstimate(result);
        setQuotedAt(new Date().toISOString());
        setError(null);
        setIsStale(false);

        // Schedule the stale transition
        if (staleTimerRef.current) clearTimeout(staleTimerRef.current);
        staleTimerRef.current = setTimeout(() => {
          setIsStale(true);
        }, QUOTE_STALE_AFTER_MS);
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err : new Error("Failed to fetch payout estimate"));
        // Keep the last good estimate visible but mark stale on error too
        setIsStale(true);
      } finally {
        if (seq === seqRef.current) {
          setIsLoading(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [market_id, side, amount]
  );

  /** Manual refresh — bypasses the 300ms debounce. */
  const refresh = useCallback(() => {
    if (!side || !amount || amount === 0n) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    seqRef.current += 1;
    const seq = seqRef.current;
    setIsLoading(true);
    void doFetch(seq);
  }, [side, amount, doFetch]);

  // Debounced auto-fetch whenever inputs change.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (!side || !amount || amount === 0n) {
      setEstimate(null);
      setIsLoading(false);
      setQuotedAt(null);
      setIsStale(false);
      setError(null);
      if (staleTimerRef.current) clearTimeout(staleTimerRef.current);
      return;
    }

    setIsLoading(true);
    seqRef.current += 1;
    const seq = seqRef.current;

    debounceRef.current = setTimeout(() => {
      void doFetch(seq);
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [market_id, side, amount, doFetch]);

  // Clean up stale timer on unmount.
  useEffect(() => {
    return () => {
      if (staleTimerRef.current) clearTimeout(staleTimerRef.current);
    };
  }, []);

  return { estimate, isLoading, quotedAt, isStale, error, refresh };
}
