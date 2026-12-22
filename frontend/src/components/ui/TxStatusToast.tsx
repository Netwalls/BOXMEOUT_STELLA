'use client';

import { useEffect, useState } from 'react';
import type { TxStatus } from '../../types';
import {
  clearPendingTransaction,
  getPendingTransaction,
  getTransactionStatus,
  PENDING_TX_CHANGED_EVENT,
  stellarExplorerUrl,
} from '../../services/wallet';
import { useAppStore } from '../../store';

interface TxStatusToastProps {
  txStatus: TxStatus;
  onDismiss: () => void;
}

export function TxStatusToast({ txStatus, onDismiss }: TxStatusToastProps): JSX.Element {
  const walletAddress = useAppStore((state) => state.walletAddress);
  const network = useAppStore((state) => state.network);
  const [restoredStatus, setRestoredStatus] = useState<{
    scope: string;
    status: TxStatus;
  } | null>(null);
  const scope = `${network}:${walletAddress ?? ''}`;

  useEffect(() => {
    if (!walletAddress) {
      setRestoredStatus(null);
      return;
    }

    let active = true;
    let checking = false;
    let finished = false;
    let timerId: number | undefined;
    let nextPollDelay = 1500;
    let refresh: () => void = () => undefined;
    const scheduleNextPoll = () => {
      if (!active || finished) return;
      timerId = window.setTimeout(refresh, nextPollDelay);
      nextPollDelay = Math.min(nextPollDelay * 2, 30_000);
    };
    refresh = () => {
      if (finished || checking) return;
      const entry = getPendingTransaction(walletAddress, network);
      if (!entry) {
        setRestoredStatus(null);
        return;
      }

      const pending: TxStatus = { hash: entry.hash, status: 'pending', error: null };
      setRestoredStatus({ scope, status: pending });

      checking = true;
      getTransactionStatus(entry.hash, network)
        .then((status) => {
          if (!active) return;
          if (status === 'SUCCESS') {
            const current = getPendingTransaction(walletAddress, network);
            if (current?.hash !== entry.hash) {
              if (current) scheduleNextPoll();
              else setRestoredStatus(null);
              return;
            }
            finished = true;
            if (timerId !== undefined) window.clearTimeout(timerId);
            clearPendingTransaction(walletAddress, network, entry.hash);
            setRestoredStatus({
              scope,
              status: { hash: entry.hash, status: 'success', error: null },
            });
          } else if (status === 'FAILED') {
            const current = getPendingTransaction(walletAddress, network);
            if (current?.hash !== entry.hash) {
              if (current) scheduleNextPoll();
              else setRestoredStatus(null);
              return;
            }
            finished = true;
            if (timerId !== undefined) window.clearTimeout(timerId);
            clearPendingTransaction(walletAddress, network, entry.hash);
            setRestoredStatus({
              scope,
              status: { hash: entry.hash, status: 'error', error: 'Transaction failed' },
            });
          } else {
            scheduleNextPoll();
          }
        })
        .catch((error: unknown) => {
          if (active) {
            console.warn('Unable to check pending transaction status', error);
            scheduleNextPoll();
          }
        })
        .finally(() => {
          checking = false;
        });
    };

    refresh();
    window.addEventListener(PENDING_TX_CHANGED_EVENT, refresh);
    return () => {
      active = false;
      if (timerId !== undefined) window.clearTimeout(timerId);
      window.removeEventListener(PENDING_TX_CHANGED_EVENT, refresh);
    };
  }, [walletAddress, network, scope]);

  const hasMatchingScope =
    (!txStatus.walletAddress && !txStatus.network) ||
    (txStatus.walletAddress === walletAddress && txStatus.network === network);
  const visibleStatus: TxStatus =
    restoredStatus?.scope === scope
      ? restoredStatus.status
      : hasMatchingScope
        ? txStatus
        : { hash: null, status: 'idle', error: null };

  useEffect(() => {
    if (visibleStatus.status !== 'success') return;
    const id = setTimeout(() => {
      setRestoredStatus(null);
      onDismiss();
    }, 6000);
    return () => clearTimeout(id);
  }, [visibleStatus.status, onDismiss]);

  if (visibleStatus.status === 'idle') return <></>;

  const dismiss = () => {
    if (visibleStatus.status === 'pending' && visibleStatus.hash && walletAddress) {
      clearPendingTransaction(walletAddress, network, visibleStatus.hash);
    }
    setRestoredStatus(null);
    onDismiss();
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm w-full bg-gray-900 text-white rounded-xl shadow-xl p-4 flex items-start gap-3">
      {visibleStatus.status === 'pending' && (
        <>
          <span className="animate-spin text-xl">⏳</span>
          <div className="flex-1 text-sm">
            <p>Transaction pending…</p>
            {visibleStatus.hash && (
              <a
                href={stellarExplorerUrl('tx', visibleStatus.hash, network)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-amber-400 underline break-all"
              >
                {visibleStatus.hash.slice(0, 12)}…
              </a>
            )}
          </div>
          {visibleStatus.hash && (
            <button onClick={dismiss} className="text-gray-400 hover:text-white" aria-label="Clear tracking">
              ✕
            </button>
          )}
        </>
      )}
      {visibleStatus.status === 'success' && (
        <>
          <span className="text-green-400 text-xl">✓</span>
          <div className="flex-1 text-sm">
            <p className="font-semibold">Bet placed!</p>
            {visibleStatus.hash && (
              <a
                href={stellarExplorerUrl('tx', visibleStatus.hash, network)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-amber-400 underline break-all"
              >
                {visibleStatus.hash.slice(0, 12)}…
              </a>
            )}
          </div>
          <button onClick={dismiss} className="text-gray-400 hover:text-white">✕</button>
        </>
      )}
      {visibleStatus.status === 'error' && (
        <>
          <span className="text-red-400 text-xl">✕</span>
          <div className="flex-1 text-sm">
            <p className="font-semibold text-red-400">Transaction failed</p>
            <p className="text-gray-300">{visibleStatus.error}</p>
            <p className="text-gray-500 text-xs mt-1">Please try again.</p>
          </div>
          <button onClick={dismiss} className="text-gray-400 hover:text-white">✕</button>
        </>
      )}
    </div>
  );
}
