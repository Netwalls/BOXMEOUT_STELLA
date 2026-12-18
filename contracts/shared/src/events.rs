//! ============================================================
//! BOXMEOUT — Contract Events
//! All emitted events are defined here for consistency.
//! ============================================================

use soroban_sdk::{Address, Bytes, Env, String, Symbol, Vec};

use crate::types::{BetRecord, ClaimReceipt, Outcome};

/// Canonical representation for an optional event field.
///
/// Consumers must be able to distinguish between a field that was **omitted**
/// (absent from the event payload) and a field that was **present** with an
/// explicit zero or empty value (e.g. `0` amount, `""` string, empty `Bytes`).
///
/// The canonical encoding is a two-variant enum:
///
/// * `Absent` — the field was not supplied by the emitter. It must be encoded
///   as the unit variant (no payload) so decoders can detect omission.
/// * `Present(value)` — the field was supplied, even if `value` is zero, empty
///   or otherwise "falsy". Decoders must treat this as a distinct state from
///   `Absent`.
///
/// This preserves the existing distinctions between missing and present
/// optional values when decoding supported events: an omitted optional field
/// never collapses into a default/zero value, and an explicit zero or empty
/// value never collapses into an omitted field.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OptionalField<T> {
    /// The field was omitted from the event payload.
    Absent,
    /// The field was present with the given value (which may be zero/empty).
    Present(T),
}

impl<T> OptionalField<T> {
    /// Returns `true` when the field was omitted.
    pub fn is_absent(&self) -> bool {
        matches!(self, OptionalField::Absent)
    }

    /// Returns `true` when the field was present, even if its value is zero/empty.
    pub fn is_present(&self) -> bool {
        matches!(self, OptionalField::Present(_))
    }

    /// Returns a reference to the present value, if any.
    pub fn as_ref(&self) -> Option<&T> {
        match self {
            OptionalField::Absent => None,
            OptionalField::Present(v) => Some(v),
        }
    }
}

/// Canonical category for treasury movements, derived from emitted events.
///
/// Accounting reports use these categories to distinguish routine fee
/// distributions from emergency movements. Each category carries an explicit
/// token unit (the token contract address) so totals are never mixed across
/// tokens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TreasuryMovementCategory {
    /// Routine fee withdrawal (`fee_withdrawn` event).
    FeeWithdrawal,
    /// Emergency drain (`emergency_drain` event).
    EmergencyMovement,
}

/// Canonical, event-derived treasury movement record with explicit token units.
///
/// `token` is the explicit unit of `amount`; consumers must aggregate totals
/// per `(category, token)` pair rather than summing raw amounts across tokens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TreasuryMovement {
    /// Category distinguishing routine fee withdrawals from emergency movements.
    pub category: TreasuryMovementCategory,
    /// Token contract address — the explicit unit of `amount`.
    pub token: Address,
    /// Movement amount in the smallest unit of `token`.
    pub amount: i128,
}

/// Canonical event category for treasury movements.
///
/// Maps an event topic symbol to its canonical treasury movement category, or
/// `None` when the event is not a treasury movement.
pub fn treasury_movement_category(topic: &Symbol) -> Option<TreasuryMovementCategory> {
    if *topic == Symbol::new(&topic.env(), "fee_withdrawn") {
        Some(TreasuryMovementCategory::FeeWithdrawal)
    } else if *topic == Symbol::new(&topic.env(), "emergency_drain") {
        Some(TreasuryMovementCategory::EmergencyMovement)
    } else {
        None
    }
}

/// Emits a `market_created` event when a new market is deployed.
///
/// Topics: `(Symbol("market_created"), market_id: u64)`
/// Data:   `(contract_address: Address, match_id: String)`
pub fn emit_market_created(env: &Env, market_id: u64, contract_address: Address, match_id: String) {
    let topics = (Symbol::new(env, "market_created"), market_id);
    env.events().publish(topics, (contract_address, match_id));
}

/// Emits a `market_locked` event when betting is closed.
///
/// Topics: `(Symbol("market_locked"), market_id: u64)`
/// Data:   `locked_at: u64`
pub fn emit_market_locked(env: &Env, market_id: u64, locked_at: u64) {
    let topics = (Symbol::new(env, "market_locked"), market_id);
    env.events().publish(topics, locked_at);
}

/// Emits a `market_resolved` event when an oracle submits a final outcome.
///
/// Topics: `(Symbol("market_resolved"), market_id: u64)`
/// Data:   `(outcome: Outcome, resolution_time: u64)`
pub fn emit_market_resolved(env: &Env, market_id: u64, outcome: Outcome, resolution_time: u64) {
    let topics = (Symbol::new(env, "market_resolved"), market_id);
    env.events().publish(topics, (outcome, resolution_time));
}

/// Emits a `bet_placed` event when a bettor places a bet.
///
/// Topics: `(Symbol("bet_placed"), market_id: u64)`
/// Data:   `BetRecord`
pub fn emit_bet_placed(env: &Env, market_id: u64, bet: BetRecord) {
    let topics = (Symbol::new(env, "bet_placed"), market_id);
    env.events().publish(topics, bet);
}

/// Emits a `winnings_claimed` event when a winner claims their payout.
///
/// Topics: `(Symbol("winnings_claimed"), market_id: u64)`
/// Data:   `ClaimReceipt`
pub fn emit_winnings_claimed(env: &Env, market_id: u64, receipt: ClaimReceipt) {
    let topics = (Symbol::new(env, "winnings_claimed"), market_id);
    env.events().publish(topics, receipt);
}

/// Emits a `refund_claimed` event when a bettor claims a refund on a cancelled market.
///
/// Topics: `(Symbol("refund_claimed"), market_id: u64)`
/// Data:   `(bettor: Address, bet_id: Bytes, amount: i128)`
pub fn emit_refund_claimed(
    env: &Env,
    market_id: u64,
    bettor: Address,
    bet_id: Bytes,
    amount: i128,
) {
    let topics = (Symbol::new(env, "refund_claimed"), market_id);
    env.events().publish(topics, (bettor, bet_id, amount));
}

/// Emits a `market_cancelled` event when a market is cancelled.
///
/// Topics: `(Symbol("market_cancelled"), market_id: u64)`
/// Data:   `reason: String`
pub fn emit_market_cancelled(env: &Env, market_id: u64, reason: String) {
    let topics = (Symbol::new(env, "market_cancelled"), market_id);
    env.events().publish(topics, reason);
}

/// Emits a `market_disputed` event when a resolved market is placed under review.
///
/// Topics: `(Symbol("market_disputed"), market_id: u64)`
/// Data:   `reason: String`
pub fn emit_market_disputed(env: &Env, market_id: u64, reason: String) {
    let topics = (Symbol::new(env, "market_disputed"), market_id);
    env.events().publish(topics, reason);
}

/// Emits a `resolution_disputed` event when a resolution is disputed.
///
/// Topics: `(Symbol("resolution_disputed"), market_id: u64)`
/// Data:   `(disputer: Address, reason: Bytes)`
pub fn emit_resolution_disputed(env: &Env, market_id: u64, disputer: Address, reason: Bytes) {
    let topics = (Symbol::new(env, "resolution_disputed"), market_id);
    env.events().publish(topics, (disputer, reason));
}

/// Emits a `resolution_finalized` event once a resolution can no longer be disputed.
///
/// Topics: `(Symbol("resolution_finalized"), market_id: u64)`
/// Data:   `finalized_at: u64`
pub fn emit_resolution_finalized(env: &Env, market_id: u64, finalized_at: u64) {
    let topics = (Symbol::new(env, "resolution_finalized"), market_id);
    env.events().publish(topics, finalized_at);
}

/// Emits a `dispute_resolved` event when an admin finalises a disputed outcome.
///
/// Topics: `(Symbol("dispute_resolved"), market_id: u64)`
/// Data:   `final_outcome: Outcome`
pub fn emit_dispute_resolved(env: &Env, market_id: u64, final_outcome: Outcome) {
    let topics = (Symbol::new(env, "dispute_resolved"), market_id);
    env.events().publish(topics, final_outcome);
}

/// Emits an `admin_transferred` event when admin privileges change hands.
///
/// Topics: `(Symbol("admin_transferred"),)`
/// Data:   `(old_admin: Address, new_admin: Address)`
pub fn emit_admin_transferred(env: &Env, old_admin: Address, new_admin: Address) {
    let topics = (Symbol::new(env, "admin_transferred"),);
    env.events().publish(topics, (old_admin, new_admin));
}

/// Emits a `fee_deposited` event when a market deposits fees into the treasury.
///
/// Topics: `(Symbol("fee_deposited"),)`
/// Data:   `(market: Address, token: Address, amount: i128)`
pub fn emit_fee_deposited(env: &Env, market: Address, token: Address, amount: i128) {
    let topics = (Symbol::new(env, "fee_deposited"),);
    env.events().publish(topics, (market, token, amount));
}

/// Emits a `bet_deposited` event when a market escrows a bettor's stake in the treasury.
///
/// Topics: `(Symbol("bet_deposited"),)`
/// Data:   `(market: Address, bettor: Address, market_id: Bytes, amount: i128)`
pub fn emit_bet_deposited(
    env: &Env,
    market: Address,
    bettor: Address,
    market_id: Bytes,
    amount: i128,
) {
    let topics = (Symbol::new(env, "bet_deposited"),);
    env.events()
        .publish(topics, (market, bettor, market_id, amount));
}

/// Emits a `fee_withdrawn` event when the admin withdraws accumulated fees.
///
/// This is a routine fee distribution and is tracked under
/// [`TreasuryMovementCategory::FeeWithdrawal`], separately from emergency
/// movements. `token` is the explicit unit of `amount`.
///
/// Topics: `(Symbol("fee_withdrawn"),)`
/// Data:   `(token: Address, amount: i128, destination: Address)`
pub fn emit_fee_withdrawn(env: &Env, token: Address, amount: i128, destination: Address) {
    let topics = (Symbol::new(env, "fee_withdrawn"),);
    env.events().publish(topics, (token, amount, destination));
}

/// Emits an `emergency_drain` event when the admin drains all fees for a token.
///
/// This is an emergency movement and is tracked under
/// [`TreasuryMovementCategory::EmergencyMovement`], separately from routine
/// fee withdrawals. `token` is the explicit unit of `amount`.
///
/// Topics: `(Symbol("emergency_drain"),)`
/// Data:   `(token: Address, amount: i128, admin: Address)`
pub fn emit_emergency_drain(env: &Env, token: Address, amount: i128, admin: Address) {
    let topics = (Symbol::new(env, "emergency_drain"),);
    env.events().publish(topics, (token, amount, admin));
}

/// Emits a `fee_withdrawn` event with an optional `destination` field.
///
/// The `destination` is encoded using [`OptionalField`] so that an omitted
/// destination (`Absent`) is distinguishable from a present destination
/// (`Present(addr)`). This is the canonical representation for optional event
/// fields.
///
/// Topics: `(Symbol("fee_withdrawn"),)`
/// Data:   `(token, amount, OptionalField<Address>)`
pub fn emit_fee_withdrawn_optional(
    env: &Env,
    token: Address,
    amount: i128,
    destination: OptionalField<Address>,
) {
    let topics = (Symbol::new(env, "fee_withdrawn"),);
    env.events().publish(topics, (token, amount, destination));
}

/// Emits a `config_updated` event when a configuration parameter is changed.
///
/// Topics: `(Symbol("config_updated"),)`
/// Data:   `(param_name: String, new_value: i128)`
pub fn emit_config_updated(env: &Env, param_name: String, new_value: i128) {
    let topics = (Symbol::new(env, "config_updated"),);
    env.events().publish(topics, (param_name, new_value));
}

/// Emits a `daily_limit_updated` event when the treasury daily withdrawal limit changes.
///
/// Topics: `(Symbol("daily_limit_updated"),)`
/// Data:   `(old_limit: i128, new_limit: i128)`
pub fn emit_daily_limit_updated(env: &Env, old_limit: i128, new_limit: i128) {
    let topics = (Symbol::new(env, "daily_limit_updated"),);
    env.events().publish(topics, (old_limit, new_limit));
}

/// Emits a `conflicting_oracle_report` event when two oracles disagree on the outcome.
///
/// Topics: `(Symbol("conflicting_oracle_report"), market_id: u64)`
/// Data:   `oracle_address: Address`
pub fn emit_conflicting_oracle_report(env: &Env, market_id: u64, oracle_address: Address) {
    let topics = (Symbol::new(env, "conflicting_oracle_report"), market_id);
    env.events().publish(topics, oracle_address);
}

/// Emits an `oracle_added` event when an oracle is added to the factory whitelist.
///
/// Topics: `(Symbol("oracle_added"),)`
/// Data:   `oracle: Address`
pub fn emit_oracle_added(env: &Env, oracle: Address) {
    let topics = (Symbol::new(env, "oracle_added"),);
    env.events().publish(topics, oracle);
}

/// Emits an `oracle_removed` event when an oracle is removed from the factory whitelist.
///
/// Topics: `(Symbol("oracle_removed"),)`
/// Data:   `oracle: Address`
pub fn emit_oracle_removed(env: &Env, oracle: Address) {
    let topics = (Symbol::new(env, "oracle_removed"),);
    env.events().publish(topics, oracle);
}

/// Emits a `contract_upgraded` event when the Market wasm hash is changed.
///
/// Topics: `(Symbol("contract_upgraded"),)`
/// Data:   `new_wasm_hash: BytesN<32>`
pub fn emit_contract_upgraded(env: &Env, new_wasm_hash: soroban_sdk::BytesN<32>) {
    let topics = (Symbol::new(env, "contract_upgraded"),);
    env.events().publish(topics, new_wasm_hash);
}

/// Emits a `protocol_paused` event.
///
/// Topics: `(Symbol("protocol_paused"),)`
/// Data:   `()`
pub fn emit_protocol_paused(env: &Env) {
    let topics = (Symbol::new(env, "protocol_paused"),);
    env.events().publish(topics, ());
}

/// Emits a `protocol_unpaused` event.
///
/// Topics: `(Symbol("protocol_unpaused"),)`
/// Data:   `()`
pub fn emit_protocol_unpaused(env: &Env) {
    let topics = (Symbol::new(env, "protocol_unpaused"),);
    env.events().publish(topics, ());
}

/// Emits an `auto_refund` event when no one bet on the winning side.
///
/// Topics: `(Symbol("auto_refund"), market_id: u64)`
/// Data:   `outcome: Outcome`
pub fn emit_auto_refund(env: &Env, market_id: u64, outcome: Outcome) {
    let topics = (Symbol::new(env, "auto_refund"), market_id);
    env.events().publish(topics, outcome);
}

/// Emits an `all_winnings_claimed` event when claim_all completes.
///
/// Topics: `(Symbol("all_winnings_claimed"), market_id: u64)`
/// Data:   `(bettor: Address, claimed_ids: Vec<Bytes>, total: i128)`
pub fn emit_all_winnings_claimed(
    env: &Env,
    market_id: u64,
    bettor: Address,
    claimed_ids: Vec<Bytes>,
    total: i128,
) {
    let topics = (Symbol::new(env, "all_winnings_claimed"), market_id);
    env.events().publish(topics, (bettor, claimed_ids, total));
}

/// Emits a `dust_swept` event when sweep_dust moves rounding residue to treasury.
///
/// Note: the treasury contract publishes this event directly with the same
/// topic order and payload shape.
///
/// Topics: `(Symbol("dust_swept"), market_id: u64)`
/// Data:   `(dust_amount: i128, swept_at: u64)`
pub fn emit_dust_swept(env: &Env, market_id: u64, dust_amount: i128, swept_at: u64) {
    let topics = (Symbol::new(env, "dust_swept"), market_id);
    env.events().publish(topics, (dust_amount, swept_at));
}

/// Canonical event fixture scenarios shared across contract crates.
///
/// Each scenario emits a representative event with fixed, deterministic inputs
/// and exposes the expected canonical fields (event name, market id and payload
/// fields). Other crates and test suites should reuse these fixtures instead of
/// duplicating event scenarios, so intentional fixture updates are reviewed in
/// one place and cannot drift between crates.
///
/// Snapshot metadata (ledger sequence, timestamps, contract ids, etc.) is
/// intentionally excluded from the canonical fields so unrelated metadata
/// changes do not cause false positives.
#[cfg(test)]
pub mod canonical_event_fixtures {
    use soroban_sdk::{
        contract, contractimpl, testutils::Address as _, Address, Bytes, Env, String, Symbol,
        TryFromVal,
    };

    use crate::{
        events::*,
        test_utils::{event_at, event_count},
        types::{BetRecord, BetSide, ClaimReceipt, Outcome},
    };

    /// Minimal contract needed so `env.as_contract()` can record events.
    #[contract]
    struct FixtureDummy;
    #[contractimpl]
    impl FixtureDummy {}

    /// Creates a fresh environment and a registered contract id for fixtures.
    pub fn fixture_env() -> (Env, Address) {
        let env = Env::default();
        let id = env.register(FixtureDummy, ());
        (env, id)
    }

    /// Deterministic address derived from a fixed seed.
    pub fn fixture_addr(env: &Env, seed: u8) -> Address {
        Address::from_str(
            env,
            &format!("G{:0>55}", seed as u64),
        )
    }

    /// Deterministic 32-byte identifier derived from a fixed seed.
    pub fn fixture_bytes32(env: &Env, seed: u8) -> Bytes {
        Bytes::from_array(env, &[seed; 32])
    }

    /// Deterministic string derived from a fixed seed.
    pub fn fixture_string(env: &Env, seed: u8) -> String {
        String::from_str(env, &format!("fixture-{seed}"))
    }

    /// Canonical fields of an emitted event, excluding snapshot metadata.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct CanonicalEvent {
        /// Event name (first topic symbol).
        pub name: Symbol,
        /// Market id topic, when the event is market-scoped.
        pub market_id: Option<u64>,
        /// Canonical payload fields rendered as strings.
        pub payload: Vec<String>,
    }

    /// Canonical fixture scenario: emits the event and returns its expected fields.
    pub struct EventFixture {
        /// Canonical event name.
        pub name: &'static str,
        /// Canonical market id, when market-scoped.
        pub market_id: Option<u64>,
        /// Canonical payload fields.
        pub payload: Vec<&'static str>,
    }

    impl EventFixture {
        /// Converts the static fixture into a comparable canonical event.
        pub fn to_canonical(&self, env: &Env) -> CanonicalEvent {
            CanonicalEvent {
                name: Symbol::new(env, self.name),
                market_id: self.market_id,
                payload: self
                    .payload
                    .iter()
                    .map(|p| String::from_str(env, p))
                    .collect(),
            }
        }
    }

    /// Extracts the canonical fields from the sole emitted event.
    pub fn canonical_from_env(env: &Env) -> CanonicalEvent {
        assert_eq!(event_count(env), 1, "expected exactly 1 event");
        let (topics, data) = event_at(env, 0);
        let name = Symbol::try_from_val(env, &topics.get(0).unwrap()).unwrap();
        let market_id = topics
            .get(1)
            .and_then(|v| u64::try_from_val(env, &v).ok());
        let payload = vec![format!("{data:?}")];
        CanonicalEvent {
            name,
            market_id,
            payload: payload
                .into_iter()
                .map(|p| String::from_str(env, &p))
                .collect(),
        }
    }

    /// Emits the `market_created` canonical scenario.
    pub fn emit_canonical_market_created(env: &Env, id: &Address) -> EventFixture {
        let contract = fixture_addr(env, 1);
        let match_id = fixture_string(env, 1);
        env.as_contract(id, || {
            emit_market_created(env, 1, contract.clone(), match_id.clone());
        });
        EventFixture {
            name: "market_created",
            market_id: Some(1),
            payload: vec!["contract", "match_id"],
        }
    }

    /// Emits the `market_locked` canonical scenario.
    pub fn emit_canonical_market_locked(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_market_locked(env, 2, 500);
        });
        EventFixture {
            name: "market_locked",
            market_id: Some(2),
            payload: vec!["locked_at=500"],
        }
    }

    /// Emits the `market_resolved` canonical scenario.
    pub fn emit_canonical_market_resolved(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_market_resolved(env, 3, Outcome::FighterA, 1_000_000);
        });
        EventFixture {
            name: "market_resolved",
            market_id: Some(3),
            payload: vec!["outcome=FighterA", "resolution_time=1000000"],
        }
    }

    /// Emits the `bet_placed` canonical scenario.
    pub fn emit_canonical_bet_placed(env: &Env, id: &Address) -> EventFixture {
        let bettor = fixture_addr(env, 2);
        let bet = BetRecord {
            bet_id: fixture_bytes32(env, 4),
            bettor: bettor.clone(),
            market_id: 4,
            side: BetSide::FighterA,
            amount: 5_000_000,
            placed_at: 1_000_000,
            claimed: false,
        };
        env.as_contract(id, || {
            emit_bet_placed(env, 4, bet.clone());
        });
        EventFixture {
            name: "bet_placed",
            market_id: Some(4),
            payload: vec!["amount=5000000", "side=FighterA"],
        }
    }

    /// Emits the `winnings_claimed` canonical scenario.
    pub fn emit_canonical_winnings_claimed(env: &Env, id: &Address) -> EventFixture {
        let bettor = fixture_addr(env, 3);
        let receipt = ClaimReceipt {
            bet_id: fixture_bytes32(env, 7),
            bettor: bettor.clone(),
            payout: 9_800_000,
            claimed_at: 2_000_000,
        };
        env.as_contract(id, || {
            emit_winnings_claimed(env, 5, receipt.clone());
        });
        EventFixture {
            name: "winnings_claimed",
            market_id: Some(5),
            payload: vec!["payout=9800000", "claimed_at=2000000"],
        }
    }

    /// Emits the `refund_claimed` canonical scenario.
    pub fn emit_canonical_refund_claimed(env: &Env, id: &Address) -> EventFixture {
        let bettor = fixture_addr(env, 4);
        let bet_id = fixture_bytes32(env, 6);
        env.as_contract(id, || {
            emit_refund_claimed(env, 6, bettor.clone(), bet_id.clone(), 5_000_000);
        });
        EventFixture {
            name: "refund_claimed",
            market_id: Some(6),
            payload: vec!["amount=5000000"],
        }
    }

    /// Emits the `market_cancelled` canonical scenario.
    pub fn emit_canonical_market_cancelled(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_market_cancelled(env, 7, fixture_string(env, 7));
        });
        EventFixture {
            name: "market_cancelled",
            market_id: Some(7),
            payload: vec!["reason=fixture-7"],
        }
    }

    /// Emits the `market_disputed` canonical scenario.
    pub fn emit_canonical_market_disputed(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_market_disputed(env, 8, fixture_string(env, 8));
        });
        EventFixture {
            name: "market_disputed",
            market_id: Some(8),
            payload: vec!["reason=fixture-8"],
        }
    }

    /// Emits the `dispute_resolved` canonical scenario.
    pub fn emit_canonical_dispute_resolved(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_dispute_resolved(env, 9, Outcome::Draw);
        });
        EventFixture {
            name: "dispute_resolved",
            market_id: Some(9),
            payload: vec!["final_outcome=Draw"],
        }
    }

    /// Emits the `admin_transferred` canonical scenario.
    pub fn emit_canonical_admin_transferred(env: &Env, id: &Address) -> EventFixture {
        let old = fixture_addr(env, 5);
        let new = fixture_addr(env, 6);
        env.as_contract(id, || {
            emit_admin_transferred(env, old.clone(), new.clone());
        });
        EventFixture {
            name: "admin_transferred",
            market_id: None,
            payload: vec!["old_admin", "new_admin"],
        }
    }

    /// Emits the `fee_deposited` canonical scenario.
    pub fn emit_canonical_fee_deposited(env: &Env, id: &Address) -> EventFixture {
        let market = fixture_addr(env, 7);
        let token = fixture_addr(env, 8);
        env.as_contract(id, || {
            emit_fee_deposited(env, market.clone(), token.clone(), 200_000);
        });
        EventFixture {
            name: "fee_deposited",
            market_id: None,
            payload: vec!["amount=200000"],
        }
    }

    /// Emits the `fee_withdrawn` canonical scenario.
    pub fn emit_canonical_fee_withdrawn(env: &Env, id: &Address) -> EventFixture {
        let token = fixture_addr(env, 9);
        let dest = fixture_addr(env, 10);
        env.as_contract(id, || {
            emit_fee_withdrawn(env, token.clone(), 1_000_000, dest.clone());
        });
        EventFixture {
            name: "fee_withdrawn",
            market_id: None,
            payload: vec!["amount=1000000"],
        }
    }

    /// Emits the `emergency_drain` canonical scenario.
    pub fn emit_canonical_emergency_drain(env: &Env, id: &Address) -> EventFixture {
        let token = fixture_addr(env, 11);
        let admin = fixture_addr(env, 12);
        env.as_contract(id, || {
            emit_emergency_drain(env, token.clone(), 50_000_000, admin.clone());
        });
        EventFixture {
            name: "emergency_drain",
            market_id: None,
            payload: vec!["amount=50000000"],
        }
    }

    /// Emits the `config_updated` canonical scenario.
    pub fn emit_canonical_config_updated(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_config_updated(env, fixture_string(env, 13), 300);
        });
        EventFixture {
            name: "config_updated",
            market_id: None,
            payload: vec!["param_name=fixture-13", "new_value=300"],
        }
    }

    /// Emits the `daily_limit_updated` canonical scenario.
    pub fn emit_canonical_daily_limit_updated(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_daily_limit_updated(env, 1_000, 2_500);
        });
        EventFixture {
            name: "daily_limit_updated",
            market_id: None,
            payload: vec!["old_limit=1000", "new_limit=2500"],
        }
    }

    /// Emits the `resolution_disputed` canonical scenario.
    pub fn emit_canonical_resolution_disputed(env: &Env, id: &Address) -> EventFixture {
        let disputer = fixture_addr(env, 14);
        let reason = Bytes::from_slice(env, b"oracle_error");
        env.as_contract(id, || {
            emit_resolution_disputed(env, 11, disputer.clone(), reason.clone());
        });
        EventFixture {
            name: "resolution_disputed",
            market_id: Some(11),
            payload: vec!["reason=oracle_error"],
        }
    }

    /// Emits the `resolution_finalized` canonical scenario.
    pub fn emit_canonical_resolution_finalized(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_resolution_finalized(env, 12, 7_777);
        });
        EventFixture {
            name: "resolution_finalized",
            market_id: Some(12),
            payload: vec!["finalized_at=7777"],
        }
    }

    /// Emits the `conflicting_oracle_report` canonical scenario.
    pub fn emit_canonical_conflicting_oracle_report(env: &Env, id: &Address) -> EventFixture {
        let oracle = fixture_addr(env, 15);
        env.as_contract(id, || {
            emit_conflicting_oracle_report(env, 10, oracle.clone());
        });
        EventFixture {
            name: "conflicting_oracle_report",
            market_id: Some(10),
            payload: vec!["oracle_address"],
        }
    }

    /// Emits the `protocol_paused` canonical scenario.
    pub fn emit_canonical_protocol_paused(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_protocol_paused(env);
        });
        EventFixture {
            name: "protocol_paused",
            market_id: None,
            payload: vec![],
        }
    }

    /// Emits the `protocol_unpaused` canonical scenario.
    pub fn emit_canonical_protocol_unpaused(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_protocol_unpaused(env);
        });
        EventFixture {
            name: "protocol_unpaused",
            market_id: None,
            payload: vec![],
        }
    }

    /// Emits the `auto_refund` canonical scenario.
    pub fn emit_canonical_auto_refund(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_auto_refund(env, 13, Outcome::FighterB);
        });
        EventFixture {
            name: "auto_refund",
            market_id: Some(13),
            payload: vec!["outcome=FighterB"],
        }
    }

    /// Emits the `dust_swept` canonical scenario.
    pub fn emit_canonical_dust_swept(env: &Env, id: &Address) -> EventFixture {
        env.as_contract(id, || {
            emit_dust_swept(env, 14, 42, 9_999);
        });
        EventFixture {
            name: "dust_swept",
            market_id: Some(14),
            payload: vec!["dust_amount=42", "swept_at=9999"],
        }
    }
}

#[cfg(test)]
mod tests {
    use soroban_sdk::{
        contract, contractimpl, testutils::Address as _, Address, Env, Symbol, TryFromVal,
    };

    use crate::{
        events::*,
        test_utils::{event_at, event_count},
        types::{BetRecord, BetSide, ClaimReceipt, Outcome},
    };

    // Minimal contract needed so env.as_contract() can record events.
    #[contract]
    struct Dummy;
    #[contractimpl]
    impl Dummy {}

    fn env() -> (Env, Address) {
        let env = Env::default();
        let id = env.register(Dummy, ());
        (env, id)
    }

    fn addr(env: &Env) -> Address {
        Address::generate(env)
    }

    fn str(env: &Env, s: &str) -> soroban_sdk::String {
        soroban_sdk::String::from_str(env, s)
    }

    /// Returns the sole event emitted.
    /// Returns the sole event emitted as `((), topics, data)`.
    macro_rules! sole_event {
        ($env:expr) => {{
            assert_eq!(event_count(&$env), 1, "expected exactly 1 event");
            let (topics, data) = event_at(&$env, 0);
            ((), topics, data)
        }};
    }

    macro_rules! topic_sym {
        ($env:expr, $ev:expr) => {
            Symbol::try_from_val(&$env, &$ev.1.get(0).unwrap()).unwrap()
        };
    }

    // ── market_created ───────────────────────────────────────────────────────

    #[test]
    fn test_emit_market_created() {
        let (env, id) = env();
        let contract = addr(&env);
        env.as_contract(&id, || {
            emit_market_created(&env, 1, contract.clone(), str(&env, "FURY-USYK-2025"));
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "market_created"));
        let topic_id: u64 = u64::try_from_val(&env, &ev.1.get(1).unwrap()).unwrap();
        assert_eq!(topic_id, 1_u64);
        let (ev_contract, ev_match): (Address, soroban_sdk::String) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_contract, contract);
        assert_eq!(ev_match, str(&env, "FURY-USYK-2025"));
    }

    // ── market_locked ────────────────────────────────────────────────────────

    #[test]
    fn test_emit_market_locked() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_market_locked(&env, 2, 500);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "market_locked"));
        let topic_id: u64 = u64::try_from_val(&env, &ev.1.get(1).unwrap()).unwrap();
        assert_eq!(topic_id, 2_u64);
        let locked_at: u64 = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(locked_at, 500);
    }

    // ── market_resolved ──────────────────────────────────────────────────────

    #[test]
    fn test_emit_market_resolved() {
        let (env, id) = env();
        let resolution_time = 1_000_000u64;
        env.as_contract(&id, || {
            emit_market_resolved(&env, 3, Outcome::FighterA, resolution_time);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "market_resolved"));
        let (ev_outcome, ev_time): (Outcome, u64) = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_outcome, Outcome::FighterA);
        assert_eq!(ev_time, resolution_time);
    }

    // ── bet_placed ───────────────────────────────────────────────────────────

    #[test]
    fn test_emit_bet_placed() {
        let (env, id) = env();
        let bettor = addr(&env);
        let bet = BetRecord {
            bet_id: soroban_sdk::Bytes::from_array(&env, &[4u8; 32]),
            bettor: bettor.clone(),
            market_id: 4,
            side: BetSide::FighterA,
            amount: 5_000_000,
            placed_at: 1_000_000,
            claimed: false,
        };
        env.as_contract(&id, || {
            emit_bet_placed(&env, 4, bet.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "bet_placed"));
        let ev_bet: BetRecord = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_bet.bettor, bettor);
        assert_eq!(ev_bet.amount, 5_000_000);
    }

    // ── winnings_claimed ─────────────────────────────────────────────────────

    #[test]
    fn test_emit_winnings_claimed() {
        let (env, id) = env();
        let bettor = addr(&env);
        let receipt = ClaimReceipt {
            bet_id: soroban_sdk::Bytes::from_array(&env, &[7u8; 32]),
            bettor: bettor.clone(),
            payout: 9_800_000,
            claimed_at: 2_000_000,
        };
        env.as_contract(&id, || {
            emit_winnings_claimed(&env, 5, receipt.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "winnings_claimed"));
        let ev_receipt: ClaimReceipt = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_receipt.bettor, bettor);
        assert_eq!(ev_receipt.payout, 9_800_000);
        assert_eq!(ev_receipt.claimed_at, 2_000_000);
    }

    // ── refund_claimed ───────────────────────────────────────────────────────

    #[test]
    fn test_emit_refund_claimed() {
        let (env, id) = env();
        let bettor = addr(&env);
        let bet_id = soroban_sdk::Bytes::from_array(&env, &[6u8; 32]);
        env.as_contract(&id, || {
            emit_refund_claimed(&env, 6, bettor.clone(), bet_id.clone(), 5_000_000);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "refund_claimed"));
        let (ev_bettor, ev_bet_id, ev_amount): (Address, soroban_sdk::Bytes, i128) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_bettor, bettor);
        assert_eq!(ev_bet_id, bet_id);
        assert_eq!(ev_amount, 5_000_000_i128);
    }

    // ── market_cancelled ─────────────────────────────────────────────────────

    #[test]
    fn test_emit_market_cancelled() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_market_cancelled(&env, 7, str(&env, "fight_postponed"));
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "market_cancelled"));
        let ev_reason: soroban_sdk::String = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_reason, str(&env, "fight_postponed"));
    }

    // ── market_disputed ──────────────────────────────────────────────────────

    #[test]
    fn test_emit_market_disputed() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_market_disputed(&env, 8, str(&env, "oracle_conflict"));
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "market_disputed"));
        let ev_reason: soroban_sdk::String = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_reason, str(&env, "oracle_conflict"));
    }

    // ── dispute_resolved ─────────────────────────────────────────────────────

    #[test]
    fn test_emit_dispute_resolved() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_dispute_resolved(&env, 9, Outcome::Draw);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "dispute_resolved"));
        let ev_outcome: Outcome = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_outcome, Outcome::Draw);
    }

    // ── admin_transferred ────────────────────────────────────────────────────

    #[test]
    fn test_emit_admin_transferred() {
        let (env, id) = env();
        let old = addr(&env);
        let new = addr(&env);
        env.as_contract(&id, || {
            emit_admin_transferred(&env, old.clone(), new.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "admin_transferred"));
        let (ev_old, ev_new): (Address, Address) = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_old, old);
        assert_eq!(ev_new, new);
    }

    // ── fee_deposited ────────────────────────────────────────────────────────

    #[test]
    fn test_emit_fee_deposited() {
        let (env, id) = env();
        let market = addr(&env);
        let token = addr(&env);
        env.as_contract(&id, || {
            emit_fee_deposited(&env, market.clone(), token.clone(), 200_000);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "fee_deposited"));
        let (ev_market, ev_token, ev_amount): (Address, Address, i128) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_market, market);
        assert_eq!(ev_token, token);
        assert_eq!(ev_amount, 200_000_i128);
    }

    // ── fee_withdrawn ────────────────────────────────────────────────────────

    #[test]
    fn test_emit_fee_withdrawn() {
        let (env, id) = env();
        let token = addr(&env);
        let dest = addr(&env);
        env.as_contract(&id, || {
            emit_fee_withdrawn(&env, token.clone(), 1_000_000, dest.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "fee_withdrawn"));
        let (ev_token, ev_amount, ev_dest): (Address, i128, Address) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_token, token);
        assert_eq!(ev_amount, 1_000_000_i128);
        assert_eq!(ev_dest, dest);
    }

    // ── emergency_drain ──────────────────────────────────────────────────────

    #[test]
    fn test_emit_emergency_drain() {
        let (env, id) = env();
        let token = addr(&env);
        let admin = addr(&env);
        env.as_contract(&id, || {
            emit_emergency_drain(&env, token.clone(), 50_000_000, admin.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "emergency_drain"));
        let (ev_token, ev_amount, ev_admin): (Address, i128, Address) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_token, token);
        assert_eq!(ev_amount, 50_000_000_i128);
        assert_eq!(ev_admin, admin);
    }

    // ── config_updated ───────────────────────────────────────────────────────

    #[test]
    fn test_emit_config_updated() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_config_updated(&env, str(&env, "fee_bps"), 300);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "config_updated"));
        let (ev_param, ev_value): (soroban_sdk::String, i128) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_param, str(&env, "fee_bps"));
        assert_eq!(ev_value, 300_i128);
    }

    // ── daily_limit_updated ──────────────────────────────────────────────────

    #[test]
    fn test_emit_daily_limit_updated() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_daily_limit_updated(&env, 1_000, 2_500);
        });

        let ev = sole_event!(env);
        assert_eq!(
            topic_sym!(env, ev),
            Symbol::new(&env, "daily_limit_updated")
        );
        let (old, new): (i128, i128) = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(old, 1_000);
        assert_eq!(new, 2_500);
    }

    // ── resolution_disputed ──────────────────────────────────────────────────

    #[test]
    fn test_emit_resolution_disputed() {
        let (env, id) = env();
        let disputer = addr(&env);
        let reason = soroban_sdk::Bytes::from_slice(&env, b"oracle_error");
        env.as_contract(&id, || {
            emit_resolution_disputed(&env, 11, disputer.clone(), reason.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(
            topic_sym!(env, ev),
            Symbol::new(&env, "resolution_disputed")
        );
        let topic_id: u64 = u64::try_from_val(&env, &ev.1.get(1).unwrap()).unwrap();
        assert_eq!(topic_id, 11_u64);
        let (ev_disputer, ev_reason): (Address, soroban_sdk::Bytes) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_disputer, disputer);
        assert_eq!(ev_reason, reason);
    }

    // ── resolution_finalized ─────────────────────────────────────────────────

    #[test]
    fn test_emit_resolution_finalized() {
        let (env, id) = env();
        env.as_contract(&id, || {
            emit_resolution_finalized(&env, 12, 7_777);
        });

        let ev = sole_event!(env);
        assert_eq!(
            topic_sym!(env, ev),
            Symbol::new(&env, "resolution_finalized")
        );
        let topic_id: u64 = u64::try_from_val(&env, &ev.1.get(1).unwrap()).unwrap();
        assert_eq!(topic_id, 12_u64);
        let finalized_at: u64 = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(finalized_at, 7_777);
    }

    // ── conflicting_oracle_report ─────────────────────────────────────────────

    #[test]
    fn test_emit_conflicting_oracle_report() {
        let (env, id) = env();
        let oracle = addr(&env);
        env.as_contract(&id, || {
            emit_conflicting_oracle_report(&env, 10, oracle.clone());
        });

        let ev = sole_event!(env);
        assert_eq!(
            topic_sym!(env, ev),
            Symbol::new(&env, "conflicting_oracle_report")
        );
        let topic_id: u64 = u64::try_from_val(&env, &ev.1.get(1).unwrap()).unwrap();
        assert_eq!(topic_id, 10_u64);
        let ev_oracle: Address = TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_oracle, oracle);
    }

    // ── optional event fields ────────────────────────────────────────────────

    #[test]
    fn test_optional_field_absent_vs_present_zero() {
        let absent: OptionalField<i128> = OptionalField::Absent;
        let present_zero: OptionalField<i128> = OptionalField::Present(0);

        assert!(absent.is_absent());
        assert!(!absent.is_present());
        assert_eq!(absent.as_ref(), None);

        assert!(present_zero.is_present());
        assert!(!present_zero.is_absent());
        assert_eq!(present_zero.as_ref(), Some(&0));

        // An omitted field must never collapse into an explicit zero value.
        assert_ne!(absent, present_zero);
    }

    #[test]
    fn test_optional_field_absent_vs_present_empty() {
        let env = Env::default();
        let absent: OptionalField<soroban_sdk::String> = OptionalField::Absent;
        let present_empty: OptionalField<soroban_sdk::String> =
            OptionalField::Present(soroban_sdk::String::from_str(&env, ""));

        assert!(absent.is_absent());
        assert!(present_empty.is_present());
        assert_ne!(absent, present_empty);

        let absent_bytes: OptionalField<soroban_sdk::Bytes> = OptionalField::Absent;
        let present_empty_bytes: OptionalField<soroban_sdk::Bytes> =
            OptionalField::Present(soroban_sdk::Bytes::new(&env));
        assert!(absent_bytes.is_absent());
        assert!(present_empty_bytes.is_present());
        assert_ne!(absent_bytes, present_empty_bytes);
    }

    #[test]
    fn test_emit_fee_withdrawn_optional_absent_destination() {
        let (env, id) = env();
        let token = addr(&env);
        env.as_contract(&id, || {
            emit_fee_withdrawn_optional(&env, token.clone(), 0, OptionalField::Absent);
        });

        let ev = sole_event!(env);
        assert_eq!(topic_sym!(env, ev), Symbol::new(&env, "fee_withdrawn"));
        let (ev_token, ev_amount, ev_dest): (Address, i128, OptionalField<Address>) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_token, token);
        // Explicit zero amount is preserved as present.
        assert_eq!(ev_amount, 0_i128);
        // Omitted destination stays absent.
        assert!(ev_dest.is_absent());
    }

    #[test]
    fn test_emit_fee_withdrawn_optional_present_destination() {
        let (env, id) = env();
        let token = addr(&env);
        let dest = addr(&env);
        env.as_contract(&id, || {
            emit_fee_withdrawn_optional(
                &env,
                token.clone(),
                0,
                OptionalField::Present(dest.clone()),
            );
        });

        let ev = sole_event!(env);
        let (ev_token, ev_amount, ev_dest): (Address, i128, OptionalField<Address>) =
            TryFromVal::try_from_val(&env, &ev.2).unwrap();
        assert_eq!(ev_token, token);
        assert_eq!(ev_amount, 0_i128);
        assert!(ev_dest.is_present());
        assert_eq!(ev_dest.as_ref(), Some(&dest));
    }

    // ── treasury movement categories ─────────────────────────────────────────

    #[test]
    fn test_treasury_movement_categories_are_distinct() {
        let env = Env::default();
        let fee_topic = Symbol::new(&env, "fee_withdrawn");
        let emergency_topic = Symbol::new(&env, "emergency_drain");
        let other_topic = Symbol::new(&env, "fee_deposited");

        assert_eq!(
            treasury_movement_category(&fee_topic),
            Some(TreasuryMovementCategory::FeeWithdrawal)
        );
        assert_eq!(
            treasury_movement_category(&emergency_topic),
            Some(TreasuryMovementCategory::EmergencyMovement)
        );
        assert_eq!(treasury_movement_category(&other_topic), None);
        assert_ne!(
            treasury_movement_category(&fee_topic),
            treasury_movement_category(&emergency_topic)
        );
    }

    #[test]
    fn test_fee_withdrawal_and_emergency_movement_reconcile_with_token_units() {
        let (env, id) = env();
        let token = addr(&env);
        let dest = addr(&env);
        let admin = addr(&env);

        // One fixture per supported movement type, both in the same token unit.
        env.as_contract(&id, || {
            emit_fee_withdrawn(&env, token.clone(), 1_000_000, dest.clone());
            emit_emergency_drain(&env, token.clone(), 50_000_000, admin.clone());
        });

        assert_eq!(event_count(&env), 2);

        let mut fee_total: i128 = 0;
        let mut emergency_total: i128 = 0;

        for i in 0..event_count(&env) {
            let (topics, data) = event_at(&env, i);
            let topic = Symbol::try_from_val(&env, &topics.get(0).unwrap()).unwrap();
            let category = treasury_movement_category(&topic).expect("treasury movement");
            let (ev_token, ev_amount): (Address, i128) =
                TryFromVal::try_from_val(&env, &data).unwrap();
            assert_eq!(ev_token, token, "explicit token unit must match");
            match category {
                TreasuryMovementCategory::FeeWithdrawal => fee_total += ev_amount,
                TreasuryMovementCategory::EmergencyMovement => emergency_total += ev_amount,
            }
        }

        assert_eq!(fee_total, 1_000_000);
        assert_eq!(emergency_total, 50_000_000);
        // Categories are tracked separately and reconcile to the total outflow.
        assert_eq!(fee_total + emergency_total, 51_000_000);
    }
}
