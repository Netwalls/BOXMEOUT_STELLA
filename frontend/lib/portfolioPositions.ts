import type { Bet, Market } from "./api";

/**
 * Canonical result of one position, from the market's recorded outcome and
 * the bet's side. Refund rules match ClaimButton: a cancelled market or a
 * NoContest outcome refunds the stake. Any other recorded outcome that isn't
 * the bet's side (the other fighter, or a Draw) is a settled loss.
 */
export type PositionResult = "pending" | "won" | "lost" | "refund";

export function getPositionResult(bet: Bet, market: Market | undefined): PositionResult {
  if (!market) return "pending";
  if (market.status === "Cancelled" || market.outcome === "NoContest") return "refund";
  if (market.status !== "Resolved" || !market.outcome) return "pending"; // Open, Locked, Disputed
  return market.outcome === bet.side ? "won" : "lost";
}

// ─── Filters (shared by the table and the CSV export) ─────────────────────────

export type PortfolioFilter = "All" | "Open" | "Settled" | "Won" | "Lost" | "Refundable";

export const PORTFOLIO_FILTERS: PortfolioFilter[] = [
  "All",
  "Open",
  "Settled",
  "Won",
  "Lost",
  "Refundable",
];

/** Short description of what each filter covers, shown next to the export action. */
export const PORTFOLIO_FILTER_SCOPE: Record<PortfolioFilter, string> = {
  All: "all loaded positions",
  Open: "open positions (betting open or locked)",
  Settled: "settled positions (won, lost or refunded)",
  Won: "settled winning positions",
  Lost: "settled losing positions",
  Refundable: "unclaimed refundable positions",
};

export function getPortfolioPredicate(
  filter: PortfolioFilter
): (bet: Bet, market: Market | undefined) => boolean {
  switch (filter) {
    case "Open":
      return (_bet, market) => market?.status === "Open" || market?.status === "Locked";
    case "Settled":
      return (bet, market) => getPositionResult(bet, market) !== "pending";
    case "Won":
      return (bet, market) => getPositionResult(bet, market) === "won";
    case "Lost":
      return (bet, market) => getPositionResult(bet, market) === "lost";
    case "Refundable":
      return (bet, market) => !bet.claimed && getPositionResult(bet, market) === "refund";
    default:
      return () => true;
  }
}

export function filterPortfolioBets(
  bets: Bet[],
  markets: Record<string, Market>,
  filter: PortfolioFilter
): Bet[] {
  const predicate = getPortfolioPredicate(filter);
  return bets.filter((bet) => predicate(bet, markets[bet.marketId]));
}

// ─── Stake vs. realized payout (#1685) ────────────────────────────────────────

export type RealizedKind =
  /** Winning payout already claimed. */
  | "paid"
  /** Winning payout known but not claimed yet. */
  | "unclaimed"
  /** Won, but the payout amount hasn't been reported yet. */
  | "awaiting-payout"
  /** Refund already claimed. */
  | "refunded"
  /** Refund available but not claimed yet. */
  | "refund-unclaimed"
  /** Settled loss: a legitimate zero, not missing data. */
  | "zero"
  /** Result not known yet. */
  | "pending";

export interface RealizedReturn {
  kind: RealizedKind;
  /** Stroops; null when there is no confirmed amount yet. */
  amount: bigint | null;
  /** Human-readable status, e.g. "Claimed", "Lost — no payout". */
  label: string;
}

function toBig(value: string | null | undefined): bigint | null {
  if (value == null || value === "") return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export function getRealizedReturn(bet: Bet, market: Market | undefined): RealizedReturn {
  const result = getPositionResult(bet, market);
  switch (result) {
    case "won": {
      const payout = toBig(bet.payout);
      if (payout === null) {
        return { kind: "awaiting-payout", amount: null, label: "Payout not reported yet" };
      }
      return bet.claimed
        ? { kind: "paid", amount: payout, label: "Payout claimed" }
        : { kind: "unclaimed", amount: payout, label: "Payout not claimed yet" };
    }
    case "refund": {
      const stake = toBig(bet.amount) ?? BigInt(0);
      return bet.claimed
        ? { kind: "refunded", amount: stake, label: "Refund claimed" }
        : { kind: "refund-unclaimed", amount: stake, label: "Refund not claimed yet" };
    }
    case "lost":
      return { kind: "zero", amount: BigInt(0), label: "Lost, no payout" };
    default:
      return { kind: "pending", amount: null, label: "Result pending" };
  }
}

/** Exact stroops → XLM decimal string with the given number of places (truncated). */
export function stroopsToXlm(stroops: bigint, places = 2): string {
  const negative = stroops < BigInt(0);
  const abs = negative ? -stroops : stroops;
  const whole = abs / BigInt(10_000_000);
  const frac = (abs % BigInt(10_000_000)).toString().padStart(7, "0").slice(0, places);
  return `${negative ? "-" : ""}${whole.toString()}${places > 0 ? `.${frac}` : ""}`;
}
