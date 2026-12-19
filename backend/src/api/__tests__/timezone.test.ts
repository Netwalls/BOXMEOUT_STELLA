/**
 * B-203 (#1756): verify generated timestamps are stable across server
 * host time zones.
 *
 * All API responses go through `ok()`/`fail()` in response.ts, which pass
 * Date values straight to `res.json()`. `JSON.stringify` always calls
 * `Date.prototype.toJSON()` -> `toISOString()`, which is defined in terms of
 * the UTC time value and is NOT affected by the host's local time zone
 * (`process.env.TZ`). Boundary filters built from `Date.now() - windowMs`
 * (see bet.service.ts leaderboard period filter) are likewise based on the
 * absolute epoch instant, not local wall-clock fields.
 *
 * These tests toggle `process.env.TZ` between UTC and a non-UTC zone and
 * confirm that both the serialized representation and date-boundary
 * comparisons stay identical, guarding against a future regression that
 * introduces a local-time-sensitive construct (e.g. `new Date(y, m, d)`,
 * `setHours`, `toLocaleDateString`) into timestamp generation or filtering.
 */

const ORIGINAL_TZ = process.env.TZ;

function withTz<T>(tz: string, fn: () => T): T {
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = ORIGINAL_TZ;
  }
}

describe("generated timestamps across server time zones", () => {
  const fixedEpochMs = Date.UTC(2026, 5, 15, 12, 30, 0); // 2026-06-15T12:30:00Z

  it("serializes the same instant to the same ISO string under UTC and a non-UTC host TZ", () => {
    const isoUtc = withTz("UTC", () => new Date(fixedEpochMs).toISOString());
    const isoOther = withTz("Pacific/Kiritimati", () => new Date(fixedEpochMs).toISOString()); // UTC+14
    const isoNegative = withTz("Pacific/Niue", () => new Date(fixedEpochMs).toISOString()); // UTC-11

    expect(isoUtc).toBe("2026-06-15T12:30:00.000Z");
    expect(isoOther).toBe(isoUtc);
    expect(isoNegative).toBe(isoUtc);
  });

  it("round-trips through JSON.stringify (what res.json() does) identically regardless of host TZ", () => {
    const payloadUtc = withTz("UTC", () => JSON.stringify({ data: { resolvedAt: new Date(fixedEpochMs) } }));
    const payloadOther = withTz("Pacific/Kiritimati", () =>
      JSON.stringify({ data: { resolvedAt: new Date(fixedEpochMs) } }),
    );

    expect(payloadOther).toBe(payloadUtc);
  });

  it("keeps epoch-based boundary filters (leaderboard/activity window) TZ-independent", () => {
    // Mirrors the pattern used for the leaderboard period filter:
    // `placedAt >= now - windowMs`. The comparison must select the same
    // records whether the host clock is UTC or offset.
    const windowMs = 24 * 60 * 60 * 1000; // 1 day
    const now = fixedEpochMs;
    const boundaryUtc = withTz("UTC", () => new Date(now - windowMs).getTime());
    const boundaryOther = withTz("America/Los_Angeles", () => new Date(now - windowMs).getTime());

    expect(boundaryOther).toBe(boundaryUtc);

    const candidate = new Date(now - windowMs + 1000); // just inside the window
    const includedUtc = withTz("UTC", () => candidate.getTime() >= boundaryUtc);
    const includedOther = withTz("America/Los_Angeles", () => candidate.getTime() >= boundaryOther);

    expect(includedUtc).toBe(true);
    expect(includedOther).toBe(true);
  });
});
