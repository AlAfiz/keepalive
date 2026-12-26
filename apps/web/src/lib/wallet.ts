import { Networks, StellarWalletsKit } from "@stellar-wallets-kit/kit";
import { VarialModule } from "@stellar-wallets-kit/kit/modules/varial";
import { AlbedoModule } from "@stellar-wallets-kit/kit/modules/albedo";
import { xBullModule } from "@stellar-wallets-kit/kit/modules/xbull";

let initialized = false;

export function ensureWalletKitInit(): void {
  if (initialized) return;
  StellarWalletsKit.init({
    network: Networks.TESTNET,
    modules: [new VarialModule(), new AlbedoModule(), new xBullModule()],
  });
  initialized = true;
}

export async function connectWallet(): Promise<string> {
  ensureWalletKitInit();
  try {
    const { address } = await StellarWalletsKit.authModal();
    if (!address) {
      throw new Error("No wallet address returned. Ensure Varial (formerly Freighter) or another Stellar wallet is unlocked.");
    }
    return address;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Wallet connection cancelled or unavailable (${msg}). Install Varial (formerly Freighter) or Albedo to sign Testnet transactions.`,
    );
  }
}

export async function disconnectWallet(): Promise<void> {
  if (!initialized) return;
  try {
    await StellarWalletsKit.disconnect();
  } catch {
    // Ignore disconnect errors when no session is active.
  }
}

export async function signWithWallet(
  unsignedXdr: string,
  address: string,
  networkPassphrase: string,
): Promise<string> {
  ensureWalletKitInit();
  const { signedTxXdr } = await StellarWalletsKit.signTransaction(unsignedXdr, {
    address,
    networkPassphrase,
  });
  return signedTxXdr;
}
