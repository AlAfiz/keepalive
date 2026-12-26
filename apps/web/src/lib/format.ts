import type { NetworkName, RiskTier } from "@keepalive/scanner";

export const MAX_TTL_DAYS = 180;
export const LEDGERS_PER_DAY = 17_280;

export function shortAddress(addr: string, head = 6, tail = 4): string {
  if (!addr || addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function stroopsToXlm(stroops: string | bigint | number): string {
  const val = typeof stroops === "bigint" ? stroops : BigInt(Math.trunc(Number(stroops)));
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  const text = frac.length > 0 ? `${whole}.${frac}` : `${whole}`;
  return neg ? `-${text}` : text;
}

export function xlmToStroops(xlm: string): bigint {
  const trimmed = xlm.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new Error("Invalid XLM amount (up to 7 decimal places)");
  }
  const [whole = "0", frac = ""] = trimmed.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString("en-US");
}

export function ttlProgressPercent(daysRemaining: number | null): number {
  if (daysRemaining === null || daysRemaining <= 0) return 0;
  return Math.min(100, Math.max(2, Math.round((daysRemaining / MAX_TTL_DAYS) * 100)));
}

export function explorerContractUrl(network: NetworkName, contractId: string): string {
  const base =
    network === "mainnet"
      ? "https://stellar.expert/explorer/public"
      : "https://stellar.expert/explorer/testnet";
  return `${base}/contract/${contractId}`;
}

export function explorerTxUrl(network: NetworkName, txHash: string): string {
  const base =
    network === "mainnet"
      ? "https://stellar.expert/explorer/public"
      : "https://stellar.expert/explorer/testnet";
  return `${base}/tx/${txHash}`;
}

export function riskBadgeClasses(tier: RiskTier): string {
  switch (tier) {
    case "ARCHIVED":
      return "bg-rose-500/20 text-rose-300 border-rose-500/40";
    case "CRITICAL":
      return "bg-rose-500/15 text-rose-300 border-rose-500/40";
    case "WARNING":
      return "bg-amber-500/15 text-amber-300 border-amber-500/40";
    case "HEALTHY":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
  }
}

export function riskBarClasses(tier: RiskTier): string {
  switch (tier) {
    case "ARCHIVED":
    case "CRITICAL":
      return "bg-rose-500";
    case "WARNING":
      return "bg-amber-400";
    case "HEALTHY":
      return "bg-emerald-400";
  }
}
