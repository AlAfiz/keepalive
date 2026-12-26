import { Address, Contract, Networks, rpc, xdr } from "@stellar/stellar-sdk";
import { sanitizeRpcUrl } from "./export.js";
import { estimateExtendRentForContract } from "./rent.js";
import type {
  ContractHealthRecord,
  ExecutableKind,
  NetworkName,
  RiskTier,
  ScanOptions,
  ScanReport,
  WatchlistEntry,
} from "./types.js";

/** Approximate Stellar ledger close cadence (~5s/ledger -> 17,280 ledgers/day). */
export const LEDGERS_PER_DAY = 17_280;

export const CRITICAL_DAYS_THRESHOLD = 7;
export const WARNING_DAYS_THRESHOLD = 30;

export interface ParsedExecutable {
  kind: ExecutableKind;
  wasmHash: string | null;
  isCap85ExternalRef: boolean;
  cap85Owner: xdr.ScAddress | null;
  cap85OwnerAddress: string | null;
  cap85Tag: xdr.XdrString | null;
  cap85TagText: string | null;
}

/** Converts remaining ledgers into an approximate day count using ~5s/ledger. */
export function ledgersToEstimatedDays(ledgersRemaining: number): number {
  if (ledgersRemaining <= 0) return 0;
  return Number((ledgersRemaining / LEDGERS_PER_DAY).toFixed(2));
}

/** Classifies archival risk from effective remaining ledgers (min across instance, code, CAP-85 ref). */
export function classifyRiskTier(ledgersRemaining: number | null): RiskTier {
  if (ledgersRemaining === null || ledgersRemaining <= 0) {
    return "ARCHIVED";
  }
  const days = ledgersRemaining / LEDGERS_PER_DAY;
  if (days < CRITICAL_DAYS_THRESHOLD) {
    return "CRITICAL";
  }
  if (days < WARNING_DAYS_THRESHOLD) {
    return "WARNING";
  }
  return "HEALTHY";
}

/** Splits an array into fixed-size chunks for safe `getLedgerEntries` RPC batching. */
export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (chunkSize <= 0) {
    throw new Error("chunkSize must be greater than 0");
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Inspects a decoded `LedgerEntryData` for a contract instance and extracts its executable kind:
 * - Standard Wasm (`contractExecutableWasm`)
 * - Built-in Stellar Asset Contract (`contractExecutableStellarAsset`)
 * - Protocol 28 CAP-85 External Executable Reference (`contractExecutableExternalRef`)
 */
export function parseContractInstanceExecutable(
  entryData: xdr.LedgerEntryData,
): ParsedExecutable {
  if (entryData.type !== "contractData") {
    return {
      kind: "UNKNOWN",
      wasmHash: null,
      isCap85ExternalRef: false,
      cap85Owner: null,
      cap85OwnerAddress: null,
      cap85Tag: null,
      cap85TagText: null,
    };
  }

  const scVal = entryData.contractData.val;
  if (scVal.type !== "scvContractInstance") {
    return {
      kind: "UNKNOWN",
      wasmHash: null,
      isCap85ExternalRef: false,
      cap85Owner: null,
      cap85OwnerAddress: null,
      cap85Tag: null,
      cap85TagText: null,
    };
  }

  const executable = scVal.instance.executable;
  switch (executable.type) {
    case "contractExecutableWasm":
      return {
        kind: "WASM",
        wasmHash: bytesToHex(executable.wasmHash.value),
        isCap85ExternalRef: false,
        cap85Owner: null,
        cap85OwnerAddress: null,
        cap85Tag: null,
        cap85TagText: null,
      };
    case "contractExecutableStellarAsset":
      return {
        kind: "STELLAR_ASSET",
        wasmHash: null,
        isCap85ExternalRef: false,
        cap85Owner: null,
        cap85OwnerAddress: null,
        cap85Tag: null,
        cap85TagText: null,
      };
    case "contractExecutableExternalRef": {
      const ref = executable.externalRef;
      let ownerAddr: string | null = null;
      try {
        ownerAddr = Address.fromScAddress(ref.executableOwner).toString();
      } catch {
        ownerAddr = null;
      }
      return {
        kind: "CAP85_EXTERNAL_REF",
        wasmHash: null,
        isCap85ExternalRef: true,
        cap85Owner: ref.executableOwner,
        cap85OwnerAddress: ownerAddr,
        cap85Tag: ref.tag,
        cap85TagText: ref.tag.toString(),
      };
    }
    default:
      return {
        kind: "UNKNOWN",
        wasmHash: null,
        isCap85ExternalRef: false,
        cap85Owner: null,
        cap85OwnerAddress: null,
        cap85Tag: null,
        cap85TagText: null,
      };
  }
}

/** Builds the persistent `LedgerKey` for a CAP-85 external executable reference entry. */
export function buildExecutableRefLedgerKey(
  owner: xdr.ScAddress,
  tag: xdr.XdrString,
): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: owner,
      key: xdr.ScVal.scvExecutableTag(tag),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** Extracts the 32-byte Wasm hash (hex) from a resolved CAP-85 executable reference `LedgerEntryData`. */
export function parseWasmHashFromRefEntry(entryData: xdr.LedgerEntryData): string | null {
  if (entryData.type !== "contractData") return null;
  const val = entryData.contractData.val;
  if (val.type !== "scvBytes") return null;
  return bytesToHex(val.bytes.value);
}

/** Builds a `LedgerKey.contractCode` from a hex-encoded 32-byte Wasm hash. */
export function buildContractCodeLedgerKey(wasmHashHex: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({
      hash: hexToBytes(wasmHashHex),
    }),
  );
}

async function withRetry<T>(fn: () => Promise<T>, retries: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        const delayMs = 300 * 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

/** Fetches ledger entries in safe RPC batches with exponential backoff on transient failures. */
export async function fetchLedgerEntriesBatched(
  server: rpc.Server,
  keys: readonly xdr.LedgerKey[],
  chunkSize = 25,
  retries = 3,
): Promise<Map<string, rpc.Api.LedgerEntryResult>> {
  const resultMap = new Map<string, rpc.Api.LedgerEntryResult>();
  if (keys.length === 0) return resultMap;

  const chunks = chunkArray(keys, chunkSize);
  for (const chunk of chunks) {
    const response = await withRetry(() => server.getLedgerEntries(...chunk), retries);
    for (const entry of response.entries ?? []) {
      resultMap.set(entry.key.toXdr("base64"), entry);
    }
  }
  return resultMap;
}

function normalizeTargets(targets: readonly (string | WatchlistEntry)[]): WatchlistEntry[] {
  return targets.map((t) =>
    typeof t === "string"
      ? { name: `${t.slice(0, 6)}...${t.slice(-4)}`, category: "Custom", contractId: t }
      : t,
  );
}

/**
 * Scans a list of Soroban contracts live via Stellar RPC (`getLatestLedger` + `getLedgerEntries`),
 * resolving contract instance TTL, Wasm code TTL, and Protocol 28 CAP-85 executable reference TTLs.
 */
export async function scanContracts(
  rpcUrl: string,
  targets: readonly (string | WatchlistEntry)[],
  options: ScanOptions = {},
): Promise<ScanReport> {
  const network: NetworkName = options.network ?? "mainnet";
  const networkPassphrase =
    options.networkPassphrase ??
    (network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET);
  const chunkSize = options.chunkSize ?? 25;
  const retries = options.retries ?? 3;

  const server = new rpc.Server(rpcUrl);
  const latestLedgerResp = await withRetry(() => server.getLatestLedger(), retries);
  const latestLedger = latestLedgerResp.sequence;

  const normalized = normalizeTargets(targets);

  // Step 1: Build contract instance ledger keys and fetch in batches.
  const instanceKeyByContract = new Map<string, { key: xdr.LedgerKey; b64: string }>();
  const invalidErrors = new Map<string, string>();

  for (const item of normalized) {
    try {
      const key = new Contract(item.contractId).getFootprint();
      instanceKeyByContract.set(item.contractId, { key, b64: key.toXdr("base64") });
    } catch (err) {
      invalidErrors.set(
        item.contractId,
        err instanceof Error ? err.message : "Invalid contract ID",
      );
    }
  }

  const instanceEntries = await fetchLedgerEntriesBatched(
    server,
    Array.from(instanceKeyByContract.values(), (v) => v.key),
    chunkSize,
    retries,
  );

  // Step 2: Parse executables and collect CAP-85 reference keys + direct Wasm code keys.
  const parsedByContract = new Map<string, ParsedExecutable>();
  const refKeyByContract = new Map<string, { key: xdr.LedgerKey; b64: string }>();
  const wasmHashByContract = new Map<string, string>();
  const uniqueCodeKeys = new Map<string, xdr.LedgerKey>();

  for (const item of normalized) {
    const instRef = instanceKeyByContract.get(item.contractId);
    if (!instRef) continue;
    const entry = instanceEntries.get(instRef.b64);
    if (!entry) continue;

    const parsed = parseContractInstanceExecutable(entry.val);
    parsedByContract.set(item.contractId, parsed);

    if (parsed.kind === "WASM" && parsed.wasmHash) {
      wasmHashByContract.set(item.contractId, parsed.wasmHash);
      if (!uniqueCodeKeys.has(parsed.wasmHash)) {
        uniqueCodeKeys.set(parsed.wasmHash, buildContractCodeLedgerKey(parsed.wasmHash));
      }
    } else if (parsed.isCap85ExternalRef && parsed.cap85Owner && parsed.cap85Tag) {
      const refKey = buildExecutableRefLedgerKey(parsed.cap85Owner, parsed.cap85Tag);
      refKeyByContract.set(item.contractId, { key: refKey, b64: refKey.toXdr("base64") });
    }
  }

  // Step 3: Fetch CAP-85 executable reference entries (if any) and resolve their Wasm hashes.
  const refEntries = await fetchLedgerEntriesBatched(
    server,
    Array.from(refKeyByContract.values(), (v) => v.key),
    chunkSize,
    retries,
  );

  for (const [contractId, refInfo] of refKeyByContract.entries()) {
    const refEntry = refEntries.get(refInfo.b64);
    if (!refEntry) continue;
    const resolvedHash = parseWasmHashFromRefEntry(refEntry.val);
    if (resolvedHash) {
      wasmHashByContract.set(contractId, resolvedHash);
      if (!uniqueCodeKeys.has(resolvedHash)) {
        uniqueCodeKeys.set(resolvedHash, buildContractCodeLedgerKey(resolvedHash));
      }
    }
  }

  // Step 4: Fetch all unique Wasm contractCode entries in batches.
  const codeKeyB64ByHash = new Map<string, string>();
  for (const [hash, key] of uniqueCodeKeys.entries()) {
    codeKeyB64ByHash.set(hash, key.toXdr("base64"));
  }
  const codeEntries = await fetchLedgerEntriesBatched(
    server,
    Array.from(uniqueCodeKeys.values()),
    chunkSize,
    retries,
  );

  // Step 5: Assemble health records + optional live simulateTransaction rent quotes.
  const records: ContractHealthRecord[] = [];

  for (const item of normalized) {
    const invalidMsg = invalidErrors.get(item.contractId);
    if (invalidMsg) {
      records.push({
        name: item.name,
        category: item.category,
        contractId: item.contractId,
        sourceUrl: item.sourceUrl,
        executableKind: "UNKNOWN",
        wasmHash: null,
        isCap85ExternalRef: false,
        cap85OwnerContract: null,
        cap85Tag: null,
        instanceLiveUntilLedger: null,
        codeLiveUntilLedger: null,
        cap85RefLiveUntilLedger: null,
        effectiveLiveUntilLedger: null,
        ledgersRemaining: null,
        estimatedDaysRemaining: null,
        riskTier: "ARCHIVED",
        scanError: invalidMsg,
      });
      continue;
    }

    const instRef = instanceKeyByContract.get(item.contractId);
    const instEntry = instRef ? instanceEntries.get(instRef.b64) : undefined;
    const parsed = parsedByContract.get(item.contractId);

    if (!instEntry || !parsed) {
      records.push({
        name: item.name,
        category: item.category,
        contractId: item.contractId,
        sourceUrl: item.sourceUrl,
        executableKind: "UNKNOWN",
        wasmHash: null,
        isCap85ExternalRef: false,
        cap85OwnerContract: null,
        cap85Tag: null,
        instanceLiveUntilLedger: null,
        codeLiveUntilLedger: null,
        cap85RefLiveUntilLedger: null,
        effectiveLiveUntilLedger: null,
        ledgersRemaining: null,
        estimatedDaysRemaining: null,
        riskTier: "ARCHIVED",
      });
      continue;
    }

    const instanceLiveUntil = instEntry.liveUntilLedgerSeq ?? null;
    const refInfo = refKeyByContract.get(item.contractId);
    const refEntry = refInfo ? refEntries.get(refInfo.b64) : undefined;
    const cap85RefLiveUntil = parsed.isCap85ExternalRef
      ? (refEntry?.liveUntilLedgerSeq ?? null)
      : null;

    const wasmHash = wasmHashByContract.get(item.contractId) ?? null;
    const codeB64 = wasmHash ? codeKeyB64ByHash.get(wasmHash) : undefined;
    const codeEntry = codeB64 ? codeEntries.get(codeB64) : undefined;
    const codeLiveUntil =
      parsed.kind === "STELLAR_ASSET" ? null : (codeEntry?.liveUntilLedgerSeq ?? null);

    // Effective liveUntilLedger is the earliest expiration among required entries:
    // if instance, code, or CAP-85 ref is archived (null or <= latestLedger), contract is archived.
    let effectiveLiveUntil: number | null = instanceLiveUntil;
    if (parsed.kind === "WASM") {
      if (codeLiveUntil === null || effectiveLiveUntil === null) {
        effectiveLiveUntil = null;
      } else {
        effectiveLiveUntil = Math.min(effectiveLiveUntil, codeLiveUntil);
      }
    } else if (parsed.isCap85ExternalRef) {
      if (cap85RefLiveUntil === null || codeLiveUntil === null || effectiveLiveUntil === null) {
        effectiveLiveUntil = null;
      } else {
        effectiveLiveUntil = Math.min(effectiveLiveUntil, cap85RefLiveUntil, codeLiveUntil);
      }
    }

    const ledgersRemaining =
      effectiveLiveUntil !== null ? Math.max(0, effectiveLiveUntil - latestLedger) : null;
    const estimatedDaysRemaining =
      ledgersRemaining !== null ? ledgersToEstimatedDays(ledgersRemaining) : null;
    const riskTier = classifyRiskTier(ledgersRemaining);

    let rentQuotes;
    if (options.includeRentEstimates && riskTier !== "ARCHIVED") {
      const footprintKeys: xdr.LedgerKey[] = [instEntry.key];
      if (refEntry) footprintKeys.push(refEntry.key);
      if (codeEntry) footprintKeys.push(codeEntry.key);

      rentQuotes = await estimateExtendRentForContract(
        server,
        footprintKeys,
        networkPassphrase,
        options.rentSourcePublicKey,
      );
    }

    records.push({
      name: item.name,
      category: item.category,
      contractId: item.contractId,
      sourceUrl: item.sourceUrl,
      executableKind: parsed.kind,
      wasmHash,
      isCap85ExternalRef: parsed.isCap85ExternalRef,
      cap85OwnerContract: parsed.cap85OwnerAddress,
      cap85Tag: parsed.cap85TagText,
      instanceLiveUntilLedger: instanceLiveUntil,
      codeLiveUntilLedger: codeLiveUntil,
      cap85RefLiveUntilLedger: cap85RefLiveUntil,
      effectiveLiveUntilLedger: effectiveLiveUntil,
      ledgersRemaining,
      estimatedDaysRemaining,
      riskTier,
      rentQuotes,
    });
  }

  const summary = {
    totalScanned: records.length,
    healthy: records.filter((r) => r.riskTier === "HEALTHY").length,
    warning: records.filter((r) => r.riskTier === "WARNING").length,
    critical: records.filter((r) => r.riskTier === "CRITICAL").length,
    archived: records.filter((r) => r.riskTier === "ARCHIVED").length,
    cap85ExternalRefs: records.filter((r) => r.isCap85ExternalRef).length,
  };

  return {
    schemaVersion: "1.0.0",
    generatedAt: new Date().toISOString(),
    network,
    networkPassphrase,
    rpcUrl: sanitizeRpcUrl(rpcUrl),
    latestLedger,
    ledgersPerDayEstimate: LEDGERS_PER_DAY,
    summary,
    contracts: records,
  };
}
