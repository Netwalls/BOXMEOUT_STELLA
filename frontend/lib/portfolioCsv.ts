import type { Bet, Market } from "./api";
import { getPositionResult, getRealizedReturn, stroopsToXlm } from "./portfolioPositions";

export const PORTFOLIO_CSV_HEADER = [
  "Bet ID",
  "Market ID",
  "Fight",
  "Side",
  "Stake (XLM)",
  "Result",
  "Realized payout/refund (XLM)",
  "Payout status",
  "Placed At",
] as const;

/**
 * Quotes a cell and neutralises spreadsheet formulas: text starting with
 * = + - @ (or a tab/CR) gets a leading apostrophe so it isn't evaluated.
 */
export function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function stakeOf(bet: Bet): string {
  try {
    return stroopsToXlm(BigInt(bet.amount), 7);
  } catch {
    return "";
  }
}

export function portfolioCsvRow(bet: Bet, market: Market | undefined): string[] {
  const realized = getRealizedReturn(bet, market);
  const placed = new Date(bet.placedAt);
  return [
    bet.id,
    bet.marketId,
    market ? `${market.fighterA.name} vs ${market.fighterB.name}` : "",
    bet.side,
    stakeOf(bet),
    getPositionResult(bet, market),
    realized.amount === null ? "" : stroopsToXlm(realized.amount, 7),
    realized.label,
    isNaN(placed.getTime()) ? bet.placedAt : placed.toISOString(),
  ];
}

/** CSV for exactly the given rows, in the given order. */
export function buildPortfolioCsv(bets: Bet[], markets: Record<string, Market>): string {
  return [
    [...PORTFOLIO_CSV_HEADER],
    ...bets.map((b) => portfolioCsvRow(b, markets[b.marketId])),
  ]
    .map((row) => row.map(escapeCsvCell).join(","))
    .join("\n");
}

export function downloadCsv(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
