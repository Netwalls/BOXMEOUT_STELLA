import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { CreateMarketForm } from "./CreateMarketForm";
import {
  MARKET_DRAFT_FIELDS,
  MARKET_DRAFT_SCHEMA_VERSION,
  MarketDraftParseError,
  buildMarketDraftFile,
  marketDraftFilename,
  parseMarketDraft,
  serializeMarketDraft,
  type MarketDraft,
} from "@/lib/marketDraftExport";

const DRAFT: MarketDraft = {
  fighterAName: "Tyson Fury",
  fighterARecord: "34-1-1",
  fighterANationality: "UK",
  fighterAWeightClass: "Heavyweight",
  fighterBName: "Oleksandr Usyk",
  fighterBRecord: "22-0",
  fighterBNationality: "Ukraine",
  fighterBWeightClass: "Heavyweight",
  scheduledAt: "2027-03-01T22:00",
  bettingEndsAt: "2027-03-01T20:30",
  oracleAddress: "GDQ2Z36EATKI3C626APARVCSMIFVYOSZD74O3BKUW2HBV6WWFKY3TRFU",
};

const NOW = new Date("2026-12-19T10:00:00Z");

describe("market draft JSON (#1696)", () => {
  it("writes a versioned payload with only the editable fields", () => {
    const file = buildMarketDraftFile(DRAFT, NOW);
    expect(file.schemaVersion).toBe(MARKET_DRAFT_SCHEMA_VERSION);
    expect(file.schemaVersion).toBe(1);
    expect(file.kind).toBe("boxmeout.market-draft");
    expect(file.exportedAt).toBe("2026-12-19T10:00:00.000Z");
    expect(Object.keys(file.draft).sort()).toEqual([...MARKET_DRAFT_FIELDS].sort());
  });

  it("round-trips fighter details and dates exactly", () => {
    const restored = parseMarketDraft(serializeMarketDraft(DRAFT, NOW));
    expect(restored).toEqual(DRAFT);
    expect(restored.scheduledAt).toBe("2027-03-01T22:00");
    expect(restored.bettingEndsAt).toBe("2027-03-01T20:30");
  });

  it("round-trips unicode, quotes and blank fields", () => {
    const tricky = { ...DRAFT, fighterAName: 'Ján "The Hammer" Øvrebø', fighterBRecord: "" };
    expect(parseMarketDraft(serializeMarketDraft(tricky, NOW))).toEqual(tricky);
  });

  it("records UTC equivalents of the dates for reference", () => {
    const file = buildMarketDraftFile(DRAFT, NOW);
    expect(file.utc.scheduledAt).toBe(new Date(DRAFT.scheduledAt).toISOString());
    expect(buildMarketDraftFile({ ...DRAFT, scheduledAt: "" }, NOW).utc.scheduledAt).toBeNull();
  });

  it("never includes wallet credentials or transaction data", () => {
    const polluted = {
      ...DRAFT,
      walletAddress: "GWALLETADDRESS",
      secretKey: "SSECRETKEY",
      signature: "sig",
      signedXdr: "AAAA-xdr",
      txHash: "deadbeef",
      transaction: { fee: 100 },
    };
    const json = serializeMarketDraft(polluted, NOW);
    for (const leak of ["GWALLETADDRESS", "SSECRETKEY", "sig\"", "AAAA-xdr", "deadbeef", "fee"]) {
      expect(json).not.toContain(leak);
    }
    expect(json).not.toMatch(/secret|signature|xdr|txHash|walletAddress|transaction/i);
  });

  it("drops unknown keys and non-string values on import", () => {
    const json = JSON.stringify({
      kind: "boxmeout.market-draft",
      schemaVersion: 1,
      draft: { ...DRAFT, fighterARecord: 12, secretKey: "S..." },
    });
    const restored = parseMarketDraft(json);
    expect(restored.fighterARecord).toBe("");
    expect(restored).not.toHaveProperty("secretKey");
  });

  it("rejects bad files and unsupported versions", () => {
    expect(() => parseMarketDraft("{nope")).toThrow(MarketDraftParseError);
    expect(() => parseMarketDraft(JSON.stringify({ kind: "other", schemaVersion: 1, draft: {} }))).toThrow(
      /not a market draft/i
    );
    expect(() =>
      parseMarketDraft(JSON.stringify({ kind: "boxmeout.market-draft", schemaVersion: 2, draft: {} }))
    ).toThrow(/unsupported schema version: 2/i);
    expect(() =>
      parseMarketDraft(
        JSON.stringify({ kind: "boxmeout.market-draft", schemaVersion: 1, draft: { scheduledAt: "tomorrow" } })
      )
    ).toThrow(/invalid date in scheduledAt/i);
  });

  it("names the file after the fight", () => {
    expect(marketDraftFilename(DRAFT)).toBe("market-draft-tyson-fury-vs-oleksandr-usyk.json");
    expect(marketDraftFilename({ fighterAName: "", fighterBName: "  " })).toBe("market-draft.json");
  });
});

describe("CreateMarketForm export action (#1696)", () => {
  it("is disabled until something is entered", () => {
    render(<CreateMarketForm onSubmit={jest.fn()} onExportDraft={jest.fn()} />);
    expect(screen.getByRole("button", { name: /export draft \(json\)/i })).toBeDisabled();
  });

  it("exports the current fields, even when incomplete, without submitting", () => {
    const onExportDraft = jest.fn();
    const onSubmit = jest.fn();
    render(<CreateMarketForm onSubmit={onSubmit} onExportDraft={onExportDraft} />);

    fireEvent.change(screen.getByPlaceholderText(/muhammad ali/i), { target: { value: "Tyson Fury" } });
    fireEvent.change(screen.getByPlaceholderText(/joe frazier/i), { target: { value: "Oleksandr Usyk" } });
    fireEvent.change(screen.getByLabelText(/fight date \/ time/i), { target: { value: "2027-03-01T22:00" } });

    const button = screen.getByRole("button", { name: /export draft \(json\)/i });
    expect(button).toHaveAccessibleDescription(/no wallet or transaction data/i);
    fireEvent.click(button);

    expect(onSubmit).not.toHaveBeenCalled();
    const [json, filename] = onExportDraft.mock.calls[0]!;
    expect(filename).toBe("market-draft-tyson-fury-vs-oleksandr-usyk.json");
    const restored = parseMarketDraft(json);
    expect(restored.fighterAName).toBe("Tyson Fury");
    expect(restored.fighterBName).toBe("Oleksandr Usyk");
    expect(restored.scheduledAt).toBe("2027-03-01T22:00");
    expect(restored.oracleAddress).toBe("");
  });
});
