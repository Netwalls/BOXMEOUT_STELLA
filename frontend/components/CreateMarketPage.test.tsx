import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CreateMarketPage from "@/app/create/page";
import type { CreateMarketFormData } from "@/components/CreateMarketForm";

const mockAddToast = jest.fn();
const mockPush = jest.fn();
const mockCreateMarket = jest.fn();
let mockWallet: { isConnected: boolean; address: string | null } = { isConnected: false, address: null };
let mockSubmitResult: unknown;
let mockDraftKey: string | null | undefined;

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useWallet", () => ({ useWallet: () => mockWallet }));
jest.mock("@/hooks/useCreateMarket", () => ({
  useCreateMarket: () => ({ createMarket: mockCreateMarket, isLoading: false, error: null }),
}));
jest.mock("@/components/ToastProvider", () => ({ useToast: () => ({ addToast: mockAddToast }) }));
jest.mock("@/components/WalletConnectButton", () => ({
  WalletConnectButton: () => <button>Connect Wallet</button>,
}));

const DATA = { fighterAName: "Tyson Fury", fighterBName: "Oleksandr Usyk" } as CreateMarketFormData;

// The form (and its review step) is covered by its own tests; here we only
// need the page's submit handler, invoked as if the user confirmed the review.
jest.mock("@/components/CreateMarketForm", () => ({
  CreateMarketForm: ({
    onSubmit,
    draftKey,
  }: {
    onSubmit: (d: CreateMarketFormData) => Promise<unknown>;
    draftKey?: string | null;
  }) => {
    mockDraftKey = draftKey;
    return (
      <button
        onClick={async () => {
          mockSubmitResult = await onSubmit(DATA);
        }}
      >
        Confirm reviewed market
      </button>
    );
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockWallet = { isConnected: false, address: null };
  mockSubmitResult = undefined;
  mockDraftKey = undefined;
});

describe("CreateMarketPage", () => {
  it("shows connect prompt when wallet not connected", () => {
    render(<CreateMarketPage />);
    expect(screen.getByText(/Connect your wallet/i)).toBeInTheDocument();
  });

  it("shows the form, scoping drafts to the connected account", () => {
    mockWallet = { isConnected: true, address: "GADDR" };
    render(<CreateMarketPage />);
    expect(screen.getByRole("button", { name: /confirm reviewed market/i })).toBeInTheDocument();
    expect(mockDraftKey).toBe("GADDR");
  });

  it("navigates to the market and toasts on success, reporting success to the form", async () => {
    const user = userEvent.setup();
    mockWallet = { isConnected: true, address: "GADDR" };
    mockCreateMarket.mockResolvedValue("market-999");
    render(<CreateMarketPage />);

    await user.click(screen.getByRole("button", { name: /confirm reviewed market/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/markets/market-999"));
    expect(mockCreateMarket).toHaveBeenCalledWith(DATA);
    expect(mockAddToast).toHaveBeenCalledWith("Market created successfully!", "success");
    expect(mockSubmitResult).toBe(true);
  });

  it("toasts the error and reports failure so the form keeps the draft", async () => {
    const user = userEvent.setup();
    mockWallet = { isConnected: true, address: "GADDR" };
    mockCreateMarket.mockRejectedValue(new Error("Contract error"));
    render(<CreateMarketPage />);

    await user.click(screen.getByRole("button", { name: /confirm reviewed market/i }));

    await waitFor(() => expect(mockAddToast).toHaveBeenCalledWith("Contract error", "error"));
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockSubmitResult).toBe(false);
  });
});
