import React from "react";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  TransactionStatusModal,
  humanizeError,
  type TxStatus,
} from "./TransactionStatusModal";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function open(status: TxStatus, extraProps: Partial<React.ComponentProps<typeof TransactionStatusModal>> = {}) {
  const onClose = extraProps.onClose ?? jest.fn();
  return { onClose, ...render(<TransactionStatusModal isOpen status={status} onClose={onClose} {...extraProps} />) };
}

// ─── Existing / backwards-compat tests ────────────────────────────────────────

describe("TransactionStatusModal unit tests", () => {
  it("renders nothing when isOpen is false", () => {
    const { container } = render(
      <TransactionStatusModal isOpen={false} status="pending" onClose={jest.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders signing (legacy: pending) state with wallet icon and no dismiss button", () => {
    open("pending", { title: "Custom Pending Title" });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Custom Pending Title")).toBeInTheDocument();
    // No dismiss button while signing
    expect(screen.queryByRole("button", { name: /done|dismiss/i })).not.toBeInTheDocument();
    // Signing-specific copy
    expect(screen.getByText(/approve the transaction in your wallet/i)).toBeInTheDocument();
  });

  it("renders confirmed (legacy: success) state with Done button and explorer link", () => {
    open("success", {
      txHash: "7a8b9c",
      explorerBaseUrl: "https://custom.explorer/tx",
    });

    expect(screen.getByText("Transaction Confirmed")).toBeInTheDocument();
    const explorerLink = screen.getByRole("link", { name: /view on stellar expert/i });
    expect(explorerLink).toHaveAttribute("href", "https://custom.explorer/tx/7a8b9c");
    expect(screen.getByRole("button", { name: /done/i })).toBeInTheDocument();
  });

  it("renders error state with Dismiss button and humanized error message", () => {
    open("error", { errorMessage: "Account does not exist on testnet." });

    expect(screen.getByText("Transaction Failed")).toBeInTheDocument();
    expect(screen.getByText("Account does not exist on testnet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeInTheDocument();
  });

  it("triggers onClose when clicking Done or Dismiss button", async () => {
    const user = userEvent.setup();
    const handleClose = jest.fn();

    const { rerender } = render(
      <TransactionStatusModal isOpen status="success" onClose={handleClose} />
    );

    await user.click(screen.getByRole("button", { name: /done/i }));
    expect(handleClose).toHaveBeenCalledTimes(1);

    rerender(<TransactionStatusModal isOpen status="error" onClose={handleClose} />);
    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(handleClose).toHaveBeenCalledTimes(2);
  });

  it("triggers onClose on backdrop click only when dismissable", async () => {
    const user = userEvent.setup();
    const handleClose = jest.fn();

    const { rerender } = render(
      <TransactionStatusModal isOpen status="pending" onClose={handleClose} />
    );

    // Backdrop click during signing (pending) does not dismiss
    const backdrop = document.querySelector(".fixed.inset-0") as HTMLElement;
    await user.click(backdrop);
    expect(handleClose).not.toHaveBeenCalled();

    // Backdrop click during confirmed (success) dismisses
    rerender(<TransactionStatusModal isOpen status="success" onClose={handleClose} />);
    await user.click(backdrop);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  describe("humanizeError helper", () => {
    it("handles null and undefined with default fallback", () => {
      expect(humanizeError(null)).toBe("An unexpected error occurred. Please try again.");
      expect(humanizeError(undefined)).toBe("An unexpected error occurred. Please try again.");
    });

    it("extracts first line from Error objects and strings", () => {
      expect(humanizeError(new Error("User cancelled signature\nat line 45"))).toBe("User cancelled signature");
      expect(humanizeError("Insufficient balance for fee\nExtra details")).toBe("Insufficient balance for fee");
    });

    it("sanitizes long technical dumps and raw error objects", () => {
      const longError = "A".repeat(250);
      expect(humanizeError(longError)).toBe("The transaction failed. Please check your wallet and try again.");
      expect(humanizeError('{"code": 400, "detail": "bad request"}')).toBe("The transaction failed. Please check your wallet and try again.");
    });
  });
});

// ─── New phase-distinction tests (F-183 / Issue #1694) ────────────────────────

describe("TransactionStatusModal — signing / submitted / confirmed phases", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    act(() => { jest.runOnlyPendingTimers(); });
    jest.useRealTimers();
  });

  it("signing phase: shows wallet icon, elapsed timer, and no dismiss button", async () => {
    open("signing");

    expect(screen.getByText("Waiting for Wallet…")).toBeInTheDocument();
    expect(screen.getByText(/approve the transaction in your wallet/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /done|dismiss/i })).not.toBeInTheDocument();
    // Elapsed timer starts at 0
    expect(screen.getByText("0s")).toBeInTheDocument();
  });

  it("signing phase: elapsed timer increments each second", async () => {
    open("signing");
    expect(screen.getByText("0s")).toBeInTheDocument();

    act(() => { jest.advanceTimersByTime(3000); });
    expect(screen.getByText("3s")).toBeInTheDocument();
  });

  it("signing phase: shows Cancel button when onCancel is provided", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onCancel = jest.fn();
    open("signing", { onCancel });

    const cancelBtn = screen.getByRole("button", { name: /cancel/i });
    expect(cancelBtn).toBeInTheDocument();
    await user.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("signing phase: does not show Cancel button when onCancel is omitted", () => {
    open("signing");
    expect(screen.queryByRole("button", { name: /cancel/i })).not.toBeInTheDocument();
  });

  it("submitted phase: shows spinner, confirming timer, and no dismiss button", () => {
    open("submitted");

    expect(screen.getByText("Broadcasting Transaction…")).toBeInTheDocument();
    expect(screen.getByText(/waiting for on-chain confirmation/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /done|dismiss/i })).not.toBeInTheDocument();
    expect(screen.getByText("0s")).toBeInTheDocument();
  });

  it("submitted phase: timer ticks while broadcast is pending", () => {
    open("submitted");
    act(() => { jest.advanceTimersByTime(5000); });
    expect(screen.getByText("5s")).toBeInTheDocument();
  });

  it("confirmed phase: shows checkmark, Done button, and explorer link", () => {
    open("confirmed", { txHash: "abc123" });

    expect(screen.getByText("Transaction Confirmed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /done/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /view on stellar expert/i })).toBeInTheDocument();
  });

  it("legacy 'success' maps to confirmed phase", () => {
    open("success", { txHash: "deadbeef" });
    expect(screen.getByText("Transaction Confirmed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /done/i })).toBeInTheDocument();
  });

  it("legacy 'pending' maps to signing phase", () => {
    open("pending");
    expect(screen.getByText("Waiting for Wallet…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /done|dismiss/i })).not.toBeInTheDocument();
  });

  // ── Delayed wallet response ──────────────────────────────────────────────

  it("delayed wallet response: timer accumulates correctly before transitioning", () => {
    const { rerender } = render(
      <TransactionStatusModal isOpen status="signing" onClose={jest.fn()} />
    );

    // Simulate the user taking 8 seconds to approve their wallet
    act(() => { jest.advanceTimersByTime(8000); });
    expect(screen.getByText("8s")).toBeInTheDocument();

    // Wallet approved — transition to submitted
    rerender(<TransactionStatusModal isOpen status="submitted" onClose={jest.fn()} />);
    // Timer resets to 0 for the new phase
    expect(screen.getByText("0s")).toBeInTheDocument();
    expect(screen.getByText("Broadcasting Transaction…")).toBeInTheDocument();
  });

  // ── Rejected signing prompt ──────────────────────────────────────────────

  it("rejected signing: shows error phase with humanized rejection message", () => {
    open("error", { errorMessage: "User rejected the transaction" });

    expect(screen.getByText("Transaction Failed")).toBeInTheDocument();
    expect(screen.getByText("User rejected the transaction")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeInTheDocument();
    // No try-again button unless onRetry provided
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument();
  });

  it("rejected signing: Try Again button calls onRetry", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onRetry = jest.fn();
    open("error", { errorMessage: "User rejected the transaction", onRetry });

    const retryBtn = screen.getByRole("button", { name: /try again/i });
    expect(retryBtn).toBeInTheDocument();
    await user.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  // ── Delayed on-chain confirmation ────────────────────────────────────────

  it("delayed on-chain confirmation: submitted timer ticks for a long wait then resolves", () => {
    const { rerender } = render(
      <TransactionStatusModal isOpen status="submitted" onClose={jest.fn()} />
    );

    // Simulate a 30-second confirmation delay
    act(() => { jest.advanceTimersByTime(30_000); });
    expect(screen.getByText("30s")).toBeInTheDocument();
    expect(screen.getByText(/waiting for on-chain confirmation/i)).toBeInTheDocument();

    // Transaction finally confirmed
    rerender(
      <TransactionStatusModal isOpen status="confirmed" txHash="finaltxhash" onClose={jest.fn()} />
    );
    expect(screen.getByText("Transaction Confirmed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /done/i })).toBeInTheDocument();
    // No timer in confirmed state
    expect(screen.queryByText(/\ds$/)).not.toBeInTheDocument();
  });

  it("non-dismissable phases block Escape and do not trigger onClose", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onClose = jest.fn();

    for (const status of ["signing", "submitted", "pending"] as TxStatus[]) {
      render(<TransactionStatusModal isOpen status={status} onClose={onClose} />);
      await user.keyboard("{Escape}");
    }

    expect(onClose).not.toHaveBeenCalled();
    // cleanup between iterations
    document.body.innerHTML = "";
  });

  it("confirmed and error phases allow Escape to dismiss", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onClose1 = jest.fn();
    const onClose2 = jest.fn();

    render(<TransactionStatusModal isOpen status="confirmed" onClose={onClose1} />);
    await user.keyboard("{Escape}");
    expect(onClose1).toHaveBeenCalledTimes(1);

    document.body.innerHTML = "";

    render(<TransactionStatusModal isOpen status="error" onClose={onClose2} />);
    await user.keyboard("{Escape}");
    expect(onClose2).toHaveBeenCalledTimes(1);
  });
});
