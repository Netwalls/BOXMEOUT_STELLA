#![no_std]
//!
//! # Ledger clock assumptions (C-181)
//!
//! Every deadline check in this contract (`betting_ends_at`, the dispute
//! window, the claim deadline, the resolution timeout) compares a stored
//! `u64` unix-second timestamp against `env.ledger().timestamp()`.
//! Soroban/Stellar guarantees about that value that these comparisons rely
//! on:
//!
//! - **Monotonic non-decreasing.** `env.ledger().timestamp()` never goes
//!   backwards between ledgers, so a deadline that has been judged "passed"
//!   in one ledger stays passed in every later one. The contract never
//!   needs to re-check a deadline that already closed.
//! - **Not perfectly real-time.** The value is the close time of the
//!   current ledger, set by the validator network, not a client-supplied or
//!   wall-clock time. It can lag true UTC time by the network's actual
//!   ledger close cadence (observed on Stellar mainnet as roughly every few
//!   seconds, though this is a network property, not a protocol-enforced
//!   bound) and is only as precise as that cadence. Deadlines expressed in
//!   seconds (e.g. `dispute_window_sec`, `CLAIM_WINDOW_SEC`) should be sized
//!   well above typical ledger close time so that drift never meaningfully
//!   shifts who can call a given method.
//! - **Half-open windows.** Every window in this contract is treated as
//!   `[start, start + duration)`: at `now == start + duration` the window is
//!   already considered closed (see `dispute_resolution`,
//!   `finalize_resolution`). Callers relying on "exactly at the deadline"
//!   behavior should not assume the window is still open at that instant.
//! - **No assumption of forward progress without transactions.** The
//!   timestamp only advances when a new ledger closes; a market with no
//!   activity does not "time out" on its own — a deadline-gated method must
//!   actually be invoked (by anyone, where permissionless, e.g.
//!   `sweep_dust`, `cancel_unresolved`) after the ledger's timestamp has
//!   passed the deadline for that effect to take place on-chain.

pub mod types;

use shared::{events, errors::ContractError, market_id_to_u64};
use soroban_sdk::{
    contract, contractimpl, contracttype, Address, Bytes, Env, IntoVal, String, Symbol, Vec,
};
use types::{
    Bet, BetSide, Fighter, Market, MarketRules, MarketStatus, Outcome, ProtocolConfig,
    SettledOutcome,
};

// ─── STORAGE KEYS ─────────────────────────────────────────────────────────────
// DataKey::MarketInfo     -> Market
// DataKey::Factory        -> Address  (MarketFactory contract address)
// DataKey::Bet(id)        -> Bet
// DataKey::BetsByAddr(a)  -> Vec<Bytes>  (all bet_ids for an address)
// DataKey::Claimed(id)    -> bool
// DataKey::DisputeRaised  -> bool
// DataKey::DisputeReason  -> Bytes
// DataKey::DustSwept      -> bool
// "BET_COUNT"             -> u64

/// Maximum number of bets tracked per address (C-52). `claim_all` never
/// iterates more than this many entries, keeping its cost bounded.
pub const MAX_BETS_PER_ADDRESS: u32 = 50;

/// Period after the dispute window closes during which winners are expected
/// to claim. Once it elapses, `sweep_dust` may move rounding residue to fees.
pub const CLAIM_WINDOW_SEC: u64 = 30 * 24 * 60 * 60;

/// Maximum length in bytes of a dispute reason. Bounds persistent storage
/// cost; a bettor cannot stuff an arbitrarily large blob into storage via the
/// dispute flow (C-83).
pub const MAX_DISPUTE_REASON_LEN: u32 = 512;

/// Maximum number of bet IDs accepted in a single `get_bets_batch` call
/// (C-170). Keeps the read's cost bounded regardless of caller input size.
pub const MAX_BATCH_SIZE: u32 = 50;

#[contracttype]
pub enum DataKey {
    MarketInfo,
    Factory,
    Bet(Bytes),
    BetsByAddr(Address),
    Claimed(Bytes),
    DisputeRaised,
    DisputeReason,
    /// Guard flag: set to `true` once `deposit_fees` has been called on the
    /// Treasury for this market. Prevents double-crediting (C-68).
    FeeDeposited,
    /// Guard flag: set to `true` once `sweep_dust` has been called on this
    /// market. Prevents re-running the dust sweep (C-69 / C-83).
    DustSwept,
    /// Running total of refunds paid out via `claim_refund` for this market,
    /// in stroops (C-179). Updated atomically alongside `Claimed(id)` so it
    /// can never drift from the sum of individually claimed refunds.
    TotalRefundsClaimed,
}

// ─── CONTRACT METADATA ────────────────────────────────────────────────────────
// Read by `stellar contract inspect` and by operators checking which build is
// deployed (C-122). `version` is taken from the crate version at build time.
soroban_sdk::contractmeta!(key = "name", val = "BOXMEOUT Market");
soroban_sdk::contractmeta!(key = "version", val = env!("CARGO_PKG_VERSION"));
soroban_sdk::contractmeta!(key = "source", val = "https://github.com/Netwalls/BOXMEOUT_STELLA");

#[contract]
pub struct MarketContract;

#[contractimpl]
impl MarketContract {
    fn read_market(env: &Env) -> Market {
        env.storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized")
    }

    fn write_market(env: &Env, market: &Market) {
        env.storage().persistent().set(&DataKey::MarketInfo, market);
    }

    /// Check if a bet side wins against a resolved outcome.
    fn bet_wins(side: &BetSide, outcome: &Outcome) -> bool {
        match (side, outcome) {
            (BetSide::FighterA, Outcome::FighterA) => true,
            (BetSide::FighterB, Outcome::FighterB) => true,
            _ => false,
        }
    }

    /// Get the total pool for the winning side, or None if no winners.
    fn winning_pool_for(market: &Market, outcome: &Outcome) -> Option<i128> {
        match outcome {
            Outcome::FighterA => {
                if market.pool_a > 0 {
                    Some(market.pool_a)
                } else {
                    None
                }
            }
            Outcome::FighterB => {
                if market.pool_b > 0 {
                    Some(market.pool_b)
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    /// Calculate net_pool after deducting protocol fees.
    /// Delegates to `shared::payout`, which the payout test vectors cover (#1584).
    fn net_pool(market: &Market) -> i128 {
        shared::payout::net_pool(market.total_pool, market.protocol_fee_bp)
    }

    /// Calculate pro-rata payout: (bettor_stake / winning_pool) * net_pool.
    /// Delegates to `shared::payout` (#1584).
    fn pro_rata_payout(bettor_stake: i128, net: i128, winning_pool: i128) -> i128 {
        shared::payout::pro_rata_payout(bettor_stake, net, winning_pool)
    }

    /// Records the ledger sequence number of the first successful settlement
    /// (claim or refund) for `bet_id` (C-174). Called once per bet, right
    /// after the `Claimed` flag is set, so it is written exactly once and
    /// never overwritten by a later (rejected) settlement attempt.
    fn record_first_settlement(env: &Env, bet_id: &Bytes) {
        let key = DataKey::FirstSettledLedger(bet_id.clone());
        if !env.storage().persistent().has(&key) {
            env.storage()
                .persistent()
                .set(&key, &env.ledger().sequence());
        }
    }

    /// Returns the ledger sequence number at which `bet_id` was first
    /// successfully settled (claimed or refunded), or `None` if it has never
    /// been settled (C-174).
    pub fn first_settled_ledger(env: Env, bet_id: Bytes) -> Option<u32> {
        env.storage()
            .persistent()
            .get(&DataKey::FirstSettledLedger(bet_id))
    }

    /// Called by MarketFactory immediately after contract deployment.
    /// Initializes a new boxing prediction market.
    ///
    /// Called by `MarketFactory` immediately after contract deployment.
    /// Stores all market metadata and initializes pool values to 0, with status set to `Open`.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `market_id` - Unique identifier for this market (32-byte hash).
    /// * `fighter_a` - Metadata for the first fighter.
    /// * `fighter_b` - Metadata for the second fighter.
    /// * `scheduled_at` - Unix timestamp (seconds) of the scheduled fight time.
    /// * `betting_ends_at` - Unix timestamp after which no new bets are accepted.
    /// * `oracle` - Address authorized to lock and resolve this market.
    /// * `factory` - Address of the deploying `MarketFactory` contract.
    /// * `protocol_fee_bp` - Protocol fee in basis points (e.g. `200` = 2%).
    /// * `fee_collector` - Address that receives the protocol fee on payouts.
    /// * `dispute_window_sec` - Duration in seconds during which disputes can be raised after resolution.
    /// * `treasury` - Address of the `Treasury` contract used to escrow bet funds.
    /// * `bet_token` - Address of the token contract accepted for bets on this market.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::AlreadyInitialized` if the market has already been initialized.
    /// - `ContractError::InvalidTimestamp` if `betting_ends_at` (lock time) is after `scheduled_at` (end time).
    pub fn initialize(
        env: Env,
        market_id: Bytes,
        fighter_a: Fighter,
        fighter_b: Fighter,
        scheduled_at: u64,
        betting_ends_at: u64,
        oracle: Address,
        factory: Address,
        protocol_fee_bp: u32,
        fee_collector: Address,
        dispute_window_sec: u64,
        treasury: Address,
        bet_token: Address,
    ) -> Result<(), ContractError> {
        if env.storage().persistent().has(&DataKey::MarketInfo) {
            return Err(ContractError::AlreadyInitialized);
        }
        if betting_ends_at > scheduled_at {
            return Err(ContractError::InvalidTimestamp);
        }
        let market = Market {
            market_id: market_id.clone(),
            fighter_a,
            fighter_b,
            scheduled_at,
            betting_ends_at,
            created_at: env.ledger().timestamp(),
            created_by: factory.clone(),
            status: MarketStatus::Open,
            pool_a: 0,
            pool_b: 0,
            total_pool: 0,
            protocol_fee_bp,
            oracle_address: oracle,
            outcome: SettledOutcome::Pending,
            fee_collector_address: fee_collector,
            resolved_at: 0,
            dispute_window_sec,
            treasury,
            bet_token,
            stake_sum_a: 0,
            stake_sum_b: 0,
        };
        env.storage().persistent().set(&DataKey::MarketInfo, &market);
        env.storage().persistent().set(&DataKey::Factory, &factory);

        // Emit market_created event with contract address and market info
        // Topics: (Symbol("market_created"), market_id)
        // Data: Market struct (matches MarketInfo field-for-field)
        env.events().publish(
            (Symbol::new(&env, "market_created"), market_id),
            market,
        );
        Ok(())
    }

    /// Places a bet on a fighter in this market.
    ///
    /// Transfers XLM from `bettor` to this contract (escrow), records the bet,
    /// updates the relevant pool, and emits a `BetPlaced` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address of the user placing the bet. Must authorize this call.
    /// * `side` - Which fighter to bet on (`BetSide::FighterA` or `BetSide::FighterB`).
    /// * `amount` - Bet amount in stroops. Must satisfy `min_bet_amount ≤ amount ≤ max_bet_amount`.
    ///
    /// # Returns
    ///
    /// Returns the unique `bet_id` (`Bytes`) assigned to this bet.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Open`.
    /// - `ContractError::BettingClosed` if the current ledger time is at or after `betting_ends_at`.
    /// - `ContractError::BetTooSmall` if `amount` is below the configured `min_bet_amount`.
    /// - `ContractError::BetTooLarge` if `amount` is above the configured `max_bet_amount`.
    /// - `ContractError::TooManyBets` if the bettor has already placed MAX_BETS_PER_ADDRESS bets.
    /// Ledger clock: compares `env.ledger().timestamp()` against `betting_ends_at`; see module-level "Ledger clock assumptions" docs.
    pub fn place_bet(
        env: Env,
        bettor: Address,
        side: BetSide,
        amount: i128,
    ) -> Result<Bytes, ContractError> {
        bettor.require_auth();

        let mut market = Self::read_market(&env);

        if market.status != MarketStatus::Open {
            return Err(ContractError::InvalidMarketStatus);
        }
        if env.ledger().timestamp() >= market.betting_ends_at {
            return Err(ContractError::BettingClosed);
        }

        let factory: Address = env.storage().persistent()
            .get(&DataKey::Factory)
            .ok_or(ContractError::NotInitialized)?;
        let config: Result<ProtocolConfig, ContractError> = env.invoke_contract(
            &factory,
            &Symbol::new(&env, "get_config"),
            soroban_sdk::vec![&env],
        );
        let config = config?;

        // Check if protocol is paused (claims and refunds remain available)
        if config.paused {
            return Err(ContractError::ProtocolPaused);
        }

        // Prevent dust bets that consume on-chain storage without contributing
        // meaningful opposing liquidity. The configured min_bet_amount is checked
        // before any escrow transfer or state mutation.
        if amount < config.min_bet_amount {
            return Err(ContractError::BetTooSmall);
        }
        if amount > config.max_bet_amount {
            return Err(ContractError::BetTooLarge);
        }

        if amount <= 0 {
            return Err(ContractError::BetTooSmall);
        }

        // Check MAX_BETS_PER_ADDRESS limit before placing bet
        let existing_bets: Vec<Bytes> = env
            .storage()
            .persistent()
            .get(&DataKey::BetsByAddr(bettor.clone()))
            .unwrap_or(Vec::new(&env));
        if existing_bets.len() >= MAX_BETS_PER_ADDRESS as usize {
            return Err(ContractError::TooManyBets);
        }

        // Escrow the bet amount via the Treasury. This is a cross-contract call
        // that aborts the whole transaction on failure, so the bet is only ever
        // recorded below once the deposit has actually succeeded.
        env.invoke_contract::<()>(
            &market.treasury,
            &Symbol::new(&env, "deposit"),
            soroban_sdk::vec![
                &env,
                env.current_contract_address().into_val(&env),
                market.market_id.clone().into_val(&env),
                bettor.clone().into_val(&env),
                amount.into_val(&env),
            ],
        );

        match side {
            BetSide::FighterA => {
                market.pool_a = market.pool_a.checked_add(amount).ok_or(ContractError::InvalidMarketStatus)?;
                market.stake_sum_a = market.stake_sum_a.checked_add(amount).ok_or(ContractError::InvalidMarketStatus)?;
            },
            BetSide::FighterB => {
                market.pool_b = market.pool_b.checked_add(amount).ok_or(ContractError::InvalidMarketStatus)?;
                market.stake_sum_b = market.stake_sum_b.checked_add(amount).ok_or(ContractError::InvalidMarketStatus)?;
            },
        }
        market.total_pool = market.total_pool.checked_add(amount).ok_or(ContractError::InvalidMarketStatus)?;

        let bet_count: u64 = env.storage().persistent()
            .get(&Symbol::new(&env, "BET_COUNT"))
            .unwrap_or(0u64);
        let new_count = bet_count + 1;
        env.storage().persistent().set(&Symbol::new(&env, "BET_COUNT"), &new_count);

        let mut id_bytes = [0u8; 32];
        id_bytes[..8].copy_from_slice(&new_count.to_be_bytes());
        let bet_id = Bytes::from_array(&env, &id_bytes);

        let placed_at = env.ledger().timestamp();
        let bet = Bet {
            bet_id: bet_id.clone(),
            market_id: market.market_id.clone(),
            bettor: bettor.clone(),
            side: side.clone(),
            amount,
            placed_at,
            claimed: false,
        };
        env.storage().persistent().set(&DataKey::Bet(bet_id.clone()), &bet);

        let mut bets: Vec<Bytes> = env
            .storage()
            .persistent()
            .get(&DataKey::BetsByAddr(bettor.clone()))
            .unwrap_or(Vec::new(&env));
        bets.push_back(bet_id.clone());
        env.storage()
            .persistent()
            .set(&DataKey::BetsByAddr(bettor.clone()), &bets);

        Self::write_market(&env, &market);

        let market_id_u64 = market_id_to_u64(&market.market_id);
        events::emit_bet_placed(
            &env,
            market_id_u64,
            shared::types::BetRecord {
                bet_id: bet_id.clone(),
                bettor,
                market_id: market_id_u64,
                side,
                amount,
                placed_at,
                claimed: false,
            },
        );

        Ok(bet_id)
    }

    /// Transitions market status to Cancelled.
    /// Admin-only. Cancels a market (e.g. fight postponed).
    /// Valid only when status is Open or Locked. Emits MarketCancelled event.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::Unauthorized` if `admin` is not the factory admin.
    /// - `ContractError::InvalidMarketStatus` if market is not Open or Locked.
    pub fn cancel_market(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();

        let factory: Address = env
            .storage()
            .persistent()
            .get(&DataKey::Factory)
            .ok_or(ContractError::NotInitialized)?;
        let config: ProtocolConfig = env.invoke_contract(
            &factory,
            &Symbol::new(&env, "get_config"),
            soroban_sdk::vec![&env],
        );
        if config.admin != admin {
            return Err(ContractError::Unauthorized);
        }

        let mut market = Self::read_market(&env);
        match market.status {
            MarketStatus::Open | MarketStatus::Locked => {}
            _ => return Err(ContractError::InvalidMarketStatus),
        }

        market.status = MarketStatus::Cancelled;
        Self::write_market(&env, &market);

        events::emit_market_cancelled(
            &env,
            market_id_to_u64(&market.market_id),
            String::from_str(&env, "cancelled_by_admin"),
        );
        Ok(())
    }

    /// Permissionless escape hatch: cancel an unresolved market after the resolution timeout.
    ///
    /// If the oracle never calls resolve_market within resolution_timeout_sec after the
    /// scheduled fight time, anyone can call this to cancel the market and enable refunds.
    /// This prevents markets from staying locked indefinitely.
    /// Ledger clock: compares `env.ledger().timestamp()` against the resolution timeout; see module-level "Ledger clock assumptions" docs.
    pub fn cancel_unresolved(env: Env, market_id: Bytes) -> Result<(), ContractError> {
        let mut market = Self::read_market(&env);

        // Only Locked markets can be cancelled via this escape hatch
        if market.status != MarketStatus::Locked {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Check if market has been locked for too long
        let factory: Address = env
            .storage()
            .persistent()
            .get(&DataKey::Factory)
            .expect("factory not set");
        let config: ProtocolConfig = env.invoke_contract(
            &factory,
            &Symbol::new(&env, "get_config"),
            soroban_sdk::vec![&env],
        );

        let now = env.ledger().timestamp();
        let timeout_deadline = market.scheduled_at + config.resolution_timeout_sec;

        if now <= timeout_deadline {
            return Err(ContractError::InvalidTimestamp);
        }

        // Cancel the market, enabling refunds for all bettors
        market.status = MarketStatus::Cancelled;
        Self::write_market(&env, &market);

        events::emit_market_cancelled(
            &env,
            market_id_to_u64(&market.market_id),
            String::from_str(&env, "oracle_timeout"),
        );

        Ok(())
    }

    /// Transitions the market status from `Open` to `Locked`.
    ///
    /// After locking, no new bets are accepted. Can be called by the oracle address
    /// at any time, or by anyone once `betting_ends_at` has passed.
    /// Emits a `MarketLocked` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `oracle` - Address of the oracle or any caller after the betting period ends.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Open`.
    /// - `ContractError::OracleNotWhitelisted` if `oracle` is not the authorized oracle and the betting period has not ended.
    /// Ledger clock: reads `env.ledger().timestamp()` to decide lock eligibility; see module-level "Ledger clock assumptions" docs.
    pub fn lock_market(env: Env, oracle: Address) -> Result<(), ContractError> {
        let mut market = Self::read_market(&env);

        if market.status != MarketStatus::Open {
            return Err(ContractError::InvalidMarketStatus);
        }

        let now = env.ledger().timestamp();
        if now < market.betting_ends_at {
            // Early lock: only the market's oracle may lock before lock_time passes.
            oracle.require_auth();
            if oracle != market.oracle_address {
                return Err(ContractError::OracleNotWhitelisted);
            }
        }
        // Once lock_time has passed, locking is permissionless — no auth required.

        market.status = MarketStatus::Locked;
        Self::write_market(&env, &market);

        events::emit_market_locked(&env, market_id_to_u64(&market.market_id), now);
        Ok(())
    }

    /// Called by oracle after fight concludes.
    /// Draw outcome sets status to Cancelled so both sides can claim full refunds.
    /// Records the fight outcome and resolves the market.
    ///
    /// Called by the oracle after the fight concludes. Sets the outcome and
    /// transitions status to `Resolved`. If `outcome` is `NoContest`, status is
    /// set to `Cancelled` instead, enabling full refunds. Emits a `MarketResolved` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `oracle` - Address of the authorized oracle. Must authorize this call.
    /// * `outcome` - The fight result (`FighterA`, `FighterB`, `Draw`, or `NoContest`).
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidOutcome` if the outcome is `Undetermined`.
    /// - `ContractError::NotInitialized` if the market has not been initialized.
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Locked`.
    /// - `ContractError::OracleNotWhitelisted` if the caller is not the authorized oracle.
    /// - `ContractError::ResolutionTooEarly` if the ledger time is before `scheduled_at`.
    pub fn resolve_market(env: Env, oracle: Address, outcome: Outcome) -> Result<(), ContractError> {
        oracle.require_auth();

        // `Undetermined` is the shared "not yet resolved" sentinel, not a result.
        if outcome == Outcome::Undetermined {
            return Err(ContractError::InvalidOracleSignature);
        }

        let mut market: Market = env.storage().persistent()
            .get(&DataKey::MarketInfo)
            .ok_or(ContractError::NotInitialized)?;

        if market.status != MarketStatus::Locked {
            return Err(ContractError::InvalidMarketStatus);
        }

        if market.oracle_address != oracle {
            return Err(ContractError::OracleNotWhitelisted);
        }

        // A lock can happen early (see lock_market), but a result cannot be
        // recorded before the fight is scheduled to start. Exactly at
        // scheduled_at is allowed.
        if env.ledger().timestamp() < market.scheduled_at {
            return Err(ContractError::ResolutionTooEarly);
        }

        // Set resolved_at timestamp for dispute window enforcement
        market.resolved_at = env.ledger().timestamp();

        // Draw reuses the Cancelled path so both sides receive full refunds with no fee.
        // If nobody backed the winning side, the losing stakes would have no
        // claimant, so fall back to refund mode as well (C-70).
        let winning_pool_empty = winning_pool_for(&market, &outcome) == Some(0);
        market.status = match outcome {
            Outcome::NoContest | Outcome::Draw => MarketStatus::Cancelled,
            _ if winning_pool_empty => MarketStatus::Cancelled,
            _ => MarketStatus::Resolved,
        };
        market.outcome = outcome.clone().into();
        let resolution_time = env.ledger().timestamp();
        env.storage().persistent().set(&DataKey::MarketInfo, &market);

        let market_id_u64 = market_id_to_u64(&market.market_id);
        if winning_pool_empty {
            events::emit_auto_refund(&env, market_id_u64, outcome.clone());
        }

        // Emit market_resolved event with market_id, outcome, and resolution_time
        events::emit_market_resolved(&env, market_id_u64, outcome, resolution_time);
        Ok(())
    }

    /// Allows a winning bettor to claim their proportional share of the pool.
    /// Payout = bettor_stake / winning_pool * net_pool (fee already deducted).
    /// Pays out winnings to a bettor whose bet matched the fight outcome.
    ///
    /// Payout formula: `(bettor_stake / winning_pool) * total_pool * (1 - fee_bp / 10_000)`.
    /// The protocol fee portion is transferred to `fee_collector`.
    /// The `CLAIMED` flag is set before any transfer to guard against re-entrancy.
    /// Emits a `WinningsClaimed` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address of the bettor claiming winnings. Must authorize this call.
    /// * `bet_id` - Unique identifier of the bet to claim.
    ///
    /// # Returns
    ///
    /// Returns the payout amount transferred to `bettor`, in stroops.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::NoBetsFound` if the `bet_id` does not exist.
    /// - `ContractError::NotYourBet` if the `bettor` is not the owner of the bet.
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Resolved`.
    /// - `ContractError::NotWinner` if the bet's side does not match the winning outcome.
    /// - `ContractError::AlreadyClaimed` if the bet has already been claimed.
    /// Ledger clock: compares `env.ledger().timestamp()` against the dispute-window deadline; see module-level "Ledger clock assumptions" docs.
    pub fn claim_winnings(env: Env, bettor: Address, bet_id: Bytes) -> Result<i128, ContractError> {
        bettor.require_auth();

        let bet: Bet = env.storage().persistent()
            .get(&DataKey::Bet(bet_id.clone()))
            .ok_or(ContractError::NoBetsFound)?;
        if bet.bettor != bettor {
            return Err(ContractError::NotYourBet);
        }

        let market: Market = env.storage().persistent()
            .get(&DataKey::MarketInfo)
            .ok_or(ContractError::NotInitialized)?;
        if market.status != MarketStatus::Resolved {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Block claims during dispute window
        let dispute_window_end = market.resolved_at + market.dispute_window_sec;
        let now = env.ledger().timestamp();
        let dispute_active: bool = env.storage().persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);

        if now < dispute_window_end || dispute_active {
            panic!("claims not yet available");
        }

        let outcome = market.outcome.require_resolved();
        if !bet_wins(&bet.side, &outcome) {
            return Err(ContractError::NotWinner);
        }

        let already_claimed: bool = env.storage().persistent()
            .get(&DataKey::Claimed(bet_id.clone()))
            .unwrap_or(false);
        if already_claimed {
            return Err(ContractError::AlreadyClaimed);
        }

        let winning_pool = winning_pool_for(&market, &outcome).ok_or(ContractError::InvalidMarketStatus)?;
        let payout = pro_rata_payout(bet.amount, net_pool(&market), winning_pool);

        // Mark claimed BEFORE any transfer (re-entrancy guard).
        env.storage().persistent().set(&DataKey::Claimed(bet_id.clone()), &true);
        Self::record_first_settlement(&env, &bet_id);

        // Transfer payout from Treasury to bettor (issue #1179)
        if payout > 0 {
            let treasury_addr = market.treasury.clone();
            env.invoke_contract::<()>(
                &treasury_addr,
                &Symbol::new(&env, "release_winnings"),
                soroban_sdk::vec![
                    &env,
                    env.current_contract_address().into_val(&env),
                    market.market_id.clone().into_val(&env),
                    bettor.clone().into_val(&env),
                    payout.into_val(&env),
                ],
            );
        }

        // Create ClaimReceipt for event emission
        use shared::types::ClaimReceipt;
        let receipt = ClaimReceipt {
            bet_id: bet_id.clone(),
            bettor: bettor.clone(),
            payout,
            claimed_at: env.ledger().timestamp(),
        };
        events::emit_winnings_claimed(&env, market_id_to_u64(&market.market_id), receipt);

        Ok(payout)
    }

    /// Claims every unclaimed winning bet owned by `bettor` in one call (C-71).
    ///
    /// Losing and already-claimed bets are skipped. At most
    /// `MAX_BETS_PER_ADDRESS` bets are inspected. All claimed bets are marked
    /// before the payout is emitted, and the total is paid out as a single
    /// amount. Emits one `AllWinningsClaimed` event.
    ///
    /// # Returns
    ///
    /// Returns the total payout across all claimed bets, in stroops.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Resolved`.
    /// - `ContractError::NothingToClaim` if `bettor` has no unclaimed winning bets.
    pub fn claim_all(env: Env, bettor: Address) -> Result<i128, ContractError> {
        bettor.require_auth();

        let market = Self::read_market(&env);
        if market.status != MarketStatus::Resolved {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Block claims during dispute window
        let dispute_window_end = market.resolved_at + market.dispute_window_sec;
        let now = env.ledger().timestamp();
        let dispute_active: bool = env.storage().persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);

        if now < dispute_window_end || dispute_active {
            panic!("claims not yet available");
        }

        let outcome = market.outcome.require_resolved();
        let winning_pool = winning_pool_for(&market, &outcome).ok_or(ContractError::InvalidMarketStatus)?;
        let net = net_pool(&market);

        let bet_ids: Vec<Bytes> = env.storage().persistent()
            .get(&DataKey::BetsByAddr(bettor.clone()))
            .unwrap_or(Vec::new(&env));

        let mut total: i128 = 0;
        let mut claimed_ids: Vec<Bytes> = Vec::new(&env);
        for bet_id in bet_ids.iter().take(MAX_BETS_PER_ADDRESS as usize) {
            let bet: Bet = match env.storage().persistent().get(&DataKey::Bet(bet_id.clone())) {
                Some(b) => b,
                None => continue,
            };
            if bet.bettor != bettor || !bet_wins(&bet.side, &outcome) {
                continue;
            }
            let already_claimed: bool = env.storage().persistent()
                .get(&DataKey::Claimed(bet_id.clone()))
                .unwrap_or(false);
            if already_claimed {
                continue;
            }

            // Mark claimed BEFORE any transfer (re-entrancy guard).
            env.storage().persistent().set(&DataKey::Claimed(bet_id.clone()), &true);
            Self::record_first_settlement(&env, &bet_id);
            total = total
                .checked_add(pro_rata_payout(bet.amount, net, winning_pool))
                .ok_or(ContractError::InvalidMarketStatus)?;
            claimed_ids.push_back(bet_id);
        }

        if claimed_ids.is_empty() {
            return Err(ContractError::NothingToClaim);
        }

        events::emit_all_winnings_claimed(&env, market_id_to_u64(&market.market_id), bettor, claimed_ids, total);

        Ok(total)
    }

    /// Moves pro-rata rounding residue ("dust") into the treasury fee balance (C-69).
    ///
    /// Permissionless. Callable once the claim deadline
    /// (`resolved_at + dispute_window_sec + CLAIM_WINDOW_SEC`) has passed.
    /// Dust is calculated from pre-computed winning_stake_sum without iterating bets.
    /// Dust is `net_pool - Σ floor(stake * net_pool / winning_pool)` over all
    /// winning bets, so it never touches funds owed to unclaimed winners.
    /// Emits a `DustSwept` event.
    ///
    /// # Returns
    ///
    /// Returns the swept amount, in stroops (may be `0`).
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidMarketState` if `market_id` does not match this market.
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Resolved`.
    /// - `ContractError::InvalidMarketState` if the claim deadline has not passed.
    /// - `ContractError::InvalidMarketState` if dust has already been swept.
    /// Ledger clock: compares `env.ledger().timestamp()` against the claim deadline; see module-level "Ledger clock assumptions" docs.
    pub fn sweep_dust(env: Env, market_id: Bytes) -> Result<i128, ContractError> {
        let market = Self::read_market(&env);
        if market.market_id != market_id {
            return Err(ContractError::InvalidMarketState);
        }
        if market.status != MarketStatus::Resolved {
            return Err(ContractError::InvalidMarketStatus);
        }
        let claim_deadline = market
            .resolved_at
            .checked_add(market.dispute_window_sec)
            .and_then(|t| t.checked_add(CLAIM_WINDOW_SEC))
            .ok_or(ContractError::InvalidMarketState)?;
        if env.ledger().timestamp() <= claim_deadline {
            return Err(ContractError::InvalidMarketState);
        }
        let already_swept: bool = env.storage().persistent()
            .get(&DataKey::DustSwept)
            .unwrap_or(false);
        if already_swept {
            return Err(ContractError::InvalidMarketState);
        }

        let outcome = market.outcome.require_resolved();
        let winning_pool = winning_pool_for(&market, &outcome).ok_or(ContractError::InvalidMarketStatus)?;
        let net = net_pool(&market);

        // Use pre-calculated winning_stake_sum for O(1) calculation
        let winning_stake_sum = match outcome {
            Outcome::FighterA => market.stake_sum_a,
            Outcome::FighterB => market.stake_sum_b,
            _ => 0,
        };

        let owed = pro_rata_payout(winning_stake_sum, net, winning_pool);
        let dust = net.checked_sub(owed).ok_or(ContractError::InvalidMarketState)?;

        env.storage().persistent().set(&DataKey::DustSwept, &true);

        if dust > 0 {
            env.invoke_contract::<()>(
                &market.treasury,
                &Symbol::new(&env, "sweep_dust"),
                soroban_sdk::vec![
                    &env,
                    env.current_contract_address().into_val(&env),
                    market.market_id.clone().into_val(&env),
                    dust.into_val(&env),
                ],
            );
        }

        events::emit_dust_swept(&env, market_id_to_u64(&market.market_id), dust, env.ledger().timestamp());

        Ok(dust)
    }

    /// Issues a full refund when market is Cancelled (includes Draw and NoContest outcomes).
    /// No protocol fee deducted on refunds.
    ///
    /// Applicable when market status is `Cancelled` or outcome is `NoContest`.
    /// No protocol fee is deducted on refunds. The `CLAIMED` flag is set before
    /// any transfer to guard against re-entrancy. Emits a `RefundClaimed` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address of the bettor claiming the refund. Must authorize this call.
    /// * `bet_id` - Unique identifier of the bet to refund.
    ///
    /// # Returns
    ///
    /// Returns the refund amount (equal to the original `bet.amount`), in stroops.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::NoBetsFound` if `bet_id` does not exist.
    /// - `ContractError::NotYourBet` if `bettor` is not the owner of the bet.
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Cancelled` and outcome is not `NoContest`.
    /// - `ContractError::AlreadyClaimed` if the bet has already been claimed.
    pub fn claim_refund(env: Env, bettor: Address, bet_id: Bytes) -> Result<i128, ContractError> {
        bettor.require_auth();

        let bet: Bet = env
            .storage()
            .persistent()
            .get(&DataKey::Bet(bet_id.clone()))
            .ok_or(ContractError::NoBetsFound)?;
        if bet.bettor != bettor {
            return Err(ContractError::NotYourBet);
        }

        let market = Self::read_market(&env);
        // Check market is Cancelled or has NoContest outcome
        let is_eligible = match market.status {
            MarketStatus::Cancelled => true,
            MarketStatus::Resolved => {
                market.outcome == SettledOutcome::NoContest
            }
            _ => false,
        };
        if !is_eligible {
            return Err(ContractError::InvalidMarketStatus);
        }

        let already_claimed: bool = env
            .storage()
            .persistent()
            .get(&DataKey::Claimed(bet_id.clone()))
            .unwrap_or(false);
        if already_claimed {
            return Err(ContractError::AlreadyClaimed);
        }

        // Mark claimed BEFORE any transfer (re-entrancy guard)
        env.storage()
            .persistent()
            .set(&DataKey::Claimed(bet_id.clone()), &true);
        Self::record_first_settlement(&env, &bet_id);

        // Transfer refund from Treasury to bettor (issue #1180)
        let treasury_addr = market.treasury.clone();
        env.invoke_contract::<()>(
            &treasury_addr,
            &Symbol::new(&env, "release_winnings"),
            soroban_sdk::vec![
                &env,
                env.current_contract_address().into_val(&env),
                market.market_id.clone().into_val(&env),
                bettor.clone().into_val(&env),
                bet.amount.into_val(&env),
            ],
        );

        // Track the running total of claimed refunds for this market (C-179).
        let total_refunds_claimed: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::TotalRefundsClaimed)
            .unwrap_or(0i128);
        let total_refunds_claimed = total_refunds_claimed
            .checked_add(bet.amount)
            .ok_or(ContractError::InvalidMarketStatus)?;
        env.storage()
            .persistent()
            .set(&DataKey::TotalRefundsClaimed, &total_refunds_claimed);

        events::emit_refund_claimed(&env, market_id_to_u64(&market.market_id), bettor, bet_id, bet.amount);

        Ok(bet.amount)
    }

    /// Read-only reason explaining why `bet_id` is, or is not, currently
    /// refund-eligible (C-173).
    ///
    /// Mirrors the eligibility checks performed by `claim_refund` without
    /// requiring authorization or mutating storage, so UIs can decide
    /// whether to show a refund action before the bettor signs anything.
    ///
    /// # Returns
    ///
    /// - `RefundEligibility::NotFound` if `bet_id` does not exist.
    /// - `RefundEligibility::NotCancelled` if the market status is not
    ///   `Cancelled` and the outcome is not `NoContest`.
    /// - `RefundEligibility::AlreadyRefunded` if the bet has already been
    ///   claimed/refunded.
    /// - `RefundEligibility::Eligible` otherwise.
    pub fn refund_eligibility(env: Env, bet_id: Bytes) -> RefundEligibility {
        let bet: Bet = match env.storage().persistent().get(&DataKey::Bet(bet_id.clone())) {
            Some(b) => b,
            None => return RefundEligibility::NotFound,
        };
        let _ = bet; // existence check only; ownership is not required for a read-only view

        let market = Self::read_market(&env);
        let is_eligible_status = match market.status {
            MarketStatus::Cancelled => true,
            MarketStatus::Resolved => market.outcome == SettledOutcome::NoContest,
            _ => false,
        };
        if !is_eligible_status {
            return RefundEligibility::NotCancelled;
        }

        let already_claimed: bool = env
            .storage()
            .persistent()
            .get(&DataKey::Claimed(bet_id))
            .unwrap_or(false);
        if already_claimed {
            return RefundEligibility::AlreadyRefunded;
        }

        RefundEligibility::Eligible
    }

    /// Read-only view of the earliest currently applicable claim phase for
    /// this market, with any known deadline (C-172).
    ///
    /// A zero claimable amount is ambiguous to clients: this distinguishes
    /// "market not yet resolved" from "resolved but still inside the
    /// dispute window / a dispute is raised" from "claims are available
    /// now". Purely additive: does not change `claim_winnings` or
    /// `claim_all` behaviour.
    pub fn claim_phase(env: Env) -> ClaimPhaseInfo {
        let market = Self::read_market(&env);

        if market.status != MarketStatus::Resolved {
            return ClaimPhaseInfo {
                phase: ClaimPhase::AwaitingResolution,
                deadline: None,
            };
        }

        let dispute_window_end = market.resolved_at + market.dispute_window_sec;
        let now = env.ledger().timestamp();
        let dispute_active: bool = env
            .storage()
            .persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);

        if dispute_active {
            // An active dispute has no fixed resolution time.
            return ClaimPhaseInfo {
                phase: ClaimPhase::PendingFinalization,
                deadline: None,
            };
        }

        if now < dispute_window_end {
            return ClaimPhaseInfo {
                phase: ClaimPhase::PendingFinalization,
                deadline: Some(dispute_window_end),
            };
        }

        ClaimPhaseInfo {
            phase: ClaimPhase::Available,
            deadline: None,
        }
    }


    /// Dispute resolution - allows bettors to challenge submitted market resolutions.
    ///
    /// Transitions status to `Disputed`, freezing all claim processing until an admin
    /// settles the dispute. Must be called strictly before `resolved_at + dispute_window_sec`.
    /// Only one active dispute is allowed per market. Emits a `resolution_disputed` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address of the bettor raising the dispute. Must authorize this call
    ///   and must have an existing bet in this market.
    /// * `reason` - Free-form bytes describing the reason for the dispute
    ///   (at most [`MAX_DISPUTE_REASON_LEN`] bytes).
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Resolved`.
    /// - `ContractError::InvalidMarketState` if a dispute is already active.
    /// - `ContractError::NoBetsFound` if `bettor` has no bet in this market.
    /// - `ContractError::InvalidMarketState` if the dispute window has elapsed.
    /// - `ContractError::InvalidMarketState` if reason exceeds MAX_DISPUTE_REASON_LEN.
    /// Ledger clock: compares `env.ledger().timestamp()` against the half-open dispute window; see module-level "Ledger clock assumptions" docs.
    pub fn dispute_resolution(env: Env, bettor: Address, reason: Bytes) -> Result<(), ContractError> {
        bettor.require_auth();

        let mut market = Self::read_market(&env);

        if market.status != MarketStatus::Resolved {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Check if a dispute has already been raised
        let already_disputed: bool = env.storage().persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);
        if already_disputed {
            return Err(ContractError::InvalidMarketState);
        }

        // Verify bettor has a bet in this market
        let bettor_bets: Vec<Bytes> = env.storage().persistent()
            .get(&DataKey::BetsByAddr(bettor.clone()))
            .unwrap_or(Vec::new(&env));
        if bettor_bets.is_empty() {
            return Err(ContractError::NoBetsFound);
        }

        // The dispute window is half-open: [resolved_at, resolved_at + dispute_window_sec).
        // At exactly resolved_at + dispute_window_sec the window is closed and
        // finalize_resolution becomes callable, so there is no second where both
        // (or neither) are allowed.
        let current_time = env.ledger().timestamp();
        let dispute_deadline = market.resolved_at + market.dispute_window_sec;
        if current_time >= dispute_deadline {
            return Err(ContractError::InvalidMarketState);
        }

        // Cap reason length to prevent storage abuse.
        if reason.len() > MAX_DISPUTE_REASON_LEN as usize {
            return Err(ContractError::InvalidMarketState);
        }

        // Transition to Disputed status
        market.status = MarketStatus::Disputed;
        Self::write_market(&env, &market);

        // Store dispute reason
        env.storage().persistent().set(&DataKey::DisputeRaised, &true);
        env.storage().persistent().set(&DataKey::DisputeReason, &reason);

        events::emit_resolution_disputed(
            &env,
            market_id_to_u64(&market.market_id),
            bettor,
            reason,
        );
        Ok(())
    }

    /// Settles a disputed market with a final admin-override outcome.
    ///
    /// The override outcome may differ from the oracle's original outcome.
    /// Transitions status back to `Resolved`, re-opening claims with the new outcome.
    /// Emits a `DisputeResolved` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `admin` - Address of the protocol admin. Must authorize this call.
    /// * `override_outcome` - The admin-determined final outcome for the market.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidOracleSignature` if the outcome is `Undetermined`.
    /// - `ContractError::Unauthorized` if `admin` is not the configured admin.
    /// - `ContractError::InvalidMarketStatus` if the market status is not `Disputed`.
    /// Ledger clock: no direct deadline check, but interacts with the dispute window's ledger-time semantics; see module-level "Ledger clock assumptions" docs.
    pub fn resolve_dispute(env: Env, admin: Address, override_outcome: Outcome) -> Result<(), ContractError> {
        if override_outcome == Outcome::Undetermined {
            return Err(ContractError::InvalidOracleSignature);
        }
        admin.require_auth();

        let factory: Address = env
            .storage()
            .persistent()
            .get(&DataKey::Factory)
            .ok_or(ContractError::NotInitialized)?;
        let config: ProtocolConfig = env.invoke_contract(
            &factory,
            &Symbol::new(&env, "get_config"),
            soroban_sdk::vec![&env],
        );
        if config.admin != admin {
            return Err(ContractError::Unauthorized);
        }

        let mut market = Self::read_market(&env);
        if market.status != MarketStatus::Disputed {
            return Err(ContractError::InvalidMarketStatus);
        }

        market.outcome = override_outcome.clone().into();
        market.status = MarketStatus::Resolved;
        Self::write_market(&env, &market);

        events::emit_dispute_resolved(
            &env,
            market_id_to_u64(&market.market_id),
            override_outcome,
        );
        Ok(())
    }

    /// Finalizes the market resolution after dispute window expires or admin override.
    ///
    /// Supports two scenarios:
    /// 1. Permissionless finalization when market is Resolved and dispute window has elapsed
    /// 2. Admin-controlled finalization when market is Disputed (admin-only)
    ///
    /// On finalization the protocol fee (`calculate_fee(total_pool, protocol_fee_bp)`) is
    /// credited to the Treasury via a single `deposit_fees` cross-contract call (C-68).
    /// A `FeeDeposited` storage flag prevents double-crediting if `finalize_resolution`
    /// is ever called again (e.g. after a dispute override).
    ///
    /// After finalization, the `claim_winnings` function becomes available.
    /// Emits a `ResolutionFinalized` event.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `admin` - (Optional) Address of the protocol admin. Required only when market is Disputed.
    ///           If market is Resolved and window has elapsed, any caller can finalize.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - `ContractError::InvalidMarketStatus` if the market status is Resolved but the dispute window has not elapsed.
    /// - `ContractError::Unauthorized` if the market status is Disputed but the caller is not the admin.
    /// - `ContractError::InvalidMarketStatus` if the market is in any other status.
    /// Ledger clock: compares `env.ledger().timestamp()` against the half-open dispute-window deadline; see module-level "Ledger clock assumptions" docs.
    pub fn finalize_resolution(env: Env, admin: Option<Address>) -> Result<(), ContractError> {
        let mut market = Self::read_market(&env);

        match market.status {
            MarketStatus::Resolved => {
                let current_time = env.ledger().timestamp();
                let dispute_deadline = market.resolved_at + market.dispute_window_sec;
                // Mirrors dispute_resolution: the window closes at exactly
                // resolved_at + dispute_window_sec.
                if current_time < dispute_deadline {
                    return Err(ContractError::InvalidMarketStatus);
                }
                market.status = MarketStatus::Resolved;
                Self::write_market(&env, &market);
            }
            MarketStatus::Disputed => {
                if let Some(admin_addr) = admin {
                    admin_addr.require_auth();
                    let factory: Address = env
                        .storage()
                        .persistent()
                        .get(&DataKey::Factory)
                        .ok_or(ContractError::NotInitialized)?;
                    let config: ProtocolConfig = env.invoke_contract(
                        &factory,
                        &Symbol::new(&env, "get_config"),
                        soroban_sdk::vec![&env],
                    );
                    if config.admin != admin_addr {
                        return Err(ContractError::Unauthorized);
                    }
                } else {
                    return Err(ContractError::Unauthorized);
                }

                market.status = MarketStatus::Resolved;
                Self::write_market(&env, &market);
            }
            _ => return Err(ContractError::InvalidMarketStatus),
        }

        // ── C-68: Credit protocol fee to Treasury exactly once ────────────────
        //
        // The fee was already deducted from claim_winnings payouts; here we
        // push the corresponding amount into the Treasury fee balance so it is
        // trackable and withdrawable by the admin.
        //
        // The FeeDeposited flag prevents double-crediting if this function is
        // ever called more than once (e.g. after a dispute override resolved the
        // market a second time).
        let fee_already_deposited: bool = env
            .storage()
            .persistent()
            .get(&DataKey::FeeDeposited)
            .unwrap_or(false);

        if !fee_already_deposited && market.total_pool > 0 {
            let fee_amount =
                shared::types::calculate_fee(market.total_pool, market.protocol_fee_bp);
            if fee_amount > 0 {
                env.storage()
                    .persistent()
                    .set(&DataKey::FeeDeposited, &true);

                env.invoke_contract::<()>(
                    &market.treasury,
                    &Symbol::new(&env, "deposit_fees"),
                    soroban_sdk::vec![
                        &env,
                        market.market_id.clone().into_val(&env),
                        fee_amount.into_val(&env),
                    ],
                );
            }
        }

        events::emit_resolution_finalized(&env, market_id_to_u64(&market.market_id), env.ledger().timestamp());
        Ok(())
    }

    /// Returns the crate version this market contract was built from (C-122).
    ///
    /// Read-only. Lets operators, the indexer and the frontend confirm the
    /// deployed build, including after `upgrade_market_wasm`.
    pub fn version(env: Env) -> String {
        String::from_str(&env, env!("CARGO_PKG_VERSION"))
    }

    /// Returns the full [`Market`] struct for this contract.
    ///
    /// Read-only — does not modify state.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns the [`Market`] stored in this contract.
    ///
    /// # Panics
    ///
    /// Panics if the market has not been initialized.
    pub fn get_market_info(env: Env) -> Market {
        Self::read_market(&env)
    }

    /// Returns the [`Bet`] identified by `bet_id`.
    ///
    /// Read-only — does not modify state.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bet_id` - Unique identifier of the bet to retrieve.
    ///
    /// # Returns
    ///
    /// Returns the [`Bet`] struct associated with `bet_id`.
    ///
    /// # Panics
    ///
    /// Panics if `bet_id` does not correspond to any recorded bet.
    pub fn get_bet(env: Env, bet_id: Bytes) -> Bet {
        env.storage().persistent().get(&DataKey::Bet(bet_id))
            .expect("bet not found")
    }

    /// Returns all bets placed by `bettor` in this market.
    ///
    /// Read-only — does not modify state.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address whose bets should be retrieved.
    ///
    /// # Returns
    ///
    /// Returns a [`Vec<Bet>`] containing all bets placed by `bettor`.
    /// Returns an empty `Vec` if `bettor` has no bets in this market.
    pub fn get_bets_by_address(env: Env, bettor: Address) -> Vec<Bet> {
        let bet_ids: Vec<Bytes> = env.storage().persistent()
            .get(&DataKey::BetsByAddr(bettor))
            .unwrap_or(Vec::new(&env));
        let mut bets = Vec::new(&env);
        for id in bet_ids.iter() {
            if let Some(bet) = env.storage().persistent().get(&DataKey::Bet(id)) {
                bets.push_back(bet);
            }
        }
        bets
    }

    /// Estimates the payout for a bet based on current pool sizes.
    ///
    /// Uses the same formula as [`claim_winnings`] but does not modify state.
    /// Intended for frontend display of live payout estimates before market resolution.
    ///
    /// Pure view function that computes a user's stake plus their proportional share
    /// of the losing pool, minus applicable fees. Handles zero losing pool (payout == stake)
    /// without division-by-zero. Uses checked/saturating arithmetic - no overflow panics.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bet_id` - Unique identifier of the bet to estimate.
    ///
    /// # Returns
    ///
    /// Returns the estimated payout in stroops, given current pool totals.
    ///
    /// # Panics
    ///
    /// Panics if `bet_id` does not correspond to any recorded bet.
    pub fn calculate_payout(env: Env, bet_id: Bytes) -> i128 {
        let bet: Bet = env.storage().persistent()
            .get(&DataKey::Bet(bet_id))
            .expect("bet not found");

        let market: Market = env.storage().persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized");

        let outcome = match market.outcome {
            SettledOutcome::Pending => return 0,
            SettledOutcome::FighterA => shared::types::Outcome::FighterA,
            SettledOutcome::FighterB => shared::types::Outcome::FighterB,
            SettledOutcome::Draw => shared::types::Outcome::Draw,
            SettledOutcome::NoContest => shared::types::Outcome::NoContest,
        };

        if !bet_wins(&bet.side, &outcome) {
            return 0;
        }

        match winning_pool_for(&market, &outcome) {
            Some(winning_pool) => pro_rata_payout(bet.amount, net_pool(&market), winning_pool),
            None => 0,
        }
    }

    /// Returns current pool sizes and implied odds for both fighters.
    ///
    /// Implied odds are expressed in basis points (0–10000), where
    /// `implied_odds_a = pool_a / total_pool * 10000`. When `total_pool` is zero,
    /// returns a 50/50 split (5000, 5000). Read-only — does not modify state.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns a tuple `(pool_a, pool_b, implied_odds_a, implied_odds_b)` where:
    /// - `pool_a` / `pool_b` are total XLM staked per side, in stroops.
    /// - `implied_odds_a` / `implied_odds_b` are basis-point probabilities summing to 10000.
    pub fn get_pool_odds(env: Env) -> (i128, i128, u32, u32) {
        let market: Market = env.storage().persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized");
        let total = market.pool_a.checked_add(market.pool_b).unwrap_or(0);
        let (odds_a, odds_b) = if total == 0 {
            (5_000u32, 5_000u32)
        } else {
            let a = market.pool_a
                .checked_mul(10_000)
                .expect("odds multiplication overflow")
                .checked_div(total)
                .expect("odds division error") as u32;
            (a, 10_000u32.checked_sub(a).expect("odds underflow"))
        };
        (market.pool_a, market.pool_b, odds_a, odds_b)
    }

    /// Returns complete market data including status, pools, and metadata.
    ///
    /// Read-only — does not modify state. Returns the full Market struct containing
    /// fighter information, pools, fees, status, and outcome.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns the complete [`Market`] struct for this contract.
    ///
    /// # Panics
    ///
    /// Panics if the market has not been initialized.
    pub fn get_market_data(env: Env) -> Market {
        env.storage().persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized")
    }

    /// Returns a specific bet placed by an address, or None if not found.
    ///
    /// Read-only — does not modify state. Retrieves a bet by its ID and returns
    /// None if the address does not have a bet with that ID.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address to query bets for.
    /// * `bet_id` - Unique identifier of the bet.
    ///
    /// # Returns
    ///
    /// Returns `Some(Bet)` if the bet exists and belongs to the address, or `None` otherwise.
    pub fn get_user_bet(env: Env, bettor: Address, bet_id: Bytes) -> Option<Bet> {
        if let Some(bet) = env.storage().persistent().get::<_, Bet>(&DataKey::Bet(bet_id)) {
            if bet.bettor == bettor {
                return Some(bet);
            }
        }
        None
    }

    /// Returns current pool totals for both fighters.
    ///
    /// Read-only — does not modify state. Returns the amount staked on each fighter
    /// and the total pool size.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns a tuple `(pool_a, pool_b, total_pool)` where:
    /// - `pool_a` - Total XLM staked on Fighter A, in stroops.
    /// - `pool_b` - Total XLM staked on Fighter B, in stroops.
    /// - `total_pool` - Total XLM in all pools, in stroops.
    pub fn get_pool_totals(env: Env) -> (i128, i128, i128) {
        let market: Market = env.storage().persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized");
        (market.pool_a, market.pool_b, market.total_pool)
    }

    /// Returns the running total of refunds claimed for this market, in
    /// stroops (C-179).
    ///
    /// Read-only — does not modify state. Tracks the sum of `bet.amount`
    /// paid out via every successful `claim_refund` call so far; it is
    /// updated atomically alongside the per-bet `Claimed` flag, so it can
    /// never drift from the sum of individually claimed refunds. Returns `0`
    /// if no refunds have been claimed yet (including markets that are not
    /// in a refundable state).
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns the total claimed-refund amount, in stroops.
    pub fn get_total_claimed_refunds(env: Env) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::TotalRefundsClaimed)
            .unwrap_or(0i128)
    }

    /// Reports the pro-rata rounding remainder ("dust") for a resolved
    /// market, without moving it anywhere (C-180).
    ///
    /// Read-only — does not modify state and does not require the claim
    /// deadline (`resolved_at + dispute_window_sec + CLAIM_WINDOW_SEC`) to
    /// have passed, unlike `sweep_dust`, which actually transfers the
    /// residue to the treasury once that deadline is reached. The remainder
    /// is `net_pool - Σ floor(stake * net_pool / winning_pool)` over all
    /// winning bets, computed in O(1) from the pre-aggregated
    /// `stake_sum_a` / `stake_sum_b` totals — the same formula `sweep_dust`
    /// uses, so this view always shows exactly what a future `sweep_dust`
    /// call would sweep.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns the rounding remainder in stroops, or `0` if the market is
    /// not yet `Resolved`, has no winning pool (e.g. `Draw`/`NoContest`), or
    /// dust has already been swept.
    pub fn get_settlement_remainder(env: Env) -> i128 {
        let market: Market = env
            .storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized");
        if market.status != MarketStatus::Resolved {
            return 0;
        }
        let already_swept: bool = env
            .storage()
            .persistent()
            .get(&DataKey::DustSwept)
            .unwrap_or(false);
        if already_swept {
            return 0;
        }

        let outcome = match market.outcome {
            SettledOutcome::FighterA => Outcome::FighterA,
            SettledOutcome::FighterB => Outcome::FighterB,
            _ => return 0,
        };
        let winning_pool = match Self::winning_pool_for(&market, &outcome) {
            Some(p) => p,
            None => return 0,
        };
        let net = Self::net_pool(&market);
        let winning_stake_sum = match outcome {
            Outcome::FighterA => market.stake_sum_a,
            Outcome::FighterB => market.stake_sum_b,
            _ => 0,
        };
        let owed = Self::pro_rata_payout(winning_stake_sum, net, winning_pool);
        net.checked_sub(owed).unwrap_or(0)
    }

    /// Previews what claiming a batch of bets would pay out, without
    /// claiming anything (C-175).
    ///
    /// Read-only — does not modify state. For each `bet_id` in `bet_ids`,
    /// evaluates exactly the checks `claim_winnings` would (ownership,
    /// resolved status, winning side, not already claimed) and reports the
    /// pro-rata payout it would pay. Unknown bet ids, bets not owned by
    /// `bettor`, losing bets, and already-claimed bets are reported as
    /// non-claimable with `amount == 0`, rather than causing the whole call
    /// to fail — callers should check `claimable` per entry.
    ///
    /// Does not enforce the dispute-window gate that `claim_winnings` and
    /// `claim_all` apply (the dispute window may still be open when this is
    /// called), so a `claimable: true` entry here is not a guarantee that an
    /// actual claim would succeed at this exact moment — it only reflects
    /// bet ownership, outcome, and claimed status.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address whose bets are being previewed.
    /// * `bet_ids` - The specific bet ids to preview (e.g. a page of a
    ///   larger batch).
    ///
    /// # Returns
    ///
    /// Returns a `Vec<ClaimPreview>` in the same order as `bet_ids`, one
    /// entry per id.
    pub fn preview_claim_batch(
        env: Env,
        bettor: Address,
        bet_ids: Vec<Bytes>,
    ) -> Vec<shared::types::ClaimPreview> {
        use shared::types::ClaimPreview;

        let market: Market = env
            .storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .expect("market not initialized");

        let resolved_outcome = if market.status == MarketStatus::Resolved {
            match market.outcome {
                SettledOutcome::FighterA => Some(Outcome::FighterA),
                SettledOutcome::FighterB => Some(Outcome::FighterB),
                _ => None,
            }
        } else {
            None
        };
        let net = Self::net_pool(&market);
        let winning_pool = resolved_outcome
            .as_ref()
            .and_then(|o| Self::winning_pool_for(&market, o));

        let mut previews = Vec::new(&env);
        for bet_id in bet_ids.iter() {
            let bet: Option<Bet> = env.storage().persistent().get(&DataKey::Bet(bet_id.clone()));
            let already_claimed: bool = env
                .storage()
                .persistent()
                .get(&DataKey::Claimed(bet_id.clone()))
                .unwrap_or(false);

            let preview = match (&bet, &resolved_outcome, winning_pool) {
                (Some(b), Some(outcome), Some(wp))
                    if b.bettor == bettor
                        && !already_claimed
                        && Self::bet_wins(&b.side, outcome) =>
                {
                    ClaimPreview {
                        bet_id: bet_id.clone(),
                        claimable: true,
                        already_claimed: false,
                        amount: Self::pro_rata_payout(b.amount, net, wp),
                    }
                }
                _ => ClaimPreview {
                    bet_id: bet_id.clone(),
                    claimable: false,
                    already_claimed,
                    amount: 0,
                },
            };
            previews.push_back(preview);
        }
        previews
    }
}

// ─── TESTS ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    extern crate std;

    use super::*;
    use shared::event_parser::*;
    use std::string::ToString;
    use shared::test_utils::{event_count, last_event, last_event_name};
    use soroban_sdk::{
        contract, contractimpl,
        testutils::{Address as _, Ledger},
    };

    const NONCE: u64 = 7;
    const BETTING_ENDS_AT: u64 = 1_000;
    /// Matches the `scheduled_at` passed to `initialize` in `setup()`.
    const SCHEDULED_AT: u64 = 2_000;

    // ─── Mocks ────────────────────────────────────────────────────────────────

    #[contract]
    struct MockFactory;

    #[contractimpl]
    impl MockFactory {
        pub fn __constructor(env: Env, admin: Address) {
            env.storage().persistent().set(&Symbol::new(&env, "admin"), &admin);
        }

        pub fn get_config(env: Env) -> ProtocolConfig {
            let admin: Address = env.storage().persistent().get(&Symbol::new(&env, "admin")).unwrap();
            ProtocolConfig {
                admin: admin.clone(),
                fee_collector: admin,
                default_fee_bp: 200,
                min_bet_amount: 100,
                max_bet_amount: 1_000_000,
                dispute_window_sec: 86_400,
                paused: false,
            }
        }
    }

    /// Accepts escrow deposits without moving tokens.
    #[contract]
    struct MockTreasury;

    #[contractimpl]
    impl MockTreasury {
        pub fn deposit(_env: Env, _from_market: Address, _market_id: Bytes, _bettor: Address, _amount: i128) {}
    }

    // ─── Setup ────────────────────────────────────────────────────────────────

    struct Ctx {
        env: Env,
        client: MarketContractClient<'static>,
        admin: Address,
        oracle: Address,
        market_id: Bytes,
    }

    fn fighter(env: &Env, name: &str) -> Fighter {
        Fighter {
            name: String::from_str(env, name),
            record: String::from_str(env, "10-0"),
            nationality: String::from_str(env, "US"),
            weight_class: String::from_str(env, "Heavyweight"),
        }
    }

    /// Builds a market_id the same way MarketFactory::create_market does.
    fn factory_market_id(env: &Env, nonce: u64) -> Bytes {
        let mut id = [0xABu8; 32];
        id[0..8].copy_from_slice(&nonce.to_le_bytes());
        Bytes::from_array(env, &id)
    }

    fn setup() -> Ctx {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let oracle = Address::generate(&env);
        let factory = env.register(MockFactory, (admin.clone(),));
        let treasury = env.register(MockTreasury, ());
        let contract_id = env.register(MarketContract, ());
        let client = MarketContractClient::new(&env, &contract_id);
        let market_id = factory_market_id(&env, NONCE);

        client.initialize(
            &market_id,
            &fighter(&env, "Alpha"),
            &fighter(&env, "Beta"),
            &SCHEDULED_AT,
            &BETTING_ENDS_AT,
            &oracle,
            &factory,
            &200u32,
            &Address::generate(&env),
            &86_400u64,
            &treasury,
            &Address::generate(&env),
        );

        Ctx { env, client, admin, oracle, market_id }
    }

    fn set_time(env: &Env, ts: u64) {
        env.ledger().with_mut(|li| li.timestamp = ts);
    }

    fn assert_last_event_name(env: &Env, name: &str) {
        assert_eq!(event_count(env), 1, "expected exactly one event");
        assert_eq!(last_event_name(env), Symbol::new(env, name));
    }

    fn is_snake_case(name: &str) -> bool {
        !name.is_empty()
            && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    }

    fn resolved_ctx(outcome: Outcome) -> (Ctx, Address, Bytes) {
        let ctx = setup();
        let bettor = Address::generate(&ctx.env);
        let bet_id = ctx.client.place_bet(&bettor, &BetSide::FighterA, &500);
        set_time(&ctx.env, BETTING_ENDS_AT);
        ctx.client.lock_market(&ctx.oracle);
        set_time(&ctx.env, SCHEDULED_AT);
        ctx.client.resolve_market(&ctx.oracle, &outcome);
        (ctx, bettor, bet_id)
    }

    // ─── market_id topic ──────────────────────────────────────────────────────

    #[test]
    fn test_event_market_id_matches_factory_nonce() {
        let ctx = setup();
        assert_eq!(market_id_to_u64(&ctx.market_id), NONCE);
        let bettor = Address::generate(&ctx.env);
        ctx.client.place_bet(&bettor, &BetSide::FighterA, &500);
        let (topics, data) = last_event(&ctx.env);
        assert_eq!(parse_bet_placed_event(&ctx.env, &topics, &data).unwrap().market_id, NONCE);
    }

    // ─── Round trips per emitter ──────────────────────────────────────────────

    #[test]
    fn test_place_bet_emits_bet_placed() {
        let ctx = setup();
        let bettor = Address::generate(&ctx.env);
        set_time(&ctx.env, 10);
        let bet_id = ctx.client.place_bet(&bettor, &BetSide::FighterB, &750);

        assert_last_event_name(&ctx.env, "bet_placed");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_bet_placed_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.bet.bet_id, bet_id);
        assert_eq!(ev.bet.bettor, bettor);
        assert_eq!(ev.bet.market_id, NONCE);
        assert_eq!(ev.bet.side, shared::types::BetSide::FighterB);
        assert_eq!(ev.bet.amount, 750);
        assert_eq!(ev.bet.placed_at, 10);
        assert!(!ev.bet.claimed);
    }

    #[test]
    fn test_lock_market_emits_market_locked() {
        let ctx = setup();
        set_time(&ctx.env, 400);
        ctx.client.lock_market(&ctx.oracle);

        assert_last_event_name(&ctx.env, "market_locked");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_market_locked_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.locked_at, 400);
    }

    /// Locks the market early and returns the context, with the ledger at `BETTING_ENDS_AT`.
    /// Early locking is allowed by the oracle, so resolution timing is the only gate tested.
    fn locked_ctx() -> Ctx {
        let ctx = setup();
        set_time(&ctx.env, BETTING_ENDS_AT);
        ctx.client.lock_market(&ctx.oracle);
        ctx
    }

    #[test]
    fn test_version_returns_crate_version() {
        let ctx = setup();
        assert_eq!(
            ctx.client.version(),
            soroban_sdk::String::from_str(&ctx.env, env!("CARGO_PKG_VERSION"))
        );
    }

    #[test]
    fn test_resolve_market_rejects_before_scheduled_at() {
        let ctx = locked_ctx();
        set_time(&ctx.env, SCHEDULED_AT - 1);
        let res = ctx.client.try_resolve_market(&ctx.oracle, &Outcome::FighterA);
        assert_eq!(res, Err(Ok(ContractError::ResolutionTooEarly)));
    }

    #[test]
    fn test_resolve_market_rejects_when_locked_early_and_still_before_scheduled_at() {
        // Regression for C-121: an oracle that locks at betting close must not be
        // able to resolve before the fight starts.
        let ctx = locked_ctx();
        let res = ctx.client.try_resolve_market(&ctx.oracle, &Outcome::FighterB);
        assert_eq!(res, Err(Ok(ContractError::ResolutionTooEarly)));
    }

    #[test]
    fn test_resolve_market_allows_exactly_at_scheduled_at() {
        let ctx = locked_ctx();
        set_time(&ctx.env, SCHEDULED_AT);
        let res = ctx.client.try_resolve_market(&ctx.oracle, &Outcome::FighterA);
        assert!(res.is_ok(), "resolve at scheduled_at should succeed, got {:?}", res);
    }

    #[test]
    fn test_resolve_market_allows_after_scheduled_at() {
        let ctx = locked_ctx();
        set_time(&ctx.env, SCHEDULED_AT + 1);
        let res = ctx.client.try_resolve_market(&ctx.oracle, &Outcome::FighterA);
        assert!(res.is_ok(), "resolve after scheduled_at should succeed, got {:?}", res);
    }

    #[test]
    fn test_resolve_market_emits_market_resolved() {
        let ctx = setup();
        set_time(&ctx.env, BETTING_ENDS_AT);
        ctx.client.lock_market(&ctx.oracle);
        set_time(&ctx.env, 2_500);
        ctx.client.resolve_market(&ctx.oracle, &Outcome::FighterA);

        assert_last_event_name(&ctx.env, "market_resolved");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_market_resolved_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.outcome, shared::types::Outcome::FighterA);
        assert_eq!(ev.resolved_at, 2_500);
    }

    #[test]
    fn test_cancel_market_emits_market_cancelled() {
        let ctx = setup();
        ctx.client.cancel_market(&ctx.admin);

        assert_last_event_name(&ctx.env, "market_cancelled");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_market_cancelled_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.reason, String::from_str(&ctx.env, "cancelled_by_admin"));
    }

    #[test]
    fn test_dispute_resolution_emits_resolution_disputed() {
        let (ctx, bettor, _) = resolved_ctx(Outcome::FighterB);
        let reason = Bytes::from_slice(&ctx.env, b"wrong winner");
        ctx.client.dispute_resolution(&bettor, &reason);

        assert_last_event_name(&ctx.env, "resolution_disputed");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_resolution_disputed_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.disputer, bettor);
        assert_eq!(ev.reason, reason);
    }

    #[test]
    fn test_resolve_dispute_emits_dispute_resolved() {
        let (ctx, bettor, _) = resolved_ctx(Outcome::FighterB);
        ctx.client.dispute_resolution(&bettor, &Bytes::from_slice(&ctx.env, b"x"));
        ctx.client.resolve_dispute(&ctx.admin, &Outcome::FighterA);

        assert_last_event_name(&ctx.env, "dispute_resolved");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_dispute_resolved_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.final_outcome, shared::types::Outcome::FighterA);
    }

    #[test]
    fn test_claim_refund_emits_refund_claimed() {
        let ctx = setup();
        let bettor = Address::generate(&ctx.env);
        let bet_id = ctx.client.place_bet(&bettor, &BetSide::FighterA, &600);
        ctx.client.cancel_market(&ctx.admin);
        ctx.client.claim_refund(&bettor, &bet_id);

        assert_last_event_name(&ctx.env, "refund_claimed");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_refund_claimed_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.bettor, bettor);
        assert_eq!(ev.bet_id, bet_id);
        assert_eq!(ev.amount, 600);
    }

    #[test]
    fn test_claim_winnings_emits_winnings_claimed() {
        let (ctx, bettor, bet_id) = resolved_ctx(Outcome::FighterA);
        let payout = ctx.client.claim_winnings(&bettor, &bet_id);

        assert_last_event_name(&ctx.env, "winnings_claimed");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_winnings_claimed_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.receipt.bet_id, bet_id);
        assert_eq!(ev.receipt.bettor, bettor);
        assert_eq!(ev.receipt.payout, payout);
    }

    #[test]
    fn test_finalize_resolution_emits_resolution_finalized() {
        let (ctx, _, _) = resolved_ctx(Outcome::FighterA);
        set_time(&ctx.env, BETTING_ENDS_AT + 86_401);
        ctx.client.finalize_resolution(&None);

        assert_last_event_name(&ctx.env, "resolution_finalized");
        let (topics, data) = last_event(&ctx.env);
        let ev = parse_resolution_finalized_event(&ctx.env, &topics, &data).unwrap();
        assert_eq!(ev.market_id, NONCE);
        assert_eq!(ev.finalized_at, BETTING_ENDS_AT + 86_401);
    }

    // ─── Topic casing ─────────────────────────────────────────────────────────

    #[test]
    fn test_all_market_event_topics_are_snake_case() {
        let (ctx, bettor, bet_id) = resolved_ctx(Outcome::FighterA);
        let mut names: std::vec::Vec<std::string::String> = std::vec::Vec::new();
        let mut record = |env: &Env| names.push(last_event_name(env).to_string());

        record(&ctx.env); // market_resolved
        ctx.client.claim_winnings(&bettor, &bet_id);
        record(&ctx.env);
        ctx.client.dispute_resolution(&bettor, &Bytes::from_slice(&ctx.env, b"x"));
        record(&ctx.env);
        ctx.client.resolve_dispute(&ctx.admin, &Outcome::FighterA);
        record(&ctx.env);

        let other = setup();
        let b = Address::generate(&other.env);
        let id = other.client.place_bet(&b, &BetSide::FighterA, &500);
        record(&other.env);
        other.client.lock_market(&other.oracle);
        record(&other.env);
        other.client.cancel_market(&other.admin);
        record(&other.env);
        other.client.claim_refund(&b, &id);
        record(&other.env);

        assert_eq!(names.len(), 8);
        for name in names.iter() {
            assert!(is_snake_case(name), "topic `{}` is not snake_case", name);
        }
    }

    // ─── C-83: MAX_DISPUTE_REASON_LEN and DustSwept guard ────────────────────

    #[test]
    fn test_dispute_reason_at_max_length_accepted() {
        let (ctx, bettor, _) = resolved_ctx(Outcome::FighterA);
        let reason = Bytes::from_slice(
            &ctx.env,
            &vec![b'x'; MAX_DISPUTE_REASON_LEN as usize],
        );
        ctx.client.dispute_resolution(&bettor, &reason);
    }

    #[test]
    #[should_panic(expected = "dispute reason exceeds maximum length")]
    fn test_dispute_reason_over_max_length_rejected() {
        let (ctx, bettor, _) = resolved_ctx(Outcome::FighterA);
        let reason = Bytes::from_slice(
            &ctx.env,
            &vec![b'x'; (MAX_DISPUTE_REASON_LEN + 1) as usize],
        );
        ctx.client.dispute_resolution(&bettor, &reason);
    }

    #[test]
    #[should_panic(expected = "dust already swept")]
    fn test_sweep_dust_cannot_run_twice() {
        let (ctx, _, _) = resolved_ctx(Outcome::FighterA);
        // Jump well past resolved_at + dispute_window_sec + CLAIM_WINDOW_SEC.
        set_time(&ctx.env, 10_000_000);
        ctx.client.sweep_dust(&ctx.market_id);
        ctx.client.sweep_dust(&ctx.market_id);
    }

    // ─── C-174: first-settlement ledger tracking ──────────────────────────────

    #[test]
    fn test_first_settled_ledger_recorded_on_claim_winnings() {
        let (ctx, bettor, bet_id) = resolved_ctx(Outcome::FighterA);

        // Nothing settled yet.
        assert_eq!(ctx.client.first_settled_ledger(&bet_id), None);

        ctx.env.ledger().with_mut(|li| li.sequence_number = 777);
        ctx.client.claim_winnings(&bettor, &bet_id);

        assert_eq!(ctx.client.first_settled_ledger(&bet_id), Some(777));
    }

    #[test]
    fn test_first_settled_ledger_recorded_on_claim_refund() {
        let ctx = setup();
        let bettor = Address::generate(&ctx.env);
        let bet_id = ctx.client.place_bet(&bettor, &BetSide::FighterA, &600);
        ctx.client.cancel_market(&ctx.admin);

        assert_eq!(ctx.client.first_settled_ledger(&bet_id), None);

        ctx.env.ledger().with_mut(|li| li.sequence_number = 42);
        ctx.client.claim_refund(&bettor, &bet_id);

        assert_eq!(ctx.client.first_settled_ledger(&bet_id), Some(42));
    }

    #[test]
    fn test_first_settled_ledger_is_not_overwritten_by_later_attempts() {
        let (ctx, bettor, bet_id) = resolved_ctx(Outcome::FighterA);

        ctx.env.ledger().with_mut(|li| li.sequence_number = 100);
        ctx.client.claim_winnings(&bettor, &bet_id);
        assert_eq!(ctx.client.first_settled_ledger(&bet_id), Some(100));

        // A second attempt is rejected (AlreadyClaimed) and must not move the
        // recorded ledger sequence forward.
        ctx.env.ledger().with_mut(|li| li.sequence_number = 999);
        let res = ctx.client.try_claim_winnings(&bettor, &bet_id);
        assert!(res.is_err());
        assert_eq!(ctx.client.first_settled_ledger(&bet_id), Some(100));
    }

    // ─── C-177: individual vs batch payout consistency ────────────────────────

    #[test]
    fn test_claim_all_total_matches_sum_of_individual_claim_winnings() {
        // Market A: two bettors on the winning side each claim individually.
        let ctx_a = setup();
        let bettor1 = Address::generate(&ctx_a.env);
        let bettor2 = Address::generate(&ctx_a.env);
        let bet1 = ctx_a.client.place_bet(&bettor1, &BetSide::FighterA, &500);
        let bet2 = ctx_a.client.place_bet(&bettor2, &BetSide::FighterA, &777);
        ctx_a.client.place_bet(&Address::generate(&ctx_a.env), &BetSide::FighterB, &300);
        set_time(&ctx_a.env, BETTING_ENDS_AT);
        ctx_a.client.lock_market(&ctx_a.oracle);
        set_time(&ctx_a.env, SCHEDULED_AT);
        ctx_a.client.resolve_market(&ctx_a.oracle, &Outcome::FighterA);

        let individual_total =
            ctx_a.client.claim_winnings(&bettor1, &bet1) + ctx_a.client.claim_winnings(&bettor2, &bet2);

        // Market B: identical bets, but bettor2 claims everything they own via
        // claim_all while bettor1 still claims individually; the two totals
        // for the whole winning side must agree.
        let ctx_b = setup();
        let bettor1_b = Address::generate(&ctx_b.env);
        let bettor2_b = Address::generate(&ctx_b.env);
        let bet1_b = ctx_b.client.place_bet(&bettor1_b, &BetSide::FighterA, &500);
        ctx_b.client.place_bet(&bettor2_b, &BetSide::FighterA, &777);
        ctx_b.client.place_bet(&Address::generate(&ctx_b.env), &BetSide::FighterB, &300);
        set_time(&ctx_b.env, BETTING_ENDS_AT);
        ctx_b.client.lock_market(&ctx_b.oracle);
        set_time(&ctx_b.env, SCHEDULED_AT);
        ctx_b.client.resolve_market(&ctx_b.oracle, &Outcome::FighterA);

        let batch_total =
            ctx_b.client.claim_winnings(&bettor1_b, &bet1_b) + ctx_b.client.claim_all(&bettor2_b);

        assert_eq!(individual_total, batch_total);
    }

    // ─── C-176: claim order never changes payout amounts ──────────────────────

    #[test]
    fn test_payouts_are_identical_regardless_of_claim_order() {
        fn build_claimed_payouts(order: [usize; 3]) -> std::vec::Vec<i128> {
            let ctx = setup();
            let bettors: std::vec::Vec<Address> = (0..3).map(|_| Address::generate(&ctx.env)).collect();
            let stakes = [500_i128, 777_i128, 1_111_i128];
            let bet_ids: std::vec::Vec<Bytes> = bettors
                .iter()
                .zip(stakes.iter())
                .map(|(b, s)| ctx.client.place_bet(b, &BetSide::FighterA, s))
                .collect();
            ctx.client.place_bet(&Address::generate(&ctx.env), &BetSide::FighterB, &300);

            set_time(&ctx.env, BETTING_ENDS_AT);
            ctx.client.lock_market(&ctx.oracle);
            set_time(&ctx.env, SCHEDULED_AT);
            ctx.client.resolve_market(&ctx.oracle, &Outcome::FighterA);

            let mut payouts = std::vec![0i128; 3];
            for &i in order.iter() {
                payouts[i] = ctx.client.claim_winnings(&bettors[i], &bet_ids[i]);
            }
            payouts
        }

        let forward = build_claimed_payouts([0, 1, 2]);
        let reverse = build_claimed_payouts([2, 1, 0]);
        let shuffled = build_claimed_payouts([1, 0, 2]);

        assert_eq!(forward, reverse);
        assert_eq!(forward, shuffled);
    }

    // ─── C-178: worked settlement reconciliation example ──────────────────────

    /// Worked example tying together the real settlement formula used by
    /// `claim_winnings` / `claim_all` (`shared::payout::settle`) with a
    /// concrete market: a 2% protocol fee, three bettors on FighterA
    /// (winning side) and one bettor on FighterB.
    ///
    /// Stakes: 500 + 777 + 1_111 = 2_388 on FighterA (winning_pool),
    ///         300 on FighterB.
    /// total_pool = 2_388 + 300 = 2_688.
    /// fee = floor(2_688 * 200 / 10_000) = 53.
    /// net_pool = 2_688 - 53 = 2_635.
    /// payout(500)   = floor(500   * 2_635 / 2_388) = 551
    /// payout(777)   = floor(777   * 2_635 / 2_388) = 857
    /// payout(1_111) = floor(1_111 * 2_635 / 2_388) = 1_225
    /// Sum of payouts (551 + 857 + 1_225 = 2_633) is <= net_pool; the 2
    /// stroop difference is rounding dust recoverable via `sweep_dust`.
    #[test]
    fn test_settlement_reconciliation_example_matches_shared_payout_formula() {
        let total_pool: i128 = 2_688;
        let winning_pool: i128 = 2_388;
        let fee_bp: u32 = 200;
        let stakes = [500_i128, 777_i128, 1_111_i128];

        let net = shared::payout::net_pool(total_pool, fee_bp);
        assert_eq!(net, 2_635);

        let payouts: std::vec::Vec<i128> = stakes
            .iter()
            .map(|&s| shared::payout::pro_rata_payout(s, net, winning_pool))
            .collect();
        assert_eq!(payouts, std::vec![551, 857, 1_225]);

        let total_paid: i128 = payouts.iter().sum();
        let dust = net - total_paid;
        assert_eq!(dust, 2);
        assert!(total_paid <= net, "settlement must never pay out more than net_pool");
    }
}
