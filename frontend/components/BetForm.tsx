"use client";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Bet, BetSide, Market } from "@/lib/api";
import { isWalletRejection } from "@/lib/errors";
import { BetAmountInput } from "./BetAmountInput";
import { CountdownTimer } from "./CountdownTimer";
import { TransactionStatusModal, type TxStatus } from "./TransactionStatusModal";
import { usePlaceBet } from "@/hooks/usePlaceBet";
import { useWallet } from "@/hooks/useWallet";
import { usePayoutEstimate } from "@/hooks/usePayoutEstimate";

const MIN_AMOUNT_XLM = 1;
const MAX_AMOUNT_XLM = 10000;

/** Protocol fee applied to each bet, expressed as a fraction of the stake. */
const PROTOCOL_FEE_RATE = 0.02;
/** Base network fee for a Soroban bet transaction, in XLM. */
const BASE_NETWORK_FEE_XLM = 0.00001;
/** Additional resource fee per unit of stake, in XLM. */
const RESOURCE_FEE_PER_XLM = 0.000002;
/** Debounce delay before refreshing the fee estimate, in milliseconds. */
const ESTIMATE_DEBOUNCE_MS = 400;
/** setTimeout's maximum delay; longer waits are chained. */
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface BetFormProps {
  market: Market;
  onBetPlaced?: (bet: Bet) => void;
}

interface FeeEstimate {
  networkFeeXlm: number;
  protocolFeeXlm: number;
  payoutXlm: number;
}

/**
 * Simulates the bet transaction and derives the network fee, protocol fee and
 * resulting payout for a given stake. In production this would call the
 * Soroban `simulateTransaction` RPC; the shape mirrors that response.
 */
function simulateBet(amountXlm: number): FeeEstimate {
  const networkFeeXlm = BASE_NETWORK_FEE_XLM + amountXlm * RESOURCE_FEE_PER_XLM;
  const protocolFeeXlm = amountXlm * PROTOCOL_FEE_RATE;
  const payoutXlm = amountXlm - protocolFeeXlm;
  return { networkFeeXlm, protocolFeeXlm, payoutXlm };
}

/**
 * Formats a past timestamp as a human-readable relative age, e.g. "5s ago",
 * "2m ago". Used to surface when the last payout quote was retrieved.
 */
function formatRelativeAge(isoTimestamp: string): string {
  const ageMs = Date.now() - new Date(isoTimestamp).getTime();
  const ageSec = Math.floor(ageMs / 1000);
  if (ageSec < 60) return `${ageSec}s ago`;
  const ageMin = Math.floor(ageSec / 60);
  if (ageMin < 60) return `${ageMin}m ago`;
  return `${Math.floor(ageMin / 60)}h ago`;
}

/** Amount input + side toggle wired to usePlaceBet, with modal transaction feedback. */
export function BetForm({ market, onBetPlaced }: BetFormProps): JSX.Element {
  const headingId = useId();
  const sideGroupId = useId();
  const [side, setSide] = useState<BetSide | null>(null);
  const [amount, setAmount] = useState<string>("");
  const [txStatus, setTxStatus] = useState<TxStatus | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);
  const [feeEstimate, setFeeEstimate] = useState<FeeEstimate | null>(null);
  const [isEstimating, setIsEstimating] = useState(false);
  const [reviewAddress, setReviewAddress] = useState<string | null>(null);

  const { placeBet, isLoading } = usePlaceBet(market.id, market.contractAddress);
  const { address } = useWallet();
  const deadlinePassed = useDeadlinePassed(market.bettingEndsAt);

  const isLocked = market.status !== "Open";
  const numericAmount = parseFloat(amount);
  const isAmountValid =
    amount.trim() !== "" &&
    !isNaN(numericAmount) &&
    numericAmount > 0 &&
    numericAmount >= MIN_AMOUNT_XLM &&
    numericAmount <= MAX_AMOUNT_XLM;

  const isLocked = market.status !== "Open";
  const numericAmount = parseFloat(amount);
  const isAmountValid =
    amount.trim() !== "" &&
    !isNaN(numericAmount) &&
    numericAmount > 0 &&
    numericAmount >= MIN_AMOUNT_XLM &&
    numericAmount <= MAX_AMOUNT_XLM;

  // Payout quote from the API — with staleness tracking and manual refresh
  const stroops: bigint | null = isAmountValid
    ? BigInt(Math.round(numericAmount * 1e7))
    : null;

  const {
    estimate: payoutEstimate,
    isLoading: isQuoteLoading,
    quotedAt,
    isStale: isQuoteStale,
    error: quoteError,
    refresh: refreshQuote,
  } = usePayoutEstimate(market.id, isAmountValid ? side : null, stroops);

  // The review is bound to the account that was connected when it was opened.
  // If the wallet changes before signing, the review becomes stale and must be
  // re-confirmed under the new account.
  const isReviewStale = reviewAddress !== null && reviewAddress !== address;
  const displayAddress = reviewAddress ?? address;

  const allDisabled = isLocked || isLoading;
  const canSubmit = !allDisabled && isReviewOpen && !isReviewStale && !deadlinePassed;

  // Capture the connected account when a review becomes available, and refresh
  // it whenever the wallet changes so the displayed details stay accurate.
  useEffect(() => {
    if (!isReviewOpen) {
      setReviewAddress(null);
      return;
    }
    setReviewAddress(address);
  }, [isAmountValid, side, address]);

  // Refresh the fee/resource estimate when the amount changes, debounced.
  useEffect(() => {
    if (!isAmountValid) {
      setFeeEstimate(null);
      setIsEstimating(false);
      return;
    }

    setIsEstimating(true);
    const timer = setTimeout(() => {
      setFeeEstimate(simulateBet(numericAmount));
      setIsEstimating(false);
    }, ESTIMATE_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [numericAmount, isAmountValid]);

  const formatted = useMemo(
    () => ({
      networkFee: feeEstimate ? feeEstimate.networkFeeXlm.toFixed(7) : null,
      protocolFee: feeEstimate ? feeEstimate.protocolFeeXlm.toFixed(7) : null,
      payout: feeEstimate ? feeEstimate.payoutXlm.toFixed(7) : null,
    }),
    [feeEstimate]
  );

  const deadline = deadlineMs(market.bettingEndsAt);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || !side) return;

    const submitStroops = BigInt(Math.round(numericAmount * 1e7));
    setTxStatus("signing");
    setTxError(null);
    setTxHash(null);
    setRejection(null);

    try {
      const bet = await placeBet(side, submitStroops);
      setTxStatus("confirmed");
      setTxHash(bet.id);
      onBetPlaced?.(bet);
      // The single point where the draft is cleared: a confirmed bet.
      setSide(null);
      setAmount("");
    } catch (e) {
      if (isWalletRejection(e)) {
        // Keep side + amount exactly as entered; explain and offer a retry.
        setTxStatus(null);
        setRejection(
          e instanceof Error && e.message ? e.message : "You declined the request in your wallet."
        );
        return;
      }
      setTxStatus("error");
      setTxError(e instanceof Error ? e.message : "Transaction failed.");
    }
  }, [canSubmit, side, numericAmount, placeBet, onBetPlaced]);

  const focusRing =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-800";

  const submitLabel = isLoading
    ? "Processing…"
    : deadlinePassed && isReviewOpen
    ? "Betting closed"
    : isReviewStale
    ? "Confirm with new account"
    : rejection
    ? "Try again"
    : "Confirm Bet";

  return (
    <section aria-labelledby={headingId} className="bg-gray-800 rounded-xl p-4 w-full space-y-4">
      <h2 id={headingId} className="text-base font-semibold text-white">
        Place Bet
      </h2>

      {isLocked && (
        <p role="status" className="text-sm text-yellow-400">
          Betting is {market.status.toLowerCase()}.
        </p>
      )}

      <div role="group" aria-labelledby={sideGroupId} className="space-y-2">
        <span id={sideGroupId} className="block text-sm text-gray-400">
          Pick a side
        </span>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              setSide("FighterA");
              setRejection(null);
            }}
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
            onClick={() => {
              setSide("FighterB");
              setRejection(null);
            }}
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
          if (!allDisabled) {
            setAmount(v);
            setRejection(null);
          }
        }}
        min={MIN_AMOUNT_XLM}
        max={MAX_AMOUNT_XLM}
        estimatedPayout={payoutEstimate}
        disabled={allDisabled}
      />

      {isAmountValid && (
        <dl aria-live="polite" className="rounded-lg bg-gray-900/60 p-3 text-sm space-y-1">
          <div className="flex items-center justify-between">
            <dt className="text-gray-400">Signing account</dt>
            <dd className="text-gray-200 font-mono truncate" title={displayAddress ?? undefined}>
              {displayAddress ?? "No wallet connected"}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-gray-400">Network fee</dt>
            <dd className="text-gray-200 tabular-nums">
              {isEstimating || !formatted.networkFee
                ? "Estimating…"
                : `${formatted.networkFee} XLM`}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-gray-400">Protocol fee</dt>
            <dd className="text-gray-200 tabular-nums">
              {isEstimating || !formatted.protocolFee
                ? "Estimating…"
                : `${formatted.protocolFee} XLM`}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-gray-400">Estimated payout</dt>
            <dd className="text-amber-400 font-medium tabular-nums">
              {isEstimating || !formatted.payout ? "Estimating…" : `${formatted.payout} XLM`}
            </dd>
          </div>

          {/* Payout quote panel */}
          {side && (
            <div className="pt-2 border-t border-gray-700/50 mt-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-gray-500">Live quote</span>
                  {isQuoteLoading && (
                    <span className="text-gray-500">Refreshing…</span>
                  )}
                  {!isQuoteLoading && quotedAt && (
                    <span
                      className={isQuoteStale ? "text-amber-400" : "text-gray-500"}
                      aria-live="polite"
                    >
                      {isQuoteStale ? "⚠ Stale" : "✓"} &middot; {formatRelativeAge(quotedAt)}
                    </span>
                  )}
                  {!isQuoteLoading && quoteError && !quotedAt && (
                    <span className="text-red-400" role="alert" aria-live="polite">
                      Quote unavailable
                    </span>
                  )}
                </div>
                {/* Manual refresh — always available when inputs are valid */}
                <button
                  type="button"
                  onClick={refreshQuote}
                  disabled={isQuoteLoading}
                  aria-label="Refresh payout quote"
                  className={`text-xs text-amber-400 hover:text-amber-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${focusRing}`}
                >
                  ↻ Refresh
                </button>
              </div>

              {/* Stale quote warning */}
              {isQuoteStale && !isQuoteLoading && (
                <p role="status" className="mt-1 text-xs text-amber-400">
                  This quote may be outdated. Refresh for the latest estimate.
                </p>
              )}

              {/* Failed refresh error — keep visible alongside previous estimate */}
              {quoteError && (
                <p role="alert" className="mt-1 text-xs text-red-400">
                  {quoteError.message}
                </p>
              )}
            </div>
          )}
        </dl>
      )}

      {/* #1692 — exact deadline + countdown in the pre-signing review. Kept
          outside the polite <dl> above so the countdown never re-announces. */}
      {isReviewOpen && (
        <div
          className="rounded-lg bg-gray-900/60 p-3 text-sm space-y-1"
          data-testid="bet-deadline"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-400">Betting closes</span>
            {deadline !== null ? (
              <time dateTime={new Date(deadline).toISOString()} className="text-gray-200 text-right">
                {formatDeadline(market.bettingEndsAt)}
              </time>
            ) : (
              <span className="text-gray-500">Unavailable</span>
            )}
          </div>
          {deadline !== null && (
            <CountdownTimer
              targetTimestamp={Math.floor(deadline / 1000)}
              label="Time left"
              expiredLabel="Closed"
              quietTicks
              expiredAnnouncement="Betting has closed. This bet can no longer be submitted."
            />
          )}
        </div>
      )}

      {deadlinePassed && isReviewOpen && (
        <p className="text-sm text-yellow-400" data-testid="deadline-passed">
          Betting closed at {formatDeadline(market.bettingEndsAt)}. This bet can no longer be
          submitted.
        </p>
      )}

      {isReviewStale && (
        <p role="alert" className="text-sm text-yellow-400">
          Wallet changed. Review the updated details and confirm again.
        </p>
      )}

      {rejection && (
        <div
          role="alert"
          className="rounded-lg border border-yellow-700 bg-yellow-900/20 p-3 text-sm text-yellow-200"
        >
          <p className="font-medium">Signature declined in your wallet.</p>
          <p className="text-xs mt-0.5">Reason: {rejection}</p>
          <p className="text-xs mt-0.5">
            Your pick and stake are saved. Try again when you&rsquo;re ready, or change them first.
          </p>
        </div>
      )}

      <button
        type="button"
        onClick={handleSubmit}
        disabled={!canSubmit}
        className={`w-full h-11 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-black font-semibold rounded-lg transition-colors ${focusRing}`}
      >
        {submitLabel}
      </button>

      {txStatus && (
        <TransactionStatusModal
          isOpen
          status={txStatus}
          txHash={txHash ?? undefined}
          errorMessage={txError ?? undefined}
          onClose={() => setTxStatus(null)}
          onRetry={() => {
            setTxStatus(null);
            setTxError(null);
          }}
        />
      )}
    </section>
  );
}
