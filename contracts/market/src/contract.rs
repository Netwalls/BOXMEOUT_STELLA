//! MarketContract contract entry points. See `lib.rs` for the module-level rationale.

use super::*;

/// Typed lifecycle timeline for a market (C-182).
///
/// `created_at` is always known. Every other transition timestamp is `None`
/// until the corresponding transition has occurred, so indexers can
/// distinguish "not yet happened" from a real timestamp.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketTimeline {
    pub market_id: Bytes,
    pub status: MarketStatus,
    pub created_at: u64,
    pub locked_at: Option<u64>,
    pub resolved_at: Option<u64>,
    pub finalized_at: Option<u64>,
    pub cancelled_at: Option<u64>,
}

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
    /// Timestamp of the `Open -> Locked` transition, if it has occurred (C-182).
    LockedAt,
    /// Timestamp of the resolution finalization, if it has occurred (C-182).
    FinalizedAt,
    /// Timestamp of the cancellation, if it has occurred (C-182).
    CancelledAt,
}

#[contract]
pub struct MarketContract;

#[contractimpl]
impl MarketContract {
    /// Reads the stored [`Market`] record, tolerating legacy storage shapes.
    ///
    /// Markets created before additive schema changes may be missing fields that
    /// were introduced later (for example `stake_sum_a` / `stake_sum_b`, which
    /// back the O(1) dust sweep). Soroban's `#[contracttype]` decoding is
    /// positional, so a legacy record can fail to decode into the current
    /// [`Market`] struct. In that case we fall back to reading the raw stored
    /// value and patching in the documented defaults for the missing additive
    /// fields, while preserving every original stored value.
    ///
    /// Documented defaults for additive fields:
    /// - `stake_sum_a` / `stake_sum_b`: `0` (no pre-computed winning stake sum
    ///   was recorded; dust sweep treats the sum as zero, which is the
    ///   conservative default).
    fn read_market(env: &Env) -> Market {
        let raw: Val = env
            .storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .unwrap_or_else(|| panic_with_error!(env, ContractError::NotInitialized));

        match Market::try_from_val(env, &raw) {
            Ok(market) => market,
            Err(_) => Self::decode_legacy_market(env, &raw),
        }
    }

    /// Best-effort decode of a legacy `Market` record that predates additive
    /// schema fields.
    ///
    /// Reads the stored map entry-by-entry, keeping every field that is present
    /// verbatim and substituting the documented default for any missing
    /// additive field. Panics with `NotInitialized` if the record is not a map
    /// at all (i.e. genuinely corrupt storage).
    fn decode_legacy_market(env: &Env, raw: &Val) -> Market {
        let map: soroban_sdk::Map<Symbol, Val> = soroban_sdk::Map::try_from_val(env, raw)
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));

        let get_required = |name: &str| -> Val {
            let key = Symbol::new(env, name);
            map.get(key.clone())
                .unwrap_or_else(|| panic_with_error!(env, ContractError::NotInitialized))
        };

        let get_optional = |name: &str| -> Option<Val> {
            let key = Symbol::new(env, name);
            map.get(key)
        };

        let market_id: Bytes = Bytes::try_from_val(env, &get_required("market_id"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let fighter_a: Fighter = Fighter::try_from_val(env, &get_required("fighter_a"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let fighter_b: Fighter = Fighter::try_from_val(env, &get_required("fighter_b"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let scheduled_at: u64 = u64::try_from_val(env, &get_required("scheduled_at"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let betting_ends_at: u64 = u64::try_from_val(env, &get_required("betting_ends_at"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let created_at: u64 = u64::try_from_val(env, &get_required("created_at"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let created_by: Address = Address::try_from_val(env, &get_required("created_by"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let status: MarketStatus = MarketStatus::try_from_val(env, &get_required("status"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let pool_a: i128 = i128::try_from_val(env, &get_required("pool_a"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let pool_b: i128 = i128::try_from_val(env, &get_required("pool_b"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let total_pool: i128 = i128::try_from_val(env, &get_required("total_pool"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let protocol_fee_bp: u32 = u32::try_from_val(env, &get_required("protocol_fee_bp"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let oracle_address: Address = Address::try_from_val(env, &get_required("oracle_address"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let outcome: SettledOutcome = SettledOutcome::try_from_val(env, &get_required("outcome"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let fee_collector_address: Address =
            Address::try_from_val(env, &get_required("fee_collector_address"))
                .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let resolved_at: u64 = u64::try_from_val(env, &get_required("resolved_at"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let dispute_window_sec: u64 = u64::try_from_val(env, &get_required("dispute_window_sec"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let treasury: Address = Address::try_from_val(env, &get_required("treasury"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));
        let bet_token: Address = Address::try_from_val(env, &get_required("bet_token"))
            .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized));

        // Additive fields: default to 0 when absent from a legacy record.
        let stake_sum_a: i128 = match get_optional("stake_sum_a") {
            Some(v) => i128::try_from_val(env, &v)
                .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized)),
            None => 0,
        };
        let stake_sum_b: i128 = match get_optional("stake_sum_b") {
            Some(v) => i128::try_from_val(env, &v)
                .unwrap_or_else(|_| panic_with_error!(env, ContractError::NotInitialized)),
            None => 0,
        };

        Market {
            market_id,
            fighter_a,
            fighter_b,
            scheduled_at,
            betting_ends_at,
            created_at,
            created_by,
            status,
            pool_a,
            pool_b,
            total_pool,
            protocol_fee_bp,
            oracle_address,
            outcome,
            fee_collector_address,
            resolved_at,
            dispute_window_sec,
            treasury,
            bet_token,
            stake_sum_a,
            stake_sum_b,
        }
    }

    fn write_market(env: &Env, market: &Market) {
        env.storage().persistent().set(&DataKey::MarketInfo, market);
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
        env.storage()
            .persistent()
            .set(&DataKey::MarketInfo, &market);
        env.storage().persistent().set(&DataKey::Factory, &factory);

        // Emit market_created event with contract address and market info
        // Topics: (Symbol("market_created"), market_id)
        // Data: Market struct (matches MarketInfo field-for-field)
        env.events()
            .publish((Symbol::new(&env, "market_created"), market_id), market);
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

        let factory: Address = env
            .storage()
            .persistent()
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
        if existing_bets.len() >= MAX_BETS_PER_ADDRESS {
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
                market.pool_a = market
                    .pool_a
                    .checked_add(amount)
                    .ok_or(ContractError::InvalidMarketStatus)?;
                market.stake_sum_a = market
                    .stake_sum_a
                    .checked_add(amount)
                    .ok_or(ContractError::InvalidMarketStatus)?;
            }
            BetSide::FighterB => {
                market.pool_b = market
                    .pool_b
                    .checked_add(amount)
                    .ok_or(ContractError::InvalidMarketStatus)?;
                market.stake_sum_b = market
                    .stake_sum_b
                    .checked_add(amount)
                    .ok_or(ContractError::InvalidMarketStatus)?;
            }
        }
        market.total_pool = market
            .total_pool
            .checked_add(amount)
            .ok_or(ContractError::InvalidMarketStatus)?;

        let bet_count: u64 = env
            .storage()
            .persistent()
            .get(&Symbol::new(&env, "BET_COUNT"))
            .unwrap_or(0u64);
        let new_count = bet_count
            .checked_add(1)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));
        env.storage()
            .persistent()
            .set(&Symbol::new(&env, "BET_COUNT"), &new_count);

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
        env.storage()
            .persistent()
            .set(&DataKey::Bet(bet_id.clone()), &bet);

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
        env.storage()
            .persistent()
            .set(&DataKey::CancelledAt, &Some(env.ledger().timestamp()));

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
    pub fn cancel_unresolved(env: Env, market_id: Bytes) -> Result<(), ContractError> {
        // `market_id` stays in the signature for ABI compatibility; each Market
        // instance holds exactly one market, so there is nothing to check it against.
        let _ = market_id;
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
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized));
        let config: ProtocolConfig = env.invoke_contract(
            &factory,
            &Symbol::new(&env, "get_config"),
            soroban_sdk::vec![&env],
        );

        let now = env.ledger().timestamp();
        let timeout_deadline = market
            .scheduled_at
            .checked_add(config.resolution_timeout_sec)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));

        if now <= timeout_deadline {
            return Err(ContractError::InvalidTimestamp);
        }

        // Cancel the market, enabling refunds for all bettors
        market.status = MarketStatus::Cancelled;
        Self::write_market(&env, &market);
        env.storage()
            .persistent()
            .set(&DataKey::CancelledAt, &Some(now));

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
        env.storage()
            .persistent()
            .set(&DataKey::LockedAt, &Some(now));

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
    pub fn resolve_market(
        env: Env,
        oracle: Address,
        outcome: Outcome,
    ) -> Result<(), ContractError> {
        oracle.require_auth();

        // `Undetermined` is the shared "not yet resolved" sentinel, not a result.
        if outcome == Outcome::Undetermined {
            return Err(ContractError::InvalidOracleSignature);
        }

        let mut market = Self::read_market(&env);

        if market.status != MarketStatus::Locked {
            return Err(ContractError::InvalidMarketStatus);
        }

        if market.oracle_address != oracle {
            return Err(ContractError::OracleNotWhitelisted);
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
        env.storage()
            .persistent()
            .set(&DataKey::MarketInfo, &market);
        if market.status == MarketStatus::Cancelled {
            env.storage()
                .persistent()
                .set(&DataKey::CancelledAt, &Some(resolution_time));
        }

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
    pub fn claim_winnings(env: Env, bettor: Address, bet_id: Bytes) -> Result<i128, ContractError> {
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
        if market.status != MarketStatus::Resolved {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Block claims during dispute window
        let dispute_window_end = market
            .resolved_at
            .checked_add(market.dispute_window_sec)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));
        let now = env.ledger().timestamp();
        let dispute_active: bool = env
            .storage()
            .persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);

        if now < dispute_window_end || dispute_active {
            panic_with_error!(&env, ContractError::InvalidMarketState);
        }

        let outcome = market.outcome.require_resolved(&env);
        if !bet_wins(&bet.side, &outcome) {
            return Err(ContractError::NotWinner);
        }

        let already_claimed: bool = env
            .storage()
            .persistent()
            .get(&DataKey::Claimed(bet_id.clone()))
            .unwrap_or(false);
        if already_claimed {
            return Err(ContractError::AlreadyClaimed);
        }

        let winning_pool =
            winning_pool_for(&market, &outcome).ok_or(ContractError::InvalidMarketStatus)?;
        let payout = pro_rata_payout(&env, bet.amount, net_pool(&env, &market), winning_pool);

        // Mark claimed BEFORE any transfer (re-entrancy guard).
        env.storage()
            .persistent()
            .set(&DataKey::Claimed(bet_id.clone()), &true);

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
        let dispute_window_end = market
            .resolved_at
            .checked_add(market.dispute_window_sec)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));
        let now = env.ledger().timestamp();
        let dispute_active: bool = env
            .storage()
            .persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);

        if now < dispute_window_end || dispute_active {
            panic_with_error!(&env, ContractError::InvalidMarketState);
        }

        let outcome = market.outcome.require_resolved(&env);
        let winning_pool =
            winning_pool_for(&market, &outcome).ok_or(ContractError::InvalidMarketStatus)?;
        let net = net_pool(&env, &market);

        let bet_ids: Vec<Bytes> = env
            .storage()
            .persistent()
            .get(&DataKey::BetsByAddr(bettor.clone()))
            .unwrap_or(Vec::new(&env));

        let mut total: i128 = 0;
        let mut claimed_ids: Vec<Bytes> = Vec::new(&env);
        for bet_id in bet_ids.iter().take(MAX_BETS_PER_ADDRESS as usize) {
            let bet: Bet = match env
                .storage()
                .persistent()
                .get(&DataKey::Bet(bet_id.clone()))
            {
                Some(b) => b,
                None => continue,
            };
            if bet.bettor != bettor || !bet_wins(&bet.side, &outcome) {
                continue;
            }
            let already_claimed: bool = env
                .storage()
                .persistent()
                .get(&DataKey::Claimed(bet_id.clone()))
                .unwrap_or(false);
            if already_claimed {
                continue;
            }

            // Mark claimed BEFORE any transfer (re-entrancy guard).
            env.storage()
                .persistent()
                .set(&DataKey::Claimed(bet_id.clone()), &true);
            total = total
                .checked_add(pro_rata_payout(&env, bet.amount, net, winning_pool))
                .ok_or(ContractError::InvalidMarketStatus)?;
            claimed_ids.push_back(bet_id);
        }

        if claimed_ids.is_empty() {
            return Err(ContractError::NothingToClaim);
        }

        events::emit_all_winnings_claimed(
            &env,
            market_id_to_u64(&market.market_id),
            bettor,
            claimed_ids,
            total,
        );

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
        let already_swept: bool = env
            .storage()
            .persistent()
            .get(&DataKey::DustSwept)
            .unwrap_or(false);
        if already_swept {
            return Err(ContractError::InvalidMarketState);
        }

        let outcome = market.outcome.require_resolved(&env);
        let winning_pool =
            winning_pool_for(&market, &outcome).ok_or(ContractError::InvalidMarketStatus)?;
        let net = net_pool(&env, &market);

        // Use pre-calculated winning_stake_sum for O(1) calculation
        let winning_stake_sum = match outcome {
            Outcome::FighterA => market.stake_sum_a,
            Outcome::FighterB => market.stake_sum_b,
            _ => 0,
        };

        let owed = pro_rata_payout(&env, winning_stake_sum, net, winning_pool);
        let dust = net
            .checked_sub(owed)
            .ok_or(ContractError::InvalidMarketState)?;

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

        events::emit_dust_swept(
            &env,
            market_id_to_u64(&market.market_id),
            dust,
            env.ledger().timestamp(),
        );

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
            MarketStatus::Resolved => market.outcome == SettledOutcome::NoContest,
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

        events::emit_refund_claimed(
            &env,
            market_id_to_u64(&market.market_id),
            bettor,
            bet_id,
            bet.amount,
        );

        Ok(bet.amount)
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
    pub fn dispute_resolution(
        env: Env,
        bettor: Address,
        reason: Bytes,
    ) -> Result<(), ContractError> {
        bettor.require_auth();

        let mut market = Self::read_market(&env);

        if market.status != MarketStatus::Resolved {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Check if a dispute has already been raised
        let already_disputed: bool = env
            .storage()
            .persistent()
            .get(&DataKey::DisputeRaised)
            .unwrap_or(false);
        if already_disputed {
            return Err(ContractError::InvalidMarketState);
        }

        // Verify bettor has a bet in this market
        let bettor_bets: Vec<Bytes> = env
            .storage()
            .persistent()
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
        let dispute_deadline = market
            .resolved_at
            .checked_add(market.dispute_window_sec)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));
        if current_time >= dispute_deadline {
            return Err(ContractError::InvalidMarketState);
        }

        // Cap reason length to prevent storage abuse.
        if reason.len() > MAX_DISPUTE_REASON_LEN {
            return Err(ContractError::InvalidMarketState);
        }

        // Transition to Disputed status
        market.status = MarketStatus::Disputed;
        Self::write_market(&env, &market);

        // Store dispute reason
        env.storage()
            .persistent()
            .set(&DataKey::DisputeRaised, &true);
        env.storage()
            .persistent()
            .set(&DataKey::DisputeReason, &reason);

        events::emit_resolution_disputed(&env, market_id_to_u64(&market.market_id), bettor, reason);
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
    pub fn resolve_dispute(
        env: Env,
        admin: Address,
        override_outcome: Outcome,
    ) -> Result<(), ContractError> {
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

        events::emit_dispute_resolved(&env, market_id_to_u64(&market.market_id), override_outcome);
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
    pub fn finalize_resolution(env: Env, admin: Option<Address>) -> Result<(), ContractError> {
        let mut market = Self::read_market(&env);

        match market.status {
            MarketStatus::Resolved => {
                let current_time = env.ledger().timestamp();
                let dispute_deadline = market
                    .resolved_at
                    .checked_add(market.dispute_window_sec)
                    .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));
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

        let finalized_at = env.ledger().timestamp();
        env.storage()
            .persistent()
            .set(&DataKey::FinalizedAt, &Some(finalized_at));

        events::emit_resolution_finalized(
            &env,
            market_id_to_u64(&market.market_id),
            finalized_at,
        );
        Ok(())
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
        env.storage()
            .persistent()
            .get(&DataKey::Bet(bet_id))
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NoBetsFound))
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
        let bet_ids: Vec<Bytes> = env
            .storage()
            .persistent()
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

    /// Returns a stable page of bets placed by `bettor` in this market.
    ///
    /// Read-only — does not modify state. Bets are kept in creation order
    /// (the order in which they were placed), so a given `offset` always
    /// refers to the same bet across calls as long as no new bets are added
    /// before it. Use together with [`get_bets_by_address`] when the full
    /// collection is still needed.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    /// * `bettor` - Address whose bets should be retrieved.
    /// * `offset` - Zero-based index into the bettor's bet-creation order to start from.
    /// * `limit` - Maximum number of bets to return in this page.
    ///
    /// # Returns
    ///
    /// Returns a [`Vec<Bet>`] of at most `limit` bets starting at `offset`.
    /// Returns an empty `Vec` if `bettor` has no bets, or if `offset` is at or
    /// past the end of the bettor's bets.
    pub fn get_bets_by_address_paginated(
        env: Env,
        bettor: Address,
        offset: u32,
        limit: u32,
    ) -> Vec<Bet> {
        let bet_ids: Vec<Bytes> = env
            .storage()
            .persistent()
            .get(&DataKey::BetsByAddr(bettor))
            .unwrap_or(Vec::new(&env));

        let mut page = Vec::new(&env);
        if limit == 0 {
            return page;
        }

        let total = bet_ids.len();
        if offset >= total {
            return page;
        }

        let end = offset.saturating_add(limit).min(total);
        for i in offset..end {
            let id = bet_ids.get(i).unwrap();
            if let Some(bet) = env.storage().persistent().get(&DataKey::Bet(id)) {
                page.push_back(bet);
            }
        }
        page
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
        let bet: Bet = env
            .storage()
            .persistent()
            .get(&DataKey::Bet(bet_id))
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NoBetsFound));

        let market: Market = env
            .storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized));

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
            Some(winning_pool) => {
                pro_rata_payout(&env, bet.amount, net_pool(&env, &market), winning_pool)
            }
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
        let market: Market = env
            .storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized));
        let total = market.pool_a.checked_add(market.pool_b).unwrap_or(0);
        let (odds_a, odds_b) = if total == 0 {
            (5_000u32, 5_000u32)
        } else {
            let ratio = market
                .pool_a
                .checked_mul(BPS_DENOMINATOR as i128)
                .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow))
                .checked_div(total)
                .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));
            // `ratio <= BPS_DENOMINATOR` because pool_a <= total, so this always fits in u32.
            let a = u32::try_from(ratio)
                .unwrap_or_else(|_| panic_with_error!(&env, ContractError::ArithmeticOverflow));
            (
                a,
                BPS_DENOMINATOR
                    .checked_sub(a)
                    .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow)),
            )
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
        env.storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized))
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
        if let Some(bet) = env
            .storage()
            .persistent()
            .get::<_, Bet>(&DataKey::Bet(bet_id))
        {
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
        let market: Market = env
            .storage()
            .persistent()
            .get(&DataKey::MarketInfo)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized));
        (market.pool_a, market.pool_b, market.total_pool)
    }

    /// Returns the typed lifecycle timeline for this market (C-182).
    ///
    /// Read-only — does not modify state. Exposes the known lifecycle transition
    /// timestamps and explicitly represents missing values as `None`, so indexers
    /// can verify derived projections against direct on-chain timestamps.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban execution environment.
    ///
    /// # Returns
    ///
    /// Returns a [`MarketTimeline`] with `created_at` always populated and the
    /// remaining transition timestamps populated only when the corresponding
    /// transition has occurred.
    ///
    /// # Panics
    ///
    /// Panics if the market has not been initialized.
    pub fn get_market_timeline(env: Env) -> MarketTimeline {
        let market = Self::read_market(&env);

        let locked_at: Option<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::LockedAt)
            .unwrap_or(None);
        let resolved_at: Option<u64> = if market.resolved_at > 0 {
            Some(market.resolved_at)
        } else {
            None
        };
        let finalized_at: Option<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::FinalizedAt)
            .unwrap_or(None);
        let cancelled_at: Option<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::CancelledAt)
            .unwrap_or(None);

        MarketTimeline {
            market_id: market.market_id,
            status: market.status,
            created_at: market.created_at,
            locked_at,
            resolved_at,
            finalized_at,
            cancelled_at,
        }
    }
}

// ─── TESTS ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod timeline_tests {
    use super::*;
    use soroban_sdk::testutils::Ledger;
    use soroban_sdk::{testutils::Address as _, Env};

    fn setup_market(env: &Env) -> (Address, Address, Address, Address) {
        let contract_id = env.register(MarketContract, ());
        let client = MarketContractClient::new(env, &contract_id);

        let factory = Address::generate(env);
        let oracle = Address::generate(env);
        let fee_collector = Address::generate(env);
        let treasury = Address::generate(env);
        let bet_token = Address::generate(env);

        env.ledger().set_timestamp(1_000);
        client.initialize(
            &Bytes::from_array(env, &[1u8; 32]),
            &Fighter {
                name: String::from_str(env, "A"),
                record: String::from_str(env, "0-0"),
            },
            &Fighter {
                name: String::from_str(env, "B"),
                record: String::from_str(env, "0-0"),
            },
            &2_000u64,
            &1_500u64,
            &oracle,
            &factory,
            &200u32,
            &fee_collector,
            &100u64,
            &treasury,
            &bet_token,
        );

        (contract_id, factory, oracle, fee_collector)
    }

    #[test]
    fn timeline_newly_created_market_only_created_at_known() {
        let env = Env::default();
        let (contract_id, _factory, _oracle, _fee_collector) = setup_market(&env);
        let client = MarketContractClient::new(&env, &contract_id);

        let timeline = client.get_market_timeline();
        assert_eq!(timeline.created_at, 1_000);
        assert_eq!(timeline.locked_at, None);
        assert_eq!(timeline.resolved_at, None);
        assert_eq!(timeline.finalized_at, None);
        assert_eq!(timeline.cancelled_at, None);
        assert_eq!(timeline.status, MarketStatus::Open);
    }

    #[test]
    fn timeline_finalized_market_records_all_transitions() {
        let env = Env::default();
        env.mock_all_auths();
        let (contract_id, _factory, oracle, _fee_collector) = setup_market(&env);
        let client = MarketContractClient::new(&env, &contract_id);

        env.ledger().set_timestamp(1_600);
        client.lock_market(&oracle);

        env.ledger().set_timestamp(2_100);
        client.resolve_market(&oracle, &Outcome::FighterA);

        env.ledger().set_timestamp(2_300);
        client.finalize_resolution(&None);

        let timeline = client.get_market_timeline();
        assert_eq!(timeline.created_at, 1_000);
        assert_eq!(timeline.locked_at, Some(1_600));
        assert_eq!(timeline.resolved_at, Some(2_100));
        assert_eq!(timeline.finalized_at, Some(2_300));
        assert_eq!(timeline.cancelled_at, None);
        assert_eq!(timeline.status, MarketStatus::Resolved);
    }

    #[test]
    fn timeline_cancelled_market_records_created_and_cancelled() {
        let env = Env::default();
        env.mock_all_auths();
        let (contract_id, _factory, _oracle, _fee_collector) = setup_market(&env);
        let client = MarketContractClient::new(&env, &contract_id);

        env.ledger().set_timestamp(1_200);
        client.cancel_market(&_factory);

        let timeline = client.get_market_timeline();
        assert_eq!(timeline.created_at, 1_000);
        assert_eq!(timeline.cancelled_at, Some(1_200));
        assert_eq!(timeline.locked_at, None);
        assert_eq!(timeline.resolved_at, None);
        assert_eq!(timeline.finalized_at, None);
        assert_eq!(timeline.status, MarketStatus::Cancelled);
    }
}
