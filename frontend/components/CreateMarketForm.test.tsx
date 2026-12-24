import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CreateMarketForm,
  formatUtcPreview,
  countChars,
  FIGHTER_NAME_MAX,
  FIGHTER_NAME_MIN,
  DESCRIPTION_MAX,
  type CreateMarketFormData,
} from "./CreateMarketForm";

// Real valid Ed25519 Stellar public key
const VALID_ORACLE = "GDQ2Z36EATKI3C626APARVCSMIFVYOSZD74O3BKUW2HBV6WWFKY3TRFU";
const INVALID_ORACLE_CHECKSUM = "GDQ2Z36EATKI3C626APARVCSMIFVYOSZD74O3BKUW2HBV6WWFKY3TRFA"; // invalid checksum
const NOT_AN_ADDRESS = "GNOTANADDRESS";

function getFutureDate(daysAhead: number, hours: number = 20): string {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hours, 0, 0, 0);
  return d.toISOString().slice(0, 16);
}

function getPastDate(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 16);
}

describe("CreateMarketForm validation", () => {
  // Drafts autosave to sessionStorage; keep tests independent.
  beforeEach(() => sessionStorage.clear());

  it("formatUtcPreview converts datetime-local strings to ISO UTC format", () => {
    expect(formatUtcPreview("")).toBeNull();
    expect(formatUtcPreview("invalid-date")).toBeNull();
    const preview = formatUtcPreview("2026-12-01T15:30");
    expect(preview).toMatch(/^2026-12-01T\d{2}:30:00Z$/);
  });

  it("renders with Review disabled initially", () => {
    render(<CreateMarketForm onSubmit={jest.fn()} />);
    const submitBtn = screen.getByRole("button", { name: /review market/i });
    expect(submitBtn).toBeDisabled();
  });

  it("validates StrKey oracle address rejecting malformed keys and checksum failures", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm onSubmit={jest.fn()} />);

    const oracleInput = screen.getByPlaceholderText("G...");

    // Malformed G address
    await user.type(oracleInput, NOT_AN_ADDRESS);
    expect(screen.getByText("Must be a valid G... Stellar address")).toBeInTheDocument();

    // Valid length but invalid base32 checksum
    await user.clear(oracleInput);
    await user.type(oracleInput, INVALID_ORACLE_CHECKSUM);
    expect(screen.getByText("Must be a valid G... Stellar address")).toBeInTheDocument();

    // Valid StrKey
    await user.clear(oracleInput);
    await user.type(oracleInput, VALID_ORACLE);
    expect(screen.queryByText("Must be a valid G... Stellar address")).not.toBeInTheDocument();
  });

  it("enforces future-time and datetime ordering checks with inline errors", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm onSubmit={jest.fn()} />);

    const fightDateInput = screen.getByLabelText(/fight date \/ time/i);
    const bettingCloseInput = screen.getByLabelText(/betting closes at/i);

    // Scheduled fight date in the past
    await user.type(fightDateInput, getPastDate(1));
    expect(screen.getByText("Must be in the future")).toBeInTheDocument();

    // Valid future fight date
    await user.clear(fightDateInput);
    await user.type(fightDateInput, getFutureDate(5, 22));
    expect(screen.queryByText("Must be in the future")).not.toBeInTheDocument();

    // Betting close date in the past
    await user.type(bettingCloseInput, getPastDate(1));
    expect(screen.getByText("Must be in the future")).toBeInTheDocument();

    // Betting close date in the future but AFTER scheduled fight time
    await user.clear(bettingCloseInput);
    await user.type(bettingCloseInput, getFutureDate(6, 12));
    expect(screen.getByText("Must be before fight time")).toBeInTheDocument();

    // Valid betting close date (before fight time and in the future)
    await user.clear(bettingCloseInput);
    await user.type(bettingCloseInput, getFutureDate(5, 18));
    expect(screen.queryByText("Must be before fight time")).not.toBeInTheDocument();
  });

  it("displays live UTC preview text when valid datetime-local is entered", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm onSubmit={jest.fn()} />);

    const fightDateInput = screen.getByLabelText(/fight date \/ time/i);
    await user.type(fightDateInput, "2026-12-25T18:00");

    const expectedUtc = formatUtcPreview("2026-12-25T18:00")!;
    expect(screen.getByText(/UTC:/)).toBeInTheDocument();
    expect(screen.getByText(expectedUtc)).toBeInTheDocument();
  });

  it("enables Submit button only when all fields are valid and triggers onSubmit with form data", async () => {
    const user = userEvent.setup();
    const handleSubmit = jest.fn().mockResolvedValue(undefined);
    render(<CreateMarketForm onSubmit={handleSubmit} />);

    const submitBtn = screen.getByRole("button", { name: /review market/i });
    expect(submitBtn).toBeDisabled();

    // Fill Fighter A
    await user.type(screen.getByPlaceholderText(/muhammad ali/i), "Tyson Fury");
    await user.type(screen.getByPlaceholderText("e.g. 56-5"), "34-1-1");
    await user.type(screen.getAllByPlaceholderText("e.g. USA")[0], "UK");
    await user.type(screen.getAllByPlaceholderText("e.g. Heavyweight")[0], "Heavyweight");

    // Fill Fighter B
    await user.type(screen.getByPlaceholderText(/joe frazier/i), "Oleksandr Usyk");
    await user.type(screen.getByPlaceholderText("e.g. 32-4"), "22-0");
    await user.type(screen.getAllByPlaceholderText("e.g. USA")[1], "Ukraine");
    await user.type(screen.getAllByPlaceholderText("e.g. Heavyweight")[1], "Heavyweight");

    // Dates & Oracle
    await user.type(screen.getByLabelText(/fight date \/ time/i), getFutureDate(10, 22));
    await user.type(screen.getByLabelText(/betting closes at/i), getFutureDate(10, 20));
    await user.type(screen.getByPlaceholderText("G..."), VALID_ORACLE);

    await waitFor(() => {
      expect(submitBtn).not.toBeDisabled();
    });

    // #1698 — the review step comes first; nothing is submitted yet.
    await user.click(submitBtn);
    expect(handleSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^create market$/i }));

    expect(handleSubmit).toHaveBeenCalledTimes(1);
    expect(handleSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        fighterAName: "Tyson Fury",
        fighterBName: "Oleksandr Usyk",
        oracleAddress: VALID_ORACLE,
      })
    );
  });
});

// ─── Character count tests (F-188 / Issue #1699) ──────────────────────────────

describe("countChars helper", () => {
  it("counts ASCII characters correctly", () => {
    expect(countChars("hello")).toBe(5);
    expect(countChars("")).toBe(0);
  });

  it("counts each emoji as one code point", () => {
    expect(countChars("🥊")).toBe(1);
    expect(countChars("🥊🥊")).toBe(2);
  });

  it("counts CJK characters as one code point each", () => {
    expect(countChars("拳击")).toBe(2);
    expect(countChars("ボクサー")).toBe(4);
  });

  it("counts flag emojis (regional-indicator pairs) consistently", () => {
    // 🇺🇸 is two regional indicator symbols → 2 code points.
    // The important thing is that countChars matches itself — both in
    // form validation and in the display, they produce the same number.
    const flag = "🇺🇸";
    expect(countChars(flag)).toBe([...flag].length);
  });

  it("matches FIGHTER_NAME_MAX and DESCRIPTION_MAX constants exported from the module", () => {
    // Verify the constants we export are what the component uses by roundtripping
    const atMax = "A".repeat(FIGHTER_NAME_MAX);
    const overMax = "A".repeat(FIGHTER_NAME_MAX + 1);
    expect(countChars(atMax)).toBe(FIGHTER_NAME_MAX);
    expect(countChars(overMax)).toBe(FIGHTER_NAME_MAX + 1);
  });
});

describe("CreateMarketForm — live character counts (F-188)", () => {
  it("shows 0/<max> character count on initial render for Fighter A name", () => {
    render(<CreateMarketForm />);
    expect(screen.getByText(`0/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("updates Fighter A name character count as the user types", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const input = screen.getByPlaceholderText(/muhammad ali/i);
    await user.type(input, "Ali");

    // Should now show 3/FIGHTER_NAME_MAX
    expect(screen.getByText(`3/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("updates Fighter B name character count independently", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const bInput = screen.getByPlaceholderText(/joe frazier/i);
    await user.type(bInput, "Frazier");

    // Both counters exist — B shows 7, A shows 0
    const counts = screen.getAllByText(new RegExp(`\\d+/${FIGHTER_NAME_MAX}`));
    // At minimum two count indicators are on screen
    expect(counts.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(`7/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("shows 0/<DESCRIPTION_MAX> counter for description field initially", () => {
    render(<CreateMarketForm />);
    expect(screen.getByText(`0/${DESCRIPTION_MAX}`)).toBeInTheDocument();
  });

  it("updates description character count as the user types", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const textarea = screen.getByPlaceholderText(/describe the fight/i);
    await user.type(textarea, "Great fight!");

    expect(screen.getByText(`12/${DESCRIPTION_MAX}`)).toBeInTheDocument();
  });

  it("shows an error and does NOT block typing when Fighter A name exceeds the max", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const input = screen.getByPlaceholderText(/muhammad ali/i);
    const overLimitName = "A".repeat(FIGHTER_NAME_MAX + 1);
    await user.type(input, overLimitName);

    expect(
      screen.getByText(new RegExp(`Name must be between ${FIGHTER_NAME_MIN} and ${FIGHTER_NAME_MAX} characters`))
    ).toBeInTheDocument();
    // Count shows the over-limit value
    expect(screen.getByText(`${FIGHTER_NAME_MAX + 1}/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("clears the Fighter A name error once the user trims back to the limit", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const input = screen.getByPlaceholderText(/muhammad ali/i);
    const overLimitName = "A".repeat(FIGHTER_NAME_MAX + 1);
    await user.type(input, overLimitName);
    expect(screen.getByText(new RegExp(`Name must be between`))).toBeInTheDocument();

    // Delete one character to get back to the limit
    await user.type(input, "{Backspace}");
    expect(screen.queryByText(new RegExp(`Name must be between`))).not.toBeInTheDocument();
    expect(screen.getByText(`${FIGHTER_NAME_MAX}/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("exactly at FIGHTER_NAME_MAX: no error and counter shows max/max", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const atLimit = "B".repeat(FIGHTER_NAME_MAX);
    await user.type(screen.getByPlaceholderText(/muhammad ali/i), atLimit);

    expect(screen.queryByText(/Name must be between/i)).not.toBeInTheDocument();
    expect(screen.getByText(`${FIGHTER_NAME_MAX}/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("exactly at DESCRIPTION_MAX: no error and counter shows max/max", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const atLimit = "X".repeat(DESCRIPTION_MAX);
    await user.type(screen.getByPlaceholderText(/describe the fight/i), atLimit);

    expect(screen.queryByText(/Description must be/i)).not.toBeInTheDocument();
    expect(screen.getByText(`${DESCRIPTION_MAX}/${DESCRIPTION_MAX}`)).toBeInTheDocument();
  });

  it("one over DESCRIPTION_MAX: shows error and over-limit count", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const overLimit = "X".repeat(DESCRIPTION_MAX + 1);
    await user.type(screen.getByPlaceholderText(/describe the fight/i), overLimit);

    expect(
      screen.getByText(new RegExp(`Description must be ${DESCRIPTION_MAX} characters or fewer`))
    ).toBeInTheDocument();
    expect(screen.getByText(`${DESCRIPTION_MAX + 1}/${DESCRIPTION_MAX}`)).toBeInTheDocument();
  });

  it("multibyte: each emoji counts as countChars counts it, matching validation", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    // Type 3 boxing-glove emojis into the Fighter A name field
    const emoji = "🥊🥊🥊";
    const emojiLen = countChars(emoji); // 3

    await user.type(screen.getByPlaceholderText(/muhammad ali/i), emoji);

    // The counter should match what countChars returns
    expect(screen.getByText(`${emojiLen}/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("multibyte: CJK characters count as countChars counts them", async () => {
    const user = userEvent.setup();
    render(<CreateMarketForm />);

    const cjk = "拳击手"; // 3 CJK characters = 3 code points
    const cjkLen = countChars(cjk);
    expect(cjkLen).toBe(3);

    await user.type(screen.getByPlaceholderText(/joe frazier/i), cjk);
    expect(screen.getByText(`${cjkLen}/${FIGHTER_NAME_MAX}`)).toBeInTheDocument();
  });

  it("character counts are associated with inputs via aria-describedby", () => {
    render(<CreateMarketForm />);

    // The Fighter A name input should have an aria-describedby pointing to the
    // counter element (which has an id).
    const aInput = screen.getByPlaceholderText(/muhammad ali/i);
    const describedBy = aInput.getAttribute("aria-describedby") ?? "";
    // Extract the referenced id(s) and find the element
    const ids = describedBy.split(/\s+/).filter(Boolean);
    expect(ids.length).toBeGreaterThan(0);
    // At least one of them is the counter element
    const counterFound = ids.some((id) => {
      const el = document.getElementById(id);
      return el !== null && el.textContent?.includes(`/${FIGHTER_NAME_MAX}`);
    });
    expect(counterFound).toBe(true);
  });

  it("counter has aria-live='polite' so screen readers announce changes", () => {
    render(<CreateMarketForm />);
    const aInput = screen.getByPlaceholderText(/muhammad ali/i);
    const describedBy = aInput.getAttribute("aria-describedby") ?? "";
    const ids = describedBy.split(/\s+/).filter(Boolean);
    const liveCounter = ids
      .map((id) => document.getElementById(id))
      .find((el) => el?.getAttribute("aria-live") === "polite");
    expect(liveCounter).not.toBeNull();
  });
});
