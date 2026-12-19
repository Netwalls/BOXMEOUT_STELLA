import { act, renderHook } from "@testing-library/react";
import { usePlaceBet } from "@/hooks/usePlaceBet";
import { useWallet } from "@/hooks/useWallet";
import * as stellar from "@/lib/stellar";
import { UserRejectedError, isWalletRejection } from "@/lib/errors";

jest.mock("@/hooks/useWallet");
jest.mock("@/lib/stellar");

const mockUseWallet = useWallet as jest.Mock;
const mockBuild = stellar.buildSorobanInvocation as jest.Mock;
const mockSubmit = stellar.submitTransaction as jest.Mock;

/** Mimics the wallet hook's own error class, which is distinct from lib/errors'. */
class WalletKitRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserRejectedError";
  }
}

function setup(signTransaction: jest.Mock) {
  mockUseWallet.mockReturnValue({ address: "GADDR", isNetworkMismatched: false, signTransaction });
  mockBuild.mockResolvedValue("unsigned-xdr");
  (stellar.sym as jest.Mock).mockResolvedValue("sym");
  (stellar.i128 as jest.Mock).mockResolvedValue("i128");
  return renderHook(() => usePlaceBet("market-1", "CCONTRACT"));
}

beforeEach(() => jest.clearAllMocks());

describe("isWalletRejection", () => {
  it("recognizes rejection errors by class, name or known messages", () => {
    expect(isWalletRejection(new UserRejectedError())).toBe(true);
    expect(isWalletRejection(new WalletKitRejectedError("anything"))).toBe(true);
    expect(isWalletRejection(new Error("User declined access"))).toBe(true);
    expect(isWalletRejection(new Error("Request rejected"))).toBe(true);
  });

  it("does not treat genuine failures as rejections", () => {
    expect(isWalletRejection(new Error("Transaction simulation failed"))).toBe(false);
    expect(isWalletRejection("User declined")).toBe(false);
    expect(isWalletRejection(null)).toBe(false);
  });
});

describe("usePlaceBet wallet rejection (#1693)", () => {
  it("rethrows a decline as UserRejectedError with the wallet's reason and flags it", async () => {
    const { result } = setup(jest.fn().mockRejectedValue(new WalletKitRejectedError("User declined access")));

    let thrown: unknown;
    await act(async () => {
      try {
        await result.current.placeBet("FighterA", BigInt(10));
      } catch (e) {
        thrown = e;
      }
    });

    expect(thrown).toBeInstanceOf(UserRejectedError);
    expect((thrown as Error).message).toBe("User declined access");
    expect(result.current.wasRejected).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("does not flag genuine failures as rejections", async () => {
    const { result } = setup(jest.fn().mockResolvedValue("signed"));
    mockSubmit.mockRejectedValue(new Error("tx_bad_seq"));

    await act(async () => {
      await result.current.placeBet("FighterA", BigInt(10)).catch(() => undefined);
    });

    expect(result.current.wasRejected).toBe(false);
    expect(result.current.error?.message).toBe("tx_bad_seq");
  });

  it("resets the rejection flag on a successful retry", async () => {
    const sign = jest
      .fn()
      .mockRejectedValueOnce(new Error("User rejected the transaction"))
      .mockResolvedValueOnce("signed");
    mockSubmit.mockResolvedValue({ txHash: "abc" });
    const { result } = setup(sign);

    await act(async () => {
      await result.current.placeBet("FighterB", BigInt(10)).catch(() => undefined);
    });
    expect(result.current.wasRejected).toBe(true);

    let bet: { id: string } | undefined;
    await act(async () => {
      bet = await result.current.placeBet("FighterB", BigInt(10));
    });
    expect(bet?.id).toBe("abc");
    expect(result.current.wasRejected).toBe(false);
    expect(result.current.error).toBeNull();
  });
});
