// ============================================================
// BOXMEOUT — Wallet Service
// Manages Freighter wallet connection and Stellar transactions.
// ============================================================

import {
  Contract,
  Networks,
  SorobanRpc,
  TransactionBuilder,
  BASE_FEE,
  nativeToScVal,
  Address,
  xdr,
} from '@stellar/stellar-sdk';
import type { BetSide, CreateProposalParams, VoteType } from '../types';

const NETWORK = process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? 'testnet';
const HORIZON_URL =
  process.env.NEXT_PUBLIC_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
const SOROBAN_RPC_URL =
  NETWORK === 'mainnet'
    ? 'https://soroban-rpc.stellar.org'
    : 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE =
  NETWORK === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

const LS_KEY = 'boxmeout_wallet_address';
const PENDING_TX_KEY_PREFIX = 'boxmeout_pending_tx';
const PENDING_TX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const PENDING_TX_CHANGED_EVENT = 'boxmeout:pending-tx-changed';

export type StellarNetwork = 'testnet' | 'mainnet';

export interface PendingTransaction {
  hash: string;
  expiresAt: number;
}

function pendingTransactionKey(walletAddress: string, network: StellarNetwork): string {
  return `${PENDING_TX_KEY_PREFIX}:${network}:${walletAddress}`;
}

export function getPendingTransaction(
  walletAddress: string,
  network: StellarNetwork,
): PendingTransaction | null {
  if (typeof window === 'undefined' || !walletAddress) return null;

  const key = pendingTransactionKey(walletAddress, network);
  try {
    const stored = window.localStorage.getItem(key);
    if (!stored) return null;

    const entry: unknown = JSON.parse(stored);
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('hash' in entry) ||
      typeof entry.hash !== 'string' ||
      entry.hash.length === 0 ||
      !('expiresAt' in entry) ||
      typeof entry.expiresAt !== 'number'
    ) {
      window.localStorage.removeItem(key);
      return null;
    }

    if (entry.expiresAt <= Date.now()) {
      window.localStorage.removeItem(key);
      return null;
    }

    return { hash: entry.hash, expiresAt: entry.expiresAt };
  } catch (error) {
    console.warn('Unable to read pending transaction tracking data', error);
    return null;
  }
}

export function savePendingTransaction(
  hash: string,
  walletAddress: string,
  network: StellarNetwork,
): void {
  if (typeof window === 'undefined' || !walletAddress) return;

  try {
    const entry: PendingTransaction = {
      hash,
      expiresAt: Date.now() + PENDING_TX_MAX_AGE_MS,
    };
    window.localStorage.setItem(
      pendingTransactionKey(walletAddress, network),
      JSON.stringify(entry),
    );
    window.dispatchEvent(new Event(PENDING_TX_CHANGED_EVENT));
  } catch (error) {
    console.warn('Unable to save pending transaction tracking data', error);
  }
}

export function clearPendingTransaction(
  walletAddress: string,
  network: StellarNetwork,
  hash?: string,
): void {
  if (typeof window === 'undefined' || !walletAddress) return;

  const key = pendingTransactionKey(walletAddress, network);
  try {
    if (hash) {
      const current = getPendingTransaction(walletAddress, network);
      if (current?.hash !== hash) return;
    }
    window.localStorage.removeItem(key);
    window.dispatchEvent(new Event(PENDING_TX_CHANGED_EVENT));
  } catch (error) {
    console.warn('Unable to clear pending transaction tracking data', error);
  }
}

export async function getTransactionStatus(
  hash: string,
  network: StellarNetwork,
): Promise<'SUCCESS' | 'FAILED' | 'NOT_FOUND'> {
  const rpcUrl =
    network === 'mainnet'
      ? 'https://soroban-rpc.stellar.org'
      : 'https://soroban-testnet.stellar.org';
  const result = await new SorobanRpc.Server(rpcUrl).getTransaction(hash);
  return result.status;
}

// ─── Custom Errors ───────────────────────────────────────────────────────────

export class WalletSignError extends Error {
  constructor(message: string = 'User rejected transaction signing') {
    super(message);
    this.name = 'WalletSignError';
  }
}

export class TxSubmissionError extends Error {
  constructor(message: string, public readonly details?: unknown) {
    super(message);
    this.name = 'TxSubmissionError';
  }
}

// ─── Transaction helper ───────────────────────────────────────────────────────

async function buildAndSubmit(
  contractAddress: string,
  method: string,
  args: xdr.ScVal[],
): Promise<string> {
  const address = getConnectedAddress();
  if (!address) throw new Error('WalletNotConnected');

  const server = new SorobanRpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(address);
  const contract = new Contract(contractAddress);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const preparedTx = await server.prepareTransaction(tx);
  const txXdr = preparedTx.toXDR();

  const freighter = (window as any).freighter;
  if (!freighter) throw new Error('WalletNotInstalledError');

  // Sign with Freighter, capturing signing errors
  let signedTxXdr: string;
  try {
    const result = await freighter.signTransaction(txXdr, {
      networkPassphrase: NETWORK_PASSPHRASE,
    });
    signedTxXdr = result.signedTxXdr;
  } catch (error) {
    // Freighter throws when user rejects signing
    throw new WalletSignError(
      error instanceof Error ? error.message : 'User rejected transaction signing',
    );
  }

  // Submit signed transaction to Stellar network
  const submitRes = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE),
  );

  if (submitRes.status === 'ERROR') {
    throw new TxSubmissionError(
      `Network rejected transaction: ${submitRes.errorResult?.toString() || 'Unknown error'}`,
      submitRes.errorResult,
    );
  }

  savePendingTransaction(submitRes.hash, address, NETWORK as StellarNetwork);

  // Poll for transaction confirmation (max 30 seconds = 20 polls * 1.5s)
  let getRes = await server.getTransaction(submitRes.hash);
  for (let i = 0; i < 20 && getRes.status === 'NOT_FOUND'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    getRes = await server.getTransaction(submitRes.hash);
  }

  if (getRes.status === 'FAILED') {
    clearPendingTransaction(address, NETWORK as StellarNetwork, submitRes.hash);
    throw new TxSubmissionError(
      `Transaction failed with status: ${getRes.status}`,
      getRes,
    );
  }

  if (getRes.status !== 'SUCCESS') {
    throw new TxSubmissionError('Transaction confirmation is still pending', getRes);
  }

  clearPendingTransaction(address, NETWORK as StellarNetwork, submitRes.hash);
  return submitRes.hash;
}

// ─── Wallet connection ────────────────────────────────────────────────────────

export async function connectWallet(): Promise<string> {
  if (typeof window === 'undefined') throw new Error('Browser only');
  const freighter = (window as any).freighter;
  const albedo = (window as any).albedo;
  if (freighter) {
    await freighter.requestAccess();
    const { publicKey } = await freighter.getPublicKey();
    localStorage.setItem(LS_KEY, publicKey);
    return publicKey;
  }
  if (albedo) {
    const { pubkey } = await albedo.publicKey({ token: 'boxmeout' });
    localStorage.setItem(LS_KEY, pubkey);
    return pubkey;
  }
  throw new Error('WalletNotInstalledError: Install Freighter or Albedo');
}

export function disconnectWallet(): void {
  localStorage.removeItem(LS_KEY);
}

export function getConnectedAddress(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(LS_KEY);
}

// ─── Contract invocations ─────────────────────────────────────────────────────

export async function submitBet(
  market_contract_address: string,
  side: BetSide,
  amount_xlm: number,
): Promise<string> {
  return buildAndSubmit(market_contract_address, 'place_bet', [
    nativeToScVal(side, { type: 'symbol' }),
    nativeToScVal(xlmToStroops(amount_xlm), { type: 'i128' }),
  ]);
}

export async function submitClaim(market_contract_address: string): Promise<string> {
  const bettor = getConnectedAddress();
  if (!bettor) throw new Error('WalletNotConnected');
  const token = process.env.NEXT_PUBLIC_XLM_TOKEN_ADDRESS;
  if (!token) throw new Error('NEXT_PUBLIC_XLM_TOKEN_ADDRESS not set');
  return buildAndSubmit(market_contract_address, 'claim_winnings', [
    new Address(bettor).toScVal(),
    new Address(token).toScVal(),
  ]);
}

export async function submitRefund(market_contract_address: string): Promise<string> {
  const bettor = getConnectedAddress();
  if (!bettor) throw new Error('WalletNotConnected');
  const token = process.env.NEXT_PUBLIC_XLM_TOKEN_ADDRESS;
  if (!token) throw new Error('NEXT_PUBLIC_XLM_TOKEN_ADDRESS not set');
  return buildAndSubmit(market_contract_address, 'claim_refund', [
    new Address(bettor).toScVal(),
    new Address(token).toScVal(),
  ]);
}

export interface CreateMarketParams {
  matchId: string;
  fighterA: string;
  fighterB: string;
  weightClass: string;
  venue: string;
  titleFight: boolean;
  scheduledAt: string;
  minBetXlm: number;
  maxBetXlm: number;
  feeBps: number;
  lockBeforeMinutes: number;
}

export async function createMarket(params: CreateMarketParams): Promise<string> {
  const factoryAddress = process.env.NEXT_PUBLIC_MARKET_FACTORY_ADDRESS;
  if (!factoryAddress) throw new Error('NEXT_PUBLIC_MARKET_FACTORY_ADDRESS not set');
  return buildAndSubmit(factoryAddress, 'create_market', [
    nativeToScVal(params.matchId, { type: 'string' }),
    nativeToScVal(params.fighterA, { type: 'string' }),
    nativeToScVal(params.fighterB, { type: 'string' }),
    nativeToScVal(params.weightClass, { type: 'string' }),
    nativeToScVal(params.venue, { type: 'string' }),
    nativeToScVal(params.titleFight, { type: 'bool' }),
    nativeToScVal(BigInt(new Date(params.scheduledAt).getTime()), { type: 'u64' }),
    nativeToScVal(xlmToStroops(params.minBetXlm), { type: 'i128' }),
    nativeToScVal(xlmToStroops(params.maxBetXlm), { type: 'i128' }),
    nativeToScVal(params.feeBps, { type: 'u32' }),
    nativeToScVal(params.lockBeforeMinutes, { type: 'u32' }),
  ]);
}

export async function createProposal(params: CreateProposalParams): Promise<string> {
  const govAddress = process.env.NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS;
  if (!govAddress) throw new Error('NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS not set');
  
  // The exact arguments depend on the contract, we mock the basic structure
  // 'create_proposal' might take: type_id (u32), value (scval), description (string)
  // We represent the type as an integer for the contract here
  let typeInt = 0;
  let scValue: xdr.ScVal;
  
  switch(params.type) {
    case 'fee_rate':
      typeInt = 1;
      scValue = nativeToScVal(params.value, { type: 'u32' });
      break;
    case 'add_token':
      typeInt = 2;
      scValue = nativeToScVal(params.value, { type: 'address' });
      break;
    case 'remove_token':
      typeInt = 3;
      scValue = nativeToScVal(params.value, { type: 'address' });
      break;
    case 'max_discount_rate':
      typeInt = 4;
      scValue = nativeToScVal(params.value, { type: 'u32' });
      break;
    default:
      throw new Error('Invalid proposal type');
  }

  return buildAndSubmit(govAddress, 'create_proposal', [
    nativeToScVal(typeInt, { type: 'u32' }),
    scValue,
    nativeToScVal(params.description, { type: 'string' })
  ]);
}

export async function voteProposal(proposalId: string, vote: VoteType): Promise<string> {
  const govAddress = process.env.NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS;
  if (!govAddress) throw new Error('NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS not set');
  
  // Mapping 'for'=1, 'against'=2, 'abstain'=3
  const voteInt = vote === 'for' ? 1 : vote === 'against' ? 2 : 3;

  return buildAndSubmit(govAddress, 'vote', [
    nativeToScVal(proposalId, { type: 'string' }),
    nativeToScVal(voteInt, { type: 'u32' })
  ]);
}

export async function executeProposal(proposalId: string): Promise<string> {
  const govAddress = process.env.NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS;
  if (!govAddress) throw new Error('NEXT_PUBLIC_GOVERNANCE_CONTRACT_ADDRESS not set');

  return buildAndSubmit(govAddress, 'execute_proposal', [
    nativeToScVal(proposalId, { type: 'string' })
  ]);
}

export async function markPaid(invoiceId: string): Promise<string> {
  const contractAddress = process.env.NEXT_PUBLIC_INVOICE_CONTRACT_ADDRESS;
  if (!contractAddress) throw new Error('NEXT_PUBLIC_INVOICE_CONTRACT_ADDRESS not set');

  return buildAndSubmit(contractAddress, 'mark_paid', [
    nativeToScVal(invoiceId, { type: 'string' })
  ]);
}

// ─── Balance ──────────────────────────────────────────────────────────────────

export async function getWalletBalance(): Promise<number> {
  const address = getConnectedAddress();
  if (!address) return 0;
  try {
    const res = await fetch(`${HORIZON_URL}/accounts/${address}`);
    if (!res.ok) return 0;
    const data = await res.json();
    const native = (data.balances as any[]).find((b: any) => b.asset_type === 'native');
    return native ? parseFloat(native.balance) : 0;
  } catch {
    return 0;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export function xlmToStroops(xlm: number): bigint {
  const [whole, frac = ''] = xlm.toString().split('.');
  const fracPadded = frac.slice(0, 7).padEnd(7, '0');
  return BigInt(whole) * 10_000_000n + BigInt(fracPadded);
}

export function stroopsToXlm(stroops: bigint | string): number {
  return Number(BigInt(stroops)) / 10_000_000;
}

export function stellarExplorerUrl(
  type: 'tx' | 'account' | 'contract',
  id: string,
  activeNetwork: StellarNetwork = NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
): string {
  const explorerNetwork = activeNetwork === 'mainnet' ? 'public' : 'testnet';
  return `https://stellar.expert/explorer/${explorerNetwork}/${type}/${id}`;
}
