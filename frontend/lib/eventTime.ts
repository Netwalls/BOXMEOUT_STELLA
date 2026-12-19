import type { Market } from "./api";

/**
 * Display mode for event times. This only ever affects how a timestamp is
 * *rendered* — the ISO strings sent to and received from the API are never
 * rewritten.
 */
export type TimeZoneMode = "local" | "utc";

export const TIME_ZONE_MODES: TimeZoneMode[] = ["local", "utc"];

export const TIME_ZONE_MODE_LABELS: Record<TimeZoneMode, string> = {
  local: "Local time",
  utc: "UTC",
};

function parse(iso: string): Date | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function intlTimeZone(mode: TimeZoneMode): string | undefined {
  return mode === "utc" ? "UTC" : undefined;
}

/**
 * Short label for the zone an event time is shown in, e.g. "UTC", "GMT+1",
 * "EST". Falls back to "Local" when the runtime can't name the zone.
 */
export function timeZoneLabel(mode: TimeZoneMode, at: Date = new Date()): string {
  if (mode === "utc") return "UTC";
  try {
    const part = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName");
    return part?.value ?? "Local";
  } catch {
    return "Local";
  }
}

/** Formats an ISO timestamp as a date + time in the chosen zone. */
export function formatEventDateTime(iso: string, mode: TimeZoneMode): string {
  const d = parse(iso);
  if (!d) return "Date unavailable";
  return d.toLocaleString(undefined, {
    timeZone: intlTimeZone(mode),
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Formats only the time-of-day portion of an ISO timestamp in the chosen zone. */
export function formatEventTime(iso: string, mode: TimeZoneMode): string {
  const d = parse(iso);
  if (!d) return "—";
  return d.toLocaleTimeString(undefined, {
    timeZone: intlTimeZone(mode),
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Calendar-day key (YYYY-MM-DD) for a timestamp in the chosen zone. Two events
 * on either side of midnight land in different days depending on the mode.
 */
export function calendarDateKey(iso: string, mode: TimeZoneMode): string | null {
  const d = parse(iso);
  if (!d) return null;
  const y = mode === "utc" ? d.getUTCFullYear() : d.getFullYear();
  const m = (mode === "utc" ? d.getUTCMonth() : d.getMonth()) + 1;
  const day = mode === "utc" ? d.getUTCDate() : d.getDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Human-readable heading for a YYYY-MM-DD key, e.g. "Fri, Jul 10, 2026". */
export function formatDateKey(key: string): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  // Anchor at UTC noon and format in UTC so the label never shifts a day.
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export interface ScheduleDay {
  /** YYYY-MM-DD in the active zone */
  key: string;
  /** Display heading for the day */
  label: string;
  /** Markets on this day, earliest first */
  markets: Market[];
}

/**
 * Groups markets into calendar days (in the chosen zone), oldest day first and
 * earliest fight first within each day. Markets whose fight has already
 * started (before `now`) or whose date can't be parsed are left out.
 */
export function groupUpcomingByDate(
  markets: Market[],
  mode: TimeZoneMode,
  now: Date = new Date()
): ScheduleDay[] {
  const nowMs = now.getTime();
  const byKey = new Map<string, Market[]>();

  const upcoming = markets
    .filter((m) => {
      const d = parse(m.scheduledAt);
      return d !== null && d.getTime() >= nowMs;
    })
    .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());

  for (const m of upcoming) {
    const key = calendarDateKey(m.scheduledAt, mode);
    if (!key) continue;
    const list = byKey.get(key);
    if (list) list.push(m);
    else byKey.set(key, [m]);
  }

  return Array.from(byKey.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, list]) => ({ key, label: formatDateKey(key), markets: list }));
}
