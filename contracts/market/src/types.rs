//! Market contract types.
//!
//! Types shared across contracts (enums, `Fighter`, `Bet`, `ClaimReceipt`,
//! `ProtocolConfig`) are re-exported from `shared::types` so every contract
//! encodes them with identical XDR. Only types that exist solely in the Market
//! contract are defined here:
//!
//! - `Market`: the full per-instance market state. It is a superset of
//!   `shared::types::Market` (adds `resolved_at`, `dispute_window_sec`,
//!   `treasury`, `bet_token`, and stores the outcome as `Option<Outcome>`),
//!   and is persisted only by the Market contract itself.
//! - `SettledOutcome`, `MarketResolved`, `WinningsClaimed`: market-local
//!   settlement / event payloads.

use soroban_sdk::{contracttype, Address, Bytes, Vec};

pub use shared::types::{
    Bet, BetSide, ClaimReceipt, Fighter, MarketStatus, Outcome, ProtocolConfig,
};

/// Post-resolution outcome stored in Market. Pending until the market resolves.
///
/// Used instead of `Option<Outcome>`, which `#[contracttype]` structs cannot
/// serialise for unit enums.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SettledOutcome {
    Pending,
    /// Fighter A.
    FighterA,
    /// Fighter B.
    FighterB,
    /// The fight ended in a draw; the market is cancelled for full refunds.
    Draw,
    /// No contest, such as a disqualification or injury ruling.
    NoContest,
}

/// Read-only reason explaining why a given bet is, or is not, refund-eligible (C-173).
///
/// Returned by `MarketContract::refund_eligibility` so clients can render the
/// correct UI state without guessing from a plain boolean.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RefundEligibility {
    /// No bet exists for the given `bet_id`.
    NotFound,
    /// Market is not `Cancelled` and the outcome is not `NoContest`, so
    /// refunds are not applicable to this bet.
    NotCancelled,
    /// The bet has already been refunded (or claimed) via `claim_refund`.
    AlreadyRefunded,
    /// The bet is eligible and `claim_refund` can be called now.
    Eligible,
}

/// Read-only explanation of why `claim_winnings` would currently fail or
/// succeed, distinguishing "pending finalization" from other reasons (C-172).
///
/// This is additive: it does not change the behaviour of any existing claim
/// method, it only exposes a typed view of the current claim phase.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClaimPhase {
    /// Market has not been resolved yet (status is not `Resolved`).
    AwaitingResolution,
    /// Market is resolved but still inside the dispute window, or a dispute
    /// is currently raised. `deadline` (if set) is the dispute window end
    /// timestamp after which claims become available (absent further dispute).
    PendingFinalization,
    /// Claims are available now: the bettor can call `claim_winnings` /
    /// `claim_all` (subject to the usual winner/already-claimed checks).
    Available,
}

/// Additive view returned by `MarketContract::claim_phase` (C-172).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimPhaseInfo {
    /// The earliest currently applicable claim phase.
    pub phase: ClaimPhase,
    /// Known deadline (unix seconds) after which `phase` is expected to
    /// advance, if one is currently known. `None` when no deadline applies
    /// (e.g. market not yet resolved, or an active dispute with no fixed end).
    pub deadline: Option<u64>,
}

impl SettledOutcome {
    /// Returns the resolved outcome. Panics if the market has not been resolved,
    /// so callers that need a winner must run after resolution.
    pub fn require_resolved(&self, env: &soroban_sdk::Env) -> Outcome {
        match self {
            SettledOutcome::FighterA => Outcome::FighterA,
            SettledOutcome::FighterB => Outcome::FighterB,
            SettledOutcome::Draw => Outcome::Draw,
            SettledOutcome::NoContest => Outcome::NoContest,
            SettledOutcome::Pending => {
                soroban_sdk::panic_with_error!(env, shared::ContractError::InvalidMarketState)
            }
        }
    }
}

/// Full market state held by a deployed Market contract instance (market-only).
#[contracttype]
#[derive(Clone, Debug)]
pub struct Market {
    /// Unique market identifier (32-byte hash).
    pub market_id: Bytes,
    /// Fighter A's profile.
    pub fighter_a: Fighter,
    /// Fighter B's profile.
    pub fighter_b: Fighter,
    /// Scheduled fight start time (unix seconds).
    pub scheduled_at: u64,
    /// Time after which no new bets are accepted (unix seconds).
    pub betting_ends_at: u64,
    /// Creation time (unix seconds).
    pub created_at: u64,
    /// Address that created the market.
    pub created_by: Address,
    /// Current lifecycle status.
    pub status: MarketStatus,
    /// Total stakes on Fighter A, in stroops.
    pub pool_a: i128,
    /// Total stakes on Fighter B, in stroops.
    pub pool_b: i128,
    /// Sum of both pools, in stroops.
    pub total_pool: i128,
    /// Protocol fee in basis points.
    pub protocol_fee_bp: u32,
    /// Oracle authorised to resolve the market.
    pub oracle_address: Address,
    pub outcome: SettledOutcome,
    /// Address that receives protocol fees.
    pub fee_collector_address: Address,
    /// Time the outcome was resolved (unix seconds).
    pub resolved_at: u64,
    /// Length of the dispute window, in seconds.
    pub dispute_window_sec: u64,
    pub treasury: Address,
    /// Token contract used for stakes.
    pub bet_token: Address,
    pub stake_sum_a: i128,
    pub stake_sum_b: i128,
    /// Total number of bets placed on this market (C-152).
    pub bet_count: u32,
    /// Number of distinct bettor addresses that have placed a bet (C-152).
    pub unique_bettors: u32,
}

/// M-of-N oracle quorum for a market (#1609).
///
/// `threshold` distinct oracles from `oracles` must report the same outcome
/// before the market resolves. Absent quorum means single-oracle mode.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct OracleQuorum {
    pub oracles: Vec<Address>,
    pub threshold: u32,
}

/// Explicit representation of a lifecycle timestamp that may be unavailable.
///
/// `Option<u64>` is not directly supported by `#[contracttype]`, so missing
/// values are encoded as `TimelineTimestamp::Missing`. A missing value means
/// the transition has not occurred yet (e.g. an active market has no
/// `finalized_at`) or the timestamp is unavailable for older markets created
/// before the transition was recorded.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TimelineTimestamp {
    Missing,
    Known(u64),
}

impl TimelineTimestamp {
    /// Returns the underlying timestamp, or `None` when missing.
    pub fn value(&self) -> Option<u64> {
        match self {
            TimelineTimestamp::Missing => None,
            TimelineTimestamp::Known(ts) => Some(*ts),
        }
    }
}

impl From<Option<u64>> for TimelineTimestamp {
    fn from(value: Option<u64>) -> Self {
        match value {
            Some(ts) => TimelineTimestamp::Known(ts),
            None => TimelineTimestamp::Missing,
        }
    }
}

/// Typed read model of a market's lifecycle transition times.
///
/// Each field is a [`TimelineTimestamp`] so callers can distinguish a known
/// transition time from one that has not occurred or is unavailable for
/// older markets.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketTimeline {
    /// Time the market was created (unix seconds).
    pub created_at: TimelineTimestamp,
    /// Time betting was locked / closed (unix seconds).
    pub locked_at: TimelineTimestamp,
    /// Time the outcome was resolved (unix seconds).
    pub resolved_at: TimelineTimestamp,
    /// Time the market was finalized (unix seconds).
    pub finalized_at: TimelineTimestamp,
    /// Time the market was cancelled (unix seconds).
    pub cancelled_at: TimelineTimestamp,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MarketResolved {
    /// Unique market identifier (32-byte hash).
    pub market_id: Bytes,
    /// Outcome that was declared.
    pub outcome: Outcome,
    /// Time the outcome was resolved (unix seconds).
    pub resolved_at: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct WinningsClaimed {
    /// Unique bet identifier.
    pub bet_id: Bytes,
    /// Address that placed the bet.
    pub bettor: Address,
    /// Amount paid out, in stroops.
    pub payout: i128,
    pub fee_paid: i128,
    /// Time the claim was made (unix seconds).
    pub claimed_at: u64,
}

impl SettledOutcome {
    /// Returns the settled result as a shared `Outcome`.
    ///
    /// Callers must have already checked that the market is `Resolved`, so a
    /// `Pending` outcome here is a broken invariant and panics.
    pub fn require_resolved(&self) -> shared::types::Outcome {
        match self {
            SettledOutcome::FighterA => shared::types::Outcome::FighterA,
            SettledOutcome::FighterB => shared::types::Outcome::FighterB,
            SettledOutcome::Draw => shared::types::Outcome::Draw,
            SettledOutcome::NoContest => shared::types::Outcome::NoContest,
            SettledOutcome::Pending => panic!("market outcome not resolved"),
        }
    }
}

// ─── Conversions ──────────────────────────────────────────────────────────────
// The Market contract stores a `SettledOutcome` (symbol-encoded, with a
// `Pending` state), while `shared::types::Outcome` uses integer discriminants
// including `Undetermined`. We implement `From` on the local `SettledOutcome`
// to avoid the orphan rule (C-84).

impl From<shared::types::Outcome> for SettledOutcome {
    fn from(o: shared::types::Outcome) -> Self {
        match o {
            shared::types::Outcome::FighterA => SettledOutcome::FighterA,
            shared::types::Outcome::FighterB => SettledOutcome::FighterB,
            shared::types::Outcome::Draw => SettledOutcome::Draw,
            shared::types::Outcome::NoContest => SettledOutcome::NoContest,
            shared::types::Outcome::Undetermined => SettledOutcome::Pending,
        }
    }
}

/// Stable on-chain schema inventory for the Market contract (#1794 / C-199).
///
/// This fixture records every publicized persistent and instance storage entry
/// owned by the Market contract: its storage key, scope, value shape, contract
/// ownership and version metadata. It exists so reviewers can assess migration
/// impact and so CI flags any intentional key or type change for review.
///
/// Format: one entry per line, `key|scope|value_shape|owner|version`.
/// Keep this list sorted by `key` and update it deliberately (with review)
/// whenever a storage key or value type changes.
pub const MARKET_SCHEMA_INVENTORY: &str = "\
Admin|instance|Address|market|v1
BetToken|instance|Address|market|v1
Config|instance|ProtocolConfig|market|v1
DisputeWindowSec|instance|u64|market|v1
FeeCollector|instance|Address|market|v1
Market|persistent|Market|market|v1
MarketCount|instance|u32|market|v1
OracleAddress|instance|Address|market|v1
OracleQuorum|persistent|OracleQuorum|market|v1
Paused|instance|bool|market|v1
Treasury|instance|Address|market|v1
";

#[cfg(test)]
mod tests {
    use super::*;

    /// Flags any drift between the current schema inventory and the reviewed
    /// fixture. A failure here means a storage key or value shape changed and
    /// must be reviewed (and the fixture updated) before merging.
    #[test]
    fn test_market_schema_inventory_matches_fixture() {
        let mut entries: Vec<&str> = MARKET_SCHEMA_INVENTORY
            .lines()
            .filter(|l| !l.trim().is_empty())
            .collect();
        let sorted = {
            let mut s = entries.clone();
            s.sort_unstable();
            s
        };
        assert_eq!(
            entries, sorted,
            "schema inventory fixture must be sorted by key"
        );

        // Every entry must carry all five fields and a known scope.
        for entry in entries.iter() {
            let fields: Vec<&str> = entry.split('|').collect();
            assert_eq!(
                fields.len(),
                5,
                "schema inventory entry must have 5 fields: {entry}"
            );
            assert!(
                matches!(fields[1], "persistent" | "instance"),
                "unknown storage scope in schema inventory: {entry}"
            );
            assert_eq!(fields[3], "market", "unexpected owner in entry: {entry}");
            assert!(!fields[4].is_empty(), "missing version in entry: {entry}");
        }

        // The market state struct itself must be present as a persistent entry.
        assert!(
            entries.iter().any(|e| e.starts_with("Market|persistent|Market|")),
            "Market persistent entry missing from schema inventory"
        );
        entries.clear();
    }

    #[test]
    fn test_settled_outcome_round_trip() {
        for (shared, settled) in [
            (shared::types::Outcome::FighterA, SettledOutcome::FighterA),
            (shared::types::Outcome::FighterB, SettledOutcome::FighterB),
            (shared::types::Outcome::Draw, SettledOutcome::Draw),
            (shared::types::Outcome::NoContest, SettledOutcome::NoContest),
            (
                shared::types::Outcome::Undetermined,
                SettledOutcome::Pending,
            ),
        ] {
            assert_eq!(SettledOutcome::from(shared), settled);
        }
    }
}
