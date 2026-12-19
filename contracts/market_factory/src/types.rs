use soroban_sdk::{contracttype, Address, Bytes, BytesN, String};

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum MarketStatus {
    Open,
    Locked,
    Resolved,
    Cancelled,
    Disputed,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Fighter {
    pub name: String,
    pub record: String,
    pub nationality: String,
    pub weight_class: String,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    FighterA,
    FighterB,
    Draw,
    NoContest,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct ProtocolConfig {
    pub admin: Address,
    pub fee_collector: Address,
    pub default_fee_bp: u32,
    pub min_bet_amount: i128,
    pub max_bet_amount: i128,
    pub dispute_window_sec: u64,
    pub paused: bool,
}

/// Storage keys for the per-creator market index (C-150).
///
/// Each creator's market ids are stored under separate keys so that no single
/// ledger entry grows unbounded (consistent with C-53). The count is kept in
/// its own key so pagination bounds can be validated without loading the list.
#[contracttype]
#[derive(Clone, Debug)]
pub enum CreatorIndexKey {
    /// Number of markets created by a given creator.
    Count(Address),
    /// A single market id at a given position for a given creator.
    Entry(Address, u32),
}

/// Storage keys for the market factory contract.
///
/// This enum is the single source of truth for the factory's persistent and
/// instance storage layout. Any change to the variants below is a storage
/// schema change and must be reflected in the on-chain schema inventory
/// fixture (`schema_inventory.json`) so reviewers can assess migration impact.
#[contracttype]
#[derive(Clone, Debug)]
pub enum FactoryStorageKey {
    /// Instance storage: protocol-wide configuration.
    Config,
    /// Instance storage: monotonically increasing market id counter.
    MarketCount,
    /// Persistent storage: metadata for a single market.
    Market(u64),
    /// Persistent storage: per-creator market index (C-150).
    CreatorIndex(CreatorIndexKey),
}

/// Scope of a storage entry in the on-chain schema inventory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StorageScope {
    Instance,
    Persistent,
}

/// A single publicized storage entry in the on-chain schema inventory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SchemaEntry {
    /// Stable identifier of the storage key (e.g. `FactoryStorageKey::Config`).
    pub key: &'static str,
    /// Ledger scope the entry lives in.
    pub scope: StorageScope,
    /// Human-readable value shape stored under the key.
    pub value_shape: &'static str,
    /// Contract that owns the entry.
    pub owner: &'static str,
    /// Schema version metadata for the entry, where available.
    pub version: &'static str,
}

/// Contract identifier used as the owner for all factory storage entries.
pub const FACTORY_CONTRACT_OWNER: &str = "market_factory";

/// Schema version for the factory storage inventory.
pub const FACTORY_SCHEMA_VERSION: &str = "1";

/// Stable, ordered inventory of the market factory's publicized persistent and
/// instance storage entries (C-199).
///
/// The order of this slice is part of the fixture contract: entries are sorted
/// by key so that diffs against `schema_inventory.json` are deterministic.
pub const FACTORY_SCHEMA_INVENTORY: &[SchemaEntry] = &[
    SchemaEntry {
        key: "FactoryStorageKey::Config",
        scope: StorageScope::Instance,
        value_shape: "ProtocolConfig",
        owner: FACTORY_CONTRACT_OWNER,
        version: FACTORY_SCHEMA_VERSION,
    },
    SchemaEntry {
        key: "FactoryStorageKey::MarketCount",
        scope: StorageScope::Instance,
        value_shape: "u64",
        owner: FACTORY_CONTRACT_OWNER,
        version: FACTORY_SCHEMA_VERSION,
    },
    SchemaEntry {
        key: "FactoryStorageKey::Market(u64)",
        scope: StorageScope::Persistent,
        value_shape: "Market",
        owner: FACTORY_CONTRACT_OWNER,
        version: FACTORY_SCHEMA_VERSION,
    },
    SchemaEntry {
        key: "FactoryStorageKey::CreatorIndex(CreatorIndexKey)",
        scope: StorageScope::Persistent,
        value_shape: "CreatorIndexKey -> u32 | u64",
        owner: FACTORY_CONTRACT_OWNER,
        version: FACTORY_SCHEMA_VERSION,
    },
];

/// Serialize the factory schema inventory into a deterministic, line-oriented
/// text form suitable for comparison against the checked-in fixture.
pub fn render_factory_schema_inventory() -> String {
    let mut out = String::from_str(
        &soroban_sdk::Env::default(),
        "# market_factory storage schema inventory (C-199)\n",
    );
    for entry in FACTORY_SCHEMA_INVENTORY {
        out = out
            .clone()
            .add_string(&String::from_str(
                &soroban_sdk::Env::default(),
                entry.key,
            ))
            .add_string(&String::from_str(&soroban_sdk::Env::default(), " | "))
            .add_string(&String::from_str(
                &soroban_sdk::Env::default(),
                match entry.scope {
                    StorageScope::Instance => "instance",
                    StorageScope::Persistent => "persistent",
                },
            ))
            .add_string(&String::from_str(&soroban_sdk::Env::default(), " | "))
            .add_string(&String::from_str(
                &soroban_sdk::Env::default(),
                entry.value_shape,
            ))
            .add_string(&String::from_str(&soroban_sdk::Env::default(), " | "))
            .add_string(&String::from_str(
                &soroban_sdk::Env::default(),
                entry.owner,
            ))
            .add_string(&String::from_str(&soroban_sdk::Env::default(), " | "))
            .add_string(&String::from_str(
                &soroban_sdk::Env::default(),
                entry.version,
            ))
            .add_string(&String::from_str(&soroban_sdk::Env::default(), "\n"));
    }
    out
}

#[cfg(test)]
mod schema_inventory_tests {
    use super::*;

    /// Expected inventory fixture. Any intentional key or type change must be
    /// reflected here (and in `schema_inventory.json`) so reviewers are flagged.
    const EXPECTED_INVENTORY: &[(&str, StorageScope, &str, &str, &str)] = &[
        (
            "FactoryStorageKey::Config",
            StorageScope::Instance,
            "ProtocolConfig",
            FACTORY_CONTRACT_OWNER,
            FACTORY_SCHEMA_VERSION,
        ),
        (
            "FactoryStorageKey::MarketCount",
            StorageScope::Instance,
            "u64",
            FACTORY_CONTRACT_OWNER,
            FACTORY_SCHEMA_VERSION,
        ),
        (
            "FactoryStorageKey::Market(u64)",
            StorageScope::Persistent,
            "Market",
            FACTORY_CONTRACT_OWNER,
            FACTORY_SCHEMA_VERSION,
        ),
        (
            "FactoryStorageKey::CreatorIndex(CreatorIndexKey)",
            StorageScope::Persistent,
            "CreatorIndexKey -> u32 | u64",
            FACTORY_CONTRACT_OWNER,
            FACTORY_SCHEMA_VERSION,
        ),
    ];

    #[test]
    fn schema_inventory_matches_fixture() {
        assert_eq!(
            FACTORY_SCHEMA_INVENTORY.len(),
            EXPECTED_INVENTORY.len(),
            "storage schema inventory changed: review migration impact (C-199)"
        );
        for (actual, expected) in FACTORY_SCHEMA_INVENTORY.iter().zip(EXPECTED_INVENTORY.iter()) {
            assert_eq!(
                actual.key, expected.0,
                "storage key changed: review migration impact (C-199)"
            );
            assert_eq!(
                actual.scope, expected.1,
                "storage scope changed for {}: review migration impact (C-199)",
                actual.key
            );
            assert_eq!(
                actual.value_shape, expected.2,
                "value shape changed for {}: review migration impact (C-199)",
                actual.key
            );
            assert_eq!(
                actual.owner, expected.3,
                "owner changed for {}: review migration impact (C-199)",
                actual.key
            );
            assert_eq!(
                actual.version, expected.4,
                "version metadata changed for {}: review migration impact (C-199)",
                actual.key
            );
        }
    }

    #[test]
    fn schema_inventory_keys_are_sorted_and_unique() {
        let mut prev: Option<&str> = None;
        for entry in FACTORY_SCHEMA_INVENTORY {
            if let Some(p) = prev {
                assert!(
                    p < entry.key,
                    "schema inventory must be sorted and unique: {} !< {}",
                    p,
                    entry.key
                );
            }
            prev = Some(entry.key);
        }
    }

    #[test]
    fn schema_inventory_renders_deterministically() {
        let rendered = render_factory_schema_inventory();
        let text = rendered.to_string();
        assert!(text.starts_with("# market_factory storage schema inventory (C-199)\n"));
        assert!(text.contains("FactoryStorageKey::Config | instance | ProtocolConfig | market_factory | 1\n"));
        assert!(text.contains("FactoryStorageKey::MarketCount | instance | u64 | market_factory | 1\n"));
        assert!(text.contains("FactoryStorageKey::Market(u64) | persistent | Market | market_factory | 1\n"));
        assert!(text.contains(
            "FactoryStorageKey::CreatorIndex(CreatorIndexKey) | persistent | CreatorIndexKey -> u32 | u64 | market_factory | 1\n"
        ));
    }
}
