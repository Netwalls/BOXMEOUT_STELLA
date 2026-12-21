"use client";
import { useId, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { Bet, BetSide, Market } from "@/lib/api";
import { BetAmountInput } from "./BetAmountInput";
import { usePlaceBet } from "@/hooks/usePlaceBet";
import { useMarketBets, type PendingIndexedBet } from "@/hooks/useMarketBets";
import { useToast } from "@/components/ToastProvider";
import { stellarExpertTxUrl, truncateAddress } from "@/lib/stellar";

export interface BettingInterfaceProps {
  market: Market;
  onBetPlaced: (bet: Bet) => void;
}

// Protocol fee applied on top of the staked amount, expressed in basis points.
const PROTOCOL_FEE_BPS = 200; // 2%
// Flat network fee estimate (in XLM) for a Soroban bet transaction.
const NETWORK_FEE_XLM = 0.01;
// Debounce window for refreshing the fee/payout estimate as the amount changes.
const ESTIMATE_DEBOUNCE_MS = 400;

function formatXlm(value: number): string {
  return value.toFixed(7).replace(/0+$/, "").replace(/\.$/, "");
}

interface FeeEstimate {
  stake: number;
  protocolFee: number;
  networkFee: number;
  total: number;
  payout: number;
}

// ─── Pending indexing notice ──────────────────────────────────────────────────

/**
 * Shown after a bet is confirmed on-chain but before the indexer has added it
 * to the market feed. Always shows the original transaction reference so the
 * user can verify the bet even if indexing is slow.
 */
export function PendingIndexingNotice({
  pending,
}: {
  pending: PendingIndexedBet[];
}): JSX.Element | null {
  if (pending.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Bets awaiting indexing"
      data-testid="pending-indexing"
    >
      <ul className="space-y-2">
        {pending.map((p) => (
          <li
            key={p.txHash}
            data-stage={p.stage}
            className={`rounded-lg border p-3 text-sm ${
              p.stage === "prolonged"
                ? "border-yellow-700 bg-yellow-900/20 text-yellow-200"
                : "border-gray-700 bg-gray-900/60 text-gray-300"
            }`}
          >
            <p>
              {p.stage === "prolonged"
                ? "Your bet is confirmed on-chain, but indexing is taking longer than usual. It will appear in market activity once indexed."
                : "Bet confirmed. Waiting for it to appear in market activity…"}
            </p>
            <p className="mt-1 text-xs">
              Transaction:{" "}
              <a
                href={stellarExpertTxUrl(p.txHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-amber-400 underline"
                title={p.txHash}
                data-testid="pending-tx-ref"
                data-tx-hash={p.txHash}
              >
                {truncateAddress(p.txHash)}
                <span className="sr-only"> (full hash {p.txHash}, opens in a new tab)</span>
              </a>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Shared form content ──────────────────────────────────────────────────────

interface BetFormBodyProps {
  market: Market;
  side: BetSide | null;
  setSide: (s: BetSide) => void;
  amount: string;
  setAmount: (v: string) => void;
  allDisabled: boolean;
  isLoading: boolean;
  marketClosed: boolean;
  onSubmit: () => void;
  headingId: string;
  sideGroupId: string;
  estimate: FeeEstimate | null;
  pendingIndexing: PendingIndexedBet[];
}

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-800";

function BetFormBody({
  market,
  side,
  setSide,
  amount,
  setAmount,
  allDisabled,
  isLoading,
  marketClosed,
  onSubmit,
  headingId,
  sideGroupId,
  estimate,
  pendingIndexing,
}: BetFormBodyProps) {
  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <h2 id={headingId} className="text-base font-semibold text-white">
        Place Bet
      </h2>

      <PendingIndexingNotice pending={pendingIndexing} />

      {/* Live status region */}
      <div role="status" aria-live="polite" className="empty:hidden">
        {marketClosed && !isLoading && (
          <p className="text-sm text-yellow-400">Betting is {market.status.toLowerCase()}.</p>
        )}
        {isLoading && (
          <div className="flex items-center gap-2 text-sm text-amber-400">
            <svg
              aria-hidden="true"
              focusable="false"
              className="animate-spin h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
            >
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
              />
            </svg>
            Confirming transaction...
          </div>
        )}
      </div>

      {/* Fighter selection */}
      <div role="group" aria-labelledby={sideGroupId} className="space-y-2">
        <span id={sideGroupId} className="block text-sm text-gray-400">
          Pick a fighter
        </span>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setSide("FighterA")}
            disabled={allDisabled}
            aria-pressed={side === "FighterA"}
            aria-label={`Bet on ${market.fighterA.name}`}
            className={`h-11 rounded-lg text-sm font-medium transition-colors ${
              side === "FighterA"
                ? "bg-blue-600 text-white"
                : "bg-gray-700 text-gray-300 hover:bg-gray-600"
            } ${focusRing} disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {market.fighterA.name}
          </button>
          <button
            type="button"
            onClick={() => setSide("FighterB")}
            disabled={allDisabled}
            aria-pressed={side === "FighterB"}
            aria-label={`Bet on ${market.fighterB.name}`}
            className={`h-11 rounded-lg text-sm font-medium transition-colors ${
              side === "FighterB"
                ? "bg-red-600 text-white"
                : "bg-gray-700 text-gray-300 hover:bg-gray-600"
            } ${focusRing} disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {market.fighterB.name}
          </button>
        </div>
      </div>

      <BetAmountInput
        value={amount}
        onChange={(v) => {
          if (!allDisabled) setAmount(v);
        }}
        min={1}
        max={10000}
        estimatedPayout={estimate ? BigInt(Math.round(estimate.payout * 1e7)) : null}
        disabled={allDisabled}
      />

      {/* Fee and resource estimate shown before signing */}
      <div
        aria-live="polite"
        className="rounded-lg bg-gray-900/60 p-3 text-sm text-gray-300 space-y-1"
      >
        <div className="flex justify-between">
          <span>Network fee</span>
          <span className="text-white">
            {estimate ? `${formatXlm(estimate.networkFee)} XLM` : "—"}
          </span>
        </div>
        <div className="flex justify-between">
          <span>Protocol fee ({(PROTOCOL_FEE_BPS / 100).toFixed(2)}%)</span>
          <span className="text-white">
            {estimate ? `${formatXlm(estimate.protocolFee)} XLM` : "—"}
          </span>
        </div>
        <div className="flex justify-between">
          <span>Estimated payout</span>
          <span className="text-white">{estimate ? `${formatXlm(estimate.payout)} XLM` : "—"}</span>
        </div>
        <div className="flex justify-between border-t border-gray-700 pt-1 font-medium">
          <span>Total cost</span>
          <span className="text-amber-400">
            {estimate ? `${formatXlm(estimate.total)} XLM` : "—"}
          </span>
        </div>
      </div>

      <PoolSharePreview market={market} poolShares={poolShares} />

      <button
        type="button"
        onClick={onSubmit}
        disabled={allDisabled || !side || !amount}
        className={`w-full h-11 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-black font-semibold rounded-lg transition-colors ${focusRing}`}
      >
        {isLoading ? "Processing…" : "Confirm Bet"}
      </button>
    </section>
  );
}

// ─── Focus trap hook ──────────────────────────────────────────────────────────

/** Traps focus inside the given container element while active. */
function useFocusTrap(containerRef: React.RefObject<HTMLElement>, active: boolean) {
  useEffect(() => {
    if (!active || !containerRef.current) return;

    const container = containerRef.current;

    // Focus the container itself (or first focusable child) when it opens
    const firstFocusable = container.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    firstFocusable?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    container.addEventListener("keydown", onKeyDown);
    return () => container.removeEventListener("keydown", onKeyDown);
  }, [active, containerRef]);
}

// ─── Main component ───────────────────────────────────────────────────────────

export function BettingInterface({ market, onBetPlaced }: BettingInterfaceProps): JSX.Element {
  const headingId = useId();
  const sheetHeadingId = useId();
  const sideGroupId = useId();
  const sheetSideGroupId = useId();

  const [side, setSide] = useState<BetSide | null>(null);
  const [amount, setAmount] = useState<string>("");
  const [debouncedAmount, setDebouncedAmount] = useState<string>("");
  const [sheetOpen, setSheetOpen] = useState(false);

  const { placeBet, isLoading } = usePlaceBet(market.id, market.contractAddress);
  const { pendingIndexing, trackPendingBet } = useMarketBets(market.id);
  const { addToast: showToast } = useToast();

  const sheetRef = useRef<HTMLDivElement>(null);
  useFocusTrap(sheetRef, sheetOpen);

  const marketClosed = market.status !== "Open";
  const allDisabled = marketClosed || isLoading;

  // Debounce the amount so the estimate only refreshes once typing settles.
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedAmount(amount), ESTIMATE_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [amount]);

  const estimate = useMemo<FeeEstimate | null>(() => {
    const parsed = parseFloat(debouncedAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    const stake = parsed;
    const protocolFee = (stake * PROTOCOL_FEE_BPS) / 10000;
    const networkFee = NETWORK_FEE_XLM;
    const total = stake + protocolFee + networkFee;
    // Payout estimate: stake returned plus winnings, minus protocol fee.
    const payout = stake * 2 - protocolFee;
    return { stake, protocolFee, networkFee, total, payout };
  }, [debouncedAmount]);

  // Reuses the same debounced stake as the fee preview above.
  const pools = useMemo(() => readPools(market), [market]);
  const poolShares = usePoolShareEstimate(pools, side, toStroops(debouncedAmount));

  const handleSubmit = useCallback(async () => {
    if (!side || !amount || allDisabled) return;
    const xlmUnits = BigInt(Math.round(parseFloat(amount) * 1e7));
    showToast("Transaction submitted. Waiting for ledger confirmation...", "info");
    try {
      const bet = await placeBet(side, xlmUnits);
      showToast("Bet confirmed successfully!", "success");
      // Bet ids are tx hashes; show "pending indexing" until the feed has it.
      if (bet?.id) trackPendingBet(bet.id);
      onBetPlaced(bet);
      setSide(null);
      setAmount("");
      setSheetOpen(false);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Transaction failed.", "error");
    }
  }, [side, amount, allDisabled, placeBet, onBetPlaced, showToast, trackPendingBet]);

  // Escape key closes the sheet
  useEffect(() => {
    if (!sheetOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setSheetOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sheetOpen]);

  // Lock body scroll while sheet is open
  useEffect(() => {
    if (sheetOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [sheetOpen]);

  const formProps = {
    market,
    side,
    setSide,
    amount,
    setAmount,
    allDisabled,
    isLoading,
    marketClosed,
    onSubmit: handleSubmit,
    estimate,
    pendingIndexing,
  };

  return (
    <>
      {/* ── Desktop / above 640px: inline card ────────────────────────── */}
      <div className="hidden sm:block bg-gray-800 rounded-xl p-4 w-full">
        <BetFormBody {...formProps} headingId={headingId} sideGroupId={sideGroupId} />
      </div>

      {/* ── Mobile: sticky "Place Bet" trigger bar ─────────────────────── */}
      <div className="sm:hidden fixed bottom-0 inset-x-0 z-40 px-4 pb-4 pt-3 bg-gradient-to-t from-gray-950 via-gray-950/95 to-transparent">
        {/* The sheet closes on success, so surface indexing status here too */}
        {!sheetOpen && pendingIndexing.length > 0 && (
          <div className="mb-3">
            <PendingIndexingNotice pending={pendingIndexing} />
          </div>
        )}
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          disabled={marketClosed}
          className={`w-full h-12 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-black font-bold rounded-xl text-base transition-colors ${focusRing}`}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
        >
          {marketClosed ? `Betting ${market.status.toLowerCase()}` : "Place Bet"}
        </button>
      </div>

      {/* ── Mobile: bottom sheet ────────────────────────────────────────── */}
      <AnimatePresence>
        {sheetOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              key="sheet-backdrop"
              className="sm:hidden fixed inset-0 z-50 bg-black/60"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setSheetOpen(false)}
              aria-hidden="true"
            />

            {/* Sheet panel */}
            <motion.div
              key="sheet-panel"
              ref={sheetRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={sheetHeadingId}
              className="sm:hidden fixed bottom-0 inset-x-0 z-50 bg-gray-900 rounded-t-2xl border-t border-gray-700 px-4 pt-4 pb-8 max-h-[90dvh] overflow-y-auto"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 300 }}
            >
              {/* Drag handle (visual hint) */}
              <div className="mx-auto mb-4 h-1 w-12 rounded-full bg-gray-600" aria-hidden="true" />

              {/* Close button */}
              <button
                type="button"
                onClick={() => setSheetOpen(false)}
                aria-label="Close bet form"
                className={`absolute top-4 right-4 text-gray-400 hover:text-white transition-colors ${focusRing}`}
              >
                <X className="h-5 w-5" />
              </button>

              <BetFormBody
                {...formProps}
                headingId={sheetHeadingId}
                sideGroupId={sheetSideGroupId}
              />
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
