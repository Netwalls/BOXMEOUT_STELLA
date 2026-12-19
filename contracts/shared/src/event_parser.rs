//! ============================================================
//! BOXMEOUT — Event Parsing Utilities
//! Parse raw Soroban event payloads into typed event structs.
//! ============================================================

use soroban_sdk::{Address, Bytes, Env, Map, String, Symbol, TryFromVal, Val, Vec};

use crate::events::{optional_field, OptionalField};
use crate::types::{BetRecord, ClaimReceipt, Outcome};

// ─── Typed event structs ──────────────────────────────────────────────────────

/// Decoded payload of the `MarketCreatedEvent` contract event.
#[derive(Clone, Debug)]
pub struct MarketCreatedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Deployed market contract address.
    pub contract_address: Address,
    /// Identifier of the match.
    pub match_id: String,
}

/// Decoded payload of the `MarketLockedEvent` contract event.
#[derive(Clone, Debug)]
pub struct MarketLockedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Time the market was locked (unix seconds).
    pub locked_at: u64,
}

/// Decoded payload of the `MarketResolvedEvent` contract event.
#[derive(Clone, Debug)]
pub struct MarketResolvedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Outcome that was declared.
    pub outcome: Outcome,
    /// Time the outcome was resolved (unix seconds).
    pub resolved_at: u64,
}

/// Decoded payload of the `BetPlacedEvent` contract event.
#[derive(Clone, Debug)]
pub struct BetPlacedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// The bet that was placed.
    pub bet: BetRecord,
}

/// Decoded payload of the `WinningsClaimedEvent` contract event.
#[derive(Clone, Debug)]
pub struct WinningsClaimedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Receipt for the claim.
    pub receipt: ClaimReceipt,
}

/// Decoded payload of the `RefundClaimedEvent` contract event.
#[derive(Clone, Debug)]
pub struct RefundClaimedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Address that placed the bet.
    pub bettor: Address,
    /// Unique bet identifier.
    pub bet_id: Bytes,
    /// Amount, in stroops.
    pub amount: i128,
}

/// Decoded payload of the `MarketCancelledEvent` contract event.
///
/// `reason` is an optional field. It is decoded using the canonical optional
/// representation from [`crate::events`]: an omitted field decodes to
/// [`OptionalField::Missing`], while a present field (including an explicit
/// empty string) decodes to [`OptionalField::Present`].
#[derive(Clone, Debug)]
pub struct MarketCancelledEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Human-readable reason, if present.
    pub reason: OptionalField<String>,
}

/// Decoded payload of the `MarketDisputedEvent` contract event.
///
/// `reason` is an optional field. It is decoded using the canonical optional
/// representation from [`crate::events`]: an omitted field decodes to
/// [`OptionalField::Missing`], while a present field (including an explicit
/// empty string) decodes to [`OptionalField::Present`].
#[derive(Clone, Debug)]
pub struct MarketDisputedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Human-readable reason, if present.
    pub reason: OptionalField<String>,
}

/// Decoded payload of the `DisputeResolvedEvent` contract event.
#[derive(Clone, Debug)]
pub struct DisputeResolvedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Outcome after the dispute was resolved.
    pub final_outcome: Outcome,
}

/// Decoded payload of the `ResolutionDisputedEvent` contract event.
///
/// `reason` is an optional field. It is decoded using the canonical optional
/// representation from [`crate::events`]: an omitted field decodes to
/// [`OptionalField::Missing`], while a present field (including explicit empty
/// bytes) decodes to [`OptionalField::Present`].
#[derive(Clone, Debug)]
pub struct ResolutionDisputedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Address that raised the dispute.
    pub disputer: Address,
    /// Dispute reason bytes, if present.
    pub reason: OptionalField<Bytes>,
}

/// Decoded payload of the `ResolutionFinalizedEvent` contract event.
#[derive(Clone, Debug)]
pub struct ResolutionFinalizedEvent {
    /// Numeric market identifier.
    pub market_id: u64,
    /// Time the resolution was finalised (unix seconds).
    pub finalized_at: u64,
}

// ─── Version tagging ──────────────────────────────────────────────────────────

/// Payload schema version of an emitted event.
///
/// `V1` is the historical shape and `V2` is the current shape. Decoded events
/// carry the version they were parsed from so callers can distinguish payload
/// generations while still reading normalized shared fields.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum EventVersion {
    /// Historical payload shape.
    V1,
    /// Current payload shape.
    V2,
}

impl EventVersion {
    /// Returns the numeric version tag (1 or 2).
    pub fn as_u32(self) -> u32 {
        match self {
            EventVersion::V1 => 1,
            EventVersion::V2 => 2,
        }
    }

    /// Parses a numeric version tag.
    pub fn from_u32(v: u32) -> Result<Self, ParseError> {
        match v {
            1 => Ok(EventVersion::V1),
            2 => Ok(EventVersion::V2),
            _ => Err(ParseError::InvalidType),
        }
    }
}

/// Versioned view of a decoded `market_created` event.
#[derive(Clone, Debug)]
pub struct VersionedMarketCreatedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: MarketCreatedEvent,
}

/// Versioned view of a decoded `market_locked` event.
#[derive(Clone, Debug)]
pub struct VersionedMarketLockedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: MarketLockedEvent,
}

/// Versioned view of a decoded `market_resolved` event.
#[derive(Clone, Debug)]
pub struct VersionedMarketResolvedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: MarketResolvedEvent,
}

/// Versioned view of a decoded `bet_placed` event.
#[derive(Clone, Debug)]
pub struct VersionedBetPlacedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: BetPlacedEvent,
}

/// Versioned view of a decoded `winnings_claimed` event.
#[derive(Clone, Debug)]
pub struct VersionedWinningsClaimedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: WinningsClaimedEvent,
}

/// Versioned view of a decoded `refund_claimed` event.
#[derive(Clone, Debug)]
pub struct VersionedRefundClaimedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: RefundClaimedEvent,
}

/// Versioned view of a decoded `market_cancelled` event.
#[derive(Clone, Debug)]
pub struct VersionedMarketCancelledEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: MarketCancelledEvent,
}

/// Versioned view of a decoded `market_disputed` event.
#[derive(Clone, Debug)]
pub struct VersionedMarketDisputedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: MarketDisputedEvent,
}

/// Versioned view of a decoded `dispute_resolved` event.
#[derive(Clone, Debug)]
pub struct VersionedDisputeResolvedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: DisputeResolvedEvent,
}

/// Versioned view of a decoded `resolution_disputed` event.
#[derive(Clone, Debug)]
pub struct VersionedResolutionDisputedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: ResolutionDisputedEvent,
}

/// Versioned view of a decoded `resolution_finalized` event.
#[derive(Clone, Debug)]
pub struct VersionedResolutionFinalizedEvent {
    /// Schema version the payload was decoded from.
    pub version: EventVersion,
    /// Normalized shared payload.
    pub event: ResolutionFinalizedEvent,
}

// ─── Error type ───────────────────────────────────────────────────────────────

/// Reasons an event payload could not be decoded.
#[derive(Copy, Clone, Debug, PartialEq)]
pub enum ParseError {
    /// Topics or data Vec does not have the expected length
    InvalidLength,
    /// A Val could not be converted to the expected type
    InvalidType,
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

fn get_topic<T: TryFromVal<Env, Val>>(
    env: &Env,
    topics: &Vec<Val>,
    idx: u32,
) -> Result<T, ParseError> {
    let val = topics.get(idx).ok_or(ParseError::InvalidLength)?;
    T::try_from_val(env, &val).map_err(|_| ParseError::InvalidType)
}

fn decode_data<T: TryFromVal<Env, Val>>(env: &Env, data: &Val) -> Result<T, ParseError> {
    T::try_from_val(env, data).map_err(|_| ParseError::InvalidType)
}

/// Decodes a tuple-encoded data value without relying on soroban's tuple
/// `TryFromVal`, which unwraps internally and panics when the vector length
/// does not match. `len` is the expected number of elements; each element is
/// converted with a fallible `TryFromVal`, so malformed input returns `Err`.
fn decode_tuple_elems(env: &Env, data: &Val, len: u32) -> Result<Vec<Val>, ParseError> {
    let elems: Vec<Val> = decode_data(env, data)?;
    if elems.len() != len {
        return Err(ParseError::InvalidLength);
    }
    Ok(elems)
}

fn tuple_elem<T: TryFromVal<Env, Val>>(
    env: &Env,
    elems: &Vec<Val>,
    idx: u32,
) -> Result<T, ParseError> {
    let val = elems.get(idx).ok_or(ParseError::InvalidLength)?;
    T::try_from_val(env, &val).map_err(|_| ParseError::InvalidType)
}

// ─── Parsers ──────────────────────────────────────────────────────────────────

/// Decodes a `#[contracttype]` struct encoded as a map with symbol keys.
///
/// The derived `TryFromVal` for structs unwraps internally and panics when the
/// map has the wrong number of entries, so the length is checked first and each
/// field is read by key with a fallible conversion.
fn decode_struct_fields(
    env: &Env,
    data: &Val,
    field_names: &[&str],
) -> Result<Map<Symbol, Val>, ParseError> {
    let map: Map<Symbol, Val> = decode_data(env, data)?;
    if map.len() != field_names.len() as u32 {
        return Err(ParseError::InvalidLength);
    }
    Ok(map)
}

fn struct_field<T: TryFromVal<Env, Val>>(
    env: &Env,
    map: &Map<Symbol, Val>,
    name: &str,
) -> Result<T, ParseError> {
    let val = map
        .get(Symbol::new(env, name))
        .ok_or(ParseError::InvalidType)?;
    T::try_from_val(env, &val).map_err(|_| ParseError::InvalidType)
}

/// Reads an optional field from a map encoding, preserving the distinction
/// between an absent key and a present value.
///
/// - Key absent from the map -> [`OptionalField::Missing`].
/// - Key present and convertible to `T` -> [`OptionalField::Present`] (this
///   includes explicit zero or empty values).
/// - Key present but not convertible to `T` -> [`ParseError::InvalidType`].
fn optional_struct_field<T: TryFromVal<Env, Val>>(
    env: &Env,
    map: &Map<Symbol, Val>,
    name: &str,
) -> Result<OptionalField<T>, ParseError> {
    match map.get(Symbol::new(env, name)) {
        None => Ok(OptionalField::Missing),
        Some(val) => {
            let decoded = T::try_from_val(env, &val).map_err(|_| ParseError::InvalidType)?;
            Ok(OptionalField::Present(decoded))
        }
    }
}

/// Decodes an optional field from a tuple-encoded data value.
///
/// `idx` is the position of the optional element. When the tuple is shorter
/// than `idx + 1` the field is treated as omitted and decodes to
/// [`OptionalField::Missing`]; otherwise the element is decoded and wrapped in
/// [`OptionalField::Present`]. A tuple longer than `max_len` is rejected.
fn optional_tuple_elem<T: TryFromVal<Env, Val>>(
    env: &Env,
    elems: &Vec<Val>,
    idx: u32,
    max_len: u32,
) -> Result<OptionalField<T>, ParseError> {
    if elems.len() > max_len {
        return Err(ParseError::InvalidLength);
    }
    match elems.get(idx) {
        None => Ok(OptionalField::Missing),
        Some(val) => {
            let decoded = T::try_from_val(env, &val).map_err(|_| ParseError::InvalidType)?;
            Ok(OptionalField::Present(decoded))
        }
    }
}

/// Decodes a `BetRecord` from its map encoding without panicking.
fn decode_bet_record(env: &Env, data: &Val) -> Result<BetRecord, ParseError> {
    const FIELDS: [&str; 7] = [
        "bet_id",
        "bettor",
        "market_id",
        "side",
        "amount",
        "placed_at",
        "claimed",
    ];
    let map = decode_struct_fields(env, data, &FIELDS)?;
    Ok(BetRecord {
        bet_id: struct_field(env, &map, "bet_id")?,
        bettor: struct_field(env, &map, "bettor")?,
        market_id: struct_field(env, &map, "market_id")?,
        side: struct_field(env, &map, "side")?,
        amount: struct_field(env, &map, "amount")?,
        placed_at: struct_field(env, &map, "placed_at")?,
        claimed: struct_field(env, &map, "claimed")?,
    })
}

/// Decodes an optional `String` field from either a bare `String` value or a
/// map encoding that may omit the key.
///
/// A bare `String` (including an empty one) is always present. For a map, an
/// absent key yields [`OptionalField::Missing`] and a present key yields
/// [`OptionalField::Present`].
fn decode_optional_string_field(
    env: &Env,
    data: &Val,
    name: &str,
) -> Result<OptionalField<String>, ParseError> {
    if let Ok(map) = Map::<Symbol, Val>::try_from_val(env, data) {
        return optional_struct_field::<String>(env, &map, name);
    }
    let value: String = decode_data(env, data)?;
    Ok(optional_field(Some(value)))
}

/// Decodes a `ClaimReceipt` from its map encoding without panicking.
fn decode_claim_receipt(env: &Env, data: &Val) -> Result<ClaimReceipt, ParseError> {
    const FIELDS: [&str; 4] = ["bet_id", "bettor", "payout", "claimed_at"];
    let map = decode_struct_fields(env, data, &FIELDS)?;
    Ok(ClaimReceipt {
        bet_id: struct_field(env, &map, "bet_id")?,
        bettor: struct_field(env, &map, "bettor")?,
        payout: struct_field(env, &map, "payout")?,
        claimed_at: struct_field(env, &map, "claimed_at")?,
    })
}

/// Parses a raw `market_created` event.
///
/// Topics: `(Symbol("market_created"), market_id: u64)`
/// Data:   `(contract_address: Address, match_id: String)`
///
/// Legacy payload form: the pre-versioning emitter packed the payload as a
/// `#[contracttype]` map with symbol keys (`contract_address`, `match_id`).
/// Both the tuple (current) and map (legacy) encodings are accepted.
pub fn parse_market_created_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<MarketCreatedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    if let Ok(elems) = decode_tuple_elems(env, data, 2) {
        let contract_address: Address = tuple_elem(env, &elems, 0)?;
        let match_id: String = tuple_elem(env, &elems, 1)?;
        return Ok(MarketCreatedEvent {
            market_id,
            contract_address,
            match_id,
        });
    }
    const LEGACY_FIELDS: [&str; 2] = ["contract_address", "match_id"];
    let map = decode_struct_fields(env, data, &LEGACY_FIELDS)?;
    Ok(MarketCreatedEvent {
        market_id,
        contract_address: struct_field(env, &map, "contract_address")?,
        match_id: struct_field(env, &map, "match_id")?,
    })
}

/// Parses a raw `market_locked` event.
///
/// Topics: `(Symbol("market_locked"), market_id: u64)`
/// Data:   `locked_at: u64`
pub fn parse_market_locked_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<MarketLockedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let locked_at: u64 = decode_data(env, data)?;
    Ok(MarketLockedEvent {
        market_id,
        locked_at,
    })
}

/// Parses a raw `market_resolved` event.
///
/// Topics: `(Symbol("market_resolved"), market_id: u64)`
/// Data:   `(outcome: Outcome, resolved_at: u64)`
///
/// Legacy payload form: a `#[contracttype]` map with symbol keys (`outcome`,
/// `resolved_at`). Both the tuple (current) and map (legacy) encodings are
/// accepted.
pub fn parse_market_resolved_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<MarketResolvedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    if let Ok(elems) = decode_tuple_elems(env, data, 2) {
        let outcome: Outcome = tuple_elem(env, &elems, 0)?;
        let resolved_at: u64 = tuple_elem(env, &elems, 1)?;
        return Ok(MarketResolvedEvent {
            market_id,
            outcome,
            resolved_at,
        });
    }
    const LEGACY_FIELDS: [&str; 2] = ["outcome", "resolved_at"];
    let map = decode_struct_fields(env, data, &LEGACY_FIELDS)?;
    Ok(MarketResolvedEvent {
        market_id,
        outcome: struct_field(env, &map, "outcome")?,
        resolved_at: struct_field(env, &map, "resolved_at")?,
    })
}

/// Parses a raw `bet_placed` event.
///
/// Topics: `(Symbol("bet_placed"), market_id: u64)`
/// Data:   `BetRecord`
pub fn parse_bet_placed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<BetPlacedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let bet = decode_bet_record(env, data)?;
    Ok(BetPlacedEvent { market_id, bet })
}

/// Parses a raw `winnings_claimed` event.
///
/// Topics: `(Symbol("winnings_claimed"), market_id: u64)`
/// Data:   `ClaimReceipt`
pub fn parse_winnings_claimed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<WinningsClaimedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let receipt = decode_claim_receipt(env, data)?;
    Ok(WinningsClaimedEvent { market_id, receipt })
}

/// Parses a raw `refund_claimed` event.
///
/// Topics: `(Symbol("refund_claimed"), market_id: u64)`
/// Data:   `(bettor: Address, bet_id: Bytes, amount: i128)`
///
/// Legacy payload form: a `#[contracttype]` map with symbol keys (`bettor`,
/// `bet_id`, `amount`). Both the tuple (current) and map (legacy) encodings
/// are accepted.
pub fn parse_refund_claimed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<RefundClaimedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    if let Ok(elems) = decode_tuple_elems(env, data, 3) {
        let bettor: Address = tuple_elem(env, &elems, 0)?;
        let bet_id: Bytes = tuple_elem(env, &elems, 1)?;
        let amount: i128 = tuple_elem(env, &elems, 2)?;
        return Ok(RefundClaimedEvent {
            market_id,
            bettor,
            bet_id,
            amount,
        });
    }
    const LEGACY_FIELDS: [&str; 3] = ["bettor", "bet_id", "amount"];
    let map = decode_struct_fields(env, data, &LEGACY_FIELDS)?;
    Ok(RefundClaimedEvent {
        market_id,
        bettor: struct_field(env, &map, "bettor")?,
        bet_id: struct_field(env, &map, "bet_id")?,
        amount: struct_field(env, &map, "amount")?,
    })
}

/// Parses a raw `market_cancelled` event.
///
/// Topics: `(Symbol("market_cancelled"), market_id: u64)`
/// Data:   `String` (reason), or a map with an optional `reason` key.
///
/// The `reason` field is optional. An omitted value decodes to
/// [`OptionalField::Missing`]; an explicit empty string decodes to
/// [`OptionalField::Present`] with an empty `String`.
pub fn parse_market_cancelled_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<MarketCancelledEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let reason = decode_optional_string_field(env, data, "reason")?;
    Ok(MarketCancelledEvent { market_id, reason })
}

/// Parses a raw `market_disputed` event.
///
/// Topics: `(Symbol("market_disputed"), market_id: u64)`
/// Data:   `String` (reason), or a map with an optional `reason` key.
///
/// The `reason` field is optional. An omitted value decodes to
/// [`OptionalField::Missing`]; an explicit empty string decodes to
/// [`OptionalField::Present`] with an empty `String`.
pub fn parse_market_disputed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<MarketDisputedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let reason = decode_optional_string_field(env, data, "reason")?;
    Ok(MarketDisputedEvent { market_id, reason })
}

/// Parses a raw `dispute_resolved` event.
///
/// Topics: `(Symbol("dispute_resolved"), market_id: u64)`
/// Data:   `Outcome`
pub fn parse_dispute_resolved_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<DisputeResolvedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let final_outcome: Outcome = decode_data(env, data)?;
    Ok(DisputeResolvedEvent {
        market_id,
        final_outcome,
    })
}

/// Parses a raw `resolution_disputed` event.
///
/// Topics: `(Symbol("resolution_disputed"), market_id: u64)`
/// Data:   `(disputer: Address, reason: Bytes)` or `(disputer: Address)`.
///
/// The `reason` field is optional. A tuple with only the `disputer` element
/// decodes `reason` to [`OptionalField::Missing`]; a tuple that includes the
/// second element decodes it to [`OptionalField::Present`], including when the
/// bytes are empty.
pub fn parse_resolution_disputed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<ResolutionDisputedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let elems: Vec<Val> = decode_data(env, data)?;
    if elems.len() < 1 || elems.len() > 2 {
        return Err(ParseError::InvalidLength);
    }
    let disputer: Address = tuple_elem(env, &elems, 0)?;
    let reason = optional_tuple_elem::<Bytes>(env, &elems, 1, 2)?;
    Ok(ResolutionDisputedEvent {
        market_id,
        disputer: struct_field(env, &map, "disputer")?,
        reason: struct_field(env, &map, "reason")?,
    })
}

/// Parses a raw `resolution_finalized` event.
///
/// Topics: `(Symbol("resolution_finalized"), market_id: u64)`
/// Data:   `finalized_at: u64`
pub fn parse_resolution_finalized_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<ResolutionFinalizedEvent, ParseError> {
    let market_id: u64 = get_topic(env, topics, 1)?;
    let finalized_at: u64 = decode_data(env, data)?;
    Ok(ResolutionFinalizedEvent {
        market_id,
        finalized_at,
    })
}

// ─── Versioned parsers ────────────────────────────────────────────────────────

/// Reads the optional version tag from topic index 2, defaulting to `V1`
/// when the topic is absent (historical payloads carried no version tag).
fn get_version_topic(env: &Env, topics: &Vec<Val>) -> Result<EventVersion, ParseError> {
    if topics.len() <= 2 {
        return Ok(EventVersion::V1);
    }
    let raw: u32 = get_topic(env, topics, 2)?;
    EventVersion::from_u32(raw)
}

/// Parses a `market_created` event of either payload version.
///
/// V1 data: `(contract_address: Address, match_id: String)`
/// V2 data: `(contract_address: Address, match_id: String, version: u32)`
pub fn parse_versioned_market_created_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedMarketCreatedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let expected = match version {
        EventVersion::V1 => 2,
        EventVersion::V2 => 3,
    };
    let elems = decode_tuple_elems(env, data, expected)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let contract_address: Address = tuple_elem(env, &elems, 0)?;
    let match_id: String = tuple_elem(env, &elems, 1)?;
    if version == EventVersion::V2 {
        let tag: u32 = tuple_elem(env, &elems, 2)?;
        if EventVersion::from_u32(tag)? != version {
            return Err(ParseError::InvalidType);
        }
    }
    Ok(VersionedMarketCreatedEvent {
        version,
        event: MarketCreatedEvent {
            market_id,
            contract_address,
            match_id,
        },
    })
}

/// Parses a `market_locked` event of either payload version.
///
/// V1 data: `locked_at: u64`
/// V2 data: `(locked_at: u64, version: u32)`
pub fn parse_versioned_market_locked_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedMarketLockedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let locked_at: u64 = match version {
        EventVersion::V1 => decode_data(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            tuple_elem(env, &elems, 0)?
        }
    };
    Ok(VersionedMarketLockedEvent {
        version,
        event: MarketLockedEvent {
            market_id,
            locked_at,
        },
    })
}

/// Parses a `market_resolved` event of either payload version.
///
/// V1 data: `(outcome: Outcome, resolved_at: u64)`
/// V2 data: `(outcome: Outcome, resolved_at: u64, version: u32)`
pub fn parse_versioned_market_resolved_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedMarketResolvedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let expected = match version {
        EventVersion::V1 => 2,
        EventVersion::V2 => 3,
    };
    let elems = decode_tuple_elems(env, data, expected)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let outcome: Outcome = tuple_elem(env, &elems, 0)?;
    let resolved_at: u64 = tuple_elem(env, &elems, 1)?;
    if version == EventVersion::V2 {
        let tag: u32 = tuple_elem(env, &elems, 2)?;
        if EventVersion::from_u32(tag)? != version {
            return Err(ParseError::InvalidType);
        }
    }
    Ok(VersionedMarketResolvedEvent {
        version,
        event: MarketResolvedEvent {
            market_id,
            outcome,
            resolved_at,
        },
    })
}

/// Parses a `bet_placed` event of either payload version.
///
/// V1 data: `BetRecord`
/// V2 data: `(bet: BetRecord, version: u32)`
pub fn parse_versioned_bet_placed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedBetPlacedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let bet = match version {
        EventVersion::V1 => decode_bet_record(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            let bet_val = elems.get(0).ok_or(ParseError::InvalidLength)?;
            decode_bet_record(env, &bet_val)?
        }
    };
    Ok(VersionedBetPlacedEvent {
        version,
        event: BetPlacedEvent { market_id, bet },
    })
}

/// Parses a `winnings_claimed` event of either payload version.
///
/// V1 data: `ClaimReceipt`
/// V2 data: `(receipt: ClaimReceipt, version: u32)`
pub fn parse_versioned_winnings_claimed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedWinningsClaimedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let receipt = match version {
        EventVersion::V1 => decode_claim_receipt(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            let receipt_val = elems.get(0).ok_or(ParseError::InvalidLength)?;
            decode_claim_receipt(env, &receipt_val)?
        }
    };
    Ok(VersionedWinningsClaimedEvent {
        version,
        event: WinningsClaimedEvent { market_id, receipt },
    })
}

/// Parses a `refund_claimed` event of either payload version.
///
/// V1 data: `(bettor: Address, bet_id: Bytes, amount: i128)`
/// V2 data: `(bettor: Address, bet_id: Bytes, amount: i128, version: u32)`
pub fn parse_versioned_refund_claimed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedRefundClaimedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let expected = match version {
        EventVersion::V1 => 3,
        EventVersion::V2 => 4,
    };
    let elems = decode_tuple_elems(env, data, expected)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let bettor: Address = tuple_elem(env, &elems, 0)?;
    let bet_id: Bytes = tuple_elem(env, &elems, 1)?;
    let amount: i128 = tuple_elem(env, &elems, 2)?;
    if version == EventVersion::V2 {
        let tag: u32 = tuple_elem(env, &elems, 3)?;
        if EventVersion::from_u32(tag)? != version {
            return Err(ParseError::InvalidType);
        }
    }
    Ok(VersionedRefundClaimedEvent {
        version,
        event: RefundClaimedEvent {
            market_id,
            bettor,
            bet_id,
            amount,
        },
    })
}

/// Parses a `market_cancelled` event of either payload version.
///
/// V1 data: `String` (reason)
/// V2 data: `(reason: String, version: u32)`
pub fn parse_versioned_market_cancelled_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedMarketCancelledEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let reason: String = match version {
        EventVersion::V1 => decode_data(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            tuple_elem(env, &elems, 0)?
        }
    };
    Ok(VersionedMarketCancelledEvent {
        version,
        event: MarketCancelledEvent { market_id, reason },
    })
}

/// Parses a `market_disputed` event of either payload version.
///
/// V1 data: `String` (reason)
/// V2 data: `(reason: String, version: u32)`
pub fn parse_versioned_market_disputed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedMarketDisputedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let reason: String = match version {
        EventVersion::V1 => decode_data(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            tuple_elem(env, &elems, 0)?
        }
    };
    Ok(VersionedMarketDisputedEvent {
        version,
        event: MarketDisputedEvent { market_id, reason },
    })
}

/// Parses a `dispute_resolved` event of either payload version.
///
/// V1 data: `Outcome`
/// V2 data: `(final_outcome: Outcome, version: u32)`
pub fn parse_versioned_dispute_resolved_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedDisputeResolvedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let final_outcome: Outcome = match version {
        EventVersion::V1 => decode_data(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            tuple_elem(env, &elems, 0)?
        }
    };
    Ok(VersionedDisputeResolvedEvent {
        version,
        event: DisputeResolvedEvent {
            market_id,
            final_outcome,
        },
    })
}

/// Parses a `resolution_disputed` event of either payload version.
///
/// V1 data: `(disputer: Address, reason: Bytes)`
/// V2 data: `(disputer: Address, reason: Bytes, version: u32)`
pub fn parse_versioned_resolution_disputed_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedResolutionDisputedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let expected = match version {
        EventVersion::V1 => 2,
        EventVersion::V2 => 3,
    };
    let elems = decode_tuple_elems(env, data, expected)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let disputer: Address = tuple_elem(env, &elems, 0)?;
    let reason: Bytes = tuple_elem(env, &elems, 1)?;
    if version == EventVersion::V2 {
        let tag: u32 = tuple_elem(env, &elems, 2)?;
        if EventVersion::from_u32(tag)? != version {
            return Err(ParseError::InvalidType);
        }
    }
    Ok(VersionedResolutionDisputedEvent {
        version,
        event: ResolutionDisputedEvent {
            market_id,
            disputer,
            reason,
        },
    })
}

/// Parses a `resolution_finalized` event of either payload version.
///
/// V1 data: `finalized_at: u64`
/// V2 data: `(finalized_at: u64, version: u32)`
pub fn parse_versioned_resolution_finalized_event(
    env: &Env,
    topics: &Vec<Val>,
    data: &Val,
) -> Result<VersionedResolutionFinalizedEvent, ParseError> {
    let version = get_version_topic(env, topics)?;
    let market_id: u64 = get_topic(env, topics, 1)?;
    let finalized_at: u64 = match version {
        EventVersion::V1 => decode_data(env, data)?,
        EventVersion::V2 => {
            let elems = decode_tuple_elems(env, data, 2)?;
            let tag: u32 = tuple_elem(env, &elems, 1)?;
            if EventVersion::from_u32(tag)? != version {
                return Err(ParseError::InvalidType);
            }
            tuple_elem(env, &elems, 0)?
        }
    };
    Ok(VersionedResolutionFinalizedEvent {
        version,
        event: ResolutionFinalizedEvent {
            market_id,
            finalized_at,
        },
    })
}

// ─── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use soroban_sdk::{contract, contractimpl, testutils::Address as _, Address, Env};

    use crate::{
        event_parser::*,
        events::*,
        types::{BetRecord, BetSide, ClaimReceipt, Outcome},
    };

    /// Returns the canonical fixture for the given event name, panicking if it
    /// is missing. All parser tests consume these shared fixtures so that
    /// duplicated scenarios cannot drift across contract crates.
    fn fixture(env: &Env, name: &str) -> CanonicalEventFixture {
        canonical_event_fixture(env, name)
            .unwrap_or_else(|| panic!("missing canonical event fixture: {name}"))
    }

    #[contract]
    struct Dummy;
    #[contractimpl]
    impl Dummy {}

    fn setup() -> (Env, Address) {
        let env = Env::default();
        let id = env.register(Dummy, ());
        (env, id)
    }

    fn addr(env: &Env) -> Address {
        Address::generate(env)
    }

    fn s(env: &Env, v: &str) -> soroban_sdk::String {
        soroban_sdk::String::from_str(env, v)
    }

    /// Returns the most recent event as `((), topics, data)`.
    macro_rules! last_event {
        ($env:expr) => {{
            let (topics, data) = crate::test_utils::last_event(&$env);
            ((), topics, data)
        }};
    }

    #[test]
    fn test_parse_market_created_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "market_created");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_market_created_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.contract_address, fx.address("contract_address"));
        assert_eq!(parsed.match_id, fx.string("match_id"));
    }

    #[test]
    fn test_parse_market_locked_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "market_locked");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_market_locked_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.locked_at, fx.u64("locked_at"));
    }

    #[test]
    fn test_parse_market_resolved_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "market_resolved");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_market_resolved_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.outcome, fx.outcome("outcome"));
        assert_eq!(parsed.resolved_at, fx.u64("resolved_at"));
    }

    #[test]
    fn test_parse_bet_placed_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "bet_placed");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_bet_placed_event(&env, &ev.1, &ev.2).unwrap();
        let expected: BetRecord = fx.bet_record("bet");
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.bet.bettor, expected.bettor);
        assert_eq!(parsed.bet.amount, expected.amount);
        assert_eq!(parsed.bet.side, expected.side);
    }

    #[test]
    fn test_parse_winnings_claimed_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "winnings_claimed");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_winnings_claimed_event(&env, &ev.1, &ev.2).unwrap();
        let expected: ClaimReceipt = fx.claim_receipt("receipt");
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.receipt.bettor, expected.bettor);
        assert_eq!(parsed.receipt.payout, expected.payout);
    }

    #[test]
    fn test_parse_refund_claimed_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "refund_claimed");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_refund_claimed_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.bettor, fx.address("bettor"));
        assert_eq!(parsed.bet_id, fx.bytes("bet_id"));
        assert_eq!(parsed.amount, fx.i128("amount"));
    }

    #[test]
    fn test_parse_market_cancelled_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "market_cancelled");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_market_cancelled_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, 7);
        assert_eq!(parsed.reason, OptionalField::Present(s(&env, "postponed")));
    }

    #[test]
    fn test_parse_market_disputed_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "market_disputed");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_market_disputed_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, 8);
        assert_eq!(parsed.reason, OptionalField::Present(s(&env, "conflict")));
    }

    #[test]
    fn test_parse_dispute_resolved_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "dispute_resolved");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_dispute_resolved_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.final_outcome, fx.outcome("final_outcome"));
    }

    #[test]
    fn test_parse_resolution_disputed_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "resolution_disputed");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_resolution_disputed_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, 10);
        assert_eq!(parsed.disputer, disputer);
        assert_eq!(parsed.reason, OptionalField::Present(reason));
    }

    // ─── Optional field fixtures ──────────────────────────────────────────────

    /// Fixture: `market_cancelled` payload whose `reason` key is omitted.
    fn market_cancelled_omitted_fixture(env: &Env) -> soroban_sdk::Val {
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(env);
        map.set(soroban_sdk::Symbol::new(env, "market_id"), 7u64.into());
        map.into()
    }

    /// Fixture: `market_cancelled` payload with an explicit empty `reason`.
    fn market_cancelled_empty_fixture(env: &Env) -> soroban_sdk::Val {
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(env);
        map.set(soroban_sdk::Symbol::new(env, "market_id"), 7u64.into());
        map.set(
            soroban_sdk::Symbol::new(env, "reason"),
            s(env, "").into(),
        );
        map.into()
    }

    /// Fixture: `resolution_disputed` tuple with only the `disputer` element.
    fn resolution_disputed_omitted_fixture(env: &Env, disputer: &Address) -> soroban_sdk::Val {
        let mut elems: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(env);
        elems.push_back(disputer.clone().into());
        elems.into()
    }

    /// Fixture: `resolution_disputed` tuple with explicit empty `reason` bytes.
    fn resolution_disputed_empty_fixture(env: &Env, disputer: &Address) -> soroban_sdk::Val {
        let mut elems: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(env);
        elems.push_back(disputer.clone().into());
        elems.push_back(soroban_sdk::Bytes::new(env).into());
        elems.into()
    }

    fn topics_for(env: &Env, name: &str, market_id: u64) -> soroban_sdk::Vec<soroban_sdk::Val> {
        let mut topics: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(env);
        topics.push_back(soroban_sdk::Symbol::new(env, name).into());
        topics.push_back(market_id.into());
        topics
    }

    #[test]
    fn test_market_cancelled_omitted_reason_is_missing() {
        let (env, _id) = setup();
        let topics = topics_for(&env, "market_cancelled", 7);
        let data = market_cancelled_omitted_fixture(&env);
        let parsed = parse_market_cancelled_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 7);
        assert_eq!(parsed.reason, OptionalField::Missing);
    }

    #[test]
    fn test_market_cancelled_empty_reason_is_present() {
        let (env, _id) = setup();
        let topics = topics_for(&env, "market_cancelled", 7);
        let data = market_cancelled_empty_fixture(&env);
        let parsed = parse_market_cancelled_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 7);
        assert_eq!(parsed.reason, OptionalField::Present(s(&env, "")));
        assert_ne!(parsed.reason, OptionalField::Missing);
    }

    #[test]
    fn test_market_disputed_omitted_reason_is_missing() {
        let (env, _id) = setup();
        let topics = topics_for(&env, "market_disputed", 8);
        let data = market_cancelled_omitted_fixture(&env);
        let parsed = parse_market_disputed_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 8);
        assert_eq!(parsed.reason, OptionalField::Missing);
    }

    #[test]
    fn test_market_disputed_empty_reason_is_present() {
        let (env, _id) = setup();
        let topics = topics_for(&env, "market_disputed", 8);
        let data = market_cancelled_empty_fixture(&env);
        let parsed = parse_market_disputed_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 8);
        assert_eq!(parsed.reason, OptionalField::Present(s(&env, "")));
    }

    #[test]
    fn test_resolution_disputed_omitted_reason_is_missing() {
        let (env, _id) = setup();
        let disputer = addr(&env);
        let topics = topics_for(&env, "resolution_disputed", 10);
        let data = resolution_disputed_omitted_fixture(&env, &disputer);
        let parsed = parse_resolution_disputed_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 10);
        assert_eq!(parsed.disputer, disputer);
        assert_eq!(parsed.reason, OptionalField::Missing);
    }

    #[test]
    fn test_resolution_disputed_empty_reason_is_present() {
        let (env, _id) = setup();
        let disputer = addr(&env);
        let topics = topics_for(&env, "resolution_disputed", 10);
        let data = resolution_disputed_empty_fixture(&env, &disputer);
        let parsed = parse_resolution_disputed_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 10);
        assert_eq!(parsed.disputer, disputer);
        assert_eq!(
            parsed.reason,
            OptionalField::Present(soroban_sdk::Bytes::new(&env))
        );
        assert_ne!(parsed.reason, OptionalField::Missing);
    }

    #[test]
    fn test_parse_resolution_finalized_event() {
        let (env, id) = setup();
        let fx = fixture(&env, "resolution_finalized");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_resolution_finalized_event(&env, &ev.1, &ev.2).unwrap();
        assert_eq!(parsed.market_id, fx.market_id);
        assert_eq!(parsed.finalized_at, fx.u64("finalized_at"));
    }

    #[test]
    fn test_canonical_fixture_fields_match_parsed_events() {
        let (env, id) = setup();
        let fx = fixture(&env, "market_resolved");
        env.as_contract(&id, || fx.emit(&env));
        let ev = last_event!(env);
        let parsed = parse_market_resolved_event(&env, &ev.1, &ev.2).unwrap();

        // Compare only the canonical fields; snapshot metadata such as
        // timestamps or ledger metadata is intentionally ignored.
        let canonical = fx.canonical_fields(&env);
        assert_eq!(canonical.get(s(&env, "market_id")), Some(parsed.market_id.to_string()));
        assert_eq!(
            canonical.get(s(&env, "resolved_at")),
            Some(parsed.resolved_at.to_string())
        );
        assert_eq!(
            canonical.get(s(&env, "outcome")),
            Some(fx.outcome("outcome").to_string())
        );
    }

    #[test]
    fn test_parse_invalid_topics_returns_error() {
        let (env, _id) = setup();
        let empty: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(&env);
        let dummy_data: soroban_sdk::Val = soroban_sdk::Val::from_void().into();
        let result = parse_market_locked_event(&env, &empty, &dummy_data);
        assert_eq!(result.unwrap_err(), ParseError::InvalidLength);
    }

    /// Builds the legacy map-encoded payload for `market_created`.
    fn legacy_market_created_data(
        env: &Env,
        contract: &Address,
        match_id: &soroban_sdk::String,
    ) -> soroban_sdk::Val {
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(env);
        map.set(
            soroban_sdk::Symbol::new(env, "contract_address"),
            contract.into_val(env),
        );
        map.set(
            soroban_sdk::Symbol::new(env, "match_id"),
            match_id.into_val(env),
        );
        map.into_val(env)
    }

    #[test]
    fn test_parse_market_created_event_legacy_map_payload() {
        use soroban_sdk::IntoVal;
        let (env, _id) = setup();
        let contract = addr(&env);
        let match_id = s(&env, "FURY-USYK");
        let mut topics: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(&env);
        topics.push_back(soroban_sdk::Symbol::new(&env, "market_created").into_val(&env));
        topics.push_back(1u64.into_val(&env));
        let data = legacy_market_created_data(&env, &contract, &match_id);
        let parsed = parse_market_created_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 1);
        assert_eq!(parsed.contract_address, contract);
        assert_eq!(parsed.match_id, match_id);
    }

    #[test]
    fn test_parse_market_resolved_event_legacy_map_payload() {
        use soroban_sdk::IntoVal;
        let (env, _id) = setup();
        let mut topics: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(&env);
        topics.push_back(soroban_sdk::Symbol::new(&env, "market_resolved").into_val(&env));
        topics.push_back(3u64.into_val(&env));
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(&env);
        map.set(
            soroban_sdk::Symbol::new(&env, "outcome"),
            Outcome::FighterA.into_val(&env),
        );
        map.set(
            soroban_sdk::Symbol::new(&env, "resolved_at"),
            1_234u64.into_val(&env),
        );
        let data: soroban_sdk::Val = map.into_val(&env);
        let parsed = parse_market_resolved_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 3);
        assert_eq!(parsed.outcome, Outcome::FighterA);
        assert_eq!(parsed.resolved_at, 1_234);
    }

    #[test]
    fn test_parse_refund_claimed_event_legacy_map_payload() {
        use soroban_sdk::IntoVal;
        let (env, _id) = setup();
        let bettor = addr(&env);
        let bet_id = soroban_sdk::Bytes::from_array(&env, &[6u8; 32]);
        let mut topics: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(&env);
        topics.push_back(soroban_sdk::Symbol::new(&env, "refund_claimed").into_val(&env));
        topics.push_back(6u64.into_val(&env));
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(&env);
        map.set(
            soroban_sdk::Symbol::new(&env, "bettor"),
            bettor.clone().into_val(&env),
        );
        map.set(
            soroban_sdk::Symbol::new(&env, "bet_id"),
            bet_id.clone().into_val(&env),
        );
        map.set(
            soroban_sdk::Symbol::new(&env, "amount"),
            3_000_000i128.into_val(&env),
        );
        let data: soroban_sdk::Val = map.into_val(&env);
        let parsed = parse_refund_claimed_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 6);
        assert_eq!(parsed.bettor, bettor);
        assert_eq!(parsed.bet_id, bet_id);
        assert_eq!(parsed.amount, 3_000_000);
    }

    #[test]
    fn test_parse_resolution_disputed_event_legacy_map_payload() {
        use soroban_sdk::IntoVal;
        let (env, _id) = setup();
        let disputer = addr(&env);
        let reason = soroban_sdk::Bytes::from_slice(&env, b"wrong winner");
        let mut topics: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(&env);
        topics.push_back(soroban_sdk::Symbol::new(&env, "resolution_disputed").into_val(&env));
        topics.push_back(10u64.into_val(&env));
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(&env);
        map.set(
            soroban_sdk::Symbol::new(&env, "disputer"),
            disputer.clone().into_val(&env),
        );
        map.set(
            soroban_sdk::Symbol::new(&env, "reason"),
            reason.clone().into_val(&env),
        );
        let data: soroban_sdk::Val = map.into_val(&env);
        let parsed = parse_resolution_disputed_event(&env, &topics, &data).unwrap();
        assert_eq!(parsed.market_id, 10);
        assert_eq!(parsed.disputer, disputer);
        assert_eq!(parsed.reason, reason);
    }

    #[test]
    fn test_parse_market_created_event_rejects_malformed_payload() {
        use soroban_sdk::IntoVal;
        let (env, _id) = setup();
        let mut topics: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::Vec::new(&env);
        topics.push_back(soroban_sdk::Symbol::new(&env, "market_created").into_val(&env));
        topics.push_back(1u64.into_val(&env));
        // Map with a missing field must not be accepted.
        let mut map: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
            soroban_sdk::Map::new(&env);
        map.set(
            soroban_sdk::Symbol::new(&env, "contract_address"),
            addr(&env).into_val(&env),
        );
        let data: soroban_sdk::Val = map.into_val(&env);
        let result = parse_market_created_event(&env, &topics, &data);
        assert_eq!(result.unwrap_err(), ParseError::InvalidLength);
    }
}
