"use client";
import { useState, useEffect, useMemo, useRef } from "react";
import { BetSide, fetchPayoutEstimate } from "@/lib/api";

/** Pool split in basis points (1/100 of a percent). `a + b === 10000` always. */
export interface PoolSplit {
  aBps: number;
  bBps: number;
}

export interface PoolShareEstimate {
  /** False when pool data is missing or unreadable (show "unavailable", not "no bets"). */
  available: boolean;
  /** Current split, or null when both pools are empty (no bets yet). */
  current: PoolSplit | null;
  /**
   * Estimated split once the selected stake is added to the chosen side, or
   * null when there's no valid side/stake. This is an estimate: other bets
   * may land before yours.
   */
  afterBet: PoolSplit | null;
}

export interface MarketPools {
  poolA: bigint;
  poolB: bigint;
}

export interface UsePayoutEstimateResult {
  estimate: bigint | null;
  isLoading: boolean;
  /** Current vs. estimated post-bet pool split (#1690). */
  poolShares: PoolShareEstimate;
}

const ZERO = BigInt(0);
const BPS = BigInt(10_000);

function split(a: bigint, b: bigint): PoolSplit | null {
  const total = a + b;
  if (total <= ZERO) return null;
  // Integer division, then give B the remainder so the two always sum to 100%.
  const aBps = Number((a * BPS) / total);
  return { aBps, bBps: 10_000 - aBps };
}

/**
 * Pure calculation behind the pool-share preview. Negative or missing inputs
 * are treated as unavailable rather than producing NaN.
 */
export function estimatePoolShares(
  pools: MarketPools | null,
  side: BetSide | null,
  stake: bigint | null
): PoolShareEstimate {
  if (!pools || pools.poolA < ZERO || pools.poolB < ZERO) {
    return { available: false, current: null, afterBet: null };
  }
  const current = split(pools.poolA, pools.poolB);
  if (!side || stake === null || stake <= ZERO) return { available: true, current, afterBet: null };
  const afterBet =
    side === "FighterA"
      ? split(pools.poolA + stake, pools.poolB)
      : split(pools.poolA, pools.poolB + stake);
  return { available: true, current, afterBet };
}

/** Formats basis points as a percentage with one decimal, e.g. 6250 → "62.5%". */
export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(1)}%`;
}

/** Synchronous pool-share preview for components that already hold the inputs. */
export function usePoolShareEstimate(
  pools: MarketPools | null,
  side: BetSide | null,
  stake: bigint | null
): PoolShareEstimate {
  const poolA = pools?.poolA;
  const poolB = pools?.poolB;
  return useMemo(
    () =>
      estimatePoolShares(
        poolA === undefined || poolB === undefined ? null : { poolA, poolB },
        side,
        stake
      ),
    [poolA, poolB, side, stake]
  );
}

/**
 * Debounced hook (300ms) that calls the payout estimate API whenever
 * side or amount changes. Returns null while inputs are invalid or loading.
 * Used to show live payout previews in BetAmountInput.
 *
 * Pass `pools` to also get the current vs. post-bet pool split, computed
 * locally (no extra request).
 */
export function usePayoutEstimate(
  market_id: string,
  side: BetSide | null,
  amount: bigint | null,
  pools: MarketPools | null = null
): UsePayoutEstimateResult {
  const [estimate, setEstimate] = useState<bigint | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();
  const poolShares = usePoolShareEstimate(pools, side, amount);

  useEffect(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    // Return early if inputs are invalid
    if (!side || !amount || amount === 0n) {
      setEstimate(null);
      setIsLoading(false);
      return;
    }

    // Set debounce timeout
    setIsLoading(true);
    timeoutRef.current = setTimeout(async () => {
      try {
        const result = await fetchPayoutEstimate(market_id, side, amount);
        setEstimate(result);
      } catch (error) {
        setEstimate(null);
      } finally {
        setIsLoading(false);
      }
    }, 300);

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, [market_id, side, amount]);

  return { estimate, isLoading, poolShares };
}
