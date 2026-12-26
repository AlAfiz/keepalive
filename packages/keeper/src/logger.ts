import type { NetworkName } from "@keepalive/scanner";

export function explorerBaseUrl(network: NetworkName): string {
  return network === "mainnet"
    ? "https://stellar.expert/explorer/public"
    : "https://stellar.expert/explorer/testnet";
}

export function explorerTxUrl(network: NetworkName, txHash: string): string {
  return `${explorerBaseUrl(network)}/tx/${txHash}`;
}

export function explorerContractUrl(network: NetworkName, contractId: string): string {
  return `${explorerBaseUrl(network)}/contract/${contractId}`;
}

export function shortAddress(addr: string, head = 6, tail = 4): string {
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function logInfo(scope: string, message: string, fields?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const suffix = fields ? ` ${JSON.stringify(fields)}` : "";
  console.log(`[${ts}] [INFO] [${scope}] ${message}${suffix}`);
}

export function logWarn(scope: string, message: string, fields?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const suffix = fields ? ` ${JSON.stringify(fields)}` : "";
  console.warn(`[${ts}] [WARN] [${scope}] ${message}${suffix}`);
}

export function logError(scope: string, message: string, fields?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const suffix = fields ? ` ${JSON.stringify(fields)}` : "";
  console.error(`[${ts}] [ERROR] [${scope}] ${message}${suffix}`);
}
