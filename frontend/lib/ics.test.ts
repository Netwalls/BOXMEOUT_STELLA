import { escapeIcsText, toIcsDateTime, buildIcsEvent, downloadIcsEvent } from "./ics";

// ─── escapeIcsText ────────────────────────────────────────────────────────────

describe("escapeIcsText", () => {
  it("passes plain text through unchanged", () => {
    expect(escapeIcsText("Hello World")).toBe("Hello World");
  });

  it("escapes backslashes first (before other replacements)", () => {
    expect(escapeIcsText("path\\to\\file")).toBe("path\\\\to\\\\file");
  });

  it("escapes semicolons", () => {
    expect(escapeIcsText("a;b")).toBe("a\\;b");
  });

  it("escapes commas", () => {
    expect(escapeIcsText("a,b")).toBe("a\\,b");
  });

  it("escapes newlines (LF, CR, CRLF) to \\n", () => {
    expect(escapeIcsText("line1\nline2")).toBe("line1\\nline2");
    expect(escapeIcsText("line1\rline2")).toBe("line1\\nline2");
    expect(escapeIcsText("line1\r\nline2")).toBe("line1\\nline2");
  });

  it("escapes all special characters in one string", () => {
    const raw = "Title\\;comma,and\nnewline";
    expect(escapeIcsText(raw)).toBe("Title\\\\\\;comma\\,and\\nnewline");
  });

  it("handles typical fight-name punctuation", () => {
    // Apostrophes and hyphens are not special in ICS TEXT
    expect(escapeIcsText("O'Sullivan vs. Jones-Brown")).toBe("O'Sullivan vs. Jones-Brown");
  });

  it("handles URL-like strings with colons and slashes unchanged", () => {
    // Colons and slashes are not escaped in ICS TEXT
    expect(escapeIcsText("https://boxmeout.app/markets/abc123")).toBe(
      "https://boxmeout.app/markets/abc123"
    );
  });

  it("handles multibyte / emoji text", () => {
    expect(escapeIcsText("🥊 Fight Night")).toBe("🥊 Fight Night");
    expect(escapeIcsText("拳击")).toBe("拳击");
  });
});

// ─── toIcsDateTime ────────────────────────────────────────────────────────────

describe("toIcsDateTime", () => {
  it("formats a UTC Date as YYYYMMDDTHHMMSSZ", () => {
    const d = new Date("2026-12-25T20:00:00Z");
    expect(toIcsDateTime(d)).toBe("20261225T200000Z");
  });

  it("accepts ISO strings", () => {
    expect(toIcsDateTime("2026-06-01T09:30:00Z")).toBe("20260601T093000Z");
  });

  it("pads single-digit month, day, hour, minute, second", () => {
    expect(toIcsDateTime("2026-01-05T05:03:07Z")).toBe("20260105T050307Z");
  });

  it("throws RangeError for an invalid date", () => {
    expect(() => toIcsDateTime("not-a-date")).toThrow(RangeError);
  });
});

// ─── buildIcsEvent ────────────────────────────────────────────────────────────

describe("buildIcsEvent", () => {
  const baseOptions = {
    title: "Tyson Fury vs Oleksandr Usyk",
    startUtc: "2026-12-25T20:00:00Z",
    url: "https://boxmeout.app/markets/abc-123",
    now: new Date("2024-01-01T00:00:00Z"),
  };

  it("includes required ICS structure markers", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("END:VEVENT");
  });

  it("sets VERSION:2.0", () => {
    expect(buildIcsEvent(baseOptions)).toContain("VERSION:2.0");
  });

  it("includes DTSTART in UTC format", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("DTSTART:20261225T200000Z");
  });

  it("includes DTSTAMP based on the now option", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("DTSTAMP:20240101T000000Z");
  });

  it("includes the SUMMARY from the title", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("SUMMARY:Tyson Fury vs Oleksandr Usyk");
  });

  it("includes the URL property", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("URL:https://boxmeout.app/markets/abc-123");
  });

  it("includes the market URL in DESCRIPTION", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("DESCRIPTION:Watch at: https://boxmeout.app/markets/abc-123");
  });

  it("uses CRLF line endings throughout", () => {
    const ics = buildIcsEvent(baseOptions);
    // Every line must end with CRLF
    const lines = ics.split("\r\n");
    // Last element will be empty string after trailing CRLF — that's fine
    const nonEmpty = lines.filter((l) => l.length > 0);
    expect(nonEmpty.length).toBeGreaterThan(0);
    // The raw string must contain \r\n and no bare \n
    expect(ics).toMatch(/\r\n/);
    // No bare LF (not preceded by CR)
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/\n/);
  });

  it("accepts a custom UID", () => {
    const ics = buildIcsEvent({ ...baseOptions, uid: "custom-uid-12345" });
    expect(ics).toContain("UID:custom-uid-12345");
  });

  it("generates a default UID from the URL when uid is omitted", () => {
    const ics = buildIcsEvent(baseOptions);
    expect(ics).toContain("UID:");
    // Contains something derived from the URL
    expect(ics).toMatch(/UID:.*boxmeout/);
  });

  // ── Punctuation escaping in SUMMARY and DESCRIPTION ─────────────────────

  it("escapes semicolons in the title/SUMMARY", () => {
    const ics = buildIcsEvent({ ...baseOptions, title: "Fight A;B" });
    expect(ics).toContain("SUMMARY:Fight A\\;B");
  });

  it("escapes commas in the title/SUMMARY", () => {
    const ics = buildIcsEvent({ ...baseOptions, title: "Fight A,B" });
    expect(ics).toContain("SUMMARY:Fight A\\,B");
  });

  it("escapes backslashes in the title", () => {
    const ics = buildIcsEvent({ ...baseOptions, title: "Fight A\\B" });
    expect(ics).toContain("SUMMARY:Fight A\\\\B");
  });

  it("escapes newlines in the title", () => {
    const ics = buildIcsEvent({ ...baseOptions, title: "Fight\nA" });
    expect(ics).toContain("SUMMARY:Fight\\nA");
  });

  it("handles typical fighter name punctuation without escaping apostrophes or hyphens", () => {
    const ics = buildIcsEvent({ ...baseOptions, title: "O'Sullivan vs. Jones-Brown" });
    expect(ics).toContain("SUMMARY:O'Sullivan vs. Jones-Brown");
  });

  it("handles emoji in title without breaking ICS structure", () => {
    const ics = buildIcsEvent({ ...baseOptions, title: "🥊 Fury vs Usyk" });
    expect(ics).toContain("SUMMARY:🥊 Fury vs Usyk");
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
  });

  it("folds lines longer than 75 characters with CRLF + SPACE", () => {
    // A title long enough to exceed 75 chars in the SUMMARY line
    const longTitle = "A".repeat(80);
    const ics = buildIcsEvent({ ...baseOptions, title: longTitle });
    // Every unfolded line segment must be ≤ 75 chars
    const lines = ics.split("\r\n");
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(75);
    }
    // Folded continuation lines start with a space
    const folded = lines.filter((l) => l.startsWith(" "));
    expect(folded.length).toBeGreaterThan(0);
  });
});

// ─── downloadIcsEvent ─────────────────────────────────────────────────────────

describe("downloadIcsEvent", () => {
  let createObjectURLSpy: jest.SpyInstance;
  let revokeObjectURLSpy: jest.SpyInstance;
  let appendChildSpy: jest.SpyInstance;
  let removeChildSpy: jest.SpyInstance;
  let clickSpy: jest.SpyInstance;

  beforeEach(() => {
    createObjectURLSpy = jest.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    revokeObjectURLSpy = jest.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    clickSpy = jest.fn();
    appendChildSpy = jest.spyOn(document.body, "appendChild").mockImplementation((el) => {
      (el as HTMLAnchorElement).click = clickSpy;
      return el;
    });
    removeChildSpy = jest.spyOn(document.body, "removeChild").mockImplementation((el) => el);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("triggers a click on a temporary anchor element", () => {
    downloadIcsEvent({
      title: "Test Fight",
      startUtc: "2026-12-25T20:00:00Z",
      url: "https://boxmeout.app/markets/test",
    });

    expect(appendChildSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(removeChildSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:test");
  });

  it("sets the correct download attribute (safe filename from title)", () => {
    let capturedAnchor: HTMLAnchorElement | null = null;
    appendChildSpy.mockImplementation((el: HTMLAnchorElement) => {
      capturedAnchor = el;
      el.click = clickSpy;
      return el;
    });

    downloadIcsEvent({
      title: "Fury vs Usyk",
      startUtc: "2026-12-25T20:00:00Z",
      url: "https://boxmeout.app/markets/test",
    });

    expect(capturedAnchor).not.toBeNull();
    expect(capturedAnchor!.download).toBe("Fury vs Usyk.ics");
  });

  it("strips special characters from the filename", () => {
    let capturedAnchor: HTMLAnchorElement | null = null;
    appendChildSpy.mockImplementation((el: HTMLAnchorElement) => {
      capturedAnchor = el;
      el.click = clickSpy;
      return el;
    });

    downloadIcsEvent({
      title: "Fight: A vs. B (2026)!",
      startUtc: "2026-12-25T20:00:00Z",
      url: "https://boxmeout.app/markets/test",
    });

    expect(capturedAnchor!.download).toMatch(/\.ics$/);
    // Should not contain colons, parens, or exclamation marks
    expect(capturedAnchor!.download).not.toMatch(/[:(!)]/);
  });

  it("creates a Blob with text/calendar content type", () => {
    const BlobSpy = jest.spyOn(globalThis, "Blob");

    downloadIcsEvent({
      title: "Test",
      startUtc: "2026-01-01T12:00:00Z",
      url: "https://boxmeout.app/markets/t",
    });

    expect(BlobSpy).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ type: expect.stringContaining("text/calendar") })
    );

    BlobSpy.mockRestore();
  });
});

// ─── MarketDetailClient integration: calendar button visibility ───────────────
// These are covered in MarketDetailClient.test.tsx (see below), but we also
// test the core ICS logic in isolation above.

// ─── Edge cases ───────────────────────────────────────────────────────────────

describe("buildIcsEvent — edge cases", () => {
  it("handles a URL with query parameters and fragments", () => {
    const url = "https://boxmeout.app/markets/abc?ref=share#section";
    const ics = buildIcsEvent({
      title: "Fight",
      startUtc: "2026-01-01T00:00:00Z",
      url,
      now: new Date("2024-01-01T00:00:00Z"),
    });
    expect(ics).toContain(`URL:${url}`);
  });

  it("handles midnight UTC correctly", () => {
    const ics = buildIcsEvent({
      title: "Midnight Fight",
      startUtc: "2026-03-15T00:00:00Z",
      url: "https://boxmeout.app/markets/m",
      now: new Date("2024-01-01T00:00:00Z"),
    });
    expect(ics).toContain("DTSTART:20260315T000000Z");
  });
});
