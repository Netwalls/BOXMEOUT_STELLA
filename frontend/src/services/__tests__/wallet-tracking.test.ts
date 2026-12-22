import {
  clearPendingTransaction,
  getPendingTransaction,
  savePendingTransaction,
} from '../wallet';

const walletA = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const walletB = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const hash = 'a'.repeat(64);

describe('pending transaction tracking', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('persists only a public hash and expiry, scoped to wallet and network', () => {
    savePendingTransaction(hash, walletA, 'testnet');

    expect(localStorage.getItem(`boxmeout_pending_tx:testnet:${walletA}`)).toEqual(
      JSON.stringify({
        hash,
        expiresAt: expect.any(Number),
      }),
    );
    expect(getPendingTransaction(walletA, 'testnet')?.hash).toBe(hash);
    expect(getPendingTransaction(walletB, 'testnet')).toBeNull();
    expect(getPendingTransaction(walletA, 'mainnet')).toBeNull();
  });

  it('discards expired tracking entries and allows a matching entry to be cleared', () => {
    localStorage.setItem(
      `boxmeout_pending_tx:testnet:${walletA}`,
      JSON.stringify({ hash, expiresAt: Date.now() - 1 }),
    );
    expect(getPendingTransaction(walletA, 'testnet')).toBeNull();

    savePendingTransaction(hash, walletA, 'testnet');
    clearPendingTransaction(walletA, 'testnet', 'a'.repeat(63) + 'b');
    expect(getPendingTransaction(walletA, 'testnet')?.hash).toBe(hash);

    clearPendingTransaction(walletA, 'testnet', hash);
    expect(getPendingTransaction(walletA, 'testnet')).toBeNull();
  });

  it('does not interrupt transaction handling when browser storage fails', () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    expect(() => savePendingTransaction(hash, walletA, 'testnet')).not.toThrow();

    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    expect(getPendingTransaction(walletA, 'testnet')).toBeNull();

    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    expect(() => clearPendingTransaction(walletA, 'testnet')).not.toThrow();
    expect(warning).toHaveBeenCalled();
  });
});
