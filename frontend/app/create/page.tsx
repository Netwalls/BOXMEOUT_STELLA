"use client";

import { useRouter } from "next/navigation";
import { useWallet } from "@/hooks/useWallet";
import { useCreateMarket } from "@/hooks/useCreateMarket";
import { useToast } from "@/components/ToastProvider";
import { CreateMarketForm, CreateMarketFormData } from "@/components/CreateMarketForm";
import { WalletConnectButton } from "@/components/WalletConnectButton";

export default function CreateMarketPage(): JSX.Element {
  const router = useRouter();
  const { isConnected, address } = useWallet();
  const { createMarket } = useCreateMarket();
  const { addToast } = useToast();

  if (!isConnected) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
        <p className="text-gray-400">Connect your wallet to create a market.</p>
        <WalletConnectButton onConnected={() => {}} />
      </div>
    );
  }

  /**
   * Runs only after the user confirms the pre-submission review (#1698); this
   * is the step that opens the wallet. Returns false on failure so the form
   * keeps the draft and the review open for another attempt.
   */
  async function handleSubmit(data: CreateMarketFormData): Promise<boolean> {
    try {
      const marketId = await createMarket(data);
      addToast("Market created successfully!", "success");
      router.push(`/markets/${marketId}`);
      return true;
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to create market.", "error");
      return false;
    }
  }

  return (
    <div className="max-w-2xl mx-auto py-10 px-4 space-y-6">
      <h1 className="text-2xl font-bold text-white">Create Market</h1>
      <p className="text-sm text-gray-400">
        Fill in the details, then review a summary before your wallet opens to sign.
      </p>
      {/* Drafts are kept per account, so switching wallets surfaces that account's draft. */}
      <CreateMarketForm onSubmit={handleSubmit} draftKey={address ?? null} />
    </div>
  );
}
