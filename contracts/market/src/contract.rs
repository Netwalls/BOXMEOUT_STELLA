//! MarketContract contract entry points. See `lib.rs` for the module-level rationale.

use super::*;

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