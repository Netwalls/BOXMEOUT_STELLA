/**
 * #1680 — remembers where the user was in the market list, per filter set, so
 * returning from a market detail page lands them back on the same result.
 *
 * Stored in sessionStorage (per tab, gone when the tab closes). All access is
 * guarded so private mode / disabled storage simply means "no restoration".
 */

const PREFIX = "boxmeout:market-list-scroll:";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Stable, non-empty key for a filter set; order of entries does not matter.
 * The unfiltered view gets "default" so it is restorable too.
 */
export function marketListScrollKey(filters: Record<string, string | undefined>): string {
  return (
    Object.keys(filters)
      .filter((k) => filters[k])
      .sort()
      .map((k) => `${k}=${filters[k]}`)
      .join("&") || "default"
  );
}

export function saveMarketListScroll(key: string, y: number): void {
  if (!Number.isFinite(y) || y < 0) return;
  try {
    storage()?.setItem(PREFIX + key, String(Math.round(y)));
  } catch {
    // quota exceeded or storage disabled — restoration is best-effort
  }
}

export function readMarketListScroll(key: string): number | null {
  try {
    const raw = storage()?.getItem(PREFIX + key);
    if (raw == null) return null;
    const y = Number(raw);
    return Number.isFinite(y) && y >= 0 ? y : null;
  } catch {
    return null;
  }
}

export function clearMarketListScroll(key: string): void {
  try {
    storage()?.removeItem(PREFIX + key);
  } catch {
    // ignore
  }
}

/** Removes every saved position, e.g. when the filters change. */
export function clearAllMarketListScroll(): void {
  const s = storage();
  if (!s) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach((k) => s.removeItem(k));
  } catch {
    // ignore
  }
}
