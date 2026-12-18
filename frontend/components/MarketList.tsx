import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Market, MarketStatus } from "@/lib/api";
import { TIME_ZONE_MODES, TIME_ZONE_MODE_LABELS, TimeZoneMode } from "@/lib/eventTime";
import MarketCard from "./MarketCard";
import { LoadingSkeleton } from "./LoadingSkeleton";
import { UpcomingSchedule } from "./UpcomingSchedule";

export type MarketListView = "cards" | "schedule";

const VIEW_LABELS: Record<MarketListView, string> = {
  cards: "Cards",
  schedule: "Upcoming schedule",
};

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
   * Zone event times are shown in. When provided the toggle is controlled by
   * the parent (pair it with `onTimeZoneModeChange`); otherwise the list keeps
   * its own state. Display-only: it never changes the markets or API query.
   */
  timeZoneMode?: TimeZoneMode;
  onTimeZoneModeChange?: (mode: TimeZoneMode) => void;
  /** Initial layout; the user can switch between cards and the schedule. */
  defaultView?: MarketListView;
  /** Injectable clock for the upcoming schedule (tests). */
  now?: Date;
}

interface SegmentedToggleProps<T extends string> {
  label: string;
  options: T[];
  labels: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}

/** Group of toggle buttons; aria-pressed marks the active option. */
function SegmentedToggle<T extends string>({
  label,
  options,
  labels,
  value,
  onChange,
}: SegmentedToggleProps<T>): JSX.Element {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-gray-800 p-0.5">
      {options.map((opt) => {
        const active = opt === value;
        return (
          <button
            key={opt}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt)}
            className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              active ? "bg-amber-500 text-black" : "text-gray-400 hover:text-white"
            }`}
          >
            {labels[opt]}
          </button>
        );
      })}
    </div>
  );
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
  timeZoneMode,
  onTimeZoneModeChange,
  defaultView = "cards",
  now,
}: MarketListProps): JSX.Element {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [localTzMode, setLocalTzMode] = useState<TimeZoneMode>("local");
  const [view, setView] = useState<MarketListView>(defaultView);
  const tzMode = timeZoneMode ?? localTzMode;

  function changeTzMode(mode: TimeZoneMode) {
    if (timeZoneMode === undefined) setLocalTzMode(mode);
    onTimeZoneModeChange?.(mode);
  }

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

  // Apply filter client-side when provided
  const filtered = filter ? markets.filter((m) => m.status === filter) : markets;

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

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <SegmentedToggle
          label="Market layout"
          options={["cards", "schedule"] as MarketListView[]}
          labels={VIEW_LABELS}
          value={view}
          onChange={setView}
        />
        <SegmentedToggle
          label="Show event times in"
          options={TIME_ZONE_MODES}
          labels={TIME_ZONE_MODE_LABELS}
          value={tzMode}
          onChange={changeTzMode}
        />
      </div>

      {view === "schedule" ? (
        <UpcomingSchedule markets={filtered} timeZoneMode={tzMode} now={now} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((m) => (
            <MarketCard
              key={m.id}
              market={m}
              showOdds={m.status === "Open"}
              timeZoneMode={tzMode}
            />
          ))}
        </div>
      )}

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
