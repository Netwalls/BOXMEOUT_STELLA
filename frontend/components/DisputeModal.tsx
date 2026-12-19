"use client";
import { useState, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { Market, Bet } from "@/lib/api";
import { CountdownTimer } from "@/components/CountdownTimer";
import { buildSorobanInvocation, submitTransaction, str } from "@/lib/stellar";
import { useWallet } from "@/hooks/useWallet";
import { useToast } from "@/components/ToastProvider";
import { useAccessibleDialog } from "@/hooks/useAccessibleDialog";
import { getDisputeEligibility } from "@/lib/resolution";

/** Soroban contract maximum for the dispute reason string. */
const MAX_REASON_CHARS = 256;
const MIN_REASON_CHARS = 20;

export interface DisputeModalProps {
  market: Market;
  /** Bets placed by the current user in this market. Used to guard the submit button. */
  userBets?: Bet[];
  isOpen: boolean;
  onDisputed: () => void;
  onClose: () => void;
}

/** Session storage prefix for unsent dispute explanations. */
const DRAFT_KEY_PREFIX = "boxmeout_dispute_draft:";

/**
 * Drafts are scoped to one market and one wallet, so an explanation written for
 * one bout is never shown for another, or for a different account.
 */
export function disputeDraftKey(marketId: string, address: string | null | undefined): string {
  return `${DRAFT_KEY_PREFIX}${marketId}:${address ?? "no-wallet"}`;
}

function readDraft(key: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, text: string): void {
  if (typeof window === "undefined") return;
  try {
    if (text) window.sessionStorage.setItem(key, text);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Storage can be full or disabled; the draft then lives only in component state
  }
}

export function DisputeModal({
  market,
  userBets = [],
  isOpen,
  onDisputed,
  onClose,
}: DisputeModalProps): JSX.Element | null {
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const { address, signTransaction, isNetworkMismatched } = useWallet();
  const { addToast: showToast } = useToast();
  const dialogRef = useRef<HTMLDivElement>(null);

  const draftKey = disputeDraftKey(market.id, address);
  // The active editor holds the text together with the key it belongs to
  const [editor, setEditor] = useState(() => ({ key: draftKey, text: readDraft(draftKey) }));
  if (editor.key !== draftKey) {
    // Market or wallet changed: switch the editor to that pair's draft
    setEditor({ key: draftKey, text: readDraft(draftKey) });
    setValidationError(null);
  }
  const reason = editor.key === draftKey ? editor.text : readDraft(draftKey);

  const updateReason = useCallback(
    (text: string) => {
      setEditor({ key: draftKey, text });
      writeDraft(draftKey, text);
    },
    [draftKey]
  );

  // Track the active key so late results from a previous market are not shown here
  const activeKeyRef = useRef(draftKey);
  activeKeyRef.current = draftKey;

  const eligibility = getDisputeEligibility(market, {
    hasWallet: Boolean(address),
    userBetCount: userBets.length,
  });
  const windowEndSec = Math.floor(eligibility.windowEndsAtMs / 1000);
  const withinWindow =
    eligibility.reason !== "not-resolved" && eligibility.reason !== "window-closed";

  const hasUserBets = userBets.length > 0;
  const canSubmit = eligibility.eligible && !isSubmitting;

  // Closing keeps the draft so the explanation is still there when the dialog reopens
  const handleClose = useCallback(() => {
    setValidationError(null);
    setAnnouncement("");
    onClose();
  }, [onClose]);

  useAccessibleDialog({
    isOpen: isOpen && withinWindow,
    containerRef: dialogRef,
    onClose: handleClose,
    isBusy: isSubmitting,
    onBlockedEscape: () => {
      setAnnouncement("Dispute submission in progress. Please wait.");
    },
  });

  if (!isOpen || !withinWindow) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!withinWindow) {
      setValidationError("The dispute window has closed.");
      return;
    }
    if (!hasUserBets) {
      setValidationError("You must have placed a bet to dispute this result.");
      return;
    }
    if (reason.trim().length < MIN_REASON_CHARS) {
      setValidationError(`Reason must be at least ${MIN_REASON_CHARS} characters.`);
      return;
    }
    if (reason.length > MAX_REASON_CHARS) {
      setValidationError(`Reason must not exceed ${MAX_REASON_CHARS} characters.`);
      return;
    }
    if (!address) {
      setValidationError("Wallet not connected.");
      return;
    }
    if (isNetworkMismatched) {
      setValidationError("Wallet is connected to the wrong network.");
      return;
    }

    const submittedKey = draftKey;
    setValidationError(null);
    setIsSubmitting(true);

    try {
      // Call dispute_resolution on-chain
      const xdr = await buildSorobanInvocation({
        contractId: market.contractAddress,
        method: "dispute_resolution",
        args: [await str(reason.trim())],
        signerAddress: address,
      });

      const signedXdr = await signTransaction(xdr);
      await submitTransaction(signedXdr);

      // Only a confirmed submission clears the draft
      writeDraft(submittedKey, "");
      setEditor((prev) => (prev.key === submittedKey ? { key: submittedKey, text: "" } : prev));
      showToast("Dispute submitted successfully.", "success");
      onDisputed();
      handleClose();
    } catch (err) {
      // Recoverable failure (rejected signature, dropped connection): keep the explanation
      // so the user can edit and resubmit it
      if (activeKeyRef.current !== submittedKey) return;
      const msg = err instanceof Error ? err.message : "Unknown error";
      setValidationError(
        `Submission failed: ${msg}. Your explanation has been kept; you can try again.`
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  const charsLeft = MAX_REASON_CHARS - reason.length;
  const isOverLimit = reason.length > MAX_REASON_CHARS;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onClick={handleClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="bg-gray-900 rounded-xl border border-gray-700 p-6 w-full max-w-md mx-4 space-y-4 focus:outline-none"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dispute-modal-title"
        aria-describedby="dispute-modal-desc"
      >
        {/* Screen reader announcement region for live status and blocked actions */}
        <div role="status" aria-live="polite" className="sr-only">
          {announcement}
        </div>

        <div className="flex items-start justify-between gap-4">
          <h2 id="dispute-modal-title" className="text-lg font-semibold text-white">
            Dispute This Result
          </h2>
          {/* Countdown timer showing time remaining in dispute window */}
          <CountdownTimer
            targetTimestamp={windowEndSec}
            label="Window closes"
            expiredLabel="Window closed"
          />
        </div>

        <p id="dispute-modal-desc" className="text-sm text-gray-400">
          If you believe the reported outcome is incorrect, submit a dispute with a detailed reason.
          Disputes must be raised within 24 hours of resolution.
        </p>

        {!eligibility.eligible && eligibility.message && (
          <p className="text-sm text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-md px-3 py-2">
            {eligibility.message}
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="dispute-reason"
              className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1"
            >
              Reason for dispute
            </label>
            <textarea
              id="dispute-reason"
              value={reason}
              onChange={(e) => {
                // Allow typing but flag over-limit in real time
                updateReason(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder={`Describe why this result is incorrect (${MIN_REASON_CHARS}–${MAX_REASON_CHARS} characters)…`}
              rows={4}
              maxLength={MAX_REASON_CHARS + 1} // allow 1 over so the counter turns red
              className={`w-full rounded-md border bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                isOverLimit ? "border-red-500" : "border-gray-700"
              }`}
              disabled={isSubmitting || !eligibility.eligible}
              aria-describedby="reason-counter"
            />

            {/* Character counter */}
            <p
              id="reason-counter"
              className={`mt-1 text-xs text-right ${
                isOverLimit ? "text-red-400" : charsLeft < 30 ? "text-amber-400" : "text-gray-500"
              }`}
            >
              {isOverLimit ? `${Math.abs(charsLeft)} over limit` : `${charsLeft} remaining`}
            </p>

            {validationError && (
              <p className="mt-1 text-xs text-red-400" role="alert">
                {validationError}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-md text-sm text-gray-300 hover:text-white hover:bg-gray-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit || isOverLimit}
              className="px-4 py-2 rounded-md bg-amber-600 text-white text-sm font-medium hover:bg-amber-500 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSubmitting ? "Submitting…" : "Submit Dispute"}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
