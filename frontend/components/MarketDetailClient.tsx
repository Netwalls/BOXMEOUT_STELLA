"use client";
"use client";
import { useState, useCallback } from "react";
import dynamic from "next/dynamic";
import { useMarket } from "@/hooks/useMarket";
import { useMarketBets } from "@/hooks/useMarketBets";
import { useMarketEvents } from "@/hooks/useMarketEvents";
import { useWallet } from "@/hooks/useWallet";
import { useToast } from "@/components/ToastProvider";
import { Market, Bet } from "@/lib/api";
import { FighterCard } from "@/components/FighterCard";
import { BetForm } from "@/components/BetForm";
import { MarketStatusBadge } from "@/components/MarketStatusBadge";
import { CountdownTimer } from "@/components/CountdownTimer";
import { DisputeModal } from "@/components/DisputeModal";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { LiveConnectionNotice } from "@/components/ActivityFeed";
import { ResolutionTimeline } from "@/components/ResolutionTimeline";
import { CopyButton } from "@/components/CopyButton";
import { copyToClipboard } from "@/lib/clipboard";
import { getDisputeEligibility, getResolutionStage } from "@/lib/resolution";
import { truncateAddress, stellarExpertContractUrl } from "@/lib/stellar";
import { downloadIcsEvent } from "@/lib/ics";

// recharts is only needed on this page; keep it out of the shared bundle
const OutcomeChart = dynamic(
  () => import("@/components/OutcomeChart").then((m) => m.OutcomeChart),
  {
    ssr: false,
    loading: () => <LoadingSkeleton variant="chart" />,
  }
);
const MarketOddsChart = dynamic(
  () => import("@/components/MarketOddsChart").then((m) => m.MarketOddsChart),
  { ssr: false, loading: () => <LoadingSkeleton variant="chart" /> }
);

function BetHistoryRow({ bet }: { bet: Bet }): JSX.Element {
  const xlm = (Number(BigInt(bet.amount)) / 1e7).toFixed(2);
  return (
    <tr className="border-b border-gray-700 text-sm">
      <td className="py-2 pr-4 text-gray-300 font-mono text-xs truncate max-w-[120px]">
        {bet.bettor}
      </td>
      <td
        className={`py-2 pr-4 font-medium ${bet.side === "FighterA" ? "text-blue-400" : "text-red-400"}`}
      >
        {bet.side === "FighterA" ? "Fighter A" : "Fighter B"}
      </td>
      <td className="py-2 pr-4 text-white">{xlm} XLM</td>
      <td className="py-2 text-gray-400 text-xs">{new Date(bet.placedAt).toLocaleString()}</td>
    </tr>
  );
}

interface AddToCalendarButtonProps {
  market: Market;
  /** Canonical URL for this market page. */
  marketUrl: string;
}

/**
 * Renders an "Add to Calendar" button that generates and downloads a `.ics`
 * file containing the scheduled fight start time, title, and market URL.
 *
 * Hidden when `scheduledAt` is absent or not a valid date, so it never appears
 * on markets without scheduling data.
 */
function AddToCalendarButton({ market, marketUrl }: AddToCalendarButtonProps): JSX.Element | null {
  const title = `${market.fighterA.name} vs ${market.fighterB.name}`;

  // Hide when scheduling data is unavailable or invalid
  if (!market.scheduledAt) return null;
  const scheduledDate = new Date(market.scheduledAt);
  if (isNaN(scheduledDate.getTime())) return null;

  const handleDownload = () => {
    downloadIcsEvent({
      title,
      startUtc: market.scheduledAt,
      url: marketUrl,
    });
  };

  return (
    <button
      type="button"
      onClick={handleDownload}
      aria-label={`Add ${title} to calendar`}
      className="flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-400 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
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
          d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
        />
      </svg>
      Add to Calendar
    </button>
  );
}

export interface MarketDetailClientProps {
  marketId: string;
  initialMarket: Market;
  initialBets: Bet[];
  initialOddsHistory: import("@/lib/api").OddsSnapshot[];
  initialOddsRange?: import("@/lib/oddsRange").OddsRange;
}

export function MarketDetailClient({
  marketId,
  initialMarket,
  initialBets,
  initialOddsHistory,
  initialOddsRange,
}: MarketDetailClientProps): JSX.Element {
  const { address } = useWallet();
  const { market, error: marketError, lastUpdatedAt, refetch: refetchMarket } = useMarket(marketId);
  const { bets: liveBets } = useMarketBets(marketId);
  const { addToast } = useToast();
  const [justPlaced, setJustPlaced] = useState<Bet[]>([]);
  const [showDispute, setShowDispute] = useState(false);

  // Use live polled data once available, fall back to SSR initial data
  const m = market ?? initialMarket;
  const contractAddress = m.contractAddress || m.id;
  const oddsHistory = initialOddsHistory;

  // A failed refresh means what is on screen may no longer match the chain.
  // Keep showing the last good snapshot, but mark it and stop offering live actions.
  const isSnapshotStale = Boolean(marketError);
  const snapshotTime = lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleTimeString() : null;

  const polledBets = liveBets.length ? liveBets : initialBets;
  // Show a bet placed this session immediately, ahead of the next bet-list poll
  const bets = [
    ...justPlaced.filter((b) => !polledBets.some((pb) => pb.id === b.id)),
    ...polledBets,
  ];
  const hasPosition = Boolean(address && bets.some((b) => b.bettor === address));
  const userBetCount = address ? bets.filter((b) => b.bettor === address).length : 0;

  const {
    poolA: livePoolA,
    poolB: livePoolB,
    connectionStatus,
    reconnectAttempts,
    retry: retryLiveConnection,
  } = useMarketEvents(marketId, {
    hasPosition,
    initialStatus: m.status,
    marketTitle: `${m.fighterA.name} vs ${m.fighterB.name}`,
  });

  // useMarketEvents drives live pool totals; fall back to the polled market until the first event lands
  const poolA = livePoolA ?? BigInt(m.poolA);
  const poolB = livePoolB ?? BigInt(m.poolB);
  const total = poolA + poolB;
  const oddsA = total === BigInt(0) ? 50 : Number((poolA * BigInt(100)) / total);
  const oddsB = 100 - oddsA;

  const handleShare = useCallback(async () => {
    const url = window.location.href;
    const title = `${m.fighterA.name} vs ${m.fighterB.name}`;
    const text = `Check out this boxing prediction market on BOXMEOUT: ${title}`;

    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
      } catch {
        // User cancelled — no feedback needed
      }
      return;
    }

    // Fallback: copy link to clipboard
    const copied = await copyToClipboard(url);
    if (copied) addToast("Link copied to clipboard!", "success");
    else addToast("Could not copy link.", "error");
  }, [m.fighterA.name, m.fighterB.name, addToast]);

  const handleContractCopyResult = useCallback(
    (copied: boolean) => {
      if (copied) addToast("Contract address copied to clipboard!", "success");
      else addToast("Could not copy contract address.", "error");
    },
    [addToast]
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold text-white">
          {m.fighterA.name} vs {m.fighterB.name}
        </h1>
        <MarketStatusBadge status={m.status} />
        {isSnapshotStale && (
          <span
            className="rounded-full border border-amber-500 px-2 py-0.5 text-xs font-semibold text-amber-300"
            title="The latest refresh failed. Status may have changed."
          >
            Snapshot · may be outdated
          </span>
        )}

        {/* Contract Address & Explorer Link */}
        {contractAddress && (
          <div className="flex items-center gap-1.5 rounded-lg border border-gray-700 bg-gray-900/80 px-2.5 py-1 text-xs text-gray-300">
            <span className="text-gray-400 font-medium">Contract:</span>
            <span className="font-mono text-gray-200" title={contractAddress}>
              {truncateAddress(contractAddress)}
            </span>
            <CopyButton
              value={contractAddress}
              label="Copy contract address to clipboard"
              copiedLabel="Contract address copied"
              copiedMessage="Copied contract address to clipboard"
              failedMessage="Could not copy contract address"
              onResult={handleContractCopyResult}
              className="p-1 text-gray-400 hover:text-white transition-colors rounded hover:bg-gray-800"
            />
            <a
              href={stellarExpertContractUrl(contractAddress)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View contract on Stellar Expert (opens in new tab)"
              className="p-1 text-gray-400 hover:text-amber-400 transition-colors rounded hover:bg-gray-800"
              title="View on Stellar Expert"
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
                  d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                />
              </svg>
            </a>
          </div>
        )}
        <button
          onClick={handleShare}
          aria-label="Share this market"
          className="ml-auto flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-400 hover:text-white transition-colors"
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
              d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"
            />
          </svg>
          Share
        </button>
        <AddToCalendarButton
          market={m}
          marketUrl={
            typeof window !== "undefined"
              ? window.location.href
              : `${process.env.NEXT_PUBLIC_SITE_URL ?? ""}/markets/${marketId}`
          }
        />
      </div>

      {/* Data freshness: label the last successful update and flag failed refreshes */}
      <div className="space-y-2">
        <p className="text-xs text-gray-400">
          {snapshotTime
            ? `Last updated ${snapshotTime}`
            : "Showing market data loaded with this page"}
        </p>
        {isSnapshotStale && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
          >
            <span className="flex-1">
              Live updates failed to refresh.{" "}
              {snapshotTime
                ? `Showing the market as of ${snapshotTime}.`
                : "Showing the market as it was when this page loaded."}{" "}
              Bet and dispute actions are paused until data is refreshed.
            </span>
            <button
              type="button"
              onClick={refetchMarket}
              className="rounded-md border border-amber-400 px-3 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20 transition-colors"
            >
              Retry now
            </button>
          </div>
        )}
      </div>

      <CountdownTimer
        targetTimestamp={Math.floor(new Date(m.bettingEndsAt).getTime() / 1000)}
        label="Betting closes in"
        expiredLabel="Locked"
      />

      <ResolutionTimeline market={m} />

      {/* Fighter cards */}
      <div className="flex flex-col md:flex-row gap-4">
        <FighterCard fighter={m.fighterA} side="A" poolAmount={poolA} impliedOdds={oddsA} />
        <FighterCard fighter={m.fighterB} side="B" poolAmount={poolB} impliedOdds={oddsB} />
      </div>

      <OutcomeChart poolA={poolA} poolB={poolB} labelA={m.fighterA.name} labelB={m.fighterB.name} />

      <MarketOddsChart marketId={marketId} historicalOdds={oddsHistory} initialRange={initialOddsRange} />

      <fieldset disabled={isSnapshotStale} className="min-w-0">
        <BetForm market={m} onBetPlaced={(bet) => setJustPlaced((prev) => [bet, ...prev])} />
      </fieldset>

      {/* Bet history */}
      {bets.length > 0 && (
        <div className="bg-gray-800 rounded-xl p-4">
          <h2 className="text-sm font-semibold text-gray-300 mb-3">Public Bet History</h2>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-xs text-gray-500 border-b border-gray-700">
                  <th className="pb-2 text-left pr-4">Address</th>
                  <th className="pb-2 text-left pr-4">Side</th>
                  <th className="pb-2 text-left pr-4">Amount</th>
                  <th className="pb-2 text-left">Date</th>
                </tr>
              </thead>
              <tbody>
                {bets.map((bet) => (
                  <BetHistoryRow key={bet.id} bet={bet} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Dispute section */}
      {(() => {
        const stage = getResolutionStage(m);
        if (stage !== "dispute-window" && stage !== "finalized") return null;

        const eligibility = getDisputeEligibility(m, {
          hasWallet: Boolean(address),
          userBetCount: userBetCount,
        });
        const reason = isSnapshotStale
          ? "Market data is outdated, so dispute eligibility can't be confirmed. Retry to refresh."
          : eligibility.message;
        const canDispute = eligibility.eligible && !isSnapshotStale;

        return (
          <section
            id="dispute-section"
            aria-labelledby="dispute-section-title"
            className="space-y-2"
          >
            <h2 id="dispute-section-title" className="sr-only">
              Dispute this result
            </h2>
            {!showDispute && (
              <>
                <button
                  type="button"
                  onClick={() => setShowDispute(true)}
                  disabled={!canDispute}
                  aria-describedby={reason ? "dispute-eligibility-reason" : undefined}
                  className="w-full rounded-xl border border-amber-500 bg-amber-500/10 px-4 py-3 text-sm font-medium text-amber-400 hover:bg-amber-500/20 transition-colors disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-amber-500/10"
                >
                  {canDispute
                    ? "Dispute Result"
                    : isSnapshotStale
                      ? "Dispute unavailable until data refreshes"
                      : "Dispute Result unavailable"}
                </button>
                {!canDispute && reason && (
                  <p id="dispute-eligibility-reason" className="text-xs text-gray-400">
                    {reason}{" "}
                    <a href="#dispute-section" className="text-amber-400 hover:underline">
                      Dispute section
                    </a>
                  </p>
                )}
              </>
            )}

            {showDispute && (
              <DisputeModal
                market={m}
                userBets={bets.filter((b) => b.bettor === address)}
                isOpen={showDispute}
                onDisputed={() => setShowDispute(false)}
                onClose={() => setShowDispute(false)}
              />
            )}
          </section>
        );
      })()}
    </div>
  );
}
