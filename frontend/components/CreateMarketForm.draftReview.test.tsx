import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CreateMarketForm,
  MARKET_TOKEN_LABEL,
  draftStorageKey,
  formatUtcPreview,
  type CreateMarketFormData,
} from "./CreateMarketForm";

const VALID_ORACLE = "GDQ2Z36EATKI3C626APARVCSMIFVYOSZD74O3BKUW2HBV6WWFKY3TRFU";

function futureLocal(daysAhead: number, hours: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hours, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const DRAFT: CreateMarketFormData = {
  fighterAName: "Tyson Fury",
  fighterARecord: "34-1-1",
  fighterANationality: "UK",
  fighterAWeightClass: "Heavyweight",
  fighterBName: "Oleksandr Usyk",
  fighterBRecord: "22-0",
  fighterBNationality: "Ukraine",
  fighterBWeightClass: "Heavyweight",
  scheduledAt: futureLocal(10, 22),
  bettingEndsAt: futureLocal(10, 20),
  oracleAddress: VALID_ORACLE,
};

const saveDraft = (key: string | null, data: Partial<CreateMarketFormData>) =>
  sessionStorage.setItem(draftStorageKey(key), JSON.stringify({ ...DRAFT, ...data }));
const storedDraft = (key: string | null) =>
  JSON.parse(sessionStorage.getItem(draftStorageKey(key)) ?? "null") as CreateMarketFormData | null;

const fighterA = () => screen.getByPlaceholderText(/muhammad ali/i) as HTMLInputElement;

beforeEach(() => sessionStorage.clear());

// ─── #1697 draft conflicts ────────────────────────────────────────────────────

describe("CreateMarketForm saved drafts (#1697)", () => {
  it("offers a saved draft on load without a conflict prompt when nothing was edited", async () => {
    const user = userEvent.setup();
    saveDraft("GA", {});
    render(<CreateMarketForm onSubmit={jest.fn()} draftKey="GA" />);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByText(/you have a saved draft \(tyson fury vs oleksandr usyk\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /restore saved draft/i }));
    expect(fighterA()).toHaveValue("Tyson Fury");
    expect(screen.getByRole("status")).toHaveTextContent(/saved draft restored/i);
  });

  async function renderWithConflict() {
    const user = userEvent.setup();
    const utils = render(<CreateMarketForm onSubmit={jest.fn()} draftKey="GA" />);
    await user.type(fighterA(), "Canelo");
    // Switching accounts surfaces that account's saved draft while edits are unsaved.
    saveDraft("GB", { fighterAName: "Saved Fighter" });
    utils.rerender(<CreateMarketForm onSubmit={jest.fn()} draftKey="GB" />);
    const dialog = await screen.findByRole("alertdialog", { name: /a saved draft is available/i });
    return { user, dialog };
  }

  it("shows an accessible prompt that names both drafts and takes focus", async () => {
    const { dialog } = await renderWithConflict();
    expect(dialog).toHaveAccessibleDescription(/canelo vs unnamed.*saved fighter vs oleksandr usyk/i);
    expect(screen.getByRole("button", { name: /keep current edits/i })).toHaveFocus();
    // Can't review while the choice is pending.
    expect(screen.getByRole("button", { name: /review market/i })).toBeDisabled();
  });

  it("Keep current edits keeps the screen and saves it as the draft", async () => {
    const { user } = await renderWithConflict();
    await user.click(screen.getByRole("button", { name: /keep current edits/i }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(fighterA()).toHaveValue("Canelo");
    expect(storedDraft("GB")?.fighterAName).toBe("Canelo");
    expect(screen.getByRole("status")).toHaveTextContent(/kept your current edits/i);
  });

  it("Restore saved draft loads the saved draft and leaves it saved", async () => {
    const { user } = await renderWithConflict();
    await user.click(screen.getByRole("button", { name: /restore saved draft/i }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(fighterA()).toHaveValue("Saved Fighter");
    expect(storedDraft("GB")?.fighterAName).toBe("Saved Fighter");
    await waitFor(() => expect(fighterA()).toHaveFocus());
  });

  it("is keyboard operable: Tab moves between choices and Enter activates", async () => {
    const { user } = await renderWithConflict();
    await user.tab();
    expect(screen.getByRole("button", { name: /restore saved draft/i })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(fighterA()).toHaveValue("Saved Fighter");
  });

  it("Escape keeps current edits", async () => {
    const { user } = await renderWithConflict();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(fighterA()).toHaveValue("Canelo");
    expect(storedDraft("GB")?.fighterAName).toBe("Canelo");
  });

  it("doesn't overwrite the saved draft while the choice is pending", async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const utils = render(<CreateMarketForm onSubmit={jest.fn()} draftKey="GA" />);
      await user.type(fighterA(), "Canelo");
      saveDraft("GB", { fighterAName: "Saved Fighter" });
      utils.rerender(<CreateMarketForm onSubmit={jest.fn()} draftKey="GB" />);
      await screen.findByRole("alertdialog");

      jest.advanceTimersByTime(5000); // well past the autosave debounce
      expect(storedDraft("GB")?.fighterAName).toBe("Saved Fighter");
    } finally {
      jest.useRealTimers();
    }
  });
});

// ─── #1698 review step ────────────────────────────────────────────────────────

describe("CreateMarketForm review step (#1698)", () => {
  async function restoreValidDraft(onSubmit = jest.fn().mockResolvedValue(undefined)) {
    const user = userEvent.setup();
    saveDraft(null, {});
    render(<CreateMarketForm onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: /restore saved draft/i }));
    return { user, onSubmit };
  }

  it("shows a summary of fighters, token, oracle and schedule before submitting", async () => {
    const { user, onSubmit } = await restoreValidDraft();
    await user.click(screen.getByRole("button", { name: /review market/i }));

    const review = screen.getByTestId("market-review");
    expect(screen.getByRole("heading", { name: /review your market/i })).toHaveFocus();
    expect(review).toHaveTextContent("Tyson Fury (34-1-1, UK, Heavyweight)");
    expect(review).toHaveTextContent("Oleksandr Usyk (22-0, Ukraine, Heavyweight)");
    expect(review).toHaveTextContent(MARKET_TOKEN_LABEL);
    expect(review).toHaveTextContent(VALID_ORACLE);
    expect(review).toHaveTextContent(`UTC ${formatUtcPreview(DRAFT.scheduledAt)}`);
    expect(review).toHaveTextContent(`UTC ${formatUtcPreview(DRAFT.bettingEndsAt)}`);
    expect(onSubmit).not.toHaveBeenCalled(); // wallet hasn't opened
  });

  it("submits the reviewed data on confirm and clears the saved draft", async () => {
    const { user, onSubmit } = await restoreValidDraft();
    await user.click(screen.getByRole("button", { name: /review market/i }));
    await user.click(screen.getByRole("button", { name: /^create market$/i }));

    expect(onSubmit).toHaveBeenCalledWith(DRAFT);
    await waitFor(() => expect(storedDraft(null)).toBeNull());
  });

  it("keeps the saved draft when the submit handler reports failure", async () => {
    const { user } = await restoreValidDraft(jest.fn().mockResolvedValue(false));
    await user.click(screen.getByRole("button", { name: /review market/i }));
    await user.click(screen.getByRole("button", { name: /^create market$/i }));

    await waitFor(() => expect(screen.getByRole("button", { name: /^create market$/i })).toBeEnabled());
    expect(storedDraft(null)?.fighterAName).toBe("Tyson Fury");
  });

  it("Edit returns to the draft with values intact", async () => {
    const { user } = await restoreValidDraft();
    await user.click(screen.getByRole("button", { name: /review market/i }));
    await user.click(screen.getByRole("button", { name: /^edit$/i }));

    expect(screen.queryByTestId("market-review")).not.toBeInTheDocument();
    expect(fighterA()).toHaveValue("Tyson Fury");
    await waitFor(() => expect(fighterA()).toHaveFocus());
  });

  it("invalidates the review when a value changes, requiring a fresh review", async () => {
    const { user, onSubmit } = await restoreValidDraft();
    await user.click(screen.getByRole("button", { name: /review market/i }));
    await user.click(screen.getByRole("button", { name: /^edit$/i }));

    await user.clear(fighterA());
    await user.type(fighterA(), "Anthony Joshua");

    expect(screen.getByRole("status")).toHaveTextContent(/details changed since your review/i);
    // No way to submit without reviewing again.
    expect(screen.queryByRole("button", { name: /^create market$/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /review market/i }));
    expect(screen.getByTestId("market-review")).toHaveTextContent("Anthony Joshua (34-1-1, UK, Heavyweight)");
    await user.click(screen.getByRole("button", { name: /^create market$/i }));
    expect(onSubmit).toHaveBeenCalledWith({ ...DRAFT, fighterAName: "Anthony Joshua" });
  });
});
