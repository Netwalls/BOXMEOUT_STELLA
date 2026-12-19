"use client";

import { useEffect, useRef } from "react";

export const STATUS_TABS = ["All", "Open", "Locked", "Resolved"] as const;
export type StatusTab = (typeof STATUS_TABS)[number];

export const SORT_OPTIONS = [
  { value: "newest", label: "Newest" },
  { value: "fight_date", label: "Fight Date" },
  { value: "pool_size", label: "Pool Size" },
] as const;
export type SortOption = (typeof SORT_OPTIONS)[number]["value"];

// ─── URL (de)serialization — #1678 ────────────────────────────────────────────

/** Every filter the market list understands, as stored in the URL. */
export interface MarketFilters {
  status: StatusTab;
  weightClass: string;
  sort: SortOption;
}

export const DEFAULT_MARKET_FILTERS: MarketFilters = {
  status: "All",
  weightClass: "",
  sort: "newest",
};

/** Query-string keys owned by the market filters. Other keys are left alone. */
export const FILTER_PARAM_KEYS = ["status", "weightClass", "sort"] as const;

interface ParamReader {
  get(key: string): string | null;
}

const WEIGHT_CLASS_RE = /^[A-Za-z0-9 .'-]{1,40}$/;

function parseStatus(value: string | null): StatusTab {
  if (!value) return DEFAULT_MARKET_FILTERS.status;
  const match = STATUS_TABS.find((s) => s.toLowerCase() === value.trim().toLowerCase());
  return match ?? DEFAULT_MARKET_FILTERS.status;
}

function parseSort(value: string | null): SortOption {
  if (!value) return DEFAULT_MARKET_FILTERS.sort;
  const match = SORT_OPTIONS.find((o) => o.value === value.trim().toLowerCase());
  return match ? match.value : DEFAULT_MARKET_FILTERS.sort;
}

function parseWeightClass(value: string | null): string {
  const trimmed = value?.trim() ?? "";
  return WEIGHT_CLASS_RE.test(trimmed) ? trimmed : DEFAULT_MARKET_FILTERS.weightClass;
}

/**
 * Reads filters from URL search params. Unsupported or malformed values fall
 * back to their defaults instead of producing an invalid state.
 */
export function parseMarketFilters(params: ParamReader): MarketFilters {
  return {
    status: parseStatus(params.get("status")),
    weightClass: parseWeightClass(params.get("weightClass")),
    sort: parseSort(params.get("sort")),
  };
}

/**
 * Builds the query string for `filters`. Defaults are omitted so a cleared
 * state yields a clean URL; unrelated params in `base` are preserved.
 */
export function serializeMarketFilters(
  filters: MarketFilters,
  base?: { toString(): string }
): string {
  const params = new URLSearchParams(base?.toString() ?? "");
  for (const key of FILTER_PARAM_KEYS) params.delete(key);
  if (filters.status !== DEFAULT_MARKET_FILTERS.status) params.set("status", filters.status);
  if (filters.weightClass) params.set("weightClass", filters.weightClass);
  if (filters.sort !== DEFAULT_MARKET_FILTERS.sort) params.set("sort", filters.sort);
  return params.toString();
}

// ─── Applied-filter chips — #1679 ─────────────────────────────────────────────

type FilterKey = keyof MarketFilters;

interface Chip {
  key: FilterKey;
  label: string;
}

function sortLabel(sort: SortOption): string {
  return SORT_OPTIONS.find((o) => o.value === sort)?.label ?? sort;
}

/** One chip per filter that differs from its default, in a fixed order. */
export function activeFilterChips(filters: MarketFilters): Chip[] {
  const chips: Chip[] = [];
  if (filters.status !== DEFAULT_MARKET_FILTERS.status) {
    chips.push({ key: "status", label: `Status: ${filters.status}` });
  }
  if (filters.weightClass) {
    chips.push({ key: "weightClass", label: `Weight class: ${filters.weightClass}` });
  }
  if (filters.sort !== DEFAULT_MARKET_FILTERS.sort) {
    chips.push({ key: "sort", label: `Sort: ${sortLabel(filters.sort)}` });
  }
  return chips;
}

// ─── Component ────────────────────────────────────────────────────────────────

export interface MarketFilterBarProps {
  statusTab: StatusTab;
  weightClass: string;
  weightClasses: string[];
  sort: SortOption;
  onStatusChange: (status: StatusTab) => void;
  onWeightClassChange: (weightClass: string) => void;
  onSortChange: (sort: SortOption) => void;
  /**
   * Resets every filter in one update. Recommended when filters live in the
   * URL so "Clear all" produces a single history entry.
   */
  onClearAll?: () => void;
}

export function MarketFilterBar({
  statusTab,
  weightClass,
  weightClasses,
  sort,
  onStatusChange,
  onWeightClassChange,
  onSortChange,
  onClearAll,
}: MarketFilterBarProps): JSX.Element {
  const chips = activeFilterChips({ status: statusTab, weightClass, sort });
  const chipKeys = chips.map((c) => c.key).join("|");

  const removeRefs = useRef<Partial<Record<FilterKey, HTMLButtonElement | null>>>({});
  const tabRefs = useRef<Partial<Record<StatusTab, HTMLButtonElement | null>>>({});
  // Index of the chip that was removed; resolved to a focus target after re-render.
  const pendingFocus = useRef<number | null>(null);

  // After a chip disappears, focus the chip that took its place, else the
  // previous one, else the active status tab — never lose focus to <body>.
  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const next = chips[index] ?? chips[index - 1];
    const target = next ? removeRefs.current[next.key] : tabRefs.current[statusTab];
    target?.focus();
    // chipKeys captures every change to `chips`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chipKeys]);

  function removeChip(key: FilterKey, index: number) {
    pendingFocus.current = index;
    if (key === "status") onStatusChange(DEFAULT_MARKET_FILTERS.status);
    else if (key === "weightClass") onWeightClassChange(DEFAULT_MARKET_FILTERS.weightClass);
    else onSortChange(DEFAULT_MARKET_FILTERS.sort);
  }

  function clearAll() {
    pendingFocus.current = 0;
    if (onClearAll) {
      onClearAll();
      return;
    }
    onStatusChange(DEFAULT_MARKET_FILTERS.status);
    onWeightClassChange(DEFAULT_MARKET_FILTERS.weightClass);
    onSortChange(DEFAULT_MARKET_FILTERS.sort);
  }

  return (
    <div className="mb-6 space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* Scrollable tab strip — prevents overflow at 375 px */}
        <div className="overflow-x-auto">
          <div
            role="group"
            aria-label="Filter by status"
            className="flex gap-1 rounded-lg bg-gray-100 p-1 w-max min-w-full sm:min-w-0"
          >
            {STATUS_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                ref={(el) => {
                  tabRefs.current[tab] = el;
                }}
                aria-pressed={statusTab === tab}
                onClick={() => onStatusChange(tab)}
                className={`flex-1 sm:flex-none px-4 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                  statusTab === tab
                    ? "bg-white text-gray-900 shadow-sm"
                    : "text-gray-600 hover:text-gray-900"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <select
            aria-label="Filter by weight class"
            value={weightClass}
            onChange={(e) => onWeightClassChange(e.target.value)}
            className="w-full sm:w-auto rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="">All Weight Classes</option>
            {/* Keep a URL-supplied class selectable before markets load */}
            {weightClass && !weightClasses.includes(weightClass) && (
              <option value={weightClass}>{weightClass}</option>
            )}
            {weightClasses.map((wc) => (
              <option key={wc} value={wc}>
                {wc}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort markets"
            value={sort}
            onChange={(e) => onSortChange(e.target.value as SortOption)}
            className="w-full sm:w-auto rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {chips.length > 0 && (
        <div role="region" aria-label="Applied filters" className="flex flex-wrap items-center gap-2">
          <ul className="flex flex-wrap gap-2">
            {chips.map((chip, index) => (
              <li
                key={chip.key}
                className="inline-flex items-center gap-1 rounded-full bg-gray-800 border border-gray-600 pl-3 pr-1 py-0.5 text-xs text-gray-200"
              >
                <span>{chip.label}</span>
                <button
                  type="button"
                  ref={(el) => {
                    removeRefs.current[chip.key] = el;
                  }}
                  onClick={() => removeChip(chip.key, index)}
                  aria-label={`Remove filter ${chip.label}`}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-400 hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
          {chips.length > 1 && (
            <button
              type="button"
              onClick={clearAll}
              className="text-xs font-medium text-amber-400 underline underline-offset-2 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
            >
              Clear all filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
