import { explorerBaseUrl, isValidTxHash, settlementExplorerUrl } from "../stellar";

const HASH = "a".repeat(64);

describe("isValidTxHash", () => {
  it("accepts 64 hex characters in either case", () => {
    expect(isValidTxHash(HASH)).toBe(true);
    expect(isValidTxHash("ABCDEF0123456789".repeat(4))).toBe(true);
  });

  it.each([null, undefined, "", "abc", "g".repeat(64), "a".repeat(63), "a".repeat(65)])(
    "rejects %p",
    (value) => {
      expect(isValidTxHash(value as string | null | undefined)).toBe(false);
    }
  );
});

describe("explorerBaseUrl", () => {
  it("uses the public explorer for mainnet aliases", () => {
    expect(explorerBaseUrl("mainnet")).toBe("https://stellar.expert/explorer/public");
    expect(explorerBaseUrl("PUBLIC")).toBe("https://stellar.expert/explorer/public");
  });

  it("uses the matching explorer for test networks", () => {
    expect(explorerBaseUrl("testnet")).toBe("https://stellar.expert/explorer/testnet");
    expect(explorerBaseUrl("futurenet")).toBe("https://stellar.expert/explorer/futurenet");
  });

  it("falls back to testnet for unknown networks", () => {
    expect(explorerBaseUrl("standalone")).toBe("https://stellar.expert/explorer/testnet");
  });

  it("defaults to the configured network (testnet in tests)", () => {
    expect(explorerBaseUrl()).toBe("https://stellar.expert/explorer/testnet");
  });
});

describe("settlementExplorerUrl", () => {
  it("builds a network-aware tx link for a valid hash", () => {
    expect(settlementExplorerUrl(HASH, "mainnet")).toBe(
      `https://stellar.expert/explorer/public/tx/${HASH}`
    );
    expect(settlementExplorerUrl(HASH, "testnet")).toBe(
      `https://stellar.expert/explorer/testnet/tx/${HASH}`
    );
  });

  it("normalises whitespace and case", () => {
    expect(settlementExplorerUrl(`  ${"AB".repeat(32)} `, "testnet")).toBe(
      `https://stellar.expert/explorer/testnet/tx/${"ab".repeat(32)}`
    );
  });

  it("returns null for missing or malformed hashes", () => {
    expect(settlementExplorerUrl(null)).toBeNull();
    expect(settlementExplorerUrl(undefined)).toBeNull();
    expect(settlementExplorerUrl("not-a-hash")).toBeNull();
  });
});
