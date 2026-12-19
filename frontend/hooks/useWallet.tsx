"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { NETWORK_PASSPHRASE } from "@/lib/stellar";
import { getWalletKit, persistLastWalletId, readLastWalletId } from "@/lib/walletKit";

const NETWORK_POLL_INTERVAL_MS = 3000;

/**
 * Thrown when the user declines to sign in their wallet.
 * Callers can `instanceof UserRejectedError` to distinguish a deliberate
 * rejection from a genuine signing failure.
 */
export class UserRejectedError extends Error {
  constructor(message = "User rejected the transaction") {
    super(message);
    this.name = "UserRejectedError";
  }
}

// Wallets report a user decline with one of these messages, whichever wallet the user picked.
function isUserRejection(message: string | undefined): boolean {
  if (!message) return false;
  const normalized = message.toLowerCase();
  return (
    normalized.includes("user declined") ||
    normalized.includes("user rejected") ||
    normalized.includes("rejected by user") ||
    normalized.includes("denied by user") ||
    normalized.includes("request rejected")
  );
}

interface WalletState {
  address: string | null;
  connected: boolean;
  walletNotInstalled: boolean;
  networkPassphrase: string | null;
  /** Increments whenever the selected account changes (connect, switch, disconnect). */
  accountVersion: number;
}

const initialState: WalletState = {
  address: null,
  connected: false,
  walletNotInstalled: false,
  networkPassphrase: null,
  accountVersion: 0,
};

export interface UseWalletResult {
  address: string | null;
  isConnected: boolean;
  walletNotInstalled: boolean;
  networkPassphrase: string | null;
  isNetworkMismatched: boolean;
  /**
   * Monotonic counter bumped whenever the selected account changes. Consumers
   * (e.g. BetForm's review step) can watch this to invalidate stale details.
   */
  accountVersion: number;
  connect: () => Promise<void>;
  disconnect: () => void;
  signTransaction: (xdr: string) => Promise<string>;
}

const WalletContext = createContext<UseWalletResult | null>(null);

/**
 * Owns the single source of truth for wallet state and the one network poll.
 * Mounted once in the root layout so every useWallet() consumer (Navbar,
 * BetForm, Portfolio, ...) reads the same state instead of polling in parallel.
 */
export function WalletProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WalletState>(initialState);

  const refreshNetwork = useCallback(async () => {
    try {
      const { networkPassphrase } = await getWalletKit().getNetwork();
      setState((prev) => ({ ...prev, networkPassphrase }));
    } catch {
      // Leave last-known network state in place; the wallet may be briefly unreachable.
    }
  }, []);

  // Restores the last-used wallet on mount without showing the picker. Asking for the
  // address of a wallet the user already connected does not prompt them again.
  const restoreConnection = useCallback(async () => {
    const lastWalletId = readLastWalletId();
    if (!lastWalletId) return;
    try {
      const wallets = getWalletKit();
      wallets.setWallet(lastWalletId);
      const { address } = await wallets.getAddress();
      if (!address) {
        persistLastWalletId(null);
        return;
      }

      setState((prev) => ({
        ...prev,
        address,
        connected: true,
        walletNotInstalled: false,
        accountVersion: prev.address === address ? prev.accountVersion : prev.accountVersion + 1,
      }));
      await refreshNetwork();
    } catch {
      // Silent restore failed; leave the wallet disconnected without surfacing an error.
    }
  }, [refreshNetwork]);

  // Opens the Kit's picker. The wallet the user chooses is remembered for the next visit.
  const connect = useCallback(async () => {
    try {
      const kit = getWalletKit();
      const { address } = await kit.authModal();
      const chosenId = kit.selectedModule?.productId;
      if (chosenId) persistLastWalletId(chosenId);
      setState((prev) => ({
        ...prev,
        address,
        connected: true,
        walletNotInstalled: false,
        accountVersion: prev.address === address ? prev.accountVersion : prev.accountVersion + 1,
      }));
      await refreshNetwork();
    } catch {
      setState((prev) => ({ ...prev, walletNotInstalled: true }));
    }
  }, [refreshNetwork]);

  const disconnect = useCallback(() => {
    persistLastWalletId(null);
    try {
      void getWalletKit()
        .disconnect()
        .catch(() => undefined);
    } catch {
      // Clearing local state below is enough for the app even if the wallet refuses.
    }
    setState((prev) => ({
      ...prev,
      address: null,
      connected: false,
      networkPassphrase: null,
      accountVersion: prev.address === null ? prev.accountVersion : prev.accountVersion + 1,
    }));
  }, []);

  const signTransaction = useCallback(
    async (xdr: string): Promise<string> => {
      if (!state.address) throw new Error("Wallet not connected");
      try {
        const result = await getWalletKit().signTransaction(xdr, {
          networkPassphrase: NETWORK_PASSPHRASE,
          address: state.address,
        });
        return result.signedTxXdr;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isUserRejection(message)) throw new UserRejectedError(message);
        throw err;
      }
    },
    [state.address]
  );

  const signMessage = useCallback(
    async (message: string): Promise<string> => {
      if (!state.address) throw new Error("Wallet not connected");
      try {
        const result = await getWalletKit().signMessage(message, {
          networkPassphrase: NETWORK_PASSPHRASE,
          address: state.address,
        });
        return result.signedMessage;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isUserRejection(message)) throw new UserRejectedError(message);
        throw err;
      }
    },
    [state.address]
  );

  // On mount, silently restore a previously-authorised wallet without prompting.
  useEffect(() => {
    void restoreConnection();
  }, [restoreConnection]);

  // Wallets can switch network at any time from their own UI; poll while
  // connected so the mismatch banner/guards react without requiring a reconnect.
  useEffect(() => {
    if (!state.connected) return;
    const interval = setInterval(refreshNetwork, NETWORK_POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [state.connected, refreshNetwork]);

  // Wallets can also switch the active account from their own UI. Poll the
  // address while connected so consumers see the new signer before signing.
  useEffect(() => {
    if (!state.connected) return;
    let cancelled = false;
    const checkAddress = async () => {
      try {
        const { address } = await getWalletKit().getAddress();
        if (cancelled || !address) return;
        setState((prev) =>
          prev.address === address
            ? prev
            : { ...prev, address, accountVersion: prev.accountVersion + 1 }
        );
      } catch {
        // Wallet may be briefly unreachable; keep the last-known address.
      }
    };
    const interval = setInterval(checkAddress, NETWORK_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [state.connected]);

  const value = useMemo<UseWalletResult>(() => {
    const isNetworkMismatched =
      state.connected &&
      state.networkPassphrase !== null &&
      state.networkPassphrase !== NETWORK_PASSPHRASE;

    return {
      address: state.address,
      isConnected: state.connected,
      walletNotInstalled: state.walletNotInstalled,
      networkPassphrase: state.networkPassphrase,
      isNetworkMismatched,
      accountVersion: state.accountVersion,
      connect,
      disconnect,
      signTransaction,
    };
  }, [state, connect, disconnect, signTransaction]);

  return createElement(WalletContext.Provider, { value }, children);
}

export function useWallet(): UseWalletResult {
  const context = useContext(WalletContext);
  if (!context) {
    throw new Error("useWallet must be used within a WalletProvider");
  }
  return context;
}
