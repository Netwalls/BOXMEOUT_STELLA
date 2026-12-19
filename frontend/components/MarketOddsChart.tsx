"use client";
import { useId, useMemo, useState } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { OddsSnapshot } from "@/lib/api";
import { useMarketOddsHistory } from "@/hooks/useMarketOddsHistory";
import {
  DEFAULT_ODDS_RANGE,
  ODDS_RANGES,
  ODDS_RANGE_LABELS,
  ODDS_RANGE_PARAM,
  isOddsRange,
  isOddsRangeAvailable,
} from "@/lib/oddsRange";
import type { OddsRange } from "@/lib/oddsRange";

/** Rows shown before the visitor asks for more, so long histories stay readable. */
const TABLE_PAGE_SIZE = 50;

export interface MarketOddsChartProps {
  marketId: string;
  historicalOdds: OddsSnapshot[];
  /** Range read from the URL on the server. Unsupported or missing values use the default. */
  initialRange?: OddsRange;
}

function describeSide(name: string, first: number, last: number): string {
  // Equal first and last values are reported as unchanged, never as a movement.
  if (first === last) return `${name} unchanged at ${last}%`;
  const direction = last > first ? "rose" : "fell";
  return `${name} ${direction} from ${first}% to ${last}%`;
}

/**
 * Plain-text summary of the plotted range for screen readers. Reports the first
 * and last recorded values and the direction for each side. Zero or one sample
 * never produces a change announcement.
 */
export function describeOddsRange(snapshots: OddsSnapshot[], rangeLabel: string): string {
  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];
  const prefix = `Selected range: ${rangeLabel}.`;
  if (!first || !last) return `${prefix} No odds samples.`;
  if (snapshots.length === 1) {
    return `${prefix} Only one sample: Fighter A ${last.oddsA}%, Fighter B ${last.oddsB}%. No change to report.`;
  }
  return (
    `${prefix} ${snapshots.length} samples. ` +
    `${describeSide("Fighter A", first.oddsA, last.oddsA)}. ` +
    `${describeSide("Fighter B", first.oddsB, last.oddsB)}.`
  );
}

export function MarketOddsChart({ marketId, historicalOdds, initialRange }: MarketOddsChartProps): JSX.Element {
  const [selectedRange, setSelectedRange] = useState<OddsRange>(
    initialRange && isOddsRange(initialRange) ? initialRange : DEFAULT_ODDS_RANGE
  );
  const [showTable, setShowTable] = useState<boolean>(false);
  const [tableLimit, setTableLimit] = useState<number>(TABLE_PAGE_SIZE);
  const tableId = useId();
  const groupName = useId();

  const availability = useMemo(
    () =>
      Object.fromEntries(
        ODDS_RANGES.map((r) => [r, isOddsRangeAvailable(historicalOdds, r)])
      ) as Record<OddsRange, boolean>,
    [historicalOdds]
  );

  // A range with no points cannot be shown; fall back to the full history.
  const activeRange: OddsRange = availability[selectedRange] ? selectedRange : DEFAULT_ODDS_RANGE;

  const { snapshots } = useMarketOddsHistory(marketId, {
    range: activeRange,
    initialSnapshots: historicalOdds,
  });

  if (historicalOdds.length === 0) {
    return (
      <div className="flex items-center justify-center h-48 bg-gray-800 rounded-xl text-gray-500 text-sm">
        No odds data yet
      </div>
    );
  }

  const selectRange = (next: OddsRange) => {
    setSelectedRange(next);
    try {
      const url = new URL(window.location.href);
      if (next === DEFAULT_ODDS_RANGE) url.searchParams.delete(ODDS_RANGE_PARAM);
      else url.searchParams.set(ODDS_RANGE_PARAM, next);
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      // URL update is best effort; the selection still applies in memory.
    }
  };

  const rangeControl = (
    <fieldset className="mb-2">
      <legend className="sr-only">Odds timeframe</legend>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Odds timeframe">
        {ODDS_RANGES.map((r) => {
          const id = `${groupName}-${r}`;
          const disabled = !availability[r];
          return (
            <span key={r} className="contents">
              <input
                type="radio"
                id={id}
                name={groupName}
                value={r}
                className="peer sr-only"
                checked={activeRange === r}
                disabled={disabled}
                onChange={() => selectRange(r)}
              />
              <label
                htmlFor={id}
                title={ODDS_RANGE_LABELS[r]}
                className={`px-2 py-1 rounded-md text-xs border border-gray-600 text-gray-300 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-400 ${
                  disabled
                    ? "opacity-40 cursor-not-allowed"
                    : "cursor-pointer peer-checked:bg-blue-600 peer-checked:text-white peer-checked:border-blue-600"
                }`}
              >
                {r}
                {disabled && <span className="sr-only"> (no data in this range)</span>}
              </label>
            </span>
          );
        })}
      </div>
    </fieldset>
  );

  if (snapshots.length === 0) {
    return (
      <div className="w-full bg-gray-800 rounded-xl p-3">
        {rangeControl}
        <div className="flex items-center justify-center h-48 rounded-xl text-gray-500 text-sm">
          No odds data in this range
        </div>
      </div>
    );
  }

  const data = snapshots.map((s) => ({
    t: new Date(s.timestamp).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
    full: new Date(s.timestamp).toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }),
    A: s.oddsA,
    B: s.oddsB,
  }));

  // For a single data point render dots; for multiple render lines without dots
  const isSinglePoint = data.length === 1;

  // Summary and table both use the selected range, not the full history.
  const summary = describeOddsRange(snapshots, ODDS_RANGE_LABELS[activeRange]);
  const visibleRows = data.slice(0, tableLimit);
  const remainingRows = data.length - visibleRows.length;

  return (
    <div className="w-full bg-gray-800 rounded-xl p-3">
      {rangeControl}
      <p className="sr-only">{summary}</p>
      <div className="w-full h-48" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data}>
            <XAxis dataKey="t" tick={{ fill: "#9ca3af", fontSize: 10 }} />
            <YAxis domain={[0, 100]} tick={{ fill: "#9ca3af", fontSize: 10 }} />
            <Tooltip
              contentStyle={{ background: "#1f2937", border: "none", fontSize: 12 }}
              formatter={(value: number, name: string) => [`${value}%`, name]}
            />
            <Line
              type="monotone"
              dataKey="A"
              stroke="#3b82f6"
              dot={isSinglePoint}
              strokeWidth={2}
              name="Fighter A"
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="B"
              stroke="#ef4444"
              dot={isSinglePoint}
              strokeWidth={2}
              name="Fighter B"
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <button
        type="button"
        className="mt-2 text-xs text-gray-300 underline"
        aria-expanded={showTable}
        aria-controls={tableId}
        onClick={() => setShowTable((prev) => !prev)}
      >
        {showTable ? "Hide data table" : "Show data table"}
      </button>
      {showTable && (
        <div className="mt-2">
          <table id={tableId} className="w-full text-xs text-gray-300">
            <caption className="sr-only">Odds history, {ODDS_RANGE_LABELS[activeRange]}</caption>
            <thead>
              <tr>
                <th scope="col" className="text-left">
                  Time
                </th>
                <th scope="col" className="text-right">
                  Fighter A
                </th>
                <th scope="col" className="text-right">
                  Fighter B
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row, i) => (
                <tr key={`${row.full}-${i}`}>
                  <td>{row.full}</td>
                  <td className="text-right">{row.A}%</td>
                  <td className="text-right">{row.B}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-gray-400">
            Showing {visibleRows.length} of {data.length} samples.
          </p>
          {remainingRows > 0 && (
            <button
              type="button"
              className="mt-1 text-xs text-gray-300 underline"
              onClick={() => setTableLimit((limit) => limit + TABLE_PAGE_SIZE)}
            >
              Show {Math.min(TABLE_PAGE_SIZE, remainingRows)} more rows
            </button>
          )}
        </div>
      )}
    </div>
  );
}
