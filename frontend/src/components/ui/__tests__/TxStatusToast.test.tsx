import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TxStatusToast } from '../TxStatusToast';
import * as wallet from '../../../services/wallet';
import { useAppStore } from '../../../store';

const walletA = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const walletB = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const hash = 'a'.repeat(64);

describe('TxStatusToast transaction recovery', () => {
  beforeEach(() => {
    localStorage.clear();
    useAppStore.setState({ walletAddress: walletA, network: 'testnet' });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('restores a pending entry after a page refresh and resumes confirmation checks', async () => {
    jest.useFakeTimers();
    wallet.savePendingTransaction(hash, walletA, 'testnet');
    const checkStatus = jest
      .spyOn(wallet, 'getTransactionStatus')
      .mockResolvedValueOnce('NOT_FOUND')
      .mockResolvedValueOnce('SUCCESS');

    render(
      <TxStatusToast
        txStatus={{ hash: null, status: 'idle', error: null }}
        onDismiss={jest.fn()}
      />,
    );
    expect(screen.getByText('Transaction pending…')).toBeTruthy();
    expect(checkStatus).toHaveBeenCalledWith(hash, 'testnet');

    await act(async () => {
      jest.advanceTimersByTime(1500);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Bet placed!')).toBeTruthy();
    expect(wallet.getPendingTransaction(walletA, 'testnet')).toBeNull();
  });

  it('does not show another wallet or network tracking entry', async () => {
    wallet.savePendingTransaction(hash, walletA, 'testnet');
    const checkStatus = jest
      .spyOn(wallet, 'getTransactionStatus')
      .mockResolvedValue('NOT_FOUND');
    const { rerender } = render(
      <TxStatusToast
        txStatus={{
          hash,
          status: 'pending',
          error: null,
          walletAddress: walletA,
          network: 'testnet',
        }}
        onDismiss={jest.fn()}
      />,
    );

    await screen.findByText('Transaction pending…');
    expect(checkStatus).toHaveBeenCalledTimes(1);
    act(() => useAppStore.setState({ walletAddress: walletB }));
    await waitFor(() => {
      expect(screen.queryByText('Transaction pending…')).toBeNull();
    });

    act(() => useAppStore.setState({ walletAddress: walletA, network: 'mainnet' }));
    rerender(
      <TxStatusToast
        txStatus={{
          hash,
          status: 'pending',
          error: null,
          walletAddress: walletA,
          network: 'testnet',
        }}
        onDismiss={jest.fn()}
      />,
    );
    expect(screen.queryByText('Transaction pending…')).toBeNull();
    expect(checkStatus).toHaveBeenCalledTimes(1);
  });

  it('lets the user clear a restored pending entry', () => {
    wallet.savePendingTransaction(hash, walletA, 'testnet');
    jest.spyOn(wallet, 'getTransactionStatus').mockResolvedValue('NOT_FOUND');
    render(
      <TxStatusToast
        txStatus={{ hash: null, status: 'idle', error: null }}
        onDismiss={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Clear tracking' }));
    expect(wallet.getPendingTransaction(walletA, 'testnet')).toBeNull();
  });
});
