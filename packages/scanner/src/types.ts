export type RiskTier = "ARCHIVED" | "CRITICAL" | "WARNING" | "HEALTHY";

export type ExecutableKind = "WASM" | "STELLAR_ASSET" | "CAP85_EXTERNAL_REF" | "UNKNOWN";

export type NetworkName = "mainnet" | "testnet";

export interface WatchlistEntry {
  name: string;
  category: string;
  contractId: string;
  sourceUrl?: string;
}

export interface RentQuote {
  label: string;
  targetLedgersFromNow: number;
  estimatedDays: number;
  simulated: boolean;
  minResourceFeeStroops: string | null;
  minResourceFeeXlm: string | null;
  error?: string;
}

export interface ContractRentEstimate {
  contractId: string;
  quotes: RentQuote[];
}

export interface ContractHealthRecord {
  name: string;
  category: string;
  contractId: string;
  sourceUrl?: string;
  executableKind: ExecutableKind;
  wasmHash: string | null;
  isCap85ExternalRef: boolean;
  cap85OwnerContract: string | null;
  cap85Tag: string | null;
  instanceLiveUntilLedger: number | null;
  codeLiveUntilLedger: number | null;
  cap85RefLiveUntilLedger: number | null;
  effectiveLiveUntilLedger: number | null;
  ledgersRemaining: number | null;
  estimatedDaysRemaining: number | null;
  riskTier: RiskTier;
  rentQuotes?: RentQuote[];
  scanError?: string;
}

export interface ScanSummary {
  totalScanned: number;
  healthy: number;
  warning: number;
  critical: number;
  archived: number;
  cap85ExternalRefs: number;
}

export interface ScanReport {
  schemaVersion: "1.0.0";
  generatedAt: string;
  network: NetworkName;
  networkPassphrase: string;
  rpcUrl: string;
  latestLedger: number;
  ledgersPerDayEstimate: number;
  summary: ScanSummary;
  contracts: ContractHealthRecord[];
}

export interface EvidenceBundle {
  report: ScanReport;
  sha256: string;
}

export interface ScanOptions {
  network?: NetworkName;
  networkPassphrase?: string;
  chunkSize?: number;
  retries?: number;
  includeRentEstimates?: boolean;
  rentSourcePublicKey?: string;
}
