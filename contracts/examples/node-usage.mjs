// contracts/examples/node-usage.mjs
//
// Node-friendly usage example for the generated contract bindings.
//
// This script demonstrates how to use the release bindings from a backend
// script (no browser wallet required):
//   1. Typed argument construction (addresses, integers, strings).
//   2. Integer handling (i128/u64 values as BigInt, never as JS numbers).
//   3. A read-only query against a placeholder contract address.
//
// Run directly:
//   node contracts/examples/node-usage.mjs
//
// Or import the exported helpers from your own script / smoke test:
//   import { runExample, buildQueryArgs, PLACEHOLDER_CONTRACT_ID } from './node-usage.mjs';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Placeholder contract address. Replace with your deployed contract ID.
 * This is a syntactically valid Stellar contract ID (C... StrKey) used only
 * for demonstration purposes.
 */
export const PLACEHOLDER_CONTRACT_ID =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

/**
 * Placeholder RPC URL. Replace with your network's Soroban RPC endpoint.
 */
export const PLACEHOLDER_RPC_URL = 'https://soroban-testnet.stellar.org';

/**
 * Placeholder account address used as a typed argument.
 */
export const PLACEHOLDER_ACCOUNT_ID =
  'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/**
 * Build the typed arguments for a read-only `balance` query.
 *
 * The generated bindings expect arguments in the order and types declared by
 * the contract. Integers are passed as `BigInt` so that values larger than
 * `Number.MAX_SAFE_INTEGER` (e.g. i128 balances) are handled losslessly.
 *
 * @param {string} accountId - Stellar account address (G...).
 * @param {bigint|number|string} amount - Integer amount, converted to BigInt.
 * @returns {Array<{type: string, value: unknown}>} Typed argument list.
 */
export function buildQueryArgs(accountId, amount) {
  if (typeof accountId !== 'string' || !accountId.startsWith('G')) {
    throw new TypeError('accountId must be a Stellar account address (G...)');
  }

  // Integer handling: always normalize to BigInt. Never use JS `number` for
  // contract integers, since i128/u64 values can exceed Number.MAX_SAFE_INTEGER.
  let amountBigInt;
  try {
    amountBigInt = BigInt(amount);
  } catch {
    throw new TypeError(`amount must be an integer, received: ${String(amount)}`);
  }

  if (amountBigInt < 0n) {
    throw new RangeError('amount must be non-negative');
  }

  return [
    { type: 'address', value: accountId },
    { type: 'i128', value: amountBigInt },
  ];
}

/**
 * Perform a read-only query using the generated contract bindings.
 *
 * The `client` parameter is injected so that this example can be exercised
 * with a mocked RPC client in tests (see node-usage.smoke.mjs). In production
 * you would construct the client from the generated bindings, e.g.:
 *
 *   import { Client } from '../bindings/my-contract.js';
 *   const client = new Client({ contractId: PLACEHOLDER_CONTRACT_ID, rpcUrl: PLACEHOLDER_RPC_URL });
 *
 * @param {object} client - A client exposing `query(method, args)`.
 * @param {Array<{type: string, value: unknown}>} args - Typed arguments.
 * @returns {Promise<bigint>} The queried integer value as BigInt.
 */
export async function queryBalance(client, args) {
  if (!client || typeof client.query !== 'function') {
    throw new TypeError('client must expose a query(method, args) function');
  }

  const result = await client.query('balance', args);

  // Normalize the returned integer to BigInt for safe handling.
  if (typeof result === 'bigint') {
    return result;
  }
  if (typeof result === 'string' || typeof result === 'number') {
    return BigInt(result);
  }
  throw new TypeError(`Unexpected query result type: ${typeof result}`);
}

/**
 * Run the full example end-to-end.
 *
 * @param {object} [options]
 * @param {object} [options.client] - Optional injected client (for tests).
 * @param {string} [options.contractId] - Contract ID to query.
 * @param {string} [options.accountId] - Account address argument.
 * @param {bigint|number|string} [options.amount] - Integer argument.
 * @returns {Promise<{contractId: string, args: Array, balance: bigint}>}
 */
export async function runExample(options = {}) {
  const {
    client,
    contractId = PLACEHOLDER_CONTRACT_ID,
    accountId = PLACEHOLDER_ACCOUNT_ID,
    amount = 1_000_000_000_000_000_000n, // 1e18, exceeds Number.MAX_SAFE_INTEGER
  } = options;

  const args = buildQueryArgs(accountId, amount);

  // If no client is injected, attempt to load the generated bindings.
  let activeClient = client;
  if (!activeClient) {
    activeClient = await createDefaultClient(contractId);
  }

  const balance = await queryBalance(activeClient, args);

  return { contractId, args, balance };
}

/**
 * Attempt to construct a client from the generated bindings.
 * Falls back to a clear error if the bindings have not been generated yet.
 *
 * @param {string} contractId
 * @returns {Promise<object>}
 */
async function createDefaultClient(contractId) {
  const bindingsPath = resolve(__dirname, '../bindings/index.js');
  try {
    readFileSync(bindingsPath);
  } catch {
    throw new Error(
      'Generated contract bindings not found at contracts/bindings/index.js. ' +
        'Run the bindings generation step first, or inject a client via runExample({ client }).'
    );
  }

  const bindings = await import(bindingsPath);
  const Client = bindings.Client ?? bindings.default?.Client;
  if (typeof Client !== 'function') {
    throw new Error('Generated bindings do not export a Client constructor.');
  }

  return new Client({ contractId, rpcUrl: PLACEHOLDER_RPC_URL });
}

// Execute when run directly as a script.
const isMain = process.argv[1] && resolve(process.argv[1]) === __filename;
if (isMain) {
  runExample()
    .then(({ contractId, args, balance }) => {
      console.log('Contract:', contractId);
      console.log('Args:', args.map((a) => `${a.type}=${a.value.toString()}`).join(', '));
      console.log('Balance (i128):', balance.toString());
    })
    .catch((err) => {
      console.error('Example failed:', err.message);
      process.exitCode = 1;
    });
}