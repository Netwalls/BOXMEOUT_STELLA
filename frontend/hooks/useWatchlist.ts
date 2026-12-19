import { useCallback, useEffect, useState } from "react";

/**
 * Watchlist state shared by every market view.
 *
 * Entries are stored in localStorage under a key scoped to both the network
 * and the connected wallet, so switching wallets never shows another
 * account's watchlist. Changes propagate:
 *  - across browser tabs through the native `storage` event, and
 *  - between views in the same tab through a `watchlist:change` custom event
 *    (the `storage` event never fires in the tab that wrote the value).
 * Both listeners are removed when the consuming component unmounts or the
 * storage key changes.
 */

export const WATCHLIST_CHANGE_EVENT = "watchlist:change";
const GUEST_SCOPE = "guest";

interface WatchlistChangeDetail {
  key: string;
  ids: string[];
}

export function watchlistStorageKey(network: string, walletAddress?: string | null): string {
  return `watchlist_${network}_${walletAddress || GUEST_SCOPE}`;
}

function parseIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function readIds(key: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    return parseIds(window.localStorage.getItem(key));
  } catch {
    return [];
  }
}

function writeIds(key: string, ids: string[]): void {
  try {
    if (ids.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(ids));
    }
  } catch {
    // Storage may be full or disabled (private mode); still notify views in this tab.
  }
  window.dispatchEvent(
    new CustomEvent<WatchlistChangeDetail>(WATCHLIST_CHANGE_EVENT, { detail: { key, ids } })
  );
}

export interface UseWatchlistResult {
  watchlist: string[];
  isWatched: (marketId: string) => boolean;
  toggle: (marketId: string) => void;
  add: (marketId: string) => void;
  remove: (marketId: string) => void;
}

export function useWatchlist(network: string, walletAddress?: string | null): UseWatchlistResult {
  const key = watchlistStorageKey(network, walletAddress);
  const [watchlist, setWatchlist] = useState<string[]>([]);

  // Reload whenever the scope (network or wallet) changes so wallets stay isolated.
  useEffect(() => {
    setWatchlist(readIds(key));
  }, [key]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      // `key === null` means localStorage.clear() was called in another tab.
      if (event.key === null) {
        setWatchlist([]);
        return;
      }
      if (event.key !== key) return;
      setWatchlist(parseIds(event.newValue));
    };
    const handleLocalChange = (event: Event) => {
      const detail = (event as CustomEvent<WatchlistChangeDetail>).detail;
      if (!detail || detail.key !== key) return;
      setWatchlist(detail.ids);
    };

    window.addEventListener("storage", handleStorage);
    window.addEventListener(WATCHLIST_CHANGE_EVENT, handleLocalChange);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(WATCHLIST_CHANGE_EVENT, handleLocalChange);
    };
  }, [key]);

  const update = useCallback(
    (compute: (current: string[]) => string[]) => {
      // Read the latest persisted value so concurrent writes from other views aren't lost.
      const current = readIds(key);
      const next = compute(current);
      if (next === current) return;
      setWatchlist(next);
      writeIds(key, next);
    },
    [key]
  );

  const add = useCallback(
    (marketId: string) =>
      update((current) => (current.includes(marketId) ? current : [...current, marketId])),
    [update]
  );

  const remove = useCallback(
    (marketId: string) =>
      update((current) =>
        current.includes(marketId) ? current.filter((id) => id !== marketId) : current
      ),
    [update]
  );

  const toggle = useCallback(
    (marketId: string) =>
      update((current) =>
        current.includes(marketId)
          ? current.filter((id) => id !== marketId)
          : [...current, marketId]
      ),
    [update]
  );

  const isWatched = useCallback((marketId: string) => watchlist.includes(marketId), [watchlist]);

  return { watchlist, isWatched, toggle, add, remove };
}
