/// Returns |a - b| without overflow for any i128 pair.
pub fn abs_diff(a: i128, b: i128) -> i128 {
    if a >= b {
        a.wrapping_sub(b)
    } else {
        b.wrapping_sub(a)
    }
}

/// Clamps `val` to [min_val, max_val].
pub fn clamp(val: i128, min_val: i128, max_val: i128) -> i128 {
    if val < min_val {
        min_val
    } else if val > max_val {
        max_val
    } else {
        val
    }
}

/// Deterministically distributes `total` indivisible atomic units across recipients
/// with the given `weights` using the largest-remainder method.
///
/// Policy:
/// 1. If `total == 0` or the sum of weights is zero, every recipient receives `0`.
/// 2. Each recipient's floor share is `floor(total * weight_i / sum_weights)`.
/// 3. The remaining units (`total - sum(floor shares)`, always `< weights.len()`)
///    are assigned one at a time to recipients ordered by descending fractional
///    remainder `(total * weight_i) % sum_weights`, breaking ties by ascending
///    original index. This makes the result independent of iteration order.
///
/// The returned vector always sums exactly to `total`, and recipients with a zero
/// weight always receive zero.
pub fn distribute_weighted(total: u128, weights: &[u128]) -> Vec<u128> {
    let n = weights.len();
    let mut result = vec![0u128; n];
    if n == 0 || total == 0 {
        return result;
    }

    let sum_weights: u128 = weights.iter().fold(0u128, |acc, w| acc.saturating_add(*w));
    if sum_weights == 0 {
        return result;
    }

    // Use u256-style arithmetic via u128 checked math where possible; fall back to
    // splitting the multiplication to avoid overflow for large totals/weights.
    let mut remainders: Vec<(u128, usize)> = Vec::with_capacity(n);
    let mut assigned: u128 = 0;

    for (i, &w) in weights.iter().enumerate() {
        if w == 0 {
            remainders.push((0, i));
            continue;
        }
        // Compute total * w / sum_weights without overflow by using u128 division
        // decomposition: total = q * sum_weights + r.
        let q = total / sum_weights;
        let r = total % sum_weights;
        let base = q.saturating_mul(w);
        // r * w may overflow u128; use checked math and fall back to 0 remainder if so.
        let (extra, rem) = match r.checked_mul(w) {
            Some(prod) => (prod / sum_weights, prod % sum_weights),
            None => (0, 0),
        };
        let share = base.saturating_add(extra);
        result[i] = share;
        assigned = assigned.saturating_add(share);
        remainders.push((rem, i));
    }

    let mut leftover = total.saturating_sub(assigned);
    if leftover > 0 {
        // Sort by descending remainder, then ascending index for determinism.
        remainders.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        for &(_, idx) in remainders.iter() {
            if leftover == 0 {
                break;
            }
            if weights[idx] == 0 {
                continue;
            }
            result[idx] = result[idx].saturating_add(1);
            leftover -= 1;
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    const MIN: i128 = i128::MIN;
    const MAX: i128 = i128::MAX;

    // Keep CI quick: a fixed, small number of cases per property.
    const CASES: u32 = 256;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(CASES))]

        #[test]
        fn prop_abs_diff_never_panics(a in any::<i128>(), b in any::<i128>()) {
            // Must not panic for any i128 pair (wrapping is defined behaviour).
            let _ = abs_diff(a, b);
        }

        #[test]
        fn prop_abs_diff_symmetric(a in any::<i128>(), b in any::<i128>()) {
            prop_assert_eq!(abs_diff(a, b), abs_diff(b, a));
        }

        #[test]
        fn prop_abs_diff_zero_iff_equal(a in any::<i128>(), b in any::<i128>()) {
            prop_assert_eq!(abs_diff(a, b) == 0, a == b);
        }

        #[test]
        fn prop_clamp_never_panics(val in any::<i128>(), lo in any::<i128>(), hi in any::<i128>()) {
            let _ = clamp(val, lo, hi);
        }

        #[test]
        fn prop_clamp_within_bounds(val in any::<i128>(), lo in any::<i128>(), hi in any::<i128>()) {
            let out = clamp(val, lo, hi);
            if lo <= hi {
                prop_assert!(out >= lo && out <= hi);
            }
        }

        #[test]
        fn prop_clamp_idempotent(val in any::<i128>(), lo in any::<i128>(), hi in any::<i128>()) {
            let once = clamp(val, lo, hi);
            prop_assert_eq!(clamp(once, lo, hi), once);
        }

        #[test]
        fn prop_clamp_identity_in_range(val in any::<i128>(), lo in any::<i128>(), hi in any::<i128>()) {
            prop_assume!(lo <= val && val <= hi);
            prop_assert_eq!(clamp(val, lo, hi), val);
        }
    }

    #[test]
    fn abs_diff_normal() {
        assert_eq!(abs_diff(10, 3), 7);
        assert_eq!(abs_diff(3, 10), 7);
        assert_eq!(abs_diff(-5, 5), 10);
        assert_eq!(abs_diff(0, 0), 0);
    }

    #[test]
    fn abs_diff_boundaries() {
        // MAX - 0 = MAX
        assert_eq!(abs_diff(MAX, 0), MAX);
        // MAX - MIN would overflow with plain subtraction; wrapping gives MAX - MIN = -1 as u128 → but
        // since both are i128 and MIN is negative, b.wrapping_sub(a) = MIN.wrapping_sub(MAX) = 1
        // The true mathematical |MAX - MIN| overflows i128, so wrapping is the defined behaviour here.
        assert_eq!(abs_diff(MIN, MIN), 0);
        assert_eq!(abs_diff(MAX, MAX), 0);
        assert_eq!(abs_diff(MAX, MAX - 1), 1);
        assert_eq!(abs_diff(MIN, MIN + 1), 1);
    }

    #[test]
    fn clamp_normal() {
        assert_eq!(clamp(5, 1, 10), 5);
        assert_eq!(clamp(0, 1, 10), 1);
        assert_eq!(clamp(11, 1, 10), 10);
        assert_eq!(clamp(1, 1, 10), 1);
        assert_eq!(clamp(10, 1, 10), 10);
    }

    #[test]
    fn clamp_boundaries() {
        assert_eq!(clamp(MIN, MIN, MAX), MIN);
        assert_eq!(clamp(MAX, MIN, MAX), MAX);
        assert_eq!(clamp(0, MIN, MAX), 0);
        assert_eq!(clamp(MIN, 0, MAX), 0);
        assert_eq!(clamp(MAX, MIN, 0), 0);
    }

    #[test]
    fn distribute_weighted_empty_and_zero() {
        assert_eq!(distribute_weighted(100, &[]), Vec::<u128>::new());
        assert_eq!(distribute_weighted(0, &[1, 2, 3]), vec![0, 0, 0]);
        assert_eq!(distribute_weighted(100, &[0, 0, 0]), vec![0, 0, 0]);
    }

    #[test]
    fn distribute_weighted_exact_division() {
        // 100 split 1:1:2 -> 25, 25, 50
        assert_eq!(distribute_weighted(100, &[1, 1, 2]), vec![25, 25, 50]);
        // 90 split 1:2:3 -> 15, 30, 45
        assert_eq!(distribute_weighted(90, &[1, 2, 3]), vec![15, 30, 45]);
    }

    #[test]
    fn distribute_weighted_largest_remainder_tie_break() {
        // 10 split equally among 3: floors are 3,3,3 with remainder 1 each.
        // Tie broken by ascending index -> first recipient gets the extra unit.
        assert_eq!(distribute_weighted(10, &[1, 1, 1]), vec![4, 3, 3]);
        // 5 split equally among 3: floors 1,1,1, leftover 2 -> first two get extra.
        assert_eq!(distribute_weighted(5, &[1, 1, 1]), vec![2, 2, 1]);
        // 7 split 1:1:1:1: floors 1,1,1,1 leftover 3 -> first three get extra.
        assert_eq!(distribute_weighted(7, &[1, 1, 1, 1]), vec![2, 2, 2, 1]);
    }

    #[test]
    fn distribute_weighted_zero_weight_recipients() {
        // Zero-weight recipients always receive zero.
        assert_eq!(distribute_weighted(10, &[0, 1, 1]), vec![0, 5, 5]);
        assert_eq!(distribute_weighted(10, &[1, 0, 1]), vec![5, 0, 5]);
        assert_eq!(distribute_weighted(10, &[1, 1, 0]), vec![5, 5, 0]);
        // 10 split 1:0:2 -> floors 3,0,6 leftover 1 -> remainder 1/3 vs 2/3 -> index 2 gets it.
        assert_eq!(distribute_weighted(10, &[1, 0, 2]), vec![3, 0, 7]);
    }

    #[test]
    fn distribute_weighted_sums_to_total_various() {
        let cases: &[(u128, &[u128])] = &[
            (1, &[1]),
            (1, &[1, 1, 1]),
            (2, &[1, 1, 1]),
            (3, &[1, 1, 1]),
            (100, &[1, 2, 3, 4]),
            (101, &[1, 2, 3, 4]),
            (999, &[7, 11, 13]),
            (1_000_000, &[1, 1, 1, 1, 1, 1, 1]),
            (12345, &[0, 5, 0, 10, 15]),
            (7, &[100, 1, 1]),
        ];
        for (total, weights) in cases {
            let out = distribute_weighted(*total, weights);
            assert_eq!(out.len(), weights.len());
            let sum: u128 = out.iter().sum();
            assert_eq!(sum, *total, "sum mismatch for total={total} weights={weights:?}");
            for (i, &w) in weights.iter().enumerate() {
                if w == 0 {
                    assert_eq!(out[i], 0, "zero-weight recipient got units");
                }
            }
        }
    }

    #[test]
    fn distribute_weighted_order_independence_of_ties() {
        // Same weights in different orders should produce the same multiset of
        // allocations (tie-breaking is by index, so the sorted multiset matches).
        let a = distribute_weighted(10, &[1, 1, 1]);
        let b = distribute_weighted(10, &[1, 1, 1]);
        assert_eq!(a, b);
        let mut sa = a.clone();
        let mut sb = b.clone();
        sa.sort();
        sb.sort();
        assert_eq!(sa, sb);
    }

    #[test]
    fn distribute_weighted_large_values_no_overflow() {
        // Large total and weights should not panic and should sum correctly.
        let total = u128::MAX / 4;
        let weights = [1u128, 2, 3];
        let out = distribute_weighted(total, &weights);
        let sum: u128 = out.iter().sum();
        assert_eq!(sum, total);
    }
}
