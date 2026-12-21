import type { Transaction, xdr } from "@stellar/stellar-sdk";
import { ContractErrorException, parseContractErrorCode } from "./errors";
import { NETWORK_PASSPHRASE, SOROBAN_RPC_URL, STELLAR_NETWORK } from "./config";

// The SDK is large; load it only when a transaction is actually built or decoded
// so pages that just read the network constants below don't ship it.
const loadSdk = (): Promise<typeof import("@stellar/stellar-sdk")> =>
  import("@stellar/stellar-sdk");

// ─── CONFIG ───────────────────────────────────────────────────────────────────

/**
 * The Stellar network this app is configured to operate against.
 * Single source of truth for the configured network name. Normalized to
 * lowercase so case-sensitive comparisons (e.g. against Freighter's network
 * string) don't trigger a false mismatch banner.
 */
export const NETWORK = STELLAR_NETWORK.toLowerCase();

/**
 * The Stellar network passphrase this app is configured to operate against.
 * Wallet network mismatches are detected by comparing against this passphrase.
 * Read from `lib/config.ts`, which derives it from the network when not set.
 */
export { NETWORK_PASSPHRASE };

export const NETWORK_NAME = NETWORK;

/**
 * Compares two network names case-insensitively.
 * Returns true when both refer to the same network regardless of casing.
 */
export function isSameNetwork(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }

  return a.toLowerCase() === b.toLowerCase();
}

export { SOROBAN_RPC_URL };

/**
 * How long a built transaction stays valid, in seconds. Kept short so a signed
 * XDR that is logged, copied or left in a wallet popup cannot be submitted much
 * later against stale market state.
 */
export const TX_TIMEOUT_SECONDS = 120;

/** User-facing message for a transaction that expired before it was submitted. */
export const TX_EXPIRED_MESSAGE =
  "This transaction expired before it was submitted. Please try again.";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);

/**
 * Decides whether the Soroban RPC client may use plain HTTP for `url`.
 * Plain HTTP is allowed only for localhost/127.0.0.1 outside production and
 * off mainnet. Any other non-HTTPS URL throws, so transactions cannot be sent
 * unencrypted by a misconfigured environment variable.
 */
export function allowHttpForRpc(
  url: string,
  options: { production?: boolean; network?: string } = {}
): boolean {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const network = (options.network ?? NETWORK).toLowerCase();
  const parsed = new URL(url);

  if (parsed.protocol === "https:") {
    return false;
  }

  const isLocalDevelopment =
    parsed.protocol === "http:" &&
    LOCAL_HOSTNAMES.has(parsed.hostname) &&
    !production &&
    network !== "mainnet";

  if (isLocalDevelopment) {
    return true;
  }

  throw new Error(`Insecure Soroban RPC URL rejected (HTTPS required): ${url}`);
}

/** Options for `new rpc.Server`, validated against the configured RPC URL. */
function rpcServerOptions(): { allowHttp: boolean } {
  return { allowHttp: allowHttpForRpc(SOROBAN_RPC_URL) };
}

/**
 * Base URL for the stellar.expert explorer, derived from the configured network.
 * Used to link a transaction hash to its on-chain record.
 */
export const STELLAR_EXPERT_BASE_URL =
  NETWORK_NAME.toUpperCase() === "PUBLIC" || NETWORK_NAME.toUpperCase() === "MAINNET"
    ? "https://stellar.expert/explorer/public"
    : "https://stellar.expert/explorer/testnet";

/**
 * Builds a stellar.expert URL for a given transaction hash.
 */
export function stellarExpertTxUrl(txHash: string): string {
  return `${STELLAR_EXPERT_BASE_URL}/tx/${txHash}`;
}

/** A Stellar transaction hash: 32 bytes as 64 hex characters. */
const TX_HASH_RE = /^[0-9a-fA-F]{64}$/;

/** Reports whether `hash` looks like a valid Stellar transaction hash. */
export function isValidTxHash(hash: string | null | undefined): hash is string {
  return typeof hash === "string" && TX_HASH_RE.test(hash.trim());
}

/**
 * Explorer base URL for a network name. Mainnet ("mainnet"/"public") uses the
 * public explorer; testnet and futurenet get their own; anything else falls
 * back to testnet so a misconfiguration never points at real funds.
 */
export function explorerBaseUrl(network: string = NETWORK_NAME): string {
  switch (network.toLowerCase()) {
    case "mainnet":
    case "public":
      return "https://stellar.expert/explorer/public";
    case "futurenet":
      return "https://stellar.expert/explorer/futurenet";
    default:
      return "https://stellar.expert/explorer/testnet";
  }
}

/**
 * Network-aware explorer link for a settlement transaction. Returns `null`
 * when the hash is missing or malformed so callers can render a consistent
 * "unavailable" state instead of a broken link.
 */
export function settlementExplorerUrl(
  txHash: string | null | undefined,
  network: string = NETWORK_NAME
): string | null {
  if (!isValidTxHash(txHash)) return null;
  return `${explorerBaseUrl(network)}/tx/${txHash.trim().toLowerCase()}`;
}

/**
 * Builds a stellar.expert URL for a given contract address / ID.
 */
export function stellarExpertContractUrl(contractId: string): string {
  return `${STELLAR_EXPERT_BASE_URL}/contract/${contractId}`;
}

// ─── TYPES ────────────────────────────────────────────────────────────────────

/** A contract argument: an already-encoded ScVal, or a native value encoded by `toScVal`. */
export type SorobanArg = xdr.ScVal | string | number | bigint | boolean;

export interface SorobanInvokeParams {
  contractId: string;
  method: string;
  args: SorobanArg[];
  signerAddress: string;
}

export interface TransactionResult {
  txHash: string;
  ledger: number;
  returnValue: unknown;
}

/**
 * Lifecycle states reported while waiting for a transaction to confirm.
 * - `pending`: submitted, not yet included in a ledger
 * - `success`: included in a ledger and executed successfully
 * - `failed`: included in a ledger but execution failed
 * - `timeout`: not confirmed within the bounded wait window
 */
export type TransactionStatus = "pending" | "success" | "failed" | "timeout";

export interface TransactionStatusUpdate {
  status: TransactionStatus;
  txHash: string;
  ledger?: number;
  error?: string;
}

/**
 * Thrown when a transaction is not confirmed within the bounded timeout.
 * Carries the tx hash so callers can still surface an explorer link.
 */
export class TransactionTimeoutError extends Error {
  readonly txHash: string;

  constructor(txHash: string, timeoutMs: number) {
    super(`Transaction ${txHash} was not confirmed within ${timeoutMs}ms`);
    this.name = "TransactionTimeoutError";
    this.txHash = txHash;
  }
}

// ─── ERROR DECODING ───────────────────────────────────────────────────────────

/**
 * Decodes a raw Soroban host error into a friendly `ContractErrorException`.
 * Non-contract errors are returned unchanged so callers can rethrow them.
 */
function decodeContractError(error: unknown): unknown {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const code = parseContractErrorCode(raw);

  if (code !== null) {
    return new ContractErrorException(code);
  }

  return error;
}

/**
 * Reports whether the network rejected a transaction because its validity
 * window had already closed (`txTooLate`).
 */
function isTransactionTooLate(errorResult?: xdr.TransactionResult): boolean {
  return errorResult?.result().switch().name === "txTooLate";
}

/**
 * Extracts the raw error string from a failed simulation result.
 */
function simulationErrorText(simResult: unknown): string {
  const result = simResult as { error?: unknown };
  const err = result?.error;

  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") return JSON.stringify(err);

  return "Transaction simulation failed";
}

// ─── FUNCTIONS ────────────────────────────────────────────────────────────────

type StellarSdk = typeof import("@stellar/stellar-sdk");

/**
 * Converts a contract call argument into an ScVal. Values that are already
 * ScVals (for example a u64 built with an explicit type) pass through unchanged.
 */
function toScVal(sdk: StellarSdk, arg: SorobanArg): xdr.ScVal {
  if (arg instanceof sdk.xdr.ScVal) return arg;
  if (
    typeof arg === "string" &&
    (sdk.StrKey.isValidEd25519PublicKey(arg) || sdk.StrKey.isValidContract(arg))
  ) {
    return sdk.Address.fromString(arg).toScVal();
  }
  return sdk.nativeToScVal(arg);
}

/**
 * Encodes an unsigned 64-bit integer, such as a Unix timestamp in seconds, as a
 * u64 ScVal. Plain bigints default to i128, so contract arguments declared as u64
 * must be encoded with this helper.
 */
export async function toU64ScVal(value: bigint): Promise<xdr.ScVal> {
  const { nativeToScVal } = await loadSdk();

  return nativeToScVal(value, { type: "u64" });
}

/**
 * Builds a Soroban contract invocation XDR string ready for wallet signing.
 * Fetches the current account sequence number from Horizon.
 * Simulates the transaction via Soroban RPC to populate the auth footprint.
 */
export async function buildSorobanInvocation(params: SorobanInvokeParams): Promise<string> {
  const sdk = await loadSdk();
  const { Contract, rpc, TransactionBuilder } = sdk;

  if (!isValidContractAddress(params.contractId)) {
    throw new Error(`Invalid contract address: ${params.contractId}`);
  }

  const server = new rpc.Server(SOROBAN_RPC_URL, rpcServerOptions());

  const contract = new Contract(params.contractId);
  const operation = contract.call(params.method, ...params.args.map((arg) => toScVal(sdk, arg)));

  const account = await server.getAccount(params.signerAddress);

  const transaction = new TransactionBuilder(account, {
    networkPassphrase: NETWORK_PASSPHRASE,
    fee: "0",
  });

  transaction.addOperation(operation);
  transaction.setTimeout(TX_TIMEOUT_SECONDS);

  const tx = transaction.build();

  const simResult = await server.simulateTransaction(tx);

  if (SorobanRpc.Api.isSimulationSuccess(simResult)) {
    // assembleTransaction applies the simulated resource fee and footprint.
    // Left unsigned: the connected wallet signs the XDR returned here.
    return SorobanRpc.assembleTransaction(tx, simResult).build().toXDR();
  }

  throw decodeContractError(new Error(simulationErrorText(simResult)));
}

const TX_TIMEOUT_MS = 30_000;
const TX_INITIAL_DELAY_MS = 1_000;
const TX_MAX_DELAY_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Extracts the result code (e.g. `txBAD_SEQ`) from the TransactionResult XDR
 * returned by a rejected `sendTransaction` call.
 */
function decodeSendErrorResult(errorResult: unknown): string {
  try {
    const result = errorResult as { result: () => { switch: () => { name: string } } };

    return result.result().switch().name;
  } catch {
    return "unknown";
  }
}

/**
 * Submits a signed XDR transaction to Soroban RPC and waits for ledger confirmation.
 * - `TRY_AGAIN_LATER` is re-sent with exponential backoff until the timeout.
 * - `DUPLICATE` means the network already has the transaction, so it goes straight to polling.
 * - `ERROR` is decoded from `errorResult` and reported as a failure.
 * Polls `getTransaction` with exponential backoff, bounded to a 30s timeout. Transient
 * RPC errors during polling are tolerated until the timeout. Reports each state
 * transition (pending/success/failed/timeout) via `onStatus`.
 * Returns the TransactionResult containing txHash, ledger, and return value.
 */
export async function submitTransaction(
  signedXdr: string,
  onStatus?: (update: TransactionStatusUpdate) => void
): Promise<TransactionResult> {
  const { rpc, TransactionBuilder } = await loadSdk();
  const server = new rpc.Server(SOROBAN_RPC_URL, rpcServerOptions());

  const transaction = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE) as Transaction;

  const hash = transaction.hash();
  const txHash = hash.toString("hex");

  const submitStartedAt = Date.now();
  let delay = TX_INITIAL_DELAY_MS;
  let response = await server.sendTransaction(transaction);

  while (response.status === "TRY_AGAIN_LATER") {
    if (Date.now() - submitStartedAt >= TX_TIMEOUT_MS) {
      const error = "Transaction submission failed: RPC still busy (TRY_AGAIN_LATER)";
      onStatus?.({ status: "failed", txHash, error });
      throw decodeContractError(new Error(error));
    }

    await sleep(delay);
    delay = Math.min(delay * 2, TX_MAX_DELAY_MS);

    response = await server.sendTransaction(transaction);
  }

  if (response.status === "ERROR" && isTransactionTooLate(response.errorResult)) {
    onStatus?.({ status: "failed", txHash, error: TX_EXPIRED_MESSAGE });
    throw new Error(TX_EXPIRED_MESSAGE);
  }

  if (response.status === "ERROR") {
    const error = `Transaction submission failed: ${decodeSendErrorResult(response.errorResult)}`;
    onStatus?.({ status: "failed", txHash, error });
    throw decodeContractError(new Error(error));
  }

  if (response.status !== "PENDING" && response.status !== "DUPLICATE") {
    const error = `Transaction submission failed with status: ${response.status}`;
    onStatus?.({ status: "failed", txHash, error });
    throw decodeContractError(new Error(error));
  }

  onStatus?.({ status: "pending", txHash });

  const pollStartedAt = Date.now();
  delay = TX_INITIAL_DELAY_MS;

  let result;

  for (;;) {
    try {
      result = await server.getTransaction(hash.toString("hex"));
    } catch {
      // A transient RPC error (network blip) must not abort the wait; keep polling until the timeout.
      result = undefined;
    }

    if (result && result.status !== "NOT_FOUND") {
      break;
    }

    if (Date.now() - pollStartedAt >= TX_TIMEOUT_MS) {
      onStatus?.({ status: "timeout", txHash });
      throw new TransactionTimeoutError(txHash, TX_TIMEOUT_MS);
    }

    await sleep(delay);
    delay = Math.min(delay * 2, TX_MAX_DELAY_MS);
  }

  if (result.status !== "SUCCESS") {
    const error = `Transaction failed with status: ${result.status}`;
    onStatus?.({ status: "failed", txHash, error });
    throw decodeContractError(new Error(error));
  }

  onStatus?.({ status: "success", txHash, ledger: result.ledger });

  return {
    txHash,
    ledger: result.ledger,
    returnValue: result.returnValue,
  };
}

/**
 * Decodes a Soroban return value (ScVal) into a plain JavaScript value.
 * Handles i128, Bytes, Address, Vec, Map, and Option types.
 */
export async function decodeScVal(scVal: unknown): Promise<unknown> {
  if (!scVal) {
    return scVal;
  }

  const { scValToNative } = await loadSdk();

  try {
    return scValToNative(scVal as xdr.ScVal);
  } catch (error) {
    if (error instanceof Error && error.message.includes("LedgerKey")) {
      return null;
    }

    if (error instanceof Error && error.message.includes("None")) {
      return null;
    }

    console.error("Error decoding ScVal:", error);
    throw error;
  }
}

// ─── SCVAL ARGUMENT HELPERS ───────────────────────────────────────────────────
// Each helper states the Soroban type explicitly, so no value is guessed at
// runtime. They are async because the SDK is loaded lazily.

/** Soroban `i128`. Keeps amounts above Number.MAX_SAFE_INTEGER exact. */
export async function i128(value: bigint): Promise<xdr.ScVal> {
  const { nativeToScVal } = await loadSdk();

  return nativeToScVal(value, { type: "i128" });
}

/** Soroban `u64`. */
export async function u64(value: bigint): Promise<xdr.ScVal> {
  const { nativeToScVal } = await loadSdk();

  return nativeToScVal(value, { type: "u64" });
}

/** Soroban `u32`. */
export async function u32(value: number): Promise<xdr.ScVal> {
  const { nativeToScVal } = await loadSdk();

  return nativeToScVal(value, { type: "u32" });
}

/** Soroban `Address` from a G… account or C… contract strkey. */
export async function address(strkey: string): Promise<xdr.ScVal> {
  const { Address } = await loadSdk();

  return new Address(strkey).toScVal();
}

/** Soroban `Bytes` from a hex string. Rejects odd length and non-hex characters. */
export async function bytes(hex: string): Promise<xdr.ScVal> {
  if (!/^([0-9a-fA-F]{2})*$/.test(hex)) {
    throw new TypeError("bytes() expects an even-length hex string");
  }

  const { xdr } = await loadSdk();

  return xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));
}

/** Soroban `Symbol`. */
export async function sym(value: string): Promise<xdr.ScVal> {
  const { nativeToScVal } = await loadSdk();

  return nativeToScVal(value, { type: "symbol" });
}

/** Soroban `String`. */
export async function str(value: string): Promise<xdr.ScVal> {
  const { nativeToScVal } = await loadSdk();

  return nativeToScVal(value, { type: "string" });
}

const STROOPS_PER_XLM = 10_000_000n;
const STELLAR_DECIMALS = 7;
const I128_MAX = 2n ** 127n - 1n;

/**
 * Thrown by `xlmToStroops` when user input cannot be converted exactly.
 * `reason` lets callers pick a message without parsing the text.
 */
export class InvalidAmountError extends Error {
  readonly reason: "empty" | "negative" | "non-numeric" | "over-precision" | "out-of-range";

  constructor(reason: InvalidAmountError["reason"], message: string) {
    super(message);
    this.name = "InvalidAmountError";
    this.reason = reason;
  }
}

/**
 * Converts a XLM amount in stroops (bigint) to an exact decimal string.
 * Uses BigInt arithmetic only, so no float artefacts appear.
 * e.g. 10_000_000n -> "1", 1n -> "0.0000001", -15_000_000n -> "-1.5"
 */
export function stroopsToXlm(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const magnitude = stroops < 0n ? -stroops : stroops;
  const whole = magnitude / STROOPS_PER_XLM;
  const fraction = (magnitude % STROOPS_PER_XLM)
    .toString()
    .padStart(STELLAR_DECIMALS, "0")
    .replace(/0+$/, "");

  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * Converts a human-readable XLM string to stroops (bigint), exactly.
 * e.g. "1.5" -> 15_000_000n
 * Throws `InvalidAmountError` for empty, negative, non-numeric, over-precise
 * (more than 7 significant decimals) or out-of-range input.
 */
export function xlmToStroops(xlm: string): bigint {
  const input = xlm.trim();

  if (input === "") {
    throw new InvalidAmountError("empty", "Amount is required");
  }

  if (input.startsWith("-")) {
    throw new InvalidAmountError("negative", "Amount cannot be negative");
  }

  if (!/^(\d+\.?\d*|\.\d+)$/.test(input)) {
    throw new InvalidAmountError("non-numeric", `"${input}" is not a valid amount`);
  }

  const [whole, fraction = ""] = input.split(".");

  if (/[1-9]/.test(fraction.slice(STELLAR_DECIMALS))) {
    throw new InvalidAmountError(
      "over-precision",
      `Amount supports at most ${STELLAR_DECIMALS} decimal places`
    );
  }

  const stroops =
    BigInt(whole || "0") * STROOPS_PER_XLM +
    BigInt(fraction.slice(0, STELLAR_DECIMALS).padEnd(STELLAR_DECIMALS, "0"));

  if (stroops > I128_MAX) {
    throw new InvalidAmountError("out-of-range", "Amount is too large");
  }

  return stroops;
}

/**
 * Truncates a Stellar address for display.
 * e.g. "GABCDEF...WXYZ" (first 6 + last 4 chars)
 */
export function truncateAddress(address: string): string {
  if (!address || address.length <= 10) {
    return address;
  }

  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}
