import Link from "next/link";
import { useMemo } from "react";
import type { Market } from "@/lib/api";
import {
  TimeZoneMode,
  formatEventTime,
  groupUpcomingByDate,
  timeZoneLabel,
} from "@/lib/eventTime";

export interface UpcomingScheduleProps {
  markets: Market[];
  timeZoneMode: TimeZoneMode;
  /** Injectable clock for tests; defaults to the current time. */
  now?: Date;
}

/**
 * Compact schedule of upcoming fight days. Groups the already-loaded markets by
 * calendar date in the active time zone and links each fight to its market.
 */
export function UpcomingSchedule({
  markets,
  timeZoneMode,
  now,
}: UpcomingScheduleProps): JSX.Element {
  const days = useMemo(
    () => groupUpcomingByDate(markets, timeZoneMode, now),
    [markets, timeZoneMode, now]
  );
  const zone = timeZoneLabel(timeZoneMode, now);

  if (days.length === 0) {
    return (
      <p className="text-center py-10 text-gray-500" data-testid="schedule-empty">
        No upcoming fights scheduled in the loaded markets.
      </p>
    );
  }

  return (
    <section aria-label="Upcoming fight schedule" className="space-y-5">
      {days.map((day) => {
        const headingId = `schedule-day-${day.key}`;
        return (
          <div key={day.key} aria-labelledby={headingId} role="group">
            <h3
              id={headingId}
              className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2"
            >
              <time dateTime={day.key}>{day.label}</time>
            </h3>
            <ul className="divide-y divide-gray-700 rounded-xl border border-gray-700 bg-gray-800">
              {day.markets.map((m) => (
                <li key={m.id}>
                  <Link
                    href={`/markets/${m.id}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-gray-750 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    <span className="text-white font-medium">
                      {m.fighterA.name} vs {m.fighterB.name}
                    </span>
                    <span className="text-xs text-gray-400 whitespace-nowrap">
                      <time dateTime={m.scheduledAt}>
                        {formatEventTime(m.scheduledAt, timeZoneMode)}
                      </time>{" "}
                      {zone}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
