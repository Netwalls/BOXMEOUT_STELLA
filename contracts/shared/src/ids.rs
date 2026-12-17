//! ============================================================
//! BOXMEOUT — Identifier Helpers
//! Conversions between the on-chain `market_id: Bytes` and the
//! compact `u64` used as an event topic.
//! ============================================================

use soroban_sdk::Bytes;

/// Extracts the numeric market identifier from a 32-byte `market_id`.
///
/// `MarketFactory::create_market` writes the creation nonce into bytes
/// `0..8` of `market_id` with `u64::to_le_bytes`, so this reads the same
/// eight bytes back as **little-endian**. The remaining bytes (fighter-name
/// and end-time entropy) are ignored, which makes the result equal to the
/// factory nonce and unique per market.
///
/// Every event emitter that publishes a `market_id` topic must use this
/// function so indexers can join events to factory records.
///
/// # Panics
///
/// Panics if `market_id` is shorter than 8 bytes.
// The panic is the documented contract for a malformed id (see `# Panics`); every
// caller passes ids produced by the factory, which are always 32 bytes.
#[allow(clippy::panic)]
pub fn market_id_to_u64(market_id: &Bytes) -> u64 {
    if market_id.len() < 8 {
        panic!("market_id must be at least 8 bytes");
    }
    let mut buf = [0u8; 8];
    market_id.slice(0..8).copy_into_slice(&mut buf);
    u64::from_le_bytes(buf)
}

#[cfg(test)]
mod tests {
    use super::market_id_to_u64;
    use soroban_sdk::{Bytes, Env};

    /// Builds a market_id exactly the way MarketFactory::create_market does.
    fn factory_style_id(env: &Env, nonce: u64, end_time: u64) -> Bytes {
        let mut id = [0u8; 32];
        id[0..8].copy_from_slice(&nonce.to_le_bytes());
        id[8..16].copy_from_slice(b"FIGHTERA");
        id[16..24].copy_from_slice(b"FIGHTERB");
        id[24..32].copy_from_slice(&end_time.to_le_bytes());
        Bytes::from_array(env, &id)
    }

    /// The canonical 32-byte encoding of a market id: the nonce in
    /// little-endian bytes `0..8`, followed by 24 bytes of zero padding.
    fn canonical_id(env: &Env, nonce: u64) -> Bytes {
        let mut id = [0u8; 32];
        id[0..8].copy_from_slice(&nonce.to_le_bytes());
        Bytes::from_array(env, &id)
    }

    /// The compact 8-byte encoding of a market id: just the little-endian
    /// nonce, with no trailing entropy.
    fn compact_id(env: &Env, nonce: u64) -> Bytes {
        Bytes::from_array(env, &nonce.to_le_bytes())
    }

    /// Representative and boundary values of the supported `u64` ID range.
    const BOUNDARY_IDS: [u64; 6] = [0, 1, 255, 256, 1_000_000, u64::MAX];

    #[test]
    fn round_trips_factory_nonce() {
        let env = Env::default();
        for nonce in [0u64, 1, 2, 255, 256, 1_000_000, u64::MAX] {
            assert_eq!(
                market_id_to_u64(&factory_style_id(&env, nonce, 9_999)),
                nonce
            );
        }
    }

    #[test]
    fn reads_little_endian() {
        let env = Env::default();
        let mut id = [0u8; 32];
        id[0] = 0x01;
        id[7] = 0x02;
        let expected = 0x0200_0000_0000_0001u64;
        assert_eq!(market_id_to_u64(&Bytes::from_array(&env, &id)), expected);
    }

    #[test]
    fn ignores_bytes_after_nonce() {
        let env = Env::default();
        let a = factory_style_id(&env, 42, 1);
        let b = factory_style_id(&env, 42, u64::MAX);
        assert_eq!(market_id_to_u64(&a), market_id_to_u64(&b));
    }

    #[test]
    fn accepts_exactly_eight_bytes() {
        let env = Env::default();
        let id = Bytes::from_array(&env, &7u64.to_le_bytes());
        assert_eq!(market_id_to_u64(&id), 7);
    }

    #[test]
    #[should_panic(expected = "market_id must be at least 8 bytes")]
    fn panics_on_short_id() {
        let env = Env::default();
        market_id_to_u64(&Bytes::from_array(&env, &[1u8; 7]));
    }

    // ------------------------------------------------------------------
    // Canonical encoding round-trip suite
    // ------------------------------------------------------------------
    //
    // Canonical byte interpretation
    // -----------------------------
    // A market id is a `Bytes` value whose first eight bytes hold the
    // numeric id as a little-endian `u64`. The canonical on-chain form is
    // 32 bytes: bytes `0..8` are the nonce and bytes `8..32` carry
    // fighter-name / end-time entropy (zero padding when no entropy is
    // present). Decoding reads only bytes `0..8`; encoding a decoded id
    // back into the canonical form reproduces the same eight leading bytes
    // and zero-fills the trailing 24 bytes.
    //
    // Supported legacy forms
    // ----------------------
    // * 8-byte ids: the compact form written by early tooling. They are
    //   recognized because `len() == 8`, which is exactly the nonce width,
    //   so decoding succeeds and re-encoding to the canonical 32-byte form
    //   zero-pads the trailing bytes.
    // * 32-byte ids with non-canonical trailing bytes: any entropy in bytes
    //   `8..32` is ignored on decode, so such ids decode to the same `u64`
    //   as their zero-padded canonical counterpart. Re-encoding produces
    //   the canonical zero-padded form, which is a lossy normalization of
    //   the trailing entropy only — never of the numeric id.
    // * Ids shorter than 8 bytes are NOT a supported legacy form; they are
    //   rejected by the documented panic in `market_id_to_u64`.

    #[test]
    fn canonical_32_byte_round_trip_for_boundary_ids() {
        let env = Env::default();
        for nonce in BOUNDARY_IDS {
            let encoded = canonical_id(&env, nonce);
            assert_eq!(encoded.len(), 32);
            let decoded = market_id_to_u64(&encoded);
            assert_eq!(decoded, nonce, "decode of canonical id {nonce} failed");
            // Re-encode the decoded value and confirm byte-for-byte equality.
            let reencoded = canonical_id(&env, decoded);
            assert_eq!(reencoded, encoded, "re-encode of canonical id {nonce}");
        }
    }

    #[test]
    fn compact_8_byte_round_trip_for_boundary_ids() {
        let env = Env::default();
        for nonce in BOUNDARY_IDS {
            let encoded = compact_id(&env, nonce);
            assert_eq!(encoded.len(), 8);
            let decoded = market_id_to_u64(&encoded);
            assert_eq!(decoded, nonce, "decode of compact id {nonce} failed");
            let reencoded = compact_id(&env, decoded);
            assert_eq!(reencoded, encoded, "re-encode of compact id {nonce}");
        }
    }

    #[test]
    fn compact_and_canonical_forms_decode_identically() {
        let env = Env::default();
        for nonce in BOUNDARY_IDS {
            assert_eq!(
                market_id_to_u64(&compact_id(&env, nonce)),
                market_id_to_u64(&canonical_id(&env, nonce)),
                "compact and canonical forms disagree for {nonce}"
            );
        }
    }

    #[test]
    fn legacy_compact_form_normalizes_to_canonical() {
        let env = Env::default();
        for nonce in BOUNDARY_IDS {
            let legacy = compact_id(&env, nonce);
            let decoded = market_id_to_u64(&legacy);
            let normalized = canonical_id(&env, decoded);
            assert_eq!(normalized.len(), 32);
            assert_eq!(market_id_to_u64(&normalized), nonce);
            // The leading eight bytes must match the legacy encoding.
            let mut legacy_head = [0u8; 8];
            legacy.copy_into_slice(&mut legacy_head);
            let mut canonical_head = [0u8; 8];
            normalized.slice(0..8).copy_into_slice(&mut canonical_head);
            assert_eq!(legacy_head, canonical_head);
        }
    }

    #[test]
    fn non_canonical_trailing_bytes_are_ignored_on_decode() {
        let env = Env::default();
        for nonce in BOUNDARY_IDS {
            let canonical = canonical_id(&env, nonce);
            let mut noisy = [0u8; 32];
            canonical.copy_into_slice(&mut noisy);
            // Fill the trailing 24 bytes with non-zero entropy.
            for (i, byte) in noisy.iter_mut().enumerate().skip(8) {
                *byte = (i as u8).wrapping_mul(7).wrapping_add(1);
            }
            let noisy_id = Bytes::from_array(&env, &noisy);
            assert_eq!(
                market_id_to_u64(&noisy_id),
                nonce,
                "trailing bytes leaked into decoded id {nonce}"
            );
            // Re-encoding the decoded value yields the canonical form.
            assert_eq!(canonical_id(&env, market_id_to_u64(&noisy_id)), canonical);
        }
    }

    #[test]
    fn boundary_ids_are_distinct_after_round_trip() {
        let env = Env::default();
        let decoded: [u64; 6] = BOUNDARY_IDS.map(|nonce| {
            market_id_to_u64(&canonical_id(&env, nonce))
        });
        for i in 0..decoded.len() {
            for j in (i + 1)..decoded.len() {
                assert_ne!(
                    decoded[i], decoded[j],
                    "boundary ids {} and {} collided",
                    BOUNDARY_IDS[i], BOUNDARY_IDS[j]
                );
            }
        }
    }

    #[test]
    fn boundary_encodings_are_byte_distinct() {
        let env = Env::default();
        let encoded: [Bytes; 6] = BOUNDARY_IDS.map(|nonce| canonical_id(&env, nonce));
        for i in 0..encoded.len() {
            for j in (i + 1)..encoded.len() {
                assert_ne!(
                    encoded[i], encoded[j],
                    "canonical encodings of {} and {} collided",
                    BOUNDARY_IDS[i], BOUNDARY_IDS[j]
                );
            }
        }
    }

    #[test]
    fn canonical_encoding_is_little_endian_for_boundaries() {
        let env = Env::default();
        // 255 -> 0xFF in byte 0, zeros elsewhere.
        let id_255 = canonical_id(&env, 255);
        let mut buf = [0u8; 32];
        id_255.copy_into_slice(&mut buf);
        assert_eq!(buf[0], 0xFF);
        assert!(buf[1..].iter().all(|&b| b == 0));

        // 256 -> 0x00 in byte 0, 0x01 in byte 1.
        let id_256 = canonical_id(&env, 256);
        id_256.copy_into_slice(&mut buf);
        assert_eq!(buf[0], 0x00);
        assert_eq!(buf[1], 0x01);
        assert!(buf[2..].iter().all(|&b| b == 0));

        // u64::MAX -> all eight leading bytes 0xFF.
        let id_max = canonical_id(&env, u64::MAX);
        id_max.copy_into_slice(&mut buf);
        assert!(buf[0..8].iter().all(|&b| b == 0xFF));
        assert!(buf[8..].iter().all(|&b| b == 0));
    }
}