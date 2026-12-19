# Contracts Reference

Function-level reference for the MarketPlace prediction-market contracts,
including access control. For the security assumptions behind these rules see
[`docs/security-model.md`](./security-model.md).

## Access control summary

| Function | Callable by | Notes |
| --- | --- | --- |
| `create_market` | Anyone (creator) | Validates parameters; creator recorded. |
| `place_bet` | Anyone (bettor) | Reverts on resolved/cancelled markets. |
| `resolve_market` | Registered oracle, or creator for creator-resolved markets | Single-shot; bounded to allowed outcomes. |
| `claim_winnings` | Bettor with a winning bet | Reverts on double claim. |
| `claim_refund` | Bettor on a cancelled market | Reverts on double claim. |
| `set_fee` | Admin | Bounded by `MAX_FEE_BPS`. |
| `set_oracle` | Admin | Affects unresolved markets only. |
| `pause` / `unpause` | Admin | Halts new activity; existing claims remain available. |
| `migrate` | Admin | Storage-version upgrade hook. |

## Functions

### `create_market`

Creates a new market with the given parameters. Open to any caller; the caller
becomes the creator. Parameters are validated and immutable after creation.

### `place_bet`

Records a bettor's stake on an outcome. Open to any caller. Reverts if the
market is resolved, cancelled, or paused.

### `resolve_market`

Sets the winning outcome. Callable by the registered oracle, or by the creator
for creator-resolved markets before the resolution deadline. Reverts if the
market is already resolved or the outcome is not in the allowed set.

### `claim_winnings` / `claim_refund`

Pays out a bettor's winnings or refund. Callable only by the bettor who holds
the bet. Reverts on a second claim for the same bet.

### `set_fee`

Admin-only. Sets the protocol fee in basis points; reverts if above
`MAX_FEE_BPS`.

### `set_oracle`

Admin-only. Rotates the oracle address; only affects markets not yet resolved.

### `pause` / `unpause`

Admin-only. Pauses new activity. Existing claims remain available so users can
always exit.

### `migrate`

Admin-only. Applies storage migrations when the stored version is behind the
current version.

## Event reference

Compact index of every event emitted by the factory, market and treasury
contracts. Topic tuples are listed in order (the event symbol first, followed
by any indexed id). Data tuples are listed in field order with their Soroban
types. Representative payloads are shown as JSON-like tuples.

The shared parser in `contracts/shared/src/event_parser.rs` accepts both the
current **versioned** payloads and the **legacy** shapes listed below; the
emitters live in `contracts/shared/src/events.rs`. Anything the parser accepts
is covered here.

### Factory events

| Event | Topics (order) | Data (field order, types) | Shape | Representative payload |
| --- | --- | --- | --- | --- |
| `mkt_new` | `(Symbol("mkt_new"), Address(creator))` | `(u64 market_id, u64 deadline, i128 min_stake, Vec<Symbol> outcomes)` | Versioned | `(1, 1735689600, 1000000, ["Yes", "No"])` |
| `mkt_new` (legacy) | `(Symbol("mkt_new"), Address(creator))` | `(u64 market_id, u64 deadline, Vec<Symbol> outcomes)` | Legacy | `(1, 1735689600, ["Yes", "No"])` |

### Market events

| Event | Topics (order) | Data (field order, types) | Shape | Representative payload |
| --- | --- | --- | --- | --- |
| `bet` | `(Symbol("bet"), u64 market_id, Address(bettor))` | `(u32 outcome, i128 amount)` | Versioned | `(0, 5000000)` |
| `bet` (legacy) | `(Symbol("bet"), u64 market_id, Address(bettor))` | `(i128 amount)` | Legacy | `(5000000)` |
| `resolved` | `(Symbol("resolved"), u64 market_id)` | `(u32 winning_outcome)` | Versioned | `(1)` |
| `resolved` (legacy) | `(Symbol("resolved"), u64 market_id)` | `(Symbol winning_outcome)` | Legacy | `("Yes")` |
| `claimed` | `(Symbol("claimed"), u64 market_id, Address(bettor))` | `(i128 payout)` | Versioned | `(7500000)` |
| `refunded` | `(Symbol("refunded"), u64 market_id, Address(bettor))` | `(i128 amount)` | Versioned | `(5000000)` |
| `cancelled` | `(Symbol("cancelled"), u64 market_id)` | `()` | Versioned | `()` |
| `paused` | `(Symbol("paused"))` | `(bool paused)` | Versioned | `(true)` |
| `fee_set` | `(Symbol("fee_set"))` | `(u32 fee_bps)` | Versioned | `(250)` |
| `oracle_set` | `(Symbol("oracle_set"))` | `(Address oracle)` | Versioned | `("GABC...")` |

### Treasury events

| Event | Topics (order) | Data (field order, types) | Shape | Representative payload |
| --- | --- | --- | --- | --- |
| `fee_coll` | `(Symbol("fee_coll"), u64 market_id)` | `(i128 amount)` | Versioned | `(250000)` |
| `fee_coll` (legacy) | `(Symbol("fee_coll"), u64 market_id)` | `(u64 amount)` | Legacy | `(250000)` |
| `wdrawn` | `(Symbol("wdrawn"), Address(recipient))` | `(i128 amount)` | Versioned | `(1000000)` |
| `escrow` | `(Symbol("escrow"), u64 market_id)` | `(i128 amount)` | Versioned | `(5000000)` |
| `escrow_rel` | `(Symbol("escrow_rel"), u64 market_id)` | `(i128 amount)` | Versioned | `(5000000)` |

### Parser compatibility notes

- **Versioned** payloads are the current shapes emitted by
  `contracts/shared/src/events.rs`; they carry the full field set shown above.
- **Legacy** payloads are shorter shapes still accepted by the `parse_*`
  functions in `contracts/shared/src/event_parser.rs` for events emitted by
  earlier contract versions. Consumers should handle both shapes.
- Unknown event symbols or malformed tuples are rejected by the parser.
=======
