"use client";
import { useState } from "react";
import Link from "next/link";
import { Bet, Market } from "@/lib/api";
import { ClaimButton } from "./ClaimButton";
import type { ClaimReceipt } from "./ClaimButton";
import { useToast } from "@/components/ToastProvider";
import { settlementExplorerUrl } from "@/lib/stellar";

/**
 * Settlement cell: an explorer link when the bet has a valid settlement hash,
 * otherwise one consistent "unavailable" indicator (unsettled or legacy rows).
 */
function SettlementCell({ bet }: { bet: Bet }): JSX.Element {
  const url = settlementExplorerUrl(bet.settlementTxHash);
  if (!url) {
    return (
      <span className="text-xs text-gray-500" data-testid={`settlement-unavailable-${bet.id}`}>
        <span aria-hidden="true">—</span>
        <span className="sr-only">Settlement transaction unavailable</span>
      </span>
    );
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="text-xs text-amber-400 underline hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
    >
      View tx
      <span className="sr-only"> for bet {bet.id} on Stellar Expert (opens in a new tab)</span>
    </a>
  );
}

export interface PortfolioTableProps {
  bets: Bet[];
  markets: Record<string, Market>;
  /** Called after any individual claim succeeds so the parent can refresh data. */
  onClaimSuccess?: () => void;
  /** Controlled active filter; omit to let the table manage it. */
  filter?: PortfolioFilter;
  onFilterChange?: (filter: PortfolioFilter) => void;
  /**
   * Receives the CSV for exactly the rows on screen (active filter + sort).
   * Defaults to downloading it as a file.
   */
  onExportCsv?: (csv: string, filename: string) => void;
}

// ─── Sort ─────────────────────────────────────────────────────────────────────

type SortKey = "fight" | "side" | "amount" | "status" | "payout" | "date";

function cmpBig(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function safeBig(value: string): bigint {
  try {
    return BigInt(value);
  } catch {
    return BigInt(0);
  }
}

function sortBets(
  bets: Bet[],
  markets: Record<string, Market>,
  sortKey: SortKey,
  asc: boolean
): Bet[] {
  return [...bets].sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case "fight": {
        const mA = markets[a.marketId];
        const mB = markets[b.marketId];
        cmp = (mA ? `${mA.fighterA.name} vs ${mA.fighterB.name}` : a.marketId).localeCompare(
          mB ? `${mB.fighterA.name} vs ${mB.fighterB.name}` : b.marketId
        );
        break;
      }
      case "side":
        cmp = a.side.localeCompare(b.side);
        break;
      case "amount":
        cmp = cmpBig(safeBig(a.amount), safeBig(b.amount));
        break;
      case "status":
        cmp = String(a.claimed).localeCompare(String(b.claimed));
        break;
      case "payout": {
        // Unknown amounts sort below confirmed zeros.
        const rA = getRealizedReturn(a, markets[a.marketId]).amount ?? BigInt(-1);
        const rB = getRealizedReturn(b, markets[b.marketId]).amount ?? BigInt(-1);
        cmp = cmpBig(rA, rB);
        break;
      }
      case "date":
        cmp = new Date(a.placedAt).getTime() - new Date(b.placedAt).getTime();
        break;
    }
    return asc ? cmp : -cmp;
  });
}

// ─── Realized payout cell ─────────────────────────────────────────────────────

const REALIZED_TONE: Record<RealizedKind, string> = {
  paid: "text-green-400",
  unclaimed: "text-amber-300",
  "awaiting-payout": "text-gray-400",
  refunded: "text-sky-300",
  "refund-unclaimed": "text-amber-300",
  zero: "text-gray-300",
  pending: "text-gray-500",
};

function RealizedCell({ bet, market }: { bet: Bet; market: Market | undefined }) {
  const r = getRealizedReturn(bet, market);
  return (
    <div data-testid={`realized-${bet.id}`} data-kind={r.kind}>
      <span className={`block font-medium ${REALIZED_TONE[r.kind]}`}>
        {r.amount === null ? "—" : `${stroopsToXlm(r.amount)} XLM`}
      </span>
      <span className="block text-[11px] text-gray-500">{r.label}</span>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export function PortfolioTable({
  bets,
  markets,
  onClaimSuccess,
  filter,
  onFilterChange,
  onExportCsv = downloadCsv,
}: PortfolioTableProps): JSX.Element {
  const [ownFilter, setOwnFilter] = useState<PortfolioFilter>("All");
  const activeFilter = filter ?? ownFilter;
  const setActiveFilter = (f: PortfolioFilter) => {
    if (filter === undefined) setOwnFilter(f);
    onFilterChange?.(f);
  };
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [asc, setAsc] = useState(false); // newest first by default
  const { addToast: showToast } = useToast();

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setAsc((a) => !a);
    } else {
      setSortKey(key);
      setAsc(true);
    }
  }

  function handleClaimed(_receipt: ClaimReceipt) {
    showToast("Bet claimed successfully!", "success");
    onClaimSuccess?.();
  }

  if (bets.length === 0) {
    return (
      <div className="text-center py-16 text-gray-500">
        <p className="text-4xl mb-3">📋</p>
        <p className="mb-6">No bets yet. Head to a market to place your first bet!</p>
        <Link
          href="/"
          className="inline-flex items-center px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-black text-sm font-semibold transition-colors"
        >
          Browse markets
        </Link>
      </div>
    );
  }

  // The same rows feed the table and the CSV export (#1686).
  const filtered = filterPortfolioBets(bets, markets, activeFilter);
  const sorted = sortBets(filtered, markets, sortKey, asc);
  const rowWord = sorted.length === 1 ? "row" : "rows";
  const scopeText = `${sorted.length} ${rowWord}: ${PORTFOLIO_FILTER_SCOPE[activeFilter]}`;

  function handleExport() {
    if (sorted.length === 0) return;
    const suffix = activeFilter === "All" ? "" : `-${activeFilter.toLowerCase()}`;
    onExportCsv(buildPortfolioCsv(sorted, markets), `boxmeout-positions${suffix}.csv`);
  }

  function Th({
    label,
    sk,
    align = "left",
  }: {
    label: string;
    sk: SortKey;
    align?: "left" | "right";
  }) {
    const active = sortKey === sk;
    return (
      <th
        onClick={() => toggleSort(sk)}
        aria-sort={active ? (asc ? "ascending" : "descending") : "none"}
        className={`px-4 py-3 text-${align} text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer select-none whitespace-nowrap hover:text-white transition-colors`}
      >
        {label}
        {active ? (asc ? " ↑" : " ↓") : ""}
      </th>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Filter tabs */}
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter bets">
          {PORTFOLIO_FILTERS.map((tab) => {
            const count = filterPortfolioBets(bets, markets, tab).length;
            const isActive = activeFilter === tab;
            return (
              <button
                key={tab}
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveFilter(tab)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                  isActive
                    ? "bg-amber-500 text-black"
                    : "bg-gray-800 text-gray-400 hover:bg-gray-700 hover:text-white"
                }`}
              >
                {tab}
                {tab !== "All" && (
                  <span
                    className={`ml-1.5 text-[10px] ${isActive ? "text-black/70" : "text-gray-500"}`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Export exactly what the table shows */}
        <div className="flex items-center gap-2">
          <p id="portfolio-export-scope" className="text-xs text-gray-400" aria-live="polite">
            Exports {scopeText}
          </p>
          <button
            type="button"
            onClick={handleExport}
            disabled={sorted.length === 0}
            aria-describedby="portfolio-export-scope"
            className="flex items-center gap-2 rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-300 hover:border-gray-400 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-3.5 w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
              />
            </svg>
            Export CSV
          </button>
        </div>
      </div>

      {/* Table */}
      {sorted.length === 0 ? (
        <div className="text-center py-10 text-gray-500 rounded-xl border border-gray-700">
          <p>No bets match the &ldquo;{activeFilter}&rdquo; filter.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-700">
          <table className="min-w-full text-sm text-left">
            <thead className="bg-gray-800">
              <tr>
                <Th label="Fight" sk="fight" />
                <Th label="Side" sk="side" />
                <Th label="Stake" sk="amount" />
                <Th label="Date" sk="date" />
                <Th label="Status" sk="status" />
                <Th label="Realized payout / refund" sk="payout" />
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap">
                  Settlement
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap">
                  Action
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {sorted.map((bet) => {
                const m = markets[bet.marketId];
                const fight = m ? `${m.fighterA.name} vs ${m.fighterB.name}` : bet.marketId;
                const placedDate = new Date(bet.placedAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                });

                return (
                  <tr
                    key={bet.id}
                    data-bet-id={bet.id}
                    className="bg-gray-900 hover:bg-gray-800 transition-colors"
                  >
                    <td className="px-4 py-3 text-white whitespace-nowrap">{fight}</td>
                    <td className="px-4 py-3 text-gray-300 whitespace-nowrap">{bet.side}</td>
                    <td
                      className="px-4 py-3 text-gray-300 whitespace-nowrap"
                      data-testid={`stake-${bet.id}`}
                    >
                      {stroopsToXlm(safeBig(bet.amount))} XLM
                    </td>
                    <td className="px-4 py-3 text-gray-500 whitespace-nowrap text-xs">
                      {placedDate}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs ${
                          bet.claimed ? "bg-green-800 text-green-200" : "bg-gray-700 text-gray-300"
                        }`}
                      >
                        {bet.claimed ? "Claimed" : "Pending"}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <SettlementCell bet={bet} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <ClaimButton
                        bet={bet}
                        market={m}
                        onClaimed={handleClaimed}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
