import type { LeaderboardEntry, LeaderboardPeriod } from "@/lib/api";

// ─── Ranking basis & tie policy (F-198) ───────────────────────────────────────
//
// The backend orders bettors by their primary score (total winnings) and breaks
// ties on the remaining metrics and finally on the bettor address, so every
// response carries a canonical, gap-free `rank` that is stable across pages.
// The UI never re-sorts or re-numbers rows: it shows that canonical rank and
// flags rows whose primary score is equal to a neighbour, so equal scores are
// not mistaken for an arbitrary ordering.

export const RANKING_BASIS =
  "Ranked by total winnings. Bettors with equal winnings share a standing; their order is decided by ROI, then win rate, then wallet address, so ranks stay the same across pages and reloads.";

export interface RankedRow {
  entry: LeaderboardEntry;
  /** Canonical rank from the leaderboard response. */
  rank: number;
  /** Lowest canonical rank among bettors with the same primary score (shared standing). */
  sharedRank: number;
  /** True when at least one other bettor (on this page or an adjacent one) has the same score. */
  tied: boolean;
}

export interface TieContext {
  /** Last entry of the previous page, when the current page is not the first. */
  previousPageLast?: LeaderboardEntry | null;
  /** First entry of the next page, when one is known. */
  nextPageFirst?: LeaderboardEntry | null;
}

function primaryScore(entry: LeaderboardEntry): bigint {
  return BigInt(entry.totalWinnings);
}

/**
 * Annotates leaderboard rows with tie information without changing the order
 * or the canonical ranks the API returned. A tie group that starts on the
 * previous page keeps that page's rank as its shared standing; a group that
 * continues onto the next page still marks the last row here as tied.
 */
export function annotateTies(entries: LeaderboardEntry[], context: TieContext = {}): RankedRow[] {
  const { previousPageLast, nextPageFirst } = context;
  const rows: RankedRow[] = [];

  let groupStart = 0;
  while (groupStart < entries.length) {
    const score = primaryScore(entries[groupStart]);
    let groupEnd = groupStart;
    while (groupEnd + 1 < entries.length && primaryScore(entries[groupEnd + 1]) === score) {
      groupEnd++;
    }

    const continuesFromPrevious =
      groupStart === 0 && previousPageLast != null && primaryScore(previousPageLast) === score;
    const continuesOnNext =
      groupEnd === entries.length - 1 && nextPageFirst != null && primaryScore(nextPageFirst) === score;

    const sharedRank = continuesFromPrevious
      ? Math.min(previousPageLast!.rank, entries[groupStart].rank)
      : entries[groupStart].rank;
    const tied = groupEnd > groupStart || continuesFromPrevious || continuesOnNext;

    for (let i = groupStart; i <= groupEnd; i++) {
      rows.push({ entry: entries[i], rank: entries[i].rank, sharedRank, tied });
    }
    groupStart = groupEnd + 1;
  }

  return rows;
}

/** Accessible description of a row's standing, e.g. "Rank 4, tied for 3rd". */
export function describeStanding(row: RankedRow): string {
  if (!row.tied) return `Rank ${row.rank}`;
  return `Rank ${row.rank}, tied for ${ordinal(row.sharedRank)} on total winnings`;
}

export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

// ─── Period date range (F-199) ────────────────────────────────────────────────
//
// Documented period rule (backend `LEADERBOARD_PERIOD_MS`): a preset covers a
// rolling window of bets placed in the last N × 24 hours, ending at the moment
// the leaderboard was generated. "all" has no lower bound.

const DAY_MS = 24 * 60 * 60 * 1000;

export const LEADERBOARD_PERIOD_DAYS: Record<Exclude<LeaderboardPeriod, "all">, number> = {
  "7d": 7,
  "30d": 30,
};

export const ALL_TIME_LABEL = "All time: every settled bet since the leaderboard began";

export interface PeriodRange {
  start: Date;
  end: Date;
}

/** Effective [start, end] of a period, or null for all-time. */
export function getPeriodRange(period: LeaderboardPeriod, generatedAt: Date): PeriodRange | null {
  if (period === "all") return null;
  const end = new Date(generatedAt.getTime());
  const start = new Date(end.getTime() - LEADERBOARD_PERIOD_DAYS[period] * DAY_MS);
  return { start, end };
}

/**
 * Human-readable range for the selected period, e.g.
 * "Nov 25, 2026 – Dec 2, 2026". `timeZone` defaults to the viewer's zone.
 */
export interface RangeFormatOptions {
  locale?: string;
  timeZone?: string;
}

/** Formats one end of a range, e.g. "Nov 25, 2026, 3:00 PM UTC". */
export function formatRangeDate(date: Date, options: RangeFormatOptions = {}): string {
  return new Intl.DateTimeFormat(options.locale ?? "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: options.timeZone,
    timeZoneName: "short",
  }).format(date);
}

export function formatPeriodRange(
  period: LeaderboardPeriod,
  generatedAt: Date,
  options: RangeFormatOptions = {}
): string {
  const range = getPeriodRange(period, generatedAt);
  if (!range) return ALL_TIME_LABEL;
  return `${formatRangeDate(range.start, options)} – ${formatRangeDate(range.end, options)}`;
}
