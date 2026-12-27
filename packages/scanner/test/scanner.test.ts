import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  LEDGERS_PER_DAY,
  buildContractCodeLedgerKey,
  buildExecutableRefLedgerKey,
  chunkArray,
  classifyRiskTier,
  createEvidenceBundle,
  ledgersToEstimatedDays,
  parseContractInstanceExecutable,
  parseWasmHashFromRefEntry,
  sanitizeRpcUrl,
  stroopsToXlm,
} from "../src/index.js";

// Official Stellar Docs Protocol 28 CAP-85 XDR test vectors from:
// https://developers.stellar.org/docs/build/guides/rpc/retrieve-contract-code#other-kinds-of-executable
const CAP85_INSTANCE_ENTRY_XDR =
  "AAAABgAAAAAAAAABeO4E2wFivtds7u37y2Xy0HlMh8Ar1/WoTXBmYNVC7aIAAAAUAAAAAQAAABMAAAACAAAAAXJK8/2q/UWGcdUQkxUXfrKpdTpThUV6cD6kUzW5JyvrAAAABnBvaW50cwAAAAAAAQAAAAEAAAAQAAAAAQAAAAEAAAAPAAAABUFkbWluAAAAAAAAEgAAAAAAAAAAyaFUfOoykNMuaBygBUFtra/yjRvfE334mZE6/raK0MM=";
const CAP85_REF_ENTRY_XDR =
  "AAAABgAAAAAAAAABckrz/ar9RYZx1RCTFRd+sql1OlOFRXpwPqRTNbknK+sAAAAWAAAABnBvaW50cwAAAAAAAQAAAA0AAAAgsUTAsByIhsFmXDUfTQzSggS2ICUpHP9rqvRDH1xVRes=";

describe("@keepalive/scanner", () => {
  it("converts ledgers to approximate days accurately", () => {
    expect(ledgersToEstimatedDays(0)).toBe(0);
    expect(ledgersToEstimatedDays(-100)).toBe(0);
    expect(ledgersToEstimatedDays(LEDGERS_PER_DAY)).toBe(1);
    expect(ledgersToEstimatedDays(30 * LEDGERS_PER_DAY)).toBe(30);
  });

  it("classifies archival risk tiers strictly at 0, 7d, and 30d boundaries", () => {
    expect(classifyRiskTier(null)).toBe("ARCHIVED");
    expect(classifyRiskTier(0)).toBe("ARCHIVED");
    expect(classifyRiskTier(-10)).toBe("ARCHIVED");
    expect(classifyRiskTier(6 * LEDGERS_PER_DAY)).toBe("CRITICAL");
    expect(classifyRiskTier(7 * LEDGERS_PER_DAY)).toBe("WARNING");
    expect(classifyRiskTier(29 * LEDGERS_PER_DAY)).toBe("WARNING");
    expect(classifyRiskTier(30 * LEDGERS_PER_DAY)).toBe("HEALTHY");
    expect(classifyRiskTier(180 * LEDGERS_PER_DAY)).toBe("HEALTHY");
  });

  it("chunks ledger key arrays safely", () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkArray([], 10)).toEqual([]);
    expect(() => chunkArray([1], 0)).toThrow();
  });

  it("parses Protocol 28 CAP-85 external executable reference and resolves Wasm hash", () => {
    const instanceData = xdr.LedgerEntryData.fromXdr(CAP85_INSTANCE_ENTRY_XDR, "base64");
    const parsed = parseContractInstanceExecutable(instanceData);

    expect(parsed.kind).toBe("CAP85_EXTERNAL_REF");
    expect(parsed.isCap85ExternalRef).toBe(true);
    expect(parsed.cap85Owner).not.toBeNull();
    expect(parsed.cap85OwnerAddress).toMatch(/^C[A-Z2-7]{55}$/);
    expect(parsed.cap85TagText).toBe("points");

    // Build executable ref ledger key and verify base64 serialization succeeds
    const refKey = buildExecutableRefLedgerKey(parsed.cap85Owner!, parsed.cap85Tag!);
    expect(refKey.toXdr("base64").length).toBeGreaterThan(20);

    // Resolve the Wasm hash from the CAP-85 reference entry vector
    const refData = xdr.LedgerEntryData.fromXdr(CAP85_REF_ENTRY_XDR, "base64");
    const wasmHash = parseWasmHashFromRefEntry(refData);
    expect(wasmHash).toMatch(/^[0-9a-f]{64}$/);

    // Build contractCode ledger key from the resolved hash
    const codeKey = buildContractCodeLedgerKey(wasmHash!);
    expect(codeKey.type).toBe("contractCode");
  });

  it("formats stroops to XLM accurately without floating-point loss", () => {
    expect(stroopsToXlm("0")).toBe("0");
    expect(stroopsToXlm("10000000")).toBe("1");
    expect(stroopsToXlm("12500000")).toBe("1.25");
    expect(stroopsToXlm("1")).toBe("0.0000001");
  });

  it("sanitizes RPC URLs by stripping query strings, credentials, and inline API keys", () => {
    expect(sanitizeRpcUrl("https://user:pass@rpc.example.com/v1?api_key=secret")).toBe(
      "https://rpc.example.com/v1",
    );
    expect(sanitizeRpcUrl("https://stellar.liquify.com/api=TEST_DUMMY_KEY_123/mainnet")).toBe(
      "https://stellar.liquify.com/api=[REDACTED]/mainnet",
    );
  });

  it("creates a reproducible SHA-256 evidence bundle", async () => {
    const bundle = await createEvidenceBundle({
      schemaVersion: "1.0.0",
      generatedAt: "2026-12-26T00:00:00.000Z",
      network: "testnet",
      networkPassphrase: "Test SDF Network ; September 2015",
      rpcUrl: "https://soroban-testnet.stellar.org",
      latestLedger: 6456421,
      ledgersPerDayEstimate: LEDGERS_PER_DAY,
      summary: {
        totalScanned: 0,
        healthy: 0,
        warning: 0,
        critical: 0,
        archived: 0,
        cap85ExternalRefs: 0,
      },
      contracts: [],
    });
    expect(bundle.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
