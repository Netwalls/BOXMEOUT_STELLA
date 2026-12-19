"use client";

import { useCallback, useEffect, useMemo, useRef, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useMarkets } from "@/hooks/useMarkets";
import {
  DEFAULT_MARKET_FILTERS,
  MarketFilterBar,
  MarketFilters,
  SortOption,
  StatusTab,
  parseMarketFilters,
  serializeMarketFilters,
} from "@/components/MarketFilterBar";
import { MarketList } from "@/components/MarketList";
import { MarketStatus } from "@/lib/api";
import { useWatchlist } from "@/hooks/useWatchlist";
import { STELLAR_NETWORK } from "@/lib/config";

/** Client-side ordering for the selected sort option. Never mutates `markets`. */
export function sortMarkets(markets: Market[], sort: SortOption): Market[] {
  if (sort === "newest") return markets; // API order
  const copy = [...markets];
  if (sort === "fight_date") {
    copy.sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
  } else {
    const pool = (m: Market) => {
      try {
        return BigInt(m.totalPool);
      } catch {
        return BigInt(0);
      }
    };
    copy.sort((a, b) => {
      const diff = pool(b) - pool(a);
      return diff > BigInt(0) ? 1 : diff < BigInt(0) ? -1 : 0;
    });
  }
  return copy;
}

/**
 * Inner component that reads searchParams — must be wrapped in Suspense
 * because useSearchParams() needs it in Next.js App Router.
 *
 * #1678 — the URL is the single source of truth for filters and sort, so
 * direct links, reloads and Back/Forward all restore the same view.
 */
function HomeInner(): JSX.Element {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const searchParams = useSearchParams();

  const statusTab = parseStatusTab(searchParams.get("status"));
  const weightClass = searchParams.get("weightClass") ?? "";
  const watchlistOnly = searchParams.get("watchlist") === "1";
  const [sort, setSort] = useState<SortOption>("newest");
  const { watchlist } = useWatchlist(STELLAR_NETWORK);
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  const [focusResults, setFocusResults] = useState(false);

  // Build API filters — only pass status when it's not "All"
  const filters = useMemo(
    () => ({
      ...(statusTab !== "All" ? { status: statusTab as MarketStatus } : {}),
      ...(weightClass ? { weightClass } : {}),
    }),
    [statusTab, weightClass]
  );

  const { markets, isLoading, error } = useMarkets(filters);

  // Watchlist filter is applied client-side on top of the server filters.
  const visibleMarkets = useMemo(
    () => (watchlistOnly ? markets.filter((m) => watchlist.includes(m.id)) : markets),
    [markets, watchlist, watchlistOnly]
  );

  // Build weight-class options from loaded markets
  const weightClasses = useMemo(() => {
    const seen = new Set<string>();
    for (const m of markets) {
      seen.add(m.fighterA.weightClass);
      seen.add(m.fighterB.weightClass);
    }
    return Array.from(seen).sort();
  }, [markets]);

  const sortedMarkets = useMemo(() => sortMarkets(markets, sort), [markets, sort]);

  const hrefFor = useCallback(
    (next: MarketFilters) => {
      const qs = serializeMarketFilters(next, searchParams);
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [pathname, searchParams]
  );

  // Each change pushes a history entry so Back/Forward step through filters.
  const updateURL = useCallback(
    (nextStatus: StatusTab, nextWeightClass: string, nextWatchlistOnly: boolean = watchlistOnly) => {
      const params = new URLSearchParams();
      if (nextStatus !== "All") params.set("status", nextStatus);
      if (nextWeightClass) params.set("weightClass", nextWeightClass);
      if (nextWatchlistOnly) params.set("watchlist", "1");
      const qs = params.toString();
      router.push(qs ? `/?${qs}` : "/", { scroll: false });
    },
    [router, watchlistOnly]
  );

  // F-201: leave the watchlist view but keep every other active filter, then
  // move focus to the results heading once the full list has rendered.
  const clearWatchlistFilter = useCallback(() => {
    updateURL(statusTab, weightClass, false);
    setFocusResults(true);
  }, [updateURL, statusTab, weightClass]);

  useEffect(() => {
    if (focusResults && !watchlistOnly) {
      resultsHeadingRef.current?.focus();
      setFocusResults(false);
    }
  }, [focusResults, watchlistOnly]);

  return (
    <>
      {/* Hero section */}
      <section className="mb-10 text-center">
        <h1 className="text-4xl md:text-5xl font-extrabold text-white tracking-tight mb-3">
          BOXMEOUT
        </h1>
        <p className="text-gray-400 text-lg max-w-xl mx-auto mb-6">
          Decentralized prediction markets for boxing. Place XLM bets on-chain — no middlemen, no
          custody.
        </p>
        {/* Create Market CTA */}
        <Link
          href="/create"
          className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-amber-500 text-black font-semibold hover:bg-amber-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
        >
          <svg
            className="w-5 h-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Create Market
        </Link>
      </section>

      {/* Filters */}
      <MarketFilterBar
        statusTab={statusTab}
        weightClass={weightClass}
        weightClasses={weightClasses}
        sort={sort}
        onSortChange={(s: SortOption) => updateURL({ sort: s })}
        onStatusChange={(s: StatusTab) => updateURL({ status: s })}
        onWeightClassChange={(wc: string) => updateURL({ weightClass: wc })}
        onClearAll={() => updateURL(DEFAULT_MARKET_FILTERS)}
      />

      {/* Watchlist toggle */}
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2
          ref={resultsHeadingRef}
          tabIndex={-1}
          id="market-results-heading"
          className="text-lg font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
        >
          {watchlistOnly ? "Watchlist markets" : "Markets"}
        </h2>
        <button
          type="button"
          aria-pressed={watchlistOnly}
          onClick={() => updateURL(statusTab, weightClass, !watchlistOnly)}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
            watchlistOnly ? "bg-amber-500 text-black" : "bg-gray-800 text-gray-300 hover:text-white"
          }`}
        >
          ★ Watchlist only
        </button>
      </div>

      {/* Error state */}
      {error && (
        <div
          role="alert"
          className="mb-6 px-4 py-3 rounded-md bg-red-900/60 border border-red-700 text-red-300 text-sm"
        >
          Failed to load markets: {error.message}
        </div>
      )}

      {/* Market grid — passes the filter so MarketList can show the right empty message */}
      <section aria-labelledby="market-results-heading">
        <MarketList
          markets={visibleMarkets}
          isLoading={isLoading}
          filter={statusTab !== "All" ? (statusTab as MarketStatus) : undefined}
          watchlistActive={watchlistOnly}
          onClearWatchlist={clearWatchlistFilter}
        />
      </section>
    </>
  );
}

export function HomeContent(): JSX.Element {
  return (
    <div className="container mx-auto px-4 py-8 min-h-screen">
      <Suspense fallback={null}>
        <HomeInner />
      </Suspense>
    </div>
  );
}
