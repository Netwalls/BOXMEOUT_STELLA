import {
  MARKET_DRAFT_FIELDS,
  MARKET_DRAFT_KIND,
  MARKET_DRAFT_SCHEMA_VERSION,
  MarketDraftParseError,
  buildMarketDraftFile,
  marketDraftFilename,
  parseMarketDraft,
  pickDraftFields,
  serializeMarketDraft,
  type MarketDraft,
} from "./marketDraftExport";

const VALID_DRAFT: MarketDraft = {
  fighterAName: "Tyson Fury",
  fighterARecord: "34-1-1",
  fighterANationality: "UK",
  fighterAWeightClass: "Heavyweight",
  fighterBName: "Oleksandr Usyk",
  fighterBRecord: "22-0",
  fighterBNationality: "Ukraine",
  fighterBWeightClass: "Heavyweight",
  scheduledAt: "2026-12-25T22:00",
  bettingEndsAt: "2026-12-25T20:00",
  oracleAddress: "GDQ2Z36EATKI3C626APARVCSMIFVYOSZD74O3BKUW2HBV6WWFKY3TRFU",
};

const SENSITIVE_FIELDS = {
  walletAddress: "GWALLETADDRESS",
  secretKey: "SSECRETKEY",
  privateKey: "SPRIVATEKEY",
  mnemonic: "word1 word2 word3",
  signature: "sig-base64",
  signedXdr: "AAAAAgAAA...",
  txHash: "abcdef123456",
  transactionXdr: "AAAAAQAAA...",
};

describe("pickDraftFields", () => {
  it("copies only allow-listed string draft fields and drops everything else", () => {
    const result = pickDraftFields({
      ...VALID_DRAFT,
      ...SENSITIVE_FIELDS,
      fighterARecord: 123 as unknown as string,
    });

    expect(Object.keys(result)).toEqual([...MARKET_DRAFT_FIELDS]);
    expect(result.fighterARecord).toBe("");
    for (const key of Object.keys(SENSITIVE_FIELDS)) {
      expect(result).not.toHaveProperty(key);
    }
  });
});

describe("buildMarketDraftFile and serializeMarketDraft", () => {
  const fixedNow = new Date("2026-12-01T10:15:30.000Z");

  it("produces a versioned payload with utc previews and excludes wallet/tx data", () => {
    const json = serializeMarketDraft({ ...VALID_DRAFT, ...SENSITIVE_FIELDS }, fixedNow);
    const parsed = JSON.parse(json) as ReturnType<typeof buildMarketDraftFile>;

    expect(parsed.kind).toBe(MARKET_DRAFT_KIND);
    expect(parsed.schemaVersion).toBe(MARKET_DRAFT_SCHEMA_VERSION);
    expect(parsed.exportedAt).toBe(fixedNow.toISOString());
    expect(parsed.draft).toEqual(VALID_DRAFT);
    expect(parsed.utc.scheduledAt).toBe(new Date(VALID_DRAFT.scheduledAt).toISOString());
    expect(parsed.utc.bettingEndsAt).toBe(new Date(VALID_DRAFT.bettingEndsAt).toISOString());

    for (const [key, value] of Object.entries(SENSITIVE_FIELDS)) {
      expect(json).not.toContain(key);
      expect(json).not.toContain(value);
    }
  });

  it("writes null utc values when date fields are blank or invalid", () => {
    const file = buildMarketDraftFile({ scheduledAt: "", bettingEndsAt: "not-a-date" }, fixedNow);
    expect(file.utc).toEqual({ scheduledAt: null, bettingEndsAt: null });
  });
});

describe("parseMarketDraft", () => {
  it("round-trips fighter details and datetime-local strings cleanly", () => {
    const json = serializeMarketDraft(VALID_DRAFT);
    expect(parseMarketDraft(json)).toEqual(VALID_DRAFT);
  });

  it("strips unexpected fields inside draft on parse", () => {
    const raw = JSON.stringify({
      kind: MARKET_DRAFT_KIND,
      schemaVersion: MARKET_DRAFT_SCHEMA_VERSION,
      exportedAt: "2026-12-01T00:00:00.000Z",
      draft: { ...VALID_DRAFT, ...SENSITIVE_FIELDS },
      utc: { scheduledAt: null, bettingEndsAt: null },
    });

    expect(parseMarketDraft(raw)).toEqual(VALID_DRAFT);
  });

  it("rejects malformed JSON, wrong kind, bad schema version, and invalid dates", () => {
    expect(() => parseMarketDraft("{bad")).toThrow(MarketDraftParseError);
    expect(() => parseMarketDraft("[]")).toThrow(MarketDraftParseError);
    expect(() => parseMarketDraft("null")).toThrow(MarketDraftParseError);
    expect(() => parseMarketDraft(JSON.stringify({ kind: "other", schemaVersion: 1 }))).toThrow(
      MarketDraftParseError
    );
    expect(() =>
      parseMarketDraft(JSON.stringify({ kind: MARKET_DRAFT_KIND, schemaVersion: 2, draft: {} }))
    ).toThrow(/Unsupported schema version/);
    expect(() =>
      parseMarketDraft(JSON.stringify({ kind: MARKET_DRAFT_KIND, schemaVersion: 1, draft: [] }))
    ).toThrow(/Missing draft/);
    expect(() =>
      parseMarketDraft(
        JSON.stringify({
          kind: MARKET_DRAFT_KIND,
          schemaVersion: 1,
          draft: { scheduledAt: "2026-12-01" },
        })
      )
    ).toThrow(/Invalid date in scheduledAt/);
    expect(() =>
      parseMarketDraft(
        JSON.stringify({
          kind: MARKET_DRAFT_KIND,
          schemaVersion: 1,
          draft: { bettingEndsAt: "2026-13-45T99:99" },
        })
      )
    ).toThrow(/Invalid date in bettingEndsAt/);
  });
});

describe("marketDraftFilename", () => {
  it("slugifies fighter names and falls back when empty", () => {
    expect(
      marketDraftFilename({ fighterAName: "Tyson Fury", fighterBName: "Oleksandr Usyk" })
    ).toBe("market-draft-tyson-fury-vs-oleksandr-usyk.json");
    expect(marketDraftFilename({ fighterAName: "Ali!", fighterBName: "" })).toBe(
      "market-draft-ali.json"
    );
    expect(marketDraftFilename({ fighterAName: "  ", fighterBName: "" })).toBe(
      "market-draft.json"
    );
  });
});
