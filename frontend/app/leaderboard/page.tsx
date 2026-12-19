"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Trophy } from "lucide-react";
import {
  fetchLeaderboard,
  fetchLeaderboardRank,
  LeaderboardEntry,
  LeaderboardPeriod,
  LeaderboardRank,
} from "@/lib/api";
import { useWallet } from "@/hooks/useWallet";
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

// ─── Own-wallet rank panel (F-197) ────────────────────────────────────────────

type OwnRankStatus = "disconnected" | "loading" | "error" | "ready";

function formatXlm(stroops: string): string {
  const value = Number(BigInt(stroops)) / 1e7;
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)} XLM`;
}

function OwnRankPanel({
  status,
  rank,
  period,
}: {
  status: OwnRankStatus;
  rank: LeaderboardRank | null;
  period: LeaderboardPeriod;
}): JSX.Element {
  const scope = period === "all" ? "all time" : `the last ${period}`;
  let body: JSX.Element;

  if (status === "disconnected") {
    body = <p className="text-gray-400">Connect your wallet to see your rank for {scope}.</p>;
  } else if (status === "loading") {
    body = <p className="text-gray-400" role="status">Loading your rank…</p>;
  } else if (status === "error") {
    body = <p className="text-red-400" role="alert">Could not load your rank. Try again later.</p>;
  } else if (!rank || !rank.entry) {
    // Unranked: no claimed bets in the period, or fewer than the minimum.
    body = (
      <p className="text-gray-400">
        You are not ranked for {scope} yet. Ranking needs at least {rank?.minBets ?? 3} claimed bets in this period.
      </p>
    );
  } else {
    const { entry } = rank;
    const winRate = entry.settledBets > 0 ? ((entry.wonBets / entry.settledBets) * 100).toFixed(0) : "—";
    body = (
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-gray-200">
        <p className="text-lg font-bold text-white">
          Your rank: #{entry.rank}
          <span className="text-sm font-normal text-gray-400"> of {rank.rankedBettors} ranked bettors</span>
        </p>
        <span className="text-amber-400 font-semibold">{formatXlm(entry.realisedProfit)}</span>
        <span>Win rate: {winRate}{entry.settledBets > 0 ? "%" : ""}</span>
        <span className={entry.roi >= 0 ? "text-green-400" : "text-red-400"}>
          ROI: {entry.roi >= 0 ? "+" : ""}{entry.roi.toFixed(1)}%
        </span>
      </div>
    );
  }

  return (
    <section
      aria-labelledby="own-rank-heading"
      className="rounded-xl bg-gray-800 border border-gray-700 p-4 text-sm"
    >
      <h2 id="own-rank-heading" className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">
        Your rank
      </h2>
      {body}
    </section>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function LeaderboardPage(): JSX.Element {
  const [period, setPeriod] = useState<LeaderboardPeriod>("7d");
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { address, isConnected } = useWallet();
  const [ownRank, setOwnRank] = useState<LeaderboardRank | null>(null);
  const [ownRankStatus, setOwnRankStatus] = useState<OwnRankStatus>("disconnected");

  // The connected wallet's rank is fetched separately, so it works beyond the displayed page.
  useEffect(() => {
    if (!isConnected || !address) {
      setOwnRank(null);
      setOwnRankStatus("disconnected");
      return;
    }
    const controller = new AbortController();
    setOwnRankStatus("loading");
    fetchLeaderboardRank(address, period, controller.signal)
      .then((data) => {
        setOwnRank(data);
        setOwnRankStatus("ready");
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setOwnRank(null);
        setOwnRankStatus("error");
      });
    return () => controller.abort();
  }, [address, isConnected, period]);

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

      <OwnRankPanel status={ownRankStatus} rank={ownRank} period={period} />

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
