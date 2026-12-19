import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MarketDetailClient } from "./MarketDetailClient";
import { Market, Bet } from "@/lib/api";
import { stellarExpertContractUrl, truncateAddress } from "@/lib/stellar";
import * as icsLib from "@/lib/ics";

// Stub ResizeObserver for Recharts in jsdom
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const mockAddToast = jest.fn();
jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({
    addToast: mockAddToast,
  }),
}));

jest.mock("@/hooks/useMarket", () => ({
  useMarket: () => ({ market: null, isLoading: false, error: null }),
}));

jest.mock("@/hooks/useMarketBets", () => ({
  useMarketBets: () => ({ bets: [], isLoading: false, error: null }),
}));

jest.mock("@/hooks/useMarketEvents", () => ({
  useMarketEvents: () => ({ poolA: null, poolB: null }),
}));

jest.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({
    address: "GBX...",
    isConnected: true,
    walletNotInstalled: false,
    networkPassphrase: null,
    connect: jest.fn(),
    disconnect: jest.fn(),
    signTransaction: jest.fn(),
  }),
}));

jest.mock("@/components/OutcomeChart", () => ({
  OutcomeChart: () => <div data-testid="outcome-chart-mock" />,
}));

jest.mock("@/components/MarketOddsChart", () => ({
  MarketOddsChart: () => <div data-testid="market-odds-chart-mock" />,
}));

const mockMarket: Market = {
  id: "market-contract-123",
  contractAddress: "CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ",
  fighterA: { name: "Tyson Fury", record: "34-1-1", nationality: "UK", weightClass: "Heavyweight" },
  fighterB: { name: "Oleksandr Usyk", record: "22-0", nationality: "Ukraine", weightClass: "Heavyweight" },
  scheduledAt: "2026-12-25T20:00:00Z",
  bettingEndsAt: "2026-12-25T19:00:00Z",
  status: "Open",
  outcome: null,
  poolA: "1000000000",
  poolB: "1000000000",
  totalPool: "2000000000",
  oracleAddress: "GDQ2Z36EATKI3C626APARVCSMIFVYOSZD74O3BKUW2HBV6WWFKY3TRFU",
  createdBy: "GCREATOR",
};

describe("MarketDetailClient contract explorer & copy features", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders truncated contract address and explorer link", () => {
    render(
      <MarketDetailClient
        marketId={mockMarket.id}
        initialMarket={mockMarket}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    const expectedTruncated = truncateAddress(mockMarket.contractAddress);
    expect(screen.getByText(expectedTruncated)).toBeInTheDocument();

    const explorerLink = screen.getByRole("link", {
      name: /view contract on stellar expert/i,
    });
    expect(explorerLink).toBeInTheDocument();
    expect(explorerLink).toHaveAttribute(
      "href",
      stellarExpertContractUrl(mockMarket.contractAddress)
    );
    expect(explorerLink).toHaveAttribute("target", "_blank");
    expect(explorerLink).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("copies full contract address to clipboard and displays confirmation", async () => {
    const user = userEvent.setup();
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: writeTextMock,
      },
      writable: true,
      configurable: true,
    });

    render(
      <MarketDetailClient
        marketId={mockMarket.id}
        initialMarket={mockMarket}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    const copyBtn = screen.getByRole("button", {
      name: /copy contract address to clipboard/i,
    });
    expect(copyBtn).toBeInTheDocument();

    await user.click(copyBtn);

    expect(writeTextMock).toHaveBeenCalledWith(mockMarket.contractAddress);
    expect(mockAddToast).toHaveBeenCalledWith("Contract address copied to clipboard!", "success");

    // Accessible live status announcement
    expect(screen.getByText(/copied contract address to clipboard/i)).toBeInTheDocument();

    // Button label updates to indicate copied state
    expect(
      screen.getByRole("button", { name: /contract address copied/i })
    ).toBeInTheDocument();
  });

  it("falls back to market id when contractAddress is empty", () => {
    const marketWithoutContract: Market = {
      ...mockMarket,
      contractAddress: "",
    };

    render(
      <MarketDetailClient
        marketId={marketWithoutContract.id}
        initialMarket={marketWithoutContract}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    expect(screen.getByText(truncateAddress(marketWithoutContract.id))).toBeInTheDocument();
    const explorerLink = screen.getByRole("link", {
      name: /view contract on stellar expert/i,
    });
    expect(explorerLink).toHaveAttribute(
      "href",
      stellarExpertContractUrl(marketWithoutContract.id)
    );
  });
});

// ─── Calendar download (F-189 / Issue #1700) ─────────────────────────────────

describe("MarketDetailClient — Add to Calendar button", () => {
  let downloadIcsSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    downloadIcsSpy = jest.spyOn(icsLib, "downloadIcsEvent").mockImplementation(() => "fight.ics");
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("renders the Add to Calendar button when scheduledAt is present and valid", () => {
    render(
      <MarketDetailClient
        marketId={mockMarket.id}
        initialMarket={mockMarket}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    expect(
      screen.getByRole("button", { name: /add.*to calendar/i })
    ).toBeInTheDocument();
  });

  it("triggers downloadIcsEvent with the correct title and scheduledAt when clicked", async () => {
    const user = userEvent.setup();

    render(
      <MarketDetailClient
        marketId={mockMarket.id}
        initialMarket={mockMarket}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    await user.click(screen.getByRole("button", { name: /add.*to calendar/i }));

    expect(downloadIcsSpy).toHaveBeenCalledTimes(1);
    expect(downloadIcsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: `${mockMarket.fighterA.name} vs ${mockMarket.fighterB.name}`,
        startUtc: mockMarket.scheduledAt,
      })
    );
  });

  it("includes the market URL in the downloadIcsEvent call", async () => {
    const user = userEvent.setup();

    render(
      <MarketDetailClient
        marketId={mockMarket.id}
        initialMarket={mockMarket}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    await user.click(screen.getByRole("button", { name: /add.*to calendar/i }));

    const callArg = downloadIcsSpy.mock.calls[0][0] as icsLib.IcsEventOptions;
    expect(typeof callArg.url).toBe("string");
    expect(callArg.url.length).toBeGreaterThan(0);
  });

  it("hides the Add to Calendar button when scheduledAt is absent", () => {
    const marketNoSchedule: Market = { ...mockMarket, scheduledAt: "" };

    render(
      <MarketDetailClient
        marketId={marketNoSchedule.id}
        initialMarket={marketNoSchedule}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    expect(
      screen.queryByRole("button", { name: /add.*to calendar/i })
    ).not.toBeInTheDocument();
  });

  it("hides the Add to Calendar button when scheduledAt is an invalid date string", () => {
    const marketBadDate: Market = { ...mockMarket, scheduledAt: "not-a-date" };

    render(
      <MarketDetailClient
        marketId={marketBadDate.id}
        initialMarket={marketBadDate}
        initialBets={[]}
        initialOddsHistory={[]}
      />
    );

    expect(
      screen.queryByRole("button", { name: /add.*to calendar/i })
    ).not.toBeInTheDocument();
  });
});
