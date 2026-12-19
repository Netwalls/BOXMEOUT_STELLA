/**
 * Minimal ICS (iCalendar) file generator for a single VEVENT.
 *
 * Spec references:
 *   RFC 5545 §3.3.11  — TEXT property encoding (backslash escapes)
 *   RFC 5545 §3.3.5   — DATE-TIME in UTC form (YYYYMMDDTHHMMSSZ)
 *   RFC 5545 §3.8.4.7 — UID property
 *
 * Only the properties needed for a calendar-download feature are implemented.
 */

// ─── Escaping ─────────────────────────────────────────────────────────────────

/**
 * Escapes a TEXT property value per RFC 5545 §3.3.11.
 *
 * Required escapes:
 *   \  →  \\
 *   ;  →  \;
 *   ,  →  \,
 *   \n / \r\n  →  \n  (literal backslash-n in ICS)
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")   // backslash must come first
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

// ─── Date formatting ──────────────────────────────────────────────────────────

/**
 * Converts a Date (or ISO string) to an ICS UTC DATE-TIME stamp:
 * `YYYYMMDDTHHMMSSZ`.
 */
export function toIcsDateTime(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  if (isNaN(d.getTime())) {
    throw new RangeError(`Invalid date: ${String(date)}`);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

// ─── ICS content ─────────────────────────────────────────────────────────────

export interface IcsEventOptions {
  /** Fight / market title — used as SUMMARY. */
  title: string;
  /** ISO 8601 scheduled start time in UTC. */
  startUtc: string;
  /** Canonical URL for the market — used as URL and DESCRIPTION. */
  url: string;
  /** Optional UID override. Defaults to a hash of `url`. */
  uid?: string;
  /** DTSTAMP / creation time. Defaults to `new Date()`. */
  now?: Date;
}

/**
 * Builds a complete `.ics` file content string for a single VEVENT.
 * Line folding (RFC 5545 §3.1) is applied to any line exceeding 75 octets.
 */
export function buildIcsEvent({
  title,
  startUtc,
  url,
  uid,
  now = new Date(),
}: IcsEventOptions): string {
  const dtStart = toIcsDateTime(startUtc);
  const dtStamp = toIcsDateTime(now);
  const eventUid = uid ?? `${encodeURIComponent(url)}@boxmeout`;
  const summary = escapeIcsText(title);
  const description = escapeIcsText(`Watch at: ${url}`);
  const escapedUrl = url; // URL property is not TEXT-escaped

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//BOXMEOUT//Fight Market Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${eventUid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    `URL:${escapedUrl}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return lines.map(foldLine).join("\r\n") + "\r\n";
}

/**
 * RFC 5545 §3.1 line folding: lines longer than 75 octets are split with
 * CRLF + a single space (HTAB also acceptable, we use SPACE).
 *
 * Folding is on UTF-8 byte boundaries to avoid splitting multi-byte sequences.
 * For simplicity this implementation folds on character boundaries (safe for
 * ASCII-only property names and values escaped as above).
 */
function foldLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  let remaining = line;
  chunks.push(remaining.slice(0, 75));
  remaining = remaining.slice(75);
  while (remaining.length > 0) {
    chunks.push(remaining.slice(0, 74));
    remaining = remaining.slice(74);
  }
  return chunks.join("\r\n ");
}

// ─── Download trigger ─────────────────────────────────────────────────────────

/**
 * Creates a temporary anchor element and programmatically clicks it to trigger
 * a `.ics` file download in the user's browser.
 *
 * Returns the filename used (useful for tests).
 */
export function downloadIcsEvent(options: IcsEventOptions): string {
  const content = buildIcsEvent(options);
  const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  // Derive a safe filename from the title
  const filename = options.title
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60)
    .concat(".ics");

  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return filename;
}
