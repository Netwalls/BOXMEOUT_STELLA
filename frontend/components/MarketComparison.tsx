import type { ReactNode } from "react";
import Link from "next/link";
import type { Market } from "@/lib/api";

export interface MarketComparisonProps {
  markets: Market[];
  onRemove: (market: Market) => void;
  onClear: () => void;
}

/** Consistent placeholder for a figure the loaded data doesn't provide. */
export function Unavailable(): JSX.Element {
  return (
    <span className="text-gray-500" data-testid="compare-unavailable">
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not available</span>
    </span>
  );
}

function toBigInt(value: string | null | undefined): bigint | null {
  if (value == null || value === "") return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function formatDate(iso: string | null | undefined): ReactNode {
  if (!iso) return <Unavailable />;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return <Unavailable />;
  return (
    <time dateTime={iso}>
      {d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}

function formatXlm(stroops: string | null | undefined): ReactNode {
  const v = toBigInt(stroops);
  if (v === null) return <Unavailable />;
  return `${(Number(v) / 1e7).toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`;
}

/** Implied odds from pool shares; unavailable when the pools are empty or unreadable. */
export function impliedOdds(market: Market): { a: number; b: number } | null {
  const a = toBigInt(market.poolA);
  const b = toBigInt(market.poolB);
  if (a === null || b === null) return null;
  const total = a + b;
  if (total <= BigInt(0)) return null;
  const pctA = Math.round((Number(a) / Number(total)) * 100);
  return { a: pctA, b: 100 - pctA };
}

function oddsCell(market: Market): ReactNode {
  const odds = impliedOdds(market);
  if (!odds) return <Unavailable />;
  return (
    <span className="tabular-nums">
      {market.fighterA.name} {odds.a}% · {market.fighterB.name} {odds.b}%
    </span>
  );
}

const ROWS: { label: string; render: (m: Market) => ReactNode }[] = [
  { label: "Fight date", render: (m) => formatDate(m.scheduledAt) },
  { label: "Betting closes", render: (m) => formatDate(m.bettingEndsAt) },
  { label: "Status", render: (m) => m.status || <Unavailable /> },
  { label: "Weight class", render: (m) => m.fighterA?.weightClass || <Unavailable /> },
  { label: "Implied odds", render: oddsCell },
  { label: "Total liquidity", render: (m) => formatXlm(m.totalPool) },
  { label: "Pool A", render: (m) => formatXlm(m.poolA) },
  { label: "Pool B", render: (m) => formatXlm(m.poolB) },
];

/**
 * #1683 — side-by-side comparison of up to two loaded markets. On narrow
 * screens the table scrolls horizontally while the row labels stay pinned, so
 * values remain paired with their labels.
 */
export function MarketComparison({ markets, onRemove, onClear }: MarketComparisonProps): JSX.Element {
  return (
    <section
      aria-labelledby="market-comparison-heading"
      className="mb-6 rounded-xl border border-gray-700 bg-gray-900 p-3 sm:p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="market-comparison-heading" className="text-sm font-semibold text-white">
          Compare markets
        </h2>
        <button
          type="button"
          onClick={onClear}
          className="text-xs text-amber-400 underline underline-offset-2 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
        >
          Clear comparison
        </button>
      </div>

      {markets.length < 2 && (
        <p className="mb-3 text-xs text-gray-400">Select one more market to compare side by side.</p>
      )}

      <div className="overflow-x-auto" data-testid="comparison-scroll">
        <table className="w-full min-w-[480px] text-left text-xs sm:text-sm">
          <caption className="sr-only">Side-by-side comparison of selected markets</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 bg-gray-900 p-2 text-gray-400 font-medium">
                <span className="sr-only">Field</span>
              </th>
              {markets.map((m) => (
                <th key={m.id} scope="col" className="p-2 align-top text-white font-semibold">
                  <div className="flex items-start justify-between gap-2">
                    <Link href={`/markets/${m.id}`} className="hover:underline">
                      {m.fighterA.name} vs {m.fighterB.name}
                    </Link>
                    <button
                      type="button"
                      onClick={() => onRemove(m)}
                      aria-label={`Remove ${m.fighterA.name} vs ${m.fighterB.name} from comparison`}
                      className="shrink-0 rounded px-1 text-gray-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800">
            {ROWS.map((row) => (
              <tr key={row.label}>
                <th
                  scope="row"
                  className="sticky left-0 bg-gray-900 p-2 text-gray-400 font-medium whitespace-nowrap"
                >
                  {row.label}
                </th>
                {markets.map((m) => (
                  <td key={m.id} className="p-2 text-gray-200">
                    {row.render(m)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
