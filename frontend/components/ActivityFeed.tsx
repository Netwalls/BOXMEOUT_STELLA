"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bet, Market } from "@/lib/api";
import { stellarExpertTxUrl } from "@/lib/stellar";
import type { LiveConnectionStatus } from "@/hooks/useMarketEvents";

export interface LiveConnectionProps {
  status?: LiveConnectionStatus;
  reconnectAttempts?: number;
  onRetry?: () => void;
}

/**
 * Inline status for a live activity connection. Stays silent while the stream is
 * healthy, reports automatic reconnects, and offers a manual retry once automatic
 * recovery is exhausted or unavailable so a stalled feed never looks live.
 */
export function LiveConnectionNotice({
  status,
  reconnectAttempts = 0,
  onRetry,
}: LiveConnectionProps): JSX.Element | null {
  if (!status || status === "live" || status === "connecting") return null;

  if (status === "disconnected") {
    return (
      <div
        role="alert"
        data-testid="live-connection-notice"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-800 bg-red-900/20 px-3 py-2 text-sm text-red-300"
      >
        <span>Live updates stopped. The data shown may be out of date.</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-amber-500/60 px-2 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            Retry connection
          </button>
        )}
      </div>
    );
  }

  const message =
    status === "reconnecting"
      ? `Live connection lost. Reconnecting${reconnectAttempts > 0 ? ` (attempt ${reconnectAttempts})` : ""}…`
      : "Live stream unavailable. Checking for updates periodically.";

  return (
    <p
      role="status"
      aria-live="polite"
      data-testid="live-connection-notice"
      className="rounded-lg border border-yellow-800 bg-yellow-900/20 px-3 py-2 text-sm text-yellow-300"
    >
      {message}
    </p>
  );
}

export interface ActivityFeedProps {
  bets: Bet[];
  markets: Record<string, Market>;
  isLoading: boolean;
  error: Error | null;
  hasMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  /** Optional live connection state; renders a reconnect status and manual retry. */
  connection?: LiveConnectionProps;
}

const ANCHOR_PREFIX = "activity-";

/**
 * Stable DOM id / URL fragment for an activity row. Bet ids are transaction
 * hashes, so the anchor survives pagination, re-sorting and reloads.
 */
export function activityAnchorId(betId: string): string {
  return `${ANCHOR_PREFIX}${betId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

/** Absolute URL that links to one activity row on the current page. */
export function activityDeepLink(betId: string): string {
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${search}#${activityAnchorId(betId)}`;
}

/** The activity anchor named in the URL fragment, if any. */
function readTargetFromHash(): string | null {
  if (typeof window === "undefined") return null;
  const raw = window.location.hash.replace(/^#/, "");
  let hash: string;
  try {
    hash = decodeURIComponent(raw);
  } catch {
    hash = raw; // malformed escape sequence — compare as-is
  }
  return hash.startsWith(ANCHOR_PREFIX) ? hash : null;
}

/**
 * Chronological history of a wallet's bets, with a link to each market and to the
 * transaction on stellar.expert. Bet ids are transaction hashes, as set by usePlaceBet.
 *
 * #1677 — every row has a stable anchor and a "copy link" control. Opening a
 * copied link highlights and focuses that row, or explains why it isn't shown.
 */
export function ActivityFeed({
  bets,
  markets,
  isLoading,
  error,
  hasMore,
  onLoadMore,
  onRetry,
  connection,
}: ActivityFeedProps): JSX.Element {
  const connectionNotice = connection ? <LiveConnectionNotice {...connection} /> : null;

  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-red-800 bg-red-900/20 p-4 text-sm text-red-300 space-y-2">
        <p>Could not load your activity. {error.message}</p>
        <button type="button" onClick={onRetry} className="text-amber-400 underline underline-offset-2">
          Try again
        </button>
      </div>
    );
  }

  const showMissingTarget = targetId !== null && !targetLoaded && !isLoading;
  const missingTargetNotice = showMissingTarget ? (
    <p
      role="status"
      data-testid="activity-target-missing"
      className="rounded-lg border border-yellow-800 bg-yellow-900/20 p-3 text-sm text-yellow-200"
    >
      The linked activity item isn&rsquo;t in the loaded results.{" "}
      {hasMore
        ? "Use “Load more” below to keep looking."
        : "It may be older than your history or belong to a different wallet."}
    </p>
  ) : null;

  if (!isLoading && bets.length === 0) {
    return (
      <div className="space-y-3">
        {connectionNotice}
        <p className="rounded-xl border border-gray-700 p-6 text-center text-sm text-gray-500">No activity yet.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {connectionNotice}
      <ul className="divide-y divide-gray-700 rounded-xl border border-gray-700">
        {bets.map((bet) => {
          const market = markets[bet.marketId];
          const fight = market ? `${market.fighterA.name} vs ${market.fighterB.name}` : bet.marketId;
          const xlm = (Number(BigInt(bet.amount)) / 1e7).toFixed(2);
          const anchor = activityAnchorId(bet.id);
          const isTarget = anchor === targetId;

          return (
            <li
              key={bet.id}
              id={anchor}
              tabIndex={-1}
              aria-current={isTarget ? "true" : undefined}
              data-highlighted={isTarget ? "true" : undefined}
              className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm scroll-mt-24 focus:outline-none ${
                isTarget ? "bg-amber-500/10 ring-2 ring-inset ring-amber-400" : ""
              }`}
            >
              <div className="min-w-0">
                <Link href={`/markets/${bet.marketId}`} className="text-white hover:underline">
                  {fight}
                </Link>
                <p className="text-xs text-gray-500">
                  {new Date(bet.placedAt).toLocaleString()} · {bet.side === "FighterA" ? "Fighter A" : "Fighter B"} · {xlm} XLM
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs">
                <span className={bet.claimed ? "text-green-300" : "text-gray-400"}>
                  {bet.claimed ? "Claimed" : "Pending"}
                </span>
                <a
                  href={stellarExpertTxUrl(bet.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-amber-400 hover:underline"
                >
                  Transaction
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
                <CopyButton
                  id={`copy-link-${anchor}`}
                  value={() => activityDeepLink(bet.id)}
                  label={`Copy link to ${fight} activity`}
                  copiedLabel="Link copied"
                  copiedMessage="Link to activity copied"
                  failedMessage="Could not copy link"
                  className="inline-flex items-center rounded p-1 text-gray-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                />
              </div>
            </li>
          );
        })}
      </ul>

      {isLoading && <p className="text-center text-sm text-gray-500">Loading activity…</p>}

      {hasMore && !isLoading && (
        <button
          type="button"
          onClick={onLoadMore}
          className="w-full rounded-lg border border-gray-600 py-2 text-sm text-gray-300 hover:border-gray-400 hover:text-white"
        >
          Load more
        </button>
      )}
    </div>
  );
}
