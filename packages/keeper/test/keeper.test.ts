import { describe, expect, it } from "vitest";
import { LEDGERS_PER_DAY } from "@keepalive/scanner";
import { parseArgs, renderMarkdownReport } from "../src/cli.js";
import { encodePersistentKeyScVal, formatRestoreCommand } from "../src/footprint.js";
import { evaluatePolicyEligibility, type VaultPolicy } from "../src/vault-client.js";

const basePolicy: VaultPolicy = {
  id: 1n,
  owner: "GDSFBFLZFQBCZKUSZQPHSPAY3EKHYS3WE45RKWTBTZ3GKTBPENY67GT3",
  target: "CBIGVESTFAZ273AGFHAHIZND3SSOE3KJIMMJVHGS6BFQRONVBQ55EONL",
  extendTo: 2_500_000,
  minExtension: 1_000,
  maxExtension: 50_000,
  cooldownLedgers: 20,
  bountyPerRenew: 10_000_000n,
  budgetRemaining: 90_000_000n,
  lastRenewLedger: 6_456_415,
  hasRenewed: true,
  totalRenewals: 1,
  paused: false,
};

describe("@keepalive/keeper", () => {
  it("approves eligible unpaused funded off-cooldown policies that need TTL bump", () => {
    const res = evaluatePolicyEligibility(basePolicy, 6_456_500, 6_627_252);
    expect(res.eligible).toBe(true);
    expect(res.reasons).toEqual([]);
    expect(res.requiredExtensionLedgers).toBe(50_000);
  });

  it("blocks paused, underfunded, active-cooldown, and archived targets", () => {
    expect(
      evaluatePolicyEligibility({ ...basePolicy, paused: true }, 6_456_500, 6_627_252).eligible,
    ).toBe(false);
    expect(
      evaluatePolicyEligibility({ ...basePolicy, budgetRemaining: 5_000_000n }, 6_456_500, 6_627_252)
        .eligible,
    ).toBe(false);
    expect(
      evaluatePolicyEligibility(basePolicy, 6_456_420, 6_627_252).eligible,
    ).toBe(false);
    expect(
      evaluatePolicyEligibility(basePolicy, 6_700_000, 6_627_252).eligible,
    ).toBe(false);
  });

  it("encodes DemoKey::Entry(Symbol) and formats RestoreFootprintOp commands", () => {
    const scVal = encodePersistentKeyScVal({ type: "demo_entry", key: "price_feed" });
    expect(scVal.toXdr("base64").length).toBeGreaterThan(10);

    const cmd = formatRestoreCommand(
      "CBIGVESTFAZ273AGFHAHIZND3SSOE3KJIMMJVHGS6BFQRONVBQ55EONL",
      scVal.toXdr("base64"),
      "testnet",
    );
    expect(cmd).toContain("stellar contract restore");
    expect(cmd).toContain("--durability persistent");
  });

  it("parses CLI flags and renders Markdown audit tables", () => {
    const parsed = parseArgs(["watch", "--network", "testnet", "--dry-run", "--max-txs", "3"]);
    expect(parsed.command).toBe("watch");
    expect(parsed.flags.get("network")).toBe("testnet");
    expect(parsed.flags.get("dry-run")).toBe(true);
    expect(parsed.flags.get("max-txs")).toBe("3");

    const md = renderMarkdownReport(
      {
        schemaVersion: "1.0.0",
        generatedAt: "2026-12-26T17:37:29.157Z",
        network: "mainnet",
        networkPassphrase: "Public Global Stellar Network ; September 2015",
        rpcUrl: "https://mainnet.sorobanrpc.com",
        latestLedger: 66_203_034,
        ledgersPerDayEstimate: LEDGERS_PER_DAY,
        summary: {
          totalScanned: 1,
          healthy: 0,
          warning: 1,
          critical: 0,
          archived: 0,
          cap85ExternalRefs: 0,
        },
        contracts: [
          {
            name: "Blend v2 Backstop",
            category: "Lending",
            contractId: "CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7",
            executableKind: "WASM",
            wasmHash: "c1f4502a",
            isCap85ExternalRef: false,
            cap85OwnerContract: null,
            cap85Tag: null,
            instanceLiveUntilLedger: 66_694_951,
            codeLiveUntilLedger: 66_720_220,
            cap85RefLiveUntilLedger: null,
            effectiveLiveUntilLedger: 66_694_951,
            ledgersRemaining: 491_917,
            estimatedDaysRemaining: 28.47,
            riskTier: "WARNING",
          },
        ],
      },
      "0f0609088d612829",
    );
    expect(md).toContain("Blend v2 Backstop");
    expect(md).toContain("**WARNING**");
    expect(md).toContain("0f0609088d612829");
  });
});
