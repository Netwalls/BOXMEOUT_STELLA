"use client";
import { useState } from "react";
import { Bet, BetSide } from "@/lib/api";
import { buildSorobanInvocation, submitTransaction, i128, sym } from "@/lib/stellar";
import { UserRejectedError, isWalletRejection } from "@/lib/errors";
import { useWallet } from "@/hooks/useWallet";

export interface UsePlaceBetResult {
  placeBet: (side: BetSide, amount: bigint) => Promise<Bet>;
  isLoading: boolean;
  error: Error | null;
  /**
   * True when the last attempt failed because the user declined the wallet
   * prompt. Callers should keep the draft so the user can retry immediately.
   */
  wasRejected: boolean;
}

/**
 * Builds and submits the place_bet Soroban transaction for a given market.
 * Handles transaction building, fee bump, wallet signing, and submission to Stellar.
 * Returns the confirmed Bet object on success.
 *
 * #1693 — a declined wallet prompt is rethrown as `UserRejectedError` (from
 * `@/lib/errors`) carrying the wallet's reason, and flagged via `wasRejected`.
 * Nothing about the caller's draft is touched here.
 */
export function usePlaceBet(market_id: string, contractAddress: string): UsePlaceBetResult {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [wasRejected, setWasRejected] = useState(false);
  const { address, signTransaction, isNetworkMismatched } = useWallet();

  const placeBet = async (side: BetSide, amount: bigint): Promise<Bet> => {
    if (!address) {
      throw new Error("Wallet not connected");
    }
    if (isNetworkMismatched) {
      throw new Error("Wallet is connected to the wrong network");
    }

    setIsLoading(true);
    setError(null);
    setWasRejected(false);

    try {
      const xdr = await buildSorobanInvocation({
        contractId: contractAddress,
        method: "place_bet",
        args: await Promise.all([sym(side), i128(amount)]),
        signerAddress: address,
      });

      const signedXdr = await signTransaction(xdr);

      const result = await submitTransaction(signedXdr);

      return {
        id: result.txHash,
        marketId: market_id,
        bettor: address,
        side,
        amount: amount.toString(),
        placedAt: new Date().toISOString(),
        claimed: false,
        payout: null,
      };
    } catch (err) {
      const rejected = isWalletRejection(err);
      let error: Error;
      if (rejected) {
        const reason = err instanceof Error && err.message ? err.message : undefined;
        error = new UserRejectedError(reason ?? "You declined the request in your wallet");
      } else {
        error = err instanceof Error ? err : new Error("Unknown error");
      }
      setWasRejected(rejected);
      setError(error);
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  return { placeBet, isLoading, error, wasRejected };
}
