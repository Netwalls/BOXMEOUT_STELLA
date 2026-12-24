'use client';
import { useEffect, useId, useState } from 'react';
import { isValidStellarPublicKey } from '@/lib/strkey';

// ─── Validation constants ─────────────────────────────────────────────────────
// These are the single source of truth for both validation and the character
// count display, so the UI limits always match the validation rules.

export const FIGHTER_NAME_MAX = 60;
export const FIGHTER_NAME_MIN = 2;
export const DESCRIPTION_MAX = 280;

// ─── Storage ──────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { isValidStellarPublicKey } from "@/lib/strkey";

// ─── Types ───────────────────────────────────────────────────────────────────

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
  description?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Counts characters using the same Unicode code-point semantics as form
 * validation — each code point counts as one character regardless of its
 * UTF-16 encoding, so emoji and CJK characters are treated consistently.
 */
export function countChars(value: string): number {
  return [...value].length;
}

/**
 * Converts a datetime-local string (e.g. "2026-12-01T15:30") to an ISO UTC
 * string for display. Returns null when the input is empty or not a valid date.
 */
export function formatUtcPreview(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ─── Sub-component: CharCount ─────────────────────────────────────────────────

interface CharCountProps {
  /** Current character count. */
  current: number;
  /** Maximum allowed characters. */
  max: number;
  /** id used as the aria-describedby target on the associated input. */
  id: string;
}

/**
 * Accessible live character count indicator.
 * Rendered as `aria-live="polite"` so screen readers announce changes without
 * interrupting other output. Turns amber at 90 % capacity, red when at or over
 * the limit.
 */
function CharCount({ current, max, id }: CharCountProps): JSX.Element {
  const remaining = max - current;
  const pct = current / max;
  const colorClass =
    current > max
      ? 'text-red-400'
      : pct >= 0.9
      ? 'text-amber-400'
      : 'text-gray-500';

  return (
    <span
      id={id}
      aria-live="polite"
      aria-atomic="true"
      className={`text-xs tabular-nums ${colorClass}`}
    >
      {current}/{max}
      {remaining < 0 && (
        <span className="sr-only"> — {Math.abs(remaining)} characters over the limit</span>
      )}
    </span>
  );
}

// ─── Component ───────────────────────────────────────────────────────────────

export interface CreateMarketFormProps {
  onSubmit?: (data: CreateMarketFormData) => Promise<void> | void;
}

export const CreateMarketForm = ({ onSubmit }: CreateMarketFormProps = {}) => {
  // ── Draft persistence (Issue #1526) ──────────────────────────────────────
  const [showRestore, setShowRestore] = useState(false);

  // ── Fighter A ────────────────────────────────────────────────────────────
  const [fighterAName, setFighterAName] = useState('');
  const [fighterARecord, setFighterARecord] = useState('');
  const [fighterANationality, setFighterANationality] = useState('');
  const [fighterAWeightClass, setFighterAWeightClass] = useState('');

  // ── Fighter B ────────────────────────────────────────────────────────────
  const [fighterBName, setFighterBName] = useState('');
  const [fighterBRecord, setFighterBRecord] = useState('');
  const [fighterBNationality, setFighterBNationality] = useState('');
  const [fighterBWeightClass, setFighterBWeightClass] = useState('');

  // ── Dates & oracle ───────────────────────────────────────────────────────
  const [scheduledAt, setScheduledAt] = useState('');
  const [bettingEndsAt, setBettingEndsAt] = useState('');
  const [oracleAddress, setOracleAddress] = useState('');
  const [description, setDescription] = useState('');

  // ── IDs for aria-describedby linkage ─────────────────────────────────────
  const baseId = useId();
  const aNameCountId = `${baseId}-a-name-count`;
  const bNameCountId = `${baseId}-b-name-count`;
  const descCountId = `${baseId}-desc-count`;
  const aNameErrorId = `${baseId}-a-name-error`;
  const bNameErrorId = `${baseId}-b-name-error`;
  const descErrorId = `${baseId}-desc-error`;
  const oracleErrorId = `${baseId}-oracle-error`;
  const scheduledErrorId = `${baseId}-scheduled-error`;
  const bettingErrorId = `${baseId}-betting-error`;

  // ── Character counts ──────────────────────────────────────────────────────
  const aNameLen = countChars(fighterAName);
  const bNameLen = countChars(fighterBName);
  const descLen = countChars(description);

  // ── Validation ───────────────────────────────────────────────────────────
  const now = new Date();

  const aNameError =
    fighterAName.length > 0 && (aNameLen < FIGHTER_NAME_MIN || aNameLen > FIGHTER_NAME_MAX)
      ? `Name must be between ${FIGHTER_NAME_MIN} and ${FIGHTER_NAME_MAX} characters`
      : null;
  const bNameError =
    fighterBName.length > 0 && (bNameLen < FIGHTER_NAME_MIN || bNameLen > FIGHTER_NAME_MAX)
      ? `Name must be between ${FIGHTER_NAME_MIN} and ${FIGHTER_NAME_MAX} characters`
      : null;
  const descError =
    description.length > 0 && descLen > DESCRIPTION_MAX
      ? `Description must be ${DESCRIPTION_MAX} characters or fewer`
      : null;

  const scheduledDate = scheduledAt ? new Date(scheduledAt) : null;
  const scheduledError =
    scheduledAt && scheduledDate
      ? scheduledDate <= now
        ? 'Must be in the future'
        : null
      : null;

  const bettingDate = bettingEndsAt ? new Date(bettingEndsAt) : null;
  const bettingError =
    bettingEndsAt && bettingDate
      ? bettingDate <= now
        ? 'Must be in the future'
        : scheduledDate && bettingDate >= scheduledDate
        ? 'Must be before fight time'
        : null
      : null;

  const oracleError =
    oracleAddress.length > 0 && !isValidStellarPublicKey(oracleAddress)
      ? 'Must be a valid G... Stellar address'
      : null;

  const isFormValid =
    aNameLen >= FIGHTER_NAME_MIN &&
    aNameLen <= FIGHTER_NAME_MAX &&
    fighterARecord.trim().length > 0 &&
    fighterANationality.trim().length > 0 &&
    fighterAWeightClass.trim().length > 0 &&
    bNameLen >= FIGHTER_NAME_MIN &&
    bNameLen <= FIGHTER_NAME_MAX &&
    fighterBRecord.trim().length > 0 &&
    fighterBNationality.trim().length > 0 &&
    fighterBWeightClass.trim().length > 0 &&
    !!scheduledAt &&
    !scheduledError &&
    !!bettingEndsAt &&
    !bettingError &&
    isValidStellarPublicKey(oracleAddress) &&
    (description.length === 0 || descLen <= DESCRIPTION_MAX);

  // ── Draft persistence ─────────────────────────────────────────────────────
  const formData: CreateMarketFormData = {
    fighterAName,
    fighterARecord,
    fighterANationality,
    fighterAWeightClass,
    fighterBName,
    fighterBRecord,
    fighterBNationality,
    fighterBWeightClass,
    scheduledAt,
    bettingEndsAt,
    oracleAddress,
    description,
  };

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) setShowRestore(true);
    } catch {
      // Private mode / quota errors — harmless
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

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(formData));
      } catch {
        // Ignore storage errors
      }
    }, 1000);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    fighterAName, fighterARecord, fighterANationality, fighterAWeightClass,
    fighterBName, fighterBRecord, fighterBNationality, fighterBWeightClass,
    scheduledAt, bettingEndsAt, oracleAddress, description,
  ]);

  const handleRestore = () => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) {
        const d: Partial<CreateMarketFormData> = JSON.parse(saved);
        if (d.fighterAName !== undefined) setFighterAName(d.fighterAName);
        if (d.fighterARecord !== undefined) setFighterARecord(d.fighterARecord);
        if (d.fighterANationality !== undefined) setFighterANationality(d.fighterANationality);
        if (d.fighterAWeightClass !== undefined) setFighterAWeightClass(d.fighterAWeightClass);
        if (d.fighterBName !== undefined) setFighterBName(d.fighterBName);
        if (d.fighterBRecord !== undefined) setFighterBRecord(d.fighterBRecord);
        if (d.fighterBNationality !== undefined) setFighterBNationality(d.fighterBNationality);
        if (d.fighterBWeightClass !== undefined) setFighterBWeightClass(d.fighterBWeightClass);
        if (d.scheduledAt !== undefined) setScheduledAt(d.scheduledAt);
        if (d.bettingEndsAt !== undefined) setBettingEndsAt(d.bettingEndsAt);
        if (d.oracleAddress !== undefined) setOracleAddress(d.oracleAddress);
        if (d.description !== undefined) setDescription(d.description ?? '');
      }
    } catch {
      // Ignore parse errors
    }
  };

  const handleDiscard = () => {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
    setShowRestore(false);
  };

  const handleSubmit = async () => {
    if (!isFormValid || !onSubmit) return;
    await onSubmit(formData);
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const utcPreviewScheduled = formatUtcPreview(scheduledAt);
  const utcPreviewBetting = formatUtcPreview(bettingEndsAt);

  const inputClass =
    'w-full bg-gray-700 text-white rounded-lg px-3 h-10 border border-gray-600 ' +
    'focus:border-amber-400 focus-visible:outline-none focus-visible:ring-2 ' +
    'focus-visible:ring-amber-400 focus-visible:ring-offset-2 ' +
    'focus-visible:ring-offset-gray-900 placeholder:text-gray-500';

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); void handleSubmit(); }}
      className="space-y-6"
      noValidate
    >
      {/* Draft restore banner */}
      {showRestore && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center gap-3">
          <span className="text-sm text-amber-300 flex-1">You have a saved draft.</span>
          <button type="button" onClick={handleRestore} className="text-sm font-medium text-amber-400 hover:text-amber-300">
            Restore
          </button>
          <button type="button" onClick={handleDiscard} className="text-sm text-gray-400 hover:text-gray-200">
            Discard
          </button>
        </div>
      )}

      {/* ── Fighter A ─────────────────────────────────────────────────────── */}
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-gray-300">Fighter A</legend>

        <div>
          <div className="flex items-baseline justify-between mb-1">
            <label htmlFor={`${baseId}-a-name`} className="block text-sm text-gray-400">
              Name
            </label>
            <CharCount current={aNameLen} max={FIGHTER_NAME_MAX} id={aNameCountId} />
          </div>
          <input
            id={`${baseId}-a-name`}
            type="text"
            value={fighterAName}
            onChange={(e) => setFighterAName(e.target.value)}
            maxLength={FIGHTER_NAME_MAX + 20} // allow over-typing so the error is visible
            placeholder="Muhammad Ali"
            className={inputClass}
            aria-describedby={[aNameCountId, aNameError ? aNameErrorId : ''].filter(Boolean).join(' ') || undefined}
            aria-invalid={aNameError ? true : undefined}
          />
          {aNameError && (
            <p id={aNameErrorId} role="alert" className="mt-1 text-xs text-red-400">
              {aNameError}
            </p>
          )}
        </div>

        <div>
          <label htmlFor={`${baseId}-a-record`} className="block text-sm text-gray-400 mb-1">
            Record
          </label>
          <input
            id={`${baseId}-a-record`}
            type="text"
            value={fighterARecord}
            onChange={(e) => setFighterARecord(e.target.value)}
            placeholder="e.g. 56-5"
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${baseId}-a-nationality`} className="block text-sm text-gray-400 mb-1">
              Nationality
            </label>
            <input
              id={`${baseId}-a-nationality`}
              type="text"
              value={fighterANationality}
              onChange={(e) => setFighterANationality(e.target.value)}
              placeholder="e.g. USA"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-a-weight`} className="block text-sm text-gray-400 mb-1">
              Weight Class
            </label>
            <input
              id={`${baseId}-a-weight`}
              type="text"
              value={fighterAWeightClass}
              onChange={(e) => setFighterAWeightClass(e.target.value)}
              placeholder="e.g. Heavyweight"
              className={inputClass}
            />
          </div>
        </div>
      </fieldset>

      {/* ── Fighter B ─────────────────────────────────────────────────────── */}
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-gray-300">Fighter B</legend>

        <div>
          <div className="flex items-baseline justify-between mb-1">
            <label htmlFor={`${baseId}-b-name`} className="block text-sm text-gray-400">
              Name
            </label>
            <CharCount current={bNameLen} max={FIGHTER_NAME_MAX} id={bNameCountId} />
          </div>
          <input
            id={`${baseId}-b-name`}
            type="text"
            value={fighterBName}
            onChange={(e) => setFighterBName(e.target.value)}
            maxLength={FIGHTER_NAME_MAX + 20}
            placeholder="Joe Frazier"
            className={inputClass}
            aria-describedby={[bNameCountId, bNameError ? bNameErrorId : ''].filter(Boolean).join(' ') || undefined}
            aria-invalid={bNameError ? true : undefined}
          />
          {bNameError && (
            <p id={bNameErrorId} role="alert" className="mt-1 text-xs text-red-400">
              {bNameError}
            </p>
          )}
        </div>

        <div>
          <label htmlFor={`${baseId}-b-record`} className="block text-sm text-gray-400 mb-1">
            Record
          </label>
          <input
            id={`${baseId}-b-record`}
            type="text"
            value={fighterBRecord}
            onChange={(e) => setFighterBRecord(e.target.value)}
            placeholder="e.g. 32-4"
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${baseId}-b-nationality`} className="block text-sm text-gray-400 mb-1">
              Nationality
            </label>
            <input
              id={`${baseId}-b-nationality`}
              type="text"
              value={fighterBNationality}
              onChange={(e) => setFighterBNationality(e.target.value)}
              placeholder="e.g. USA"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-b-weight`} className="block text-sm text-gray-400 mb-1">
              Weight Class
            </label>
            <input
              id={`${baseId}-b-weight`}
              type="text"
              value={fighterBWeightClass}
              onChange={(e) => setFighterBWeightClass(e.target.value)}
              placeholder="e.g. Heavyweight"
              className={inputClass}
            />
          </div>
        </div>
      </fieldset>

      {/* ── Description (optional) ────────────────────────────────────────── */}
      <div>
        <div className="flex items-baseline justify-between mb-1">
          <label htmlFor={`${baseId}-description`} className="block text-sm text-gray-400">
            Description <span className="text-gray-500">(optional)</span>
          </label>
          <CharCount current={descLen} max={DESCRIPTION_MAX} id={descCountId} />
        </div>
        <textarea
          id={`${baseId}-description`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          placeholder="Describe the fight context, event details, or any relevant background…"
          className={`${inputClass} h-auto py-2 resize-y`}
          aria-describedby={[descCountId, descError ? descErrorId : ''].filter(Boolean).join(' ') || undefined}
          aria-invalid={descError ? true : undefined}
        />
        {descError && (
          <p id={descErrorId} role="alert" className="mt-1 text-xs text-red-400">
            {descError}
          </p>
        )}
      </div>

      {/* ── Schedule ──────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor={`${baseId}-scheduled`} className="block text-sm text-gray-400 mb-1">
            Fight Date / Time
          </label>
          <input
            id={`${baseId}-scheduled`}
            type="datetime-local"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className={inputClass}
            aria-describedby={scheduledError ? scheduledErrorId : undefined}
            aria-invalid={scheduledError ? true : undefined}
          />
          {scheduledError && (
            <p id={scheduledErrorId} role="alert" className="mt-1 text-xs text-red-400">
              {scheduledError}
            </p>
          )}
          {utcPreviewScheduled && !scheduledError && (
            <p className="mt-1 text-xs text-gray-500">
              UTC: <span className="text-gray-400">{utcPreviewScheduled}</span>
            </p>
          )}
        </div>

        <div>
          <label htmlFor={`${baseId}-betting-closes`} className="block text-sm text-gray-400 mb-1">
            Betting Closes At
          </label>
          <input
            id={`${baseId}-betting-closes`}
            type="datetime-local"
            value={bettingEndsAt}
            onChange={(e) => setBettingEndsAt(e.target.value)}
            className={inputClass}
            aria-describedby={bettingError ? bettingErrorId : undefined}
            aria-invalid={bettingError ? true : undefined}
          />
          {bettingError && (
            <p id={bettingErrorId} role="alert" className="mt-1 text-xs text-red-400">
              {bettingError}
            </p>
          )}
          {utcPreviewBetting && !bettingError && (
            <p className="mt-1 text-xs text-gray-500">
              UTC: <span className="text-gray-400">{utcPreviewBetting}</span>
            </p>
          )}
        </div>
      </div>

      {/* ── Oracle ────────────────────────────────────────────────────────── */}
      <div>
        <label htmlFor={`${baseId}-oracle`} className="block text-sm text-gray-400 mb-1">
          Oracle Address
        </label>
        <input
          id={`${baseId}-oracle`}
          type="text"
          value={oracleAddress}
          onChange={(e) => setOracleAddress(e.target.value)}
          placeholder="G..."
          className={`${inputClass} font-mono`}
          aria-describedby={oracleError ? oracleErrorId : undefined}
          aria-invalid={oracleError ? true : undefined}
        />
        {oracleError && (
          <p id={oracleErrorId} role="alert" className="mt-1 text-xs text-red-400">
            {oracleError}
          </p>
        )}
      </div>

      {/* ── Submit ────────────────────────────────────────────────────────── */}
      <button
        type="submit"
        disabled={!isFormValid}
        className="w-full h-11 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-black font-semibold rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
      >
        Create Market
      </button>
    </form>
  );
};
