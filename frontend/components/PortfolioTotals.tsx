import { useMemo } from "react";
import type { Bet, Market } from "@/lib/api";
import { computePortfolioTotals, stroopsToXlmString } from "@/lib/portfolioTotals";

export interface PortfolioTotalsProps {
  bets: Bet[];
  markets: Record<string, Market>;
}

function Row({
  label,
  value,
  hint,
  valueClass = "text-white",
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  valueClass?: string;
  testId?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-sm text-gray-400">
        {label}
        {hint && <span className="block text-xs text-gray-500">{hint}</span>}
      </dt>
      <dd className={`text-sm font-semibold tabular-nums ${valueClass}`} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/**
 * #1687 — confirmed figures (outcome known) shown apart from pending
 * estimates (open positions), so estimates are never mistaken for money won.
 */
export function PortfolioTotals({ bets, markets }: PortfolioTotalsProps): JSX.Element {
  const t = useMemo(() => computePortfolioTotals(bets, markets), [bets, markets]);
  const pnlClass = t.realizedPnl < BigInt(0) ? "text-red-400" : "text-green-400";

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <section
        aria-labelledby="totals-confirmed-heading"
        className="rounded-xl border border-gray-700 bg-gray-800 p-4"
      >
        <h3 id="totals-confirmed-heading" className="text-sm font-semibold text-white">
          Confirmed totals
        </h3>
        <p className="text-xs text-gray-500 mb-2">
          Settled positions only: {t.counts.won} won, {t.counts.lost} lost, {t.counts.refunded}{" "}
          refunded.
        </p>
        <dl className="divide-y divide-gray-700">
          <Row label="Settled stake" value={stroopsToXlmString(t.settledStake)} testId="settled-stake" />
          <Row
            label="Settled returns"
            hint="Payouts and refunds"
            value={stroopsToXlmString(t.settledReturns)}
            testId="settled-returns"
          />
          <Row
            label="Received"
            value={stroopsToXlmString(t.receivedReturns)}
            testId="received-returns"
          />
          <Row
            label="Awaiting claim"
            value={stroopsToXlmString(t.awaitingClaim)}
            testId="awaiting-claim"
          />
          <Row
            label="Realized P&L"
            value={stroopsToXlmString(t.realizedPnl, { signed: true })}
            valueClass={pnlClass}
            testId="realized-pnl"
          />
        </dl>
      </section>

      <section
        aria-labelledby="totals-pending-heading"
        className="rounded-xl border border-dashed border-gray-600 bg-gray-800/60 p-4"
      >
        <h3 id="totals-pending-heading" className="text-sm font-semibold text-white">
          Pending <span className="font-normal text-gray-400">(estimates)</span>
        </h3>
        <p className="text-xs text-gray-500 mb-2">
          {t.counts.unresolved} open position{t.counts.unresolved === 1 ? "" : "s"}. Estimates assume
          your side wins at current pools, before fees, and will change.
        </p>
        <dl className="divide-y divide-gray-700">
          <Row label="Open stake" value={stroopsToXlmString(t.openStake)} testId="open-stake" />
          <Row
            label="Estimated pending returns"
            hint="If won, at current pools"
            value={`≈ ${stroopsToXlmString(t.estimatedPendingReturns)}`}
            valueClass="text-amber-300"
            testId="estimated-pending"
          />
          <Row
            label="Total including estimates"
            hint="Settled returns + estimated pending returns"
            value={`≈ ${stroopsToXlmString(t.totalWithEstimates)}`}
            valueClass="text-amber-300"
            testId="total-with-estimates"
          />
        </dl>
        {t.unestimatedCount > 0 && (
          <p className="mt-2 text-xs text-gray-500" data-testid="unestimated-note">
            {t.unestimatedCount} open position{t.unestimatedCount === 1 ? "" : "s"} couldn&rsquo;t be
            estimated and {t.unestimatedCount === 1 ? "is" : "are"} not included.
          </p>
        )}
      </section>
    </div>
  );
}
