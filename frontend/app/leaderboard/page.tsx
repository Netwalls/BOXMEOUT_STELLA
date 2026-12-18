"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Trophy } from "lucide-react";
import { fetchLeaderboard, LeaderboardEntry, LeaderboardPeriod } from "@/lib/api";
import { truncateAddress } from "@/lib/stellar";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { CopyButton } from "@/components/CopyButton";
import {
  RANKING_BASIS,
  annotateTies,
  describeStanding,
  formatPeriodRange,
  formatRangeDate,
  getPeriodRange,
  ordinal,
  RankedRow,
} from "@/lib/leaderboard";

// ─── Period tab config ────────────────────────────────────────────────────────

const PERIODS: { label: string; value: LeaderboardPeriod }[] = [
  { label: "7 Days", value: "7d" },
  { label: "30 Days", value: "30d" },
  { label: "All Time", value: "all" },
];

// ─── Copy-to-clipboard cell ───────────────────────────────────────────────────

function AddressCell({ address }: { address: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="font-mono text-sm text-gray-200">{truncateAddress(address)}</span>
      <CopyButton
        value={address}
        label={`Copy address ${address}`}
        copiedLabel="Copied!"
        copiedMessage="Address copied to clipboard"
        failedMessage="Could not copy address"
        className="text-gray-500 hover:text-amber-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
      />
    </span>
  );
}

// ─── Rank medal ───────────────────────────────────────────────────────────────

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) return <span className="text-xl" aria-label="1st place">🥇</span>;
  if (rank === 2) return <span className="text-xl" aria-label="2nd place">🥈</span>;
  if (rank === 3) return <span className="text-xl" aria-label="3rd place">🥉</span>;
  return (
    <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-gray-700 text-gray-300 text-xs font-bold">
      {rank}
    </span>
  );
}

// ─── Rank cell with tie marker (F-198) ────────────────────────────────────────

function RankCell({ row }: { row: RankedRow }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={describeStanding(row)}>
      <span aria-hidden="true">
        <RankBadge rank={row.rank} />
      </span>
      <span className="sr-only">{describeStanding(row)}</span>
      {row.tied && (
        <span
          aria-hidden="true"
          data-testid="tie-marker"
          className="rounded bg-gray-700 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-300"
        >
          T-{ordinal(row.sharedRank)}
        </span>
      )}
    </span>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function LeaderboardPage(): JSX.Element {
  const [period, setPeriod] = useState<LeaderboardPeriod>("7d");
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [generatedAt, setGeneratedAt] = useState<Date>(() => new Date());

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    fetchLeaderboard(period)
      .then((data) => {
        if (!cancelled) {
          setEntries(data);
          // The window ends when the ranking was produced; use the load time.
          setGeneratedAt(new Date());
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load leaderboard.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [period]);

  const rows = annotateTies(entries);
  const range = getPeriodRange(period, generatedAt);
  const rangeLabel = formatPeriodRange(period, generatedAt);

  return (
    <div className="container mx-auto px-4 py-8 max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Trophy className="h-7 w-7 text-amber-400" aria-hidden="true" />
        <h1 className="text-2xl font-bold text-white">Leaderboard</h1>
      </div>

      {/* Period tabs */}
      <div
        role="tablist"
        aria-label="Leaderboard period"
        className="flex gap-1 bg-gray-800 rounded-xl p-1 w-fit"
      >
        {PERIODS.map(({ label, value }) => (
          <button
            key={value}
            role="tab"
            aria-selected={period === value}
            onClick={() => setPeriod(value)}
            className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              period === value
                ? "bg-amber-500 text-black"
                : "text-gray-400 hover:text-white"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Effective date range for the selected period (F-199) */}
      <p className="text-sm text-gray-400" data-testid="period-range" aria-live="polite">
        {range ? (
          <>
            Showing bets placed from{" "}
            <time dateTime={range.start.toISOString()} className="text-gray-200">
              {formatRangeDate(range.start)}
            </time>{" "}
            to{" "}
            <time dateTime={range.end.toISOString()} className="text-gray-200">
              {formatRangeDate(range.end)}
            </time>
          </>
        ) : (
          <span className="text-gray-200">{rangeLabel}</span>
        )}
      </p>

      {/* Ranking basis & tie policy (F-198) */}
      <p className="text-xs text-gray-500" id="leaderboard-ranking-basis">
        {RANKING_BASIS} Rows marked <span className="font-semibold text-gray-300">T-</span> share
        that standing with another bettor.
      </p>

      {/* Content */}
      {isLoading ? (
        <LoadingSkeleton variant="table" count={10} />
      ) : error ? (
        <div
          role="alert"
          className="rounded-xl bg-red-900/20 border border-red-800 p-6 text-center text-red-400"
        >
          {error}
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-xl bg-gray-800 border border-gray-700 p-12 text-center text-gray-500">
          <Trophy className="h-10 w-10 mx-auto mb-3 opacity-30" aria-hidden="true" />
          <p className="text-lg font-medium">No data yet for this period.</p>
          <p className="text-sm mt-1">Place bets to appear on the leaderboard.</p>
        </div>
      ) : (
        <AnimatePresence mode="wait">
          <motion.div
            key={period}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
          >
            {/* Desktop table */}
            <div className="hidden sm:block overflow-x-auto rounded-xl border border-gray-700">
              <table className="w-full text-sm" aria-describedby="leaderboard-ranking-basis">
                <caption className="sr-only">
                  Leaderboard for {range ? `the past ${period}, ${rangeLabel}` : "all time"}
                </caption>
                <thead className="bg-gray-800">
                  <tr>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider w-16">
                      Rank
                    </th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider">
                      Address
                    </th>
                    <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-gray-400 uppercase tracking-wider">
                      Winnings
                    </th>
                    <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-gray-400 uppercase tracking-wider">
                      Bets
                    </th>
                    <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-gray-400 uppercase tracking-wider">
                      Win Rate
                    </th>
                    <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-gray-400 uppercase tracking-wider">
                      ROI
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800">
                  {rows.map((row) => {
                    const { entry } = row;
                    const winnings = (Number(BigInt(entry.totalWinnings)) / 1e7).toFixed(2);
                    const winRate =
                      entry.totalBets > 0
                        ? ((entry.winCount / entry.totalBets) * 100).toFixed(0)
                        : "—";
                    const roi = (entry.roi * 100).toFixed(1);
                    const roiPositive = entry.roi >= 0;

                    return (
                      <tr
                        key={entry.address}
                        className={`bg-gray-900 hover:bg-gray-800/60 transition-colors ${
                          entry.rank <= 3 ? "border-l-2 border-amber-500/40" : ""
                        }`}
                      >
                        <td className="px-4 py-3 text-center">
                          <RankCell row={row} />
                        </td>
                        <td className="px-4 py-3">
                          <AddressCell address={entry.address} />
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-amber-400">
                          {winnings} XLM
                        </td>
                        <td className="px-4 py-3 text-right text-gray-300">
                          {entry.totalBets}
                        </td>
                        <td className="px-4 py-3 text-right text-gray-300">
                          {winRate}{entry.totalBets > 0 ? "%" : ""}
                        </td>
                        <td className={`px-4 py-3 text-right font-medium ${roiPositive ? "text-green-400" : "text-red-400"}`}>
                          {roiPositive ? "+" : ""}{roi}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile card list */}
            <div className="sm:hidden space-y-3">
              {rows.map((row) => {
                const { entry } = row;
                const winnings = (Number(BigInt(entry.totalWinnings)) / 1e7).toFixed(2);
                const winRate =
                  entry.totalBets > 0
                    ? ((entry.winCount / entry.totalBets) * 100).toFixed(0)
                    : "—";
                const roi = (entry.roi * 100).toFixed(1);
                const roiPositive = entry.roi >= 0;

                return (
                  <div
                    key={entry.address}
                    className={`bg-gray-800 rounded-xl p-4 border ${
                      entry.rank <= 3 ? "border-amber-500/40" : "border-gray-700"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <RankCell row={row} />
                      <span className="font-bold text-amber-400">{winnings} XLM</span>
                    </div>
                    <div className="mb-2">
                      <AddressCell address={entry.address} />
                    </div>
                    <div className="flex gap-4 text-xs text-gray-400">
                      <span>{entry.totalBets} bets</span>
                      <span>Win rate: {winRate}{entry.totalBets > 0 ? "%" : ""}</span>
                      <span className={roiPositive ? "text-green-400" : "text-red-400"}>
                        ROI: {roiPositive ? "+" : ""}{roi}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
}
