import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Market, MarketStatus } from "@/lib/api";
import {
  clearMarketListScroll,
  readMarketListScroll,
  saveMarketListScroll,
} from "@/lib/scrollRestoration";
import MarketCard from "./MarketCard";
import { LoadingSkeleton } from "./LoadingSkeleton";
import { MarketComparison } from "./MarketComparison";

/** #1683 — at most this many markets can be compared at once. */
export const MAX_COMPARE = 2;

export interface MarketListProps {
  markets: Market[];
  isLoading: boolean;
  /** Optional status filter — when set, only markets matching this status are shown */
  filter?: MarketStatus;
  /** Whether more markets can be loaded (enables the infinite-scroll sentinel) */
  hasMore?: boolean;
  /** Whether the next page is currently being fetched */
  isLoadingMore?: boolean;
  /** Called when the bottom sentinel enters the viewport */
  onLoadMore?: () => void;
  /**
   * #1680 — identifies the active filter set. When given, the scroll position
   * is saved on navigating into a market and restored on return to the same
   * filter set. Omit to disable scroll restoration.
   */
  scrollKey?: string;
}

const EMPTY_STATE_MESSAGES: Record<MarketStatus, string> = {
  Open: "No open markets right now. Check back soon!",
  Locked: "No locked markets at the moment.",
  Resolved: "No resolved markets yet.",
  Cancelled: "No cancelled markets.",
  Disputed: "No disputed markets.",
};

const EMPTY_STATE_ICONS: Record<MarketStatus, string> = {
  Open: "🥊",
  Locked: "🔒",
  Resolved: "🏆",
  Cancelled: "❌",
  Disputed: "⚠️",
};

export function MarketList({
  markets,
  isLoading,
  filter,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  scrollKey,
}: MarketListProps): JSX.Element {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const restoredFor = useRef<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);

  // Apply filter client-side when provided
  const filtered = filter ? markets.filter((m) => m.status === filter) : markets;
  const visibleIds = filtered.map((m) => m.id).join("|");
  const hasResults = !isLoading && filtered.length > 0;

  // #1683 — drop compared markets that are no longer listed (e.g. new filters).
  useEffect(() => {
    const visible = new Set(visibleIds ? visibleIds.split("|") : []);
    setCompareIds((prev) => {
      const next = prev.filter((id) => visible.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [visibleIds]);

  const toggleCompare = useCallback((m: Market) => {
    setCompareIds((prev) => {
      if (prev.includes(m.id)) return prev.filter((id) => id !== m.id);
      if (prev.length >= MAX_COMPARE) return prev; // limit reached — no-op
      return [...prev, m.id];
    });
  }, []);

  // #1680 — remember the scroll position when leaving for a market page. A
  // capturing listener sees clicks (and Enter on links) before navigation.
  useEffect(() => {
    const node = rootRef.current;
    if (!node || !scrollKey) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('a[href^="/markets/"]')) {
        saveMarketListScroll(scrollKey, window.scrollY);
      }
    };
    node.addEventListener("click", onClick, true);
    return () => node.removeEventListener("click", onClick, true);
  }, [scrollKey, hasResults]);

  // #1680 — once results for this filter set are rendered, jump back to the
  // saved position (once), then forget it so a fresh visit starts at the top.
  useEffect(() => {
    if (!scrollKey || !hasResults || restoredFor.current === scrollKey) return;
    restoredFor.current = scrollKey;
    const y = readMarketListScroll(scrollKey);
    if (y === null) return;
    clearMarketListScroll(scrollKey);
    window.scrollTo({ top: y, left: 0, behavior: "auto" });
  }, [scrollKey, hasResults]);

  // Load the next page when the bottom sentinel scrolls into view.
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !onLoadMore || !hasMore || isLoadingMore) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMore();
        }
      },
      { rootMargin: "200px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [onLoadMore, hasMore, isLoadingMore]);

  // Show skeleton cards while fetching
  if (isLoading) {
    return <LoadingSkeleton variant="card" count={6} />;
  }

  // Empty state — message and icon vary by active filter
  if (filtered.length === 0) {
    const icon = filter ? EMPTY_STATE_ICONS[filter] : "🥊";
    const message = filter
      ? EMPTY_STATE_MESSAGES[filter]
      : "No markets available yet. Be the first to create one!";

    return (
      <div className="text-center py-16 text-gray-500">
        <p className="text-4xl mb-3">🥊</p>
        <p className="mb-6">No {filter?.toLowerCase() ?? "active"} markets yet.</p>
        <Link
          href="/create"
          className="inline-flex items-center px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-black text-sm font-semibold transition-colors"
        >
          Create the first market
        </Link>
      </div>
    );
  }

  const compared = compareIds
    .map((id) => filtered.find((m) => m.id === id))
    .filter((m): m is Market => m !== undefined);
  const limitReached = compared.length >= MAX_COMPARE;

  return (
    <div ref={rootRef}>
      {compared.length > 0 && (
        <MarketComparison
          markets={compared}
          onRemove={toggleCompare}
          onClear={() => setCompareIds([])}
        />
      )}

      {/* Announces selection changes once, rather than per card */}
      <p role="status" aria-live="polite" className="sr-only" data-testid="compare-status">
        {limitReached
          ? `${MAX_COMPARE} of ${MAX_COMPARE} markets selected for comparison. Remove one to choose another.`
          : compared.length > 0
          ? `${compared.length} of ${MAX_COMPARE} markets selected for comparison.`
          : ""}
      </p>
      {limitReached && (
        <p className="mb-3 text-xs text-gray-400" aria-hidden="true">
          Comparison limit reached ({MAX_COMPARE} of {MAX_COMPARE}). Remove a market to pick another.
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map((m) => (
          <MarketCard
            key={m.id}
            market={m}
            showOdds={m.status === "Open"}
            onToggleCompare={toggleCompare}
            compareSelected={compareIds.includes(m.id)}
            compareLimitReached={limitReached}
          />
        ))}
      </div>

      {/* Infinite-scroll sentinel + bottom loading indicator */}
      <div ref={sentinelRef} className="flex justify-center py-6" aria-live="polite">
        {isLoadingMore ? (
          <span className="inline-flex items-center gap-2 text-sm text-gray-500">
            <span
              className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-amber-500"
              aria-hidden="true"
            />
            Loading more markets…
          </span>
        ) : hasMore ? (
          <span className="text-sm text-gray-400">Scroll for more</span>
        ) : null}
      </div>
    </div>
  );
}
