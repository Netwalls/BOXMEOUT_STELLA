# BOXMEOUT Smart Contracts

This directory contains the core smart contracts for the BOXMEOUT boxing prediction market on Stellar/Soroban.

## Development

Build artifacts in `contracts/target/` are not tracked in git.

```bash
cargo test                 # run all contract tests
stellar contract build     # optimised wasm build (same as CI)
```

### Test snapshots

Soroban writes `test_snapshots/**/*.json` files whenever `cargo test` runs. These
are generated output, so they are **not tracked in git**: the pattern
`contracts/**/test_snapshots/` is in the root `.gitignore`, and the previously
committed files were removed. Do not `git add` them; `cargo test` recreates them
locally and CI regenerates them on every run, so no snapshot diff is expected in a PR.

### Coverage

CI runs [`cargo llvm-cov`](https://github.com/taiki-e/cargo-llvm-cov), uploads an
`contracts-lcov` artifact (`lcov.info`) and posts a summary to the job summary.
To run it locally:

```bash
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov
cd contracts
cargo llvm-cov --workspace --summary-only                  # terminal summary
cargo llvm-cov --workspace --lcov --output-path lcov.info  # lcov report
cargo llvm-cov --workspace --html --open                   # browsable HTML report
```

### Wasm size limit

CI fails if any optimised `.wasm` exceeds `MAX_WASM_SIZE_BYTES` (65,536 bytes, the
Soroban contract code size limit), configured in `.github/workflows/contracts-ci.yml`.

### Reproducible wasm builds

CI builds the contracts with `--locked` inside a pinned toolchain, builds them
twice and fails if the two sets of hashes differ. On `main` the optimised
`.wasm` files and a `SHA256SUMS` file are uploaded as the `contracts-wasm`
workflow artifact; on a tagged release they are attached to the GitHub release.

To rebuild locally and confirm a deployed contract matches the source at a
given commit:

```bash
# 1. Check out the exact commit that was deployed
git checkout <commit-sha>

# 2. Build with the same pinned toolchain and locked dependencies
cd contracts
cargo build --locked --target wasm32-unknown-unknown --release

# 3. Hash the optimised wasm and compare with the published SHA256SUMS
sha256sum target/wasm32-unknown-unknown/release/*.wasm

# 4. Compare against the on-chain wasm hash
stellar contract fetch --id <CONTRACT_ID> --network <NETWORK> --out onchain.wasm
sha256sum onchain.wasm
```

The hash from step 3 must match the entry in the release's `SHA256SUMS` file,
and the hash from step 4 must match the same value. If they differ, the deployed
contract was not built from that commit.

### Offline verification of released artifacts

Operators who have already downloaded a release do not need to rebuild anything
or run a deployment to check integrity. Every release ships the optimised
`.wasm` files together with a `SHA256SUMS` file listing the expected digest of
each artifact. Verification is a purely local, offline operation.

**Expected artifact set.** A release contains one optimised wasm per contract
(`market.wasm`, `market_factory.wasm`, `treasury.wasm`) plus `SHA256SUMS`. The
`SHA256SUMS` file has one line per wasm in standard `sha256sum` format:

```
<sha256>  market.wasm
<sha256>  market_factory.wasm
<sha256>  treasury.wasm
```

**Verify a downloaded release.** Put the wasm files and `SHA256SUMS` in the same
directory and run the check from that directory:

```bash
# Valid case: every artifact matches its checksum (exit code 0)
sha256sum --check --strict SHA256SUMS

# Missing case: a wasm file was not downloaded (non-zero exit, "No such file")
sha256sum --check --strict SHA256SUMS

# Modified case: a wasm file was tampered with or corrupted (non-zero exit,
# "FAILED" for the affected entry)
sha256sum --check --strict SHA256SUMS
```

`--strict` makes `sha256sum` fail on malformed lines as well as mismatches, so a
non-zero exit code means the artifact set must not be trusted. Re-download the
affected files from the release and re-run the check.

**Repeatable check.** The same verification is automated in CI by
`.github/workflows/contracts-ci.yml`, which runs a dedicated artifact
verification job against local fixtures covering the valid, missing and modified
cases. Run it locally before publishing a release:

```bash
# From the repository root, after building the optimised wasm artifacts
cd contracts
sha256sum target/wasm32-unknown-unknown/release/*.wasm > SHA256SUMS
sha256sum --check --strict SHA256SUMS
```

The CI job fails if any of the three cases does not behave as expected, so a
green run confirms both the checksum file format and the verification procedure
documented above.

## Contracts

### Treasury
Manages accumulated protocol fees and implements fee collection/withdrawal logic.

**Key Methods:**
- `initialize(admin, factory, token)` - One-time setup
- `set_fee_bps(admin, fee_bps)` - Update protocol fee rate (admin-only)
- `deposit_fees(market_id, amount)` - Receive fees from markets
- `withdraw_fees(admin, recipient, amount)` - Withdraw accrued fees
- `emergency_drain(admin, recipient)` - Emergency drain when paused
- `get_balance()` - Current escrow balance
- `get_fee_bps()` - Current fee rate
- `get_total_fees_earned()` - Lifetime fees
- `get_withdrawal_log()` - Last 50 withdrawals (ring buffer; events hold the full history)

### Market
Manages individual boxing prediction markets, bet placement, and claim resolution.

**Key Methods:**
- `initialize(...)` - Create a new market
- `place_bet(bettor, side, amount)` - Place a bet on a fighter
- `lock_market(oracle)` - Close market to new bets
- `resolve_market(oracle, outcome)` - Set final outcome
- `claim_winnings(bettor, bet_id)` - Claim winnings or refund

### MarketFactory
Deploys new Market contracts and manages protocol configuration.

**Key Methods:**
- `initialize(admin, treasury, oracle)` - Setup factory
- `create_market(...)` - Deploy a new market contract
- `get_config()` - Return current protocol config
- `update_config(admin, ...)` - Update protocol settings

### Shared
Common types, utilities, and constants used across contracts.

## CLI Cookbook

For verified `stellar contract invoke` examples covering every public entrypoint
of the factory, market and treasury (including how to pass `Bytes` ids,
`Address`, enums such as `Outcome`/`BetSide` and `Option` values), see
[`docs/contracts-cli.md`](../docs/contracts-cli.md).

## Using the contract bindings from Node

Backend scripts (indexers, settlement jobs, admin tooling) can call the
contracts without a browser wallet by importing the generated contract
bindings and talking to Soroban RPC directly.

The example below is a read-only query against a placeholder contract address.
It shows typed argument construction (a `Bytes` market id and an `i128`
amount) and how integers are handled.

```js
// backend/query-market.mjs
import { Contract, Networks, TransactionBuilder, BASE_FEE, rpc, scValToNative } from '@stellar/stellar-sdk';
import { Client as FactoryClient } from './bindings/factory.js'; // generated bindings

// Placeholder addresses — replace with your deployed ids.
const RPC_URL = 'https://soroban-testnet.stellar.org';
const FACTORY_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const MARKET_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4';

const server = new rpc.Server(RPC_URL);

// Typed argument construction: Bytes ids are passed as Buffers/Uint8Arrays,
// addresses as strings, and i128/u64 values as BigInt.
const marketId = Buffer.from('market-001', 'utf8'); // Bytes
const amount = 1_000_000n;                          // i128, in stroops (1 XLM = 10_000_000n)

const factory = new FactoryClient({
  contractId: FACTORY_ID,
  networkPassphrase: Networks.TESTNET,
  rpcUrl: RPC_URL,
});

// Read-only query — no signing key required.
const market = await factory.get_market_info({ market_id: marketId });
console.log('market:', market);

// Integer handling: i128/u64 come back as BigInt (or string for very large
// values). Keep them as BigInt/string end-to-end; never coerce to Number.
const poolA = BigInt(market.pool_a);
const poolB = BigInt(market.pool_b);
console.log(`pool A: ${poolA} stroops, pool B: ${poolB} stroops`);
console.log(`total: ${(poolA + poolB) / 10_000_000n} XLM`);
```

### Integer handling notes

- **Stroops**: all token amounts are `i128` in stroops (`1 XLM = 10_000_000`).
- **BigInt**: `i128` and `u64` values are represented as `BigInt` in JS. Pass
  them as `BigInt` literals (`1_000_000n`) when constructing arguments and keep
  them as `BigInt`/`string` when reading results — converting to `Number` loses
  precision above `2^53 - 1`.
- **Bytes**: `Bytes` ids (market ids, bet ids) are passed as `Buffer` or
  `Uint8Array` and returned as `Buffer`/`Uint8Array`; decode with `.toString('utf8')`
  or `.toString('hex')` as appropriate.
- **Addresses**: `Address` values are passed and returned as Stellar `G...`/`C...`
  strings.

### Example smoke check

The example ships with a smoke check that runs the script against a **mocked
RPC** (no network access or funded account required) and asserts the typed
arguments and integer handling behave as documented. It runs on the supported
Node version (Node 20 LTS, matching CI):

```bash
node --test backend/query-market.smoke.test.mjs
```

The smoke check stubs `rpc.Server` so `get_market_info` returns a fixture
`Market` struct, then verifies the `Bytes` market id and `i128` pool values are
handled as `Buffer` and `BigInt` respectively.

## Events Reference

### market_created
Emitted when a new market contract is initialized.

**Topics:**
- `Symbol("market_created")` - Event name
- `Bytes` - Market ID

**Data:**
- Full `Market` struct with all fields:
  - `market_id: Bytes` - Unique market identifier
  - `fighter_a: Fighter` - First fighter details (name, record, nationality, weight_class)
  - `fighter_b: Fighter` - Second fighter details
  - `scheduled_at: u64` - Unix timestamp of scheduled fight time
  - `betting_ends_at: u64` - Unix timestamp after which no bets accepted
  - `created_at: u64` - Timestamp when market was created
  - `created_by: Address` - Factory address that created this market
  - `status: MarketStatus` - Market status (Open)
  - `pool_a: i128` - Total bets on fighter A (0 at creation)
  - `pool_b: i128` - Total bets on fighter B (0 at creation)
  - `total_pool: i128` - Total pool size (0 at creation)
  - `protocol_fee_bp: u32` - Protocol fee in basis points
  - `oracle_address: Address` - Authorized oracle for resolution
  - `outcome: Option<Outcome>` - Final outcome (None at creation)
  - `fee_collector_address: Address` - Recipient of protocol fees
  - `resolved_at: u64` - Timestamp when resolved (0 at creation)
  - `dispute_window_sec: u64` - Duration of dispute period

### fee_deposited
Emitted when a market deposits accumulated protocol fees into treasury
(via `shared::events::emit_fee_deposited`).

**Topics:**
- `Symbol("fee_deposited")` - Event name

**Data:**
- `Address` - Market address depositing fees
- `Address` - Token address
- `i128` - Amount deposited (stroops)

### FeeBpsUpdated
Emitted when the treasury admin updates the protocol fee rate.

**Topics:**
- `Symbol("FeeBpsUpdated")` - Event name

**Data:**
- `u32` - New fee rate in basis points

### fee_withdrawn
Emitted when fees are withdrawn from the treasury
(via `shared::events::emit_fee_withdrawn`).

**Topics:**
- `Symbol("fee_withdrawn")` - Event name

**Data:**
- `Address` - Token withdrawn
- `i128` - Amount withdrawn (stroops)
- `Address` - Recipient of withdrawn fees

### emergency_drain
Emitted when the treasury is drained during a protocol pause
(via `shared::events::emit_emergency_drain`).

**Topics:**
- `Symbol("emergency_drain")` - Event name

**Data:**
- `Address` - Token drained
- `i128` - Total amount drained (stroops)
- `Address` - Admin executing the drain

### BetPlaced
Emitted when a bettor places a bet on a market.

**Topics:**
- `Symbol("bet_placed")` - Event name
- `Bytes` - Market ID

**Data:**
- `BetPlacedEvent` struct containing:
  - `bet_id: Bytes` - Unique bet identifier
  - `market_id: Bytes` - Market identifier
  - `bettor: Address` - Address that placed the bet
  - `side: BetSide` - Fighter chosen (FighterA or FighterB)
  - `amount: i128` - Bet amount in stroops
  - `placed_at: u64` - Timestamp of bet placement

## Storage, TTL and Upgrades

All three contracts keep every key in **persistent** storage and none extends
TTLs explicitly, so entries expire to the archive after the network's minimum
persistent TTL from their last write and must be restored before use. The full
per-contract key tables (key, value type, storage class, TTL), the TTL strategy
and operator guidance are in [`docs/contracts.md` → Storage Layout](../docs/contracts.md#storage-layout).

### Market Storage (summary)
| Key | Type | Class |
|---|---|---|
| `DataKey::MarketInfo` | `Market` | persistent |
| `DataKey::Factory` | `Address` | persistent |
| `DataKey::Bet(bet_id)` | `Bet` | persistent |
| `DataKey::BetsByAddr(address)` | `Vec<Bytes>` | persistent |
| `DataKey::Claimed(bet_id)` | `bool` | persistent |
| `DataKey::DisputeRaised` | `bool` | persistent |
| `DataKey::DisputeReason` | `Bytes` (≤ 256 bytes) | persistent |
| `"BET_COUNT"` | `u64` | persistent |

### Treasury Storage (summary)
| Key | Type | Class |
|---|---|---|
| `"ADMIN"` / `"FACTORY"` / `"TOKEN"` / `"FEE_RECIPIENT"` | `Address` | persistent |
| `"FEE_BPS"` | `u32` | persistent |
| `"BALANCE"` / `"TOTAL_FEES"` | `i128` | persistent |
| `"WITHDRAWAL_LOG"` | `Vec<(Address, i128, u64)>` | persistent |

### MarketFactory Storage (summary)
| Key | Type | Class |
|---|---|---|
| `"ADMIN"` / `"TREASURY"` | `Address` | persistent |
| `"MARKET_WASM_HASH"` | `BytesN<32>` | persistent |
| `"PAUSED"` | `bool` | persistent |
| `"MARKET_COUNT"` | `u64` | persistent |
| `"MARKET_MAP"` | `Map<Bytes, MarketInfo>` | persistent |
| `"ALL_MARKETS"` | `Vec<Bytes>` | persistent |

### Upgrading the Market wasm

`MarketFactory::upgrade_market_wasm` only changes the wasm hash used by future
`create_market` calls. **Already-deployed markets keep their original code and
storage**; there is no migration path through the factory. See
[`docs/contracts.md` → Upgrade Policy](../docs/contracts.md#upgrade-policy).

### Event topics

Canonical event topics and the legacy topics still emitted until C-60/C-61
land are listed in [`docs/contracts.md` → Event Topics](../docs/contracts.md#event-topics).

## Error Handling

### Common Panics

**Authorization:**
- `"not admin"` - Caller is not the stored admin address
- `"unauthorized: caller is not a registered market"` - Market not registered in factory
- `"not initialized"` - Contract called before initialization

**State Validation:**
- `"already initialized"` - Initialize called more than once
- `"amount exceeds balance"` - Withdrawal exceeds available balance
- `"fee_bps exceeds ceiling"` - Fee rate > 10000 basis points (100%)
- `"protocol is n

/* … truncated 1101 chars — edit only what you need near the top … */
