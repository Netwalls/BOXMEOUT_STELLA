import Link from "next/link";
import { Market, MarketStatus } from "@/lib/api";
import { MarketStatusBadge } from "./MarketStatusBadge";
import { MarketOddsBar } from "./MarketOddsBar";
import { CountdownTimer } from "./CountdownTimer";

export interface MarketCardProps {
  market: Market;
  showOdds?: boolean;
  /**
   * #1683 — when provided, the card shows a "Compare" toggle. The toggle sits
   * outside the card link so it isn't an interactive element nested in another.
   */
  onToggleCompare?: (market: Market) => void;
  /** Whether this market is currently selected for comparison. */
  compareSelected?: boolean;
  /** True when the comparison limit is reached and this card isn't selected. */
  compareLimitReached?: boolean;
}

/** Returns the bottom-section content for each market status */
function MarketCardFooter({ market }: { market: Market }): JSX.Element {
  const { status, bettingEndsAt, scheduledAt, outcome, fighterA, fighterB, poolA, poolB } = market;

  switch (status as MarketStatus) {
    case "Open": {
      // Show countdown to betting end and live odds bar
      const endsAtSecs = Math.floor(new Date(bettingEndsAt).getTime() / 1000);
      return (
        <div className="flex flex-col gap-2">
          <CountdownTimer targetTimestamp={endsAtSecs} label="Bets close" />
          <MarketOddsBar
            poolA={BigInt(poolA)}
            poolB={BigInt(poolB)}
            fighterAName={fighterA.name}
            fighterBName={fighterB.name}
          />
        </div>
      );
    }

    case "Locked": {
      // Bets are locked — show fight date countdown
      const fightSecs = Math.floor(new Date(scheduledAt).getTime() / 1000);
      return (
        <div className="flex flex-col gap-2">
          <CountdownTimer targetTimestamp={fightSecs} label="Fight starts" />
          <MarketOddsBar
            poolA={BigInt(poolA)}
            poolB={BigInt(poolB)}
            fighterAName={fighterA.name}
            fighterBName={fighterB.name}
          />
        </div>
      );
    }

    case "Resolved": {
      // Show winner
      const winner =
        outcome === "FighterA"
          ? fighterA.name
          : outcome === "FighterB"
          ? fighterB.name
          : outcome === "Draw"
          ? "Draw"
          : outcome === "NoContest"
          ? "No Contest"
          : "—";
      return (
        <p className="text-sm text-gray-400">
          Winner:{" "}
          <span className="text-amber-400 font-semibold">{winner}</span>
        </p>
      );
    }

    case "Cancelled":
      return (
        <p className="text-sm text-gray-500 italic">
          This market was cancelled. Bets will be refunded.
        </p>
      );

    case "Disputed":
      return (
        <p className="text-sm text-yellow-500 italic">
          Result under dispute. Awaiting resolution.
        </p>
      );

    default:
      return <></>;
  }
}

export default function MarketCard({
  market,
  showOdds = true,
  onToggleCompare,
  compareSelected = false,
  compareLimitReached = false,
}: MarketCardProps): JSX.Element {
  const card = (
    <Link
      href={`/markets/${market.id}`}
      aria-label={`${market.fighterA.name} versus ${market.fighterB.name}, ${market.status}`}
      className="block bg-gray-800 hover:bg-gray-750 rounded-xl p-4 border border-gray-700 hover:border-gray-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <h3 className="font-semibold text-white text-sm leading-tight">
          {market.fighterA.name} vs {market.fighterB.name}
        </h3>
        <MarketStatusBadge status={market.status} />
      </div>

      {/* Weight class + date */}
      <p className="text-xs text-gray-500 mb-3">
        {market.fighterA.weightClass} ·{" "}
        <time dateTime={market.scheduledAt}>
          {new Date(market.scheduledAt).toLocaleDateString()}
        </time>
      </p>

      {/* Status-specific footer */}
      <MarketCardFooter market={market} />
    </Link>
  );

  if (!onToggleCompare) return card;

  const fight = `${market.fighterA.name} vs ${market.fighterB.name}`;
  const blocked = compareLimitReached && !compareSelected;
  const limitHintId = `compare-limit-${market.id}`;

  return (
    <div className="flex flex-col gap-2">
      {card}
      <button
        type="button"
        onClick={() => {
          if (!blocked) onToggleCompare(market);
        }}
        aria-pressed={compareSelected}
        aria-disabled={blocked || undefined}
        aria-describedby={blocked ? limitHintId : undefined}
        aria-label={compareSelected ? `Remove ${fight} from comparison` : `Compare ${fight}`}
        className={`self-start rounded-md px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
          compareSelected
            ? "bg-amber-500 text-black"
            : blocked
            ? "bg-gray-800 text-gray-500 cursor-not-allowed"
            : "bg-gray-800 text-gray-300 hover:text-white border border-gray-700"
        }`}
      >
        {compareSelected ? "✓ Comparing" : "Compare"}
      </button>
      {blocked && (
        <span id={limitHintId} className="sr-only">
          Two markets are already selected. Remove one to compare this market.
        </span>
      )}
    </div>
  );
}
