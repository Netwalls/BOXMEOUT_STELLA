"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { isValidStellarPublicKey } from "@/lib/strkey";

export interface CreateMarketFormData {
  fighterAName: string;
  fighterARecord: string;
  fighterANationality: string;
  fighterAWeightClass: string;
  fighterBName: string;
  fighterBRecord: string;
  fighterBNationality: string;
  fighterBWeightClass: string;
  scheduledAt: string;
  bettingEndsAt: string;
  oracleAddress: string;
}

export interface CreateMarketFormProps {
  /**
   * Called with the reviewed data once the user confirms the summary; this is
   * what opens the wallet. Resolve `false` to report a failure that was
   * already surfaced (e.g. a toast): the draft and review are then kept.
   */
  onSubmit: (formData: CreateMarketFormData) => Promise<void | boolean>;
  /**
   * Scopes the saved draft, typically to the connected wallet address. When
   * it changes (account switch) the draft for the new key is loaded, and a
   * conflict prompt appears if the form has unsaved edits.
   */
  draftKey?: string | null;
}

interface FormErrors {
  fighterAName?: string;
  fighterARecord?: string;
  fighterANationality?: string;
  fighterAWeightClass?: string;
  fighterBName?: string;
  fighterBRecord?: string;
  fighterBNationality?: string;
  fighterBWeightClass?: string;
  scheduledAt?: string;
  bettingEndsAt?: string;
  oracleAddress?: string;
}

const INITIAL: CreateMarketFormData = {
  fighterAName: "",
  fighterARecord: "",
  fighterANationality: "",
  fighterAWeightClass: "",
  fighterBName: "",
  fighterBRecord: "",
  fighterBNationality: "",
  fighterBWeightClass: "",
  scheduledAt: "",
  bettingEndsAt: "",
  oracleAddress: "",
};

const FIELDS = Object.keys(INITIAL) as (keyof CreateMarketFormData)[];

/** Markets are staked in the network's native asset. */
export const MARKET_TOKEN_LABEL = "XLM (Stellar Lumens)";

// ─── Draft persistence (#1526, #1697) ─────────────────────────────────────────

export const DRAFT_STORAGE_PREFIX = "createMarketDraft";
const DRAFT_SAVE_DEBOUNCE_MS = 1000;

export function draftStorageKey(draftKey?: string | null): string {
  return draftKey ? `${DRAFT_STORAGE_PREFIX}:${draftKey}` : DRAFT_STORAGE_PREFIX;
}

function sameData(a: CreateMarketFormData, b: CreateMarketFormData): boolean {
  return FIELDS.every((k) => a[k] === b[k]);
}

function isBlank(d: CreateMarketFormData): boolean {
  return FIELDS.every((k) => d[k].trim() === "");
}

/** Reads a saved draft, keeping only known string fields. Null if none/invalid/blank. */
export function readDraft(storageKey: string): CreateMarketFormData | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const source = parsed as Record<string, unknown>;
    const draft = { ...INITIAL };
    for (const k of FIELDS) {
      if (typeof source[k] === "string") draft[k] = source[k] as string;
    }
    return isBlank(draft) ? null : draft;
  } catch {
    return null; // private mode, quota, or corrupt JSON
  }
}

function writeDraft(storageKey: string, data: CreateMarketFormData): void {
  try {
    if (isBlank(data)) sessionStorage.removeItem(storageKey);
    else sessionStorage.setItem(storageKey, JSON.stringify(data));
  } catch {
    // best effort
  }
}

function removeDraft(storageKey: string): void {
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // best effort
  }
}

// ─── Validation ───────────────────────────────────────────────────────────────

export function formatUtcPreview(datetimeLocalStr: string): string | null {
  if (!datetimeLocalStr) return null;
  const d = new Date(datetimeLocalStr);
  if (isNaN(d.getTime())) return null;
  return d.toISOString().replace(".000", "");
}

function formatLocal(datetimeLocalStr: string): string {
  const d = new Date(datetimeLocalStr);
  if (isNaN(d.getTime())) return datetimeLocalStr;
  return d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
}

function validate(data: CreateMarketFormData): FormErrors {
  const errors: FormErrors = {};

  if (!data.fighterAName.trim()) errors.fighterAName = "Required";
  else if (data.fighterAName.trim().length < 2) errors.fighterAName = "At least 2 characters";

  if (!data.fighterARecord.trim()) errors.fighterARecord = "Required";

  if (!data.fighterANationality.trim()) errors.fighterANationality = "Required";

  if (!data.fighterAWeightClass.trim()) errors.fighterAWeightClass = "Required";

  if (!data.fighterBName.trim()) errors.fighterBName = "Required";
  else if (data.fighterBName.trim().length < 2) errors.fighterBName = "At least 2 characters";

  if (!data.fighterBRecord.trim()) errors.fighterBRecord = "Required";

  if (!data.fighterBNationality.trim()) errors.fighterBNationality = "Required";

  if (!data.fighterBWeightClass.trim()) errors.fighterBWeightClass = "Required";

  const now = new Date();

  if (!data.scheduledAt) {
    errors.scheduledAt = "Required";
  } else {
    const scheduledTime = new Date(data.scheduledAt);
    if (isNaN(scheduledTime.getTime())) {
      errors.scheduledAt = "Invalid date format";
    } else if (scheduledTime <= now) {
      errors.scheduledAt = "Must be in the future";
    }
  }

  if (!data.bettingEndsAt) {
    errors.bettingEndsAt = "Required";
  } else {
    const lockTime = new Date(data.bettingEndsAt);
    if (isNaN(lockTime.getTime())) {
      errors.bettingEndsAt = "Invalid date format";
    } else if (lockTime <= now) {
      errors.bettingEndsAt = "Must be in the future";
    } else if (data.scheduledAt) {
      const scheduledTime = new Date(data.scheduledAt);
      if (!isNaN(scheduledTime.getTime()) && scheduledTime <= lockTime) {
        errors.bettingEndsAt = "Must be before fight time";
      }
    }
  }

  if (!data.oracleAddress.trim()) {
    errors.oracleAddress = "Required";
  } else {
    const trimmed = data.oracleAddress.trim();
    if (!isValidStellarPublicKey(trimmed)) {
      errors.oracleAddress = "Must be a valid G... Stellar address";
    }
  }

  return errors;
}

function hasErrors(errors: FormErrors): boolean {
  return Object.keys(errors).length > 0;
}

// ─── Presentational helpers ───────────────────────────────────────────────────

function Label({ htmlFor, children }: { htmlFor: string; children: string }) {
  return (
    <label
      htmlFor={htmlFor}
      className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1"
    >
      {children}
    </label>
  );
}

function Field({
  id,
  value,
  error,
  placeholder,
  type = "text",
  onChange,
}: {
  id: string;
  value: string;
  error?: string;
  placeholder: string;
  type?: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-md border bg-gray-900 px-3 py-2 text-sm text-white placeholder-gray-500 ${
          error ? "border-red-500" : "border-gray-700"
        }`}
      />
      {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  );
}

const btnPrimary =
  "rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300";
const btnSecondary =
  "rounded-lg border border-gray-600 px-4 py-2 text-sm font-semibold text-gray-200 hover:border-gray-400 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400";

function fightLabel(d: CreateMarketFormData): string {
  const a = d.fighterAName.trim() || "Unnamed";
  const b = d.fighterBName.trim() || "Unnamed";
  return `${a} vs ${b}`;
}

// ─── Component ────────────────────────────────────────────────────────────────

type PendingDraft = { data: CreateMarketFormData; kind: "offer" | "conflict" };

export function CreateMarketForm({ onSubmit, draftKey = null }: CreateMarketFormProps): JSX.Element {
  const storageKey = draftStorageKey(draftKey);
  const [formData, setFormData] = useState<CreateMarketFormData>(INITIAL);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  /** True once the user edits; reset when a draft is loaded or chosen. */
  const [dirty, setDirty] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<PendingDraft | null>(null);
  const [step, setStep] = useState<"edit" | "review">("edit");
  /** Snapshot the user reviewed; cleared as soon as the form differs from it. */
  const [reviewed, setReviewed] = useState<CreateMarketFormData | null>(null);
  const [reviewInvalidated, setReviewInvalidated] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const conflictTitleId = useId();
  const conflictDescId = useId();
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const keepButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const errors = validate(formData);
  const isValid = !hasErrors(errors);

  const focusFirstField = useCallback(() => {
    document.getElementById("fighterAName")?.focus();
  }, []);

  // Look for a saved draft on mount and whenever the draft scope changes.
  useEffect(() => {
    const saved = readDraft(storageKey);
    if (!saved || sameData(saved, formDataRef.current)) {
      setPendingDraft(null);
      return;
    }
    // Unsaved edits on screen → ask which to keep; otherwise just offer it.
    setPendingDraft({ data: saved, kind: dirtyRef.current ? "conflict" : "offer" });
  }, [storageKey]);

  // A conflict interrupts review: return to the editable form.
  useEffect(() => {
    if (pendingDraft?.kind !== "conflict") return;
    setStep("edit");
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    keepButtonRef.current?.focus();
  }, [pendingDraft]);

  // Autosave user edits (debounced). Paused while a draft decision is
  // pending so the saved draft is never overwritten before the user chooses.
  useEffect(() => {
    if (!dirty || pendingDraft) return;
    const timer = setTimeout(() => writeDraft(storageKey, formData), DRAFT_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [formData, dirty, pendingDraft, storageKey]);

  // #1698 — any change after a review invalidates it.
  useEffect(() => {
    if (reviewed && !sameData(formData, reviewed)) {
      setReviewed(null);
      setReviewInvalidated(true);
    }
  }, [formData, reviewed]);

  // Move focus to the summary when it opens.
  useEffect(() => {
    if (step === "review") reviewHeadingRef.current?.focus();
  }, [step]);

  function set<K extends keyof CreateMarketFormData>(key: K, value: CreateMarketFormData[K]) {
    setFormData((prev) => ({ ...prev, [key]: value }));
    setTouched((prev) => ({ ...prev, [key]: true }));
    setDirty(true);
    setNotice(null);
  }

  function loadData(data: CreateMarketFormData) {
    setFormData(data);
    setTouched(Object.fromEntries(FIELDS.filter((k) => data[k]).map((k) => [k, true])));
    setDirty(false);
  }

  // ── Draft choices ──

  function restoreSavedDraft() {
    if (!pendingDraft) return;
    const chosen = pendingDraft.data;
    loadData(chosen);
    writeDraft(storageKey, chosen); // stays saved; nothing is discarded but the screen edits
    setPendingDraft(null);
    setNotice("Saved draft restored.");
    // Wait for the inputs to show the restored values.
    setTimeout(focusFirstField, 0);
  }

  function keepCurrentEdits() {
    const current = formDataRef.current;
    writeDraft(storageKey, current); // the kept edits become the saved draft now
    setPendingDraft(null);
    setNotice("Kept your current edits.");
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    setTimeout(() => {
      if (back && document.contains(back)) back.focus();
      else focusFirstField();
    }, 0);
  }

  function discardSavedDraft() {
    removeDraft(storageKey);
    setPendingDraft(null);
  }

  // ── Review & submit ──

  function handleReview(event: React.FormEvent) {
    event.preventDefault();
    if (!isValid || pendingDraft?.kind === "conflict") return;
    setReviewed({ ...formData });
    setReviewInvalidated(false);
    setNotice(null);
    setStep("review");
  }

  function handleEdit() {
    setStep("edit");
    setTimeout(focusFirstField, 0);
  }

  async function handleConfirm() {
    if (!reviewed || !sameData(reviewed, formData)) {
      setStep("edit");
      return;
    }
    // Times may have passed while the summary was open.
    if (hasErrors(validate(reviewed))) {
      setReviewed(null);
      setReviewInvalidated(true);
      setTouched(Object.fromEntries(FIELDS.map((k) => [k, true])));
      setStep("edit");
      setNotice("Some details are no longer valid. Fix them and review again.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await onSubmit(reviewed);
      if (result !== false) removeDraft(storageKey);
    } finally {
      setSubmitting(false);
    }
  }

  /** Escape keeps the current edits (the non-destructive choice). */
  function onConflictKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      keepCurrentEdits();
    }
  }

  // ── Render ──

  const draftPrompt = pendingDraft ? (
    pendingDraft.kind === "conflict" ? (
      <div
        role="alertdialog"
        aria-modal="false"
        aria-labelledby={conflictTitleId}
        aria-describedby={conflictDescId}
        className="rounded-lg border border-yellow-700 bg-yellow-900/20 p-4 space-y-3"
        data-testid="draft-conflict"
      >
        <h2 id={conflictTitleId} className="text-sm font-semibold text-yellow-200">
          A saved draft is available
        </h2>
        <p id={conflictDescId} className="text-sm text-yellow-100/90">
          You have unsaved edits ({fightLabel(formData)}), and a saved draft was found (
          {fightLabel(pendingDraft.data)}). Choose which one to keep; the other will be replaced.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            ref={keepButtonRef}
            type="button"
            onClick={keepCurrentEdits}
            onKeyDown={onConflictKeyDown}
            className={btnPrimary}
          >
            Keep current edits
          </button>
          <button
            type="button"
            onClick={restoreSavedDraft}
            onKeyDown={onConflictKeyDown}
            className={btnSecondary}
          >
            Restore saved draft
          </button>
        </div>
      </div>
    ) : (
      <div
        role="region"
        aria-label="Saved draft"
        className="rounded-lg border border-gray-600 bg-gray-900 p-3 flex flex-wrap items-center justify-between gap-2"
        data-testid="draft-offer"
      >
        <p className="text-sm text-gray-300">
          You have a saved draft ({fightLabel(pendingDraft.data)}).
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={restoreSavedDraft} className={btnPrimary}>
            Restore saved draft
          </button>
          <button type="button" onClick={discardSavedDraft} className={btnSecondary}>
            Discard
          </button>
        </div>
      </div>
    )
  ) : null;

  if (step === "review" && reviewed) {
    const rows: [string, React.ReactNode][] = [
      [
        "Fighter A",
        `${reviewed.fighterAName.trim()} (${reviewed.fighterARecord.trim()}, ${reviewed.fighterANationality.trim()}, ${reviewed.fighterAWeightClass.trim()})`,
      ],
      [
        "Fighter B",
        `${reviewed.fighterBName.trim()} (${reviewed.fighterBRecord.trim()}, ${reviewed.fighterBNationality.trim()}, ${reviewed.fighterBWeightClass.trim()})`,
      ],
      ["Token", MARKET_TOKEN_LABEL],
      [
        "Oracle",
        <span key="oracle" className="font-mono break-all">
          {reviewed.oracleAddress.trim()}
        </span>,
      ],
      [
        "Fight date / time",
        <span key="fight">
          {formatLocal(reviewed.scheduledAt)}
          <span className="block font-mono text-xs text-gray-400">
            UTC {formatUtcPreview(reviewed.scheduledAt)}
          </span>
        </span>,
      ],
      [
        "Betting closes",
        <span key="close">
          {formatLocal(reviewed.bettingEndsAt)}
          <span className="block font-mono text-xs text-gray-400">
            UTC {formatUtcPreview(reviewed.bettingEndsAt)}
          </span>
        </span>,
      ],
    ];

    return (
      <section
        aria-labelledby="create-market-review-heading"
        className="space-y-5 rounded-xl border border-gray-700 bg-gray-800 p-6 shadow-sm"
        data-testid="market-review"
      >
        {draftPrompt}
        <div>
          <h2
            id="create-market-review-heading"
            ref={reviewHeadingRef}
            tabIndex={-1}
            className="text-base font-semibold text-white focus:outline-none"
          >
            Review your market
          </h2>
          <p className="text-sm text-gray-400">
            Check these details. Your wallet opens to sign only after you confirm.
          </p>
        </div>
        <dl className="divide-y divide-gray-700 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-3">
              <dt className="text-gray-400">{label}</dt>
              <dd className="text-white sm:col-span-2">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleEdit} disabled={submitting} className={btnSecondary}>
            Edit
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
            className={`${btnPrimary} flex-1`}
          >
            {submitting ? "Creating Market…" : "Create Market"}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form
      onSubmit={handleReview}
      className="space-y-6 rounded-xl border border-gray-700 bg-gray-800 p-6 shadow-sm"
    >
      {draftPrompt}

      <p role="status" aria-live="polite" className="text-xs text-gray-400 empty:hidden">
        {notice ?? (reviewInvalidated ? "Details changed since your review. Review them again before creating." : "")}
      </p>

      {/* Fighter A */}
      <fieldset>
        <legend className="text-base font-semibold text-white mb-3">Fighter A</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <Label htmlFor="fighterAName">Name</Label>
            <Field
              id="fighterAName"
              value={formData.fighterAName}
              error={touched.fighterAName ? errors.fighterAName : undefined}
              placeholder="e.g. Muhammad Ali"
              onChange={(v) => set("fighterAName", v)}
            />
          </div>
          <div>
            <Label htmlFor="fighterARecord">Record</Label>
            <Field
              id="fighterARecord"
              value={formData.fighterARecord}
              error={touched.fighterARecord ? errors.fighterARecord : undefined}
              placeholder="e.g. 56-5"
              onChange={(v) => set("fighterARecord", v)}
            />
          </div>
          <div>
            <Label htmlFor="fighterANationality">Nationality</Label>
            <Field
              id="fighterANationality"
              value={formData.fighterANationality}
              error={touched.fighterANationality ? errors.fighterANationality : undefined}
              placeholder="e.g. USA"
              onChange={(v) => set("fighterANationality", v)}
            />
          </div>
          <div>
            <Label htmlFor="fighterAWeightClass">Weight Class</Label>
            <Field
              id="fighterAWeightClass"
              value={formData.fighterAWeightClass}
              error={touched.fighterAWeightClass ? errors.fighterAWeightClass : undefined}
              placeholder="e.g. Heavyweight"
              onChange={(v) => set("fighterAWeightClass", v)}
            />
          </div>
        </div>
      </fieldset>

      {/* Fighter B */}
      <fieldset>
        <legend className="text-base font-semibold text-white mb-3">Fighter B</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <Label htmlFor="fighterBName">Name</Label>
            <Field
              id="fighterBName"
              value={formData.fighterBName}
              error={touched.fighterBName ? errors.fighterBName : undefined}
              placeholder="e.g. Joe Frazier"
              onChange={(v) => set("fighterBName", v)}
            />
          </div>
          <div>
            <Label htmlFor="fighterBRecord">Record</Label>
            <Field
              id="fighterBRecord"
              value={formData.fighterBRecord}
              error={touched.fighterBRecord ? errors.fighterBRecord : undefined}
              placeholder="e.g. 32-4"
              onChange={(v) => set("fighterBRecord", v)}
            />
          </div>
          <div>
            <Label htmlFor="fighterBNationality">Nationality</Label>
            <Field
              id="fighterBNationality"
              value={formData.fighterBNationality}
              error={touched.fighterBNationality ? errors.fighterBNationality : undefined}
              placeholder="e.g. USA"
              onChange={(v) => set("fighterBNationality", v)}
            />
          </div>
          <div>
            <Label htmlFor="fighterBWeightClass">Weight Class</Label>
            <Field
              id="fighterBWeightClass"
              value={formData.fighterBWeightClass}
              error={touched.fighterBWeightClass ? errors.fighterBWeightClass : undefined}
              placeholder="e.g. Heavyweight"
              onChange={(v) => set("fighterBWeightClass", v)}
            />
          </div>
        </div>
      </fieldset>

      {/* Scheduling & Oracle */}
      <fieldset>
        <legend className="text-base font-semibold text-white mb-3">Schedule & Oracle</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <Label htmlFor="scheduledAt">Fight Date / Time</Label>
            <Field
              id="scheduledAt"
              type="datetime-local"
              value={formData.scheduledAt}
              error={touched.scheduledAt ? errors.scheduledAt : undefined}
              placeholder=""
              onChange={(v) => set("scheduledAt", v)}
            />
            {formData.scheduledAt && formatUtcPreview(formData.scheduledAt) && (
              <p className="mt-1 text-xs text-gray-400">
                UTC:{" "}
                <span className="font-mono text-gray-300">
                  {formatUtcPreview(formData.scheduledAt)}
                </span>
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="bettingEndsAt">Betting Closes At</Label>
            <Field
              id="bettingEndsAt"
              type="datetime-local"
              value={formData.bettingEndsAt}
              error={touched.bettingEndsAt ? errors.bettingEndsAt : undefined}
              placeholder=""
              onChange={(v) => set("bettingEndsAt", v)}
            />
            {formData.bettingEndsAt && formatUtcPreview(formData.bettingEndsAt) && (
              <p className="mt-1 text-xs text-gray-400">
                UTC:{" "}
                <span className="font-mono text-gray-300">
                  {formatUtcPreview(formData.bettingEndsAt)}
                </span>
              </p>
            )}
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="oracleAddress">Oracle Address</Label>
            <Field
              id="oracleAddress"
              value={formData.oracleAddress}
              error={touched.oracleAddress ? errors.oracleAddress : undefined}
              placeholder="G..."
              onChange={(v) => set("oracleAddress", v)}
            />
          </div>
        </div>
      </fieldset>

      <button
        type="submit"
        disabled={submitting || !isValid || pendingDraft?.kind === "conflict"}
        className={`w-full ${btnPrimary}`}
      >
        Review market
      </button>
    </form>
  );
}
