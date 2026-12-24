/**
 * #1696: versioned JSON export of a market-creation draft.
 *
 * Only the form's editable fields are written, picked by an explicit
 * allow-list. Anything else on the source object (wallet addresses, keys,
 * signatures, transaction hashes or XDR) is never serialised.
 *
 * Dates stay in the `datetime-local` format the inputs use
 * ("YYYY-MM-DDTHH:mm"), so a file restores to the same values. Each date is
 * also written as UTC for reference (informational only).
 */

export const MARKET_DRAFT_SCHEMA_VERSION = 1 as const;
export const MARKET_DRAFT_KIND = "boxmeout.market-draft" as const;

/** The editable fields of the create-market form, in display order. */
export const MARKET_DRAFT_FIELDS = [
  "fighterAName",
  "fighterARecord",
  "fighterANationality",
  "fighterAWeightClass",
  "fighterBName",
  "fighterBRecord",
  "fighterBNationality",
  "fighterBWeightClass",
  "scheduledAt",
  "bettingEndsAt",
  "oracleAddress",
] as const;

export type MarketDraftField = (typeof MARKET_DRAFT_FIELDS)[number];
export type MarketDraft = Record<MarketDraftField, string>;

export interface MarketDraftFileV1 {
  kind: typeof MARKET_DRAFT_KIND;
  schemaVersion: typeof MARKET_DRAFT_SCHEMA_VERSION;
  exportedAt: string;
  draft: MarketDraft;
  /** UTC equivalents of the draft's dates, for reference only. */
  utc: { scheduledAt: string | null; bettingEndsAt: string | null };
}

const DATETIME_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;

function toUtc(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Copies only the allow-listed editable fields; anything else is dropped. */
export function pickDraftFields(source: Partial<Record<string, unknown>>): MarketDraft {
  const draft = {} as MarketDraft;
  for (const key of MARKET_DRAFT_FIELDS) {
    const value = source[key];
    draft[key] = typeof value === "string" ? value : "";
  }
  return draft;
}

export function buildMarketDraftFile(
  source: Partial<Record<string, unknown>>,
  now: Date = new Date()
): MarketDraftFileV1 {
  const draft = pickDraftFields(source);
  return {
    kind: MARKET_DRAFT_KIND,
    schemaVersion: MARKET_DRAFT_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    draft,
    utc: { scheduledAt: toUtc(draft.scheduledAt), bettingEndsAt: toUtc(draft.bettingEndsAt) },
  };
}

export function serializeMarketDraft(
  source: Partial<Record<string, unknown>>,
  now: Date = new Date()
): string {
  return JSON.stringify(buildMarketDraftFile(source, now), null, 2);
}

export class MarketDraftParseError extends Error {}

/** Parses an exported file back into a draft, checking the schema version. */
export function parseMarketDraft(json: string): MarketDraft {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new MarketDraftParseError("Not valid JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new MarketDraftParseError("Not a draft file");
  }
  const file = data as Partial<MarketDraftFileV1>;
  if (file.kind !== MARKET_DRAFT_KIND) throw new MarketDraftParseError("Not a market draft file");
  if (file.schemaVersion !== MARKET_DRAFT_SCHEMA_VERSION) {
    throw new MarketDraftParseError(`Unsupported schema version: ${String(file.schemaVersion)}`);
  }
  if (!file.draft || typeof file.draft !== "object" || Array.isArray(file.draft)) {
    throw new MarketDraftParseError("Missing draft");
  }
  const draft = pickDraftFields(file.draft as Record<string, unknown>);
  for (const key of ["scheduledAt", "bettingEndsAt"] as const) {
    const value = draft[key];
    if (value && (!DATETIME_LOCAL.test(value) || isNaN(new Date(value).getTime()))) {
      throw new MarketDraftParseError(`Invalid date in ${key}`);
    }
  }
  return draft;
}

/** File name like `market-draft-tyson-fury-vs-oleksandr-usyk.json`. */
export function marketDraftFilename(
  draft: Pick<MarketDraft, "fighterAName" | "fighterBName">
): string {
  const slug = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const parts = [slug(draft.fighterAName), slug(draft.fighterBName)].filter(Boolean);
  return parts.length ? `market-draft-${parts.join("-vs-")}.json` : "market-draft.json";
}

export function downloadMarketDraft(json: string, filename: string): void {
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
