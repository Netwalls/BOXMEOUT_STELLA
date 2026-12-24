import type { Bet, Market } from "./api";

/**
 * #1687 — portfolio totals split into what is confirmed (positions whose
 * outcome is known) and what is only an estimate (positions still open).
 *
 * All arithmetic is done in stroops with BigInt so totals are exact; convert
 * for display with `stroopsToXlmString`.
 */

export type PositionState = "won" | "lost" | "refunded" | "unresolved";

export interface PositionBreakdown {
  bet: Bet;
  state: PositionState;
  stake: bigint;
  /** Known return for a settled position (payout, refund or 0); null while unresolved. */
  confirmedReturn: bigint | null;
  /**
   * Estimated return if the bet's side wins, from current pools (gross,
   * before fees). Only for unresolved positions; null when it can't be
   * estimated (no market data or an empty side pool).
   */
  estimatedReturn: bigint | null;
}

export interface PortfolioTotals {
  // ── Confirmed (outcome known) ──
  /** Stakes in positions whose outcome is known (won, lost, refunded). */
  settledStake: bigint;
  /** Payouts + refunds from those positions. */
  settledReturns: bigint;
  /** Portion of settledReturns already claimed. */
  receivedReturns: bigint;
  /** Portion of settledReturns not yet claimed. */
  awaitingClaim: bigint;
  /** settledReturns − settledStake. */
  realizedPnl: bigint;

  // ── Pending (estimates) ──
  /** Stakes in positions still open. */
  openStake: bigint;
  /** Sum of estimated returns for open positions that could be estimated. */
  estimatedPendingReturns: bigint;
  /** Open positions with no estimate (excluded from estimatedPendingReturns). */
  unestimatedCount: number;
  /** settledReturns + estimatedPendingReturns — explicitly includes estimates. */
  totalWithEstimates: bigint;

  counts: Record<PositionState, number>;
}

const ZERO = BigInt(0);

function toBig(value: string | null | undefined): bigint | null {
  if (value == null || value === "") return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

/** Gross return if `bet.side` wins at the market's current pools. */
export function estimateReturnIfWon(bet: Bet, market: Market | undefined): bigint | null {
  if (!market) return null;
  const stake = toBig(bet.amount);
  const poolA = toBig(market.poolA);
  const poolB = toBig(market.poolB);
  if (stake === null || poolA === null || poolB === null) return null;
  const sidePool = bet.side === "FighterA" ? poolA : poolB;
  if (sidePool <= ZERO) return null;
  // Pools already include this bet: share of the whole pot in proportion to stake.
  return (stake * (poolA + poolB)) / sidePool;
}

export function classifyPosition(bet: Bet, market: Market | undefined): PositionBreakdown {
  const stake = toBig(bet.amount) ?? ZERO;
  const base = { bet, stake };

  if (market?.status === "Cancelled" || (market?.status === "Resolved" && market.outcome === "NoContest")) {
    return { ...base, state: "refunded", confirmedReturn: stake, estimatedReturn: null };
  }

  if (market?.status === "Resolved" && market.outcome) {
    if (market.outcome === bet.side) {
      const payout = toBig(bet.payout);
      if (payout !== null) {
        return { ...base, state: "won", confirmedReturn: payout, estimatedReturn: null };
      }
      // Won, but the payout hasn't been reported yet: not confirmed, estimate it.
      return {
        ...base,
        state: "unresolved",
        confirmedReturn: null,
        estimatedReturn: estimateReturnIfWon(bet, market),
      };
    }
    if (market.outcome === "Draw") {
      // A draw returns stakes, like a refund.
      return { ...base, state: "refunded", confirmedReturn: stake, estimatedReturn: null };
    }
    return { ...base, state: "lost", confirmedReturn: ZERO, estimatedReturn: null };
  }

  // Open, Locked, Disputed, or market data not loaded.
  return {
    ...base,
    state: "unresolved",
    confirmedReturn: null,
    estimatedReturn: estimateReturnIfWon(bet, market),
  };
}

export function computePortfolioTotals(
  bets: Bet[],
  markets: Record<string, Market>
): PortfolioTotals {
  const totals: PortfolioTotals = {
    settledStake: ZERO,
    settledReturns: ZERO,
    receivedReturns: ZERO,
    awaitingClaim: ZERO,
    realizedPnl: ZERO,
    openStake: ZERO,
    estimatedPendingReturns: ZERO,
    unestimatedCount: 0,
    totalWithEstimates: ZERO,
    counts: { won: 0, lost: 0, refunded: 0, unresolved: 0 },
  };

  for (const bet of bets) {
    const p = classifyPosition(bet, markets[bet.marketId]);
    totals.counts[p.state] += 1;

    if (p.confirmedReturn !== null) {
      totals.settledStake += p.stake;
      totals.settledReturns += p.confirmedReturn;
      if (bet.claimed) totals.receivedReturns += p.confirmedReturn;
      else totals.awaitingClaim += p.confirmedReturn;
    } else {
      totals.openStake += p.stake;
      if (p.estimatedReturn !== null) totals.estimatedPendingReturns += p.estimatedReturn;
      else totals.unestimatedCount += 1;
    }
  }

  totals.realizedPnl = totals.settledReturns - totals.settledStake;
  totals.totalWithEstimates = totals.settledReturns + totals.estimatedPendingReturns;
  return totals;
}

/** Exact stroops → "1,234.56 XLM"-style string (2 dp, truncated toward zero). */
export function stroopsToXlmString(stroops: bigint, { signed = false } = {}): string {
  const negative = stroops < ZERO;
  const abs = negative ? -stroops : stroops;
  const whole = abs / BigInt(10_000_000);
  const cents = (abs % BigInt(10_000_000)) / BigInt(100_000);
  const body = `${whole.toLocaleString("en-US")}.${cents.toString().padStart(2, "0")}`;
  const sign = negative ? "-" : signed && abs > ZERO ? "+" : "";
  return `${sign}${body} XLM`;
}
