import type { Market } from "./api";
import {
  calendarDateKey,
  formatDateKey,
  formatEventDateTime,
  groupUpcomingByDate,
  timeZoneLabel,
} from "./eventTime";

const market = (id: string, scheduledAt: string): Market => ({
  id,
  contractAddress: `CA${id}`,
  fighterA: { name: `A${id}`, record: "1-0", nationality: "USA", weightClass: "HW" },
  fighterB: { name: `B${id}`, record: "1-0", nationality: "USA", weightClass: "HW" },
  scheduledAt,
  bettingEndsAt: scheduledAt,
  status: "Open",
  outcome: null,
  poolA: "0",
  poolB: "0",
  totalPool: "0",
  oracleAddress: "ORA",
  createdBy: "me",
});

/** Local-zone YYYY-MM-DD computed independently of the code under test. */
function localKey(iso: string): string {
  const d = new Date(iso);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n, i) => (i === 0 ? String(n) : String(n).padStart(2, "0")))
    .join("-");
}

const NOW = new Date("2026-07-01T00:00:00Z");

describe("timeZoneLabel", () => {
  it("returns UTC for utc mode", () => {
    expect(timeZoneLabel("utc")).toBe("UTC");
  });

  it("returns a non-empty zone name for local mode", () => {
    expect(timeZoneLabel("local", NOW)).toMatch(/\S+/);
  });
});

describe("formatEventDateTime", () => {
  it("formats in UTC regardless of the host zone", () => {
    const out = formatEventDateTime("2026-07-10T23:30:00Z", "utc");
    expect(out).toMatch(/10/);
    expect(out).toMatch(/2026/);
  });

  it("reports unparseable dates instead of 'Invalid Date'", () => {
    expect(formatEventDateTime("not-a-date", "utc")).toBe("Date unavailable");
  });
});

describe("calendarDateKey", () => {
  it("splits events either side of UTC midnight into different UTC days", () => {
    expect(calendarDateKey("2026-07-10T23:59:00Z", "utc")).toBe("2026-07-10");
    expect(calendarDateKey("2026-07-11T00:01:00Z", "utc")).toBe("2026-07-11");
  });

  it("uses the host zone's calendar day in local mode", () => {
    const iso = "2026-07-10T23:59:00Z";
    expect(calendarDateKey(iso, "local")).toBe(localKey(iso));
  });

  it("returns null for invalid input", () => {
    expect(calendarDateKey("nope", "utc")).toBeNull();
  });
});

describe("formatDateKey", () => {
  it("labels the exact calendar day without shifting it", () => {
    expect(formatDateKey("2026-07-10")).toMatch(/10/);
    expect(formatDateKey("2026-12-31")).toMatch(/31/);
  });
});

describe("groupUpcomingByDate", () => {
  it("returns no days for an empty list", () => {
    expect(groupUpcomingByDate([], "utc", NOW)).toEqual([]);
  });

  it("orders days and fights chronologically even when input is shuffled", () => {
    const days = groupUpcomingByDate(
      [
        market("late", "2026-07-12T22:00:00Z"),
        market("b", "2026-07-10T21:00:00Z"),
        market("a", "2026-07-10T18:00:00Z"),
      ],
      "utc",
      NOW
    );
    expect(days.map((d) => d.key)).toEqual(["2026-07-10", "2026-07-12"]);
    expect(days[0]!.markets.map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("skips past fights and unparseable dates", () => {
    const days = groupUpcomingByDate(
      [market("past", "2026-06-30T12:00:00Z"), market("bad", "??"), market("ok", "2026-07-02T12:00:00Z")],
      "utc",
      NOW
    );
    expect(days.flatMap((d) => d.markets.map((m) => m.id))).toEqual(["ok"]);
  });

  it("groups across the midnight boundary by the active zone", () => {
    const list = [market("x", "2026-07-10T23:30:00Z"), market("y", "2026-07-11T00:30:00Z")];

    const utcDays = groupUpcomingByDate(list, "utc", NOW);
    expect(utcDays.map((d) => d.key)).toEqual(["2026-07-10", "2026-07-11"]);

    const localDays = groupUpcomingByDate(list, "local", NOW);
    const expected = Array.from(new Set(list.map((m) => localKey(m.scheduledAt))));
    expect(localDays.map((d) => d.key)).toEqual(expected);
  });

  it("does not mutate the input array or market timestamps", () => {
    const list = [market("b", "2026-07-12T00:00:00Z"), market("a", "2026-07-10T00:00:00Z")];
    const snapshot = JSON.stringify(list);
    groupUpcomingByDate(list, "utc", NOW);
    expect(JSON.stringify(list)).toBe(snapshot);
  });
});
