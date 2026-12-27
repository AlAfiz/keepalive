#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, Networks, rpc } from "@stellar/stellar-sdk";
import {
  exportEvidenceBundle,
  scanContracts,
  stroopsToXlm,
  type EvidenceBundle,
  type NetworkName,
  type ScanReport,
  type WatchlistEntry,
} from "@keepalive/scanner";
import { planAndExtendPersistentKeys, type PersistentKeySpec } from "./footprint.js";
import { explorerContractUrl, logError, logInfo, logWarn, shortAddress } from "./logger.js";
import {
  evaluatePolicyEligibility,
  getVaultPolicy,
  listVaultPolicies,
  simulateRenew,
  submitRenew,
} from "./vault-client.js";

const DEFAULT_MAINNET_RPC = "https://mainnet.sorobanrpc.com";
const DEFAULT_TESTNET_RPC = "https://soroban-testnet.stellar.org";

export function parseArgs(argv: string[]): { command: string; flags: Map<string, string | boolean> } {
  const [command = "help", ...rest] = argv;
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (token === "--help" || token === "-h") {
      flags.set("help", true);
      continue;
    }
    if (token.startsWith("--")) {
      const name = token.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(name, next);
        i++;
      } else {
        flags.set(name, true);
      }
    }
  }
  return { command, flags };
}

function getNetworkConfig(networkRaw: string | boolean | undefined, rpcFlag?: string | boolean) {
  const network: NetworkName = networkRaw === "mainnet" ? "mainnet" : "testnet";
  const rpcUrl =
    typeof rpcFlag === "string"
      ? rpcFlag
      : network === "mainnet"
        ? (process.env.STELLAR_MAINNET_RPC_URL ?? DEFAULT_MAINNET_RPC)
        : (process.env.STELLAR_TESTNET_RPC_URL ?? DEFAULT_TESTNET_RPC);
  const passphrase = network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;
  return { network, rpcUrl, passphrase };
}

function loadKeeperKeypairFromEnv(): Keypair {
  const secret = process.env.KEEPALIVE_KEEPER_SECRET?.trim();
  if (!secret) {
    throw new Error(
      "Missing KEEPALIVE_KEEPER_SECRET environment variable. Secret keys are never accepted as CLI flags.",
    );
  }
  return Keypair.fromSecret(secret);
}

/** Renders a clean Markdown summary table from a `ScanReport` or `EvidenceBundle`. */
export function renderMarkdownReport(report: ScanReport, sha256?: string): string {
  const lines: string[] = [];
  lines.push(`# KeepAlive State-Archival Audit (${report.network.toUpperCase()})`);
  lines.push("");
  lines.push(`- **Generated:** \`${report.generatedAt}\``);
  lines.push(`- **RPC Endpoint:** \`${report.rpcUrl}\``);
  lines.push(`- **Latest Ledger:** \`#${report.latestLedger.toLocaleString("en-US")}\``);
  lines.push(
    `- **Summary:** ${report.summary.totalScanned} scanned | Healthy: ${report.summary.healthy} | Warning: ${report.summary.warning} | Critical: ${report.summary.critical} | Archived: ${report.summary.archived} | CAP-85 External Refs: ${report.summary.cap85ExternalRefs}`,
  );
  if (sha256) {
    lines.push(`- **Evidence SHA-256:** \`${sha256}\``);
  }
  lines.push("");
  lines.push(
    "| Contract | ID | Kind | Instance TTL | Code TTL | Est. Days Left | Risk | +30d / +90d Rent (XLM) |",
  );
  lines.push("| --- | --- | --- | ---: | ---: | ---: | --- | --- |");

  for (const c of report.contracts) {
    const link = `[${shortAddress(c.contractId)}](${explorerContractUrl(report.network, c.contractId)})`;
    const inst = c.instanceLiveUntilLedger !== null ? `#${c.instanceLiveUntilLedger}` : "ARCHIVED";
    const code =
      c.executableKind === "STELLAR_ASSET"
        ? "Built-in SAC"
        : c.codeLiveUntilLedger !== null
          ? `#${c.codeLiveUntilLedger}`
          : "ARCHIVED";
    const days = c.estimatedDaysRemaining !== null ? `${c.estimatedDaysRemaining.toFixed(1)}d` : "0d";
    const q30 = c.rentQuotes?.find((q) => q.label === "+30d")?.minResourceFeeXlm ?? "—";
    const q90 = c.rentQuotes?.find((q) => q.label === "+90d")?.minResourceFeeXlm ?? "—";
    lines.push(
      `| ${c.name} | ${link} | ${c.executableKind} | ${inst} | ${code} | ${days} | **${c.riskTier}** | ${q30} / ${q90} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function renderAsciiTable(report: ScanReport): string {
  const header = [
    "Contract".padEnd(26),
    "ID".padEnd(15),
    "Kind".padEnd(14),
    "Est.Days".padStart(9),
    "Risk".padEnd(10),
    "Effective TTL",
  ].join(" | ");
  const divider = "-".repeat(header.length);
  const rows = report.contracts.map((c) => {
    const days = c.estimatedDaysRemaining !== null ? `${c.estimatedDaysRemaining.toFixed(1)}d` : "0.0d";
    const ttl = c.effectiveLiveUntilLedger !== null ? `#${c.effectiveLiveUntilLedger}` : "ARCHIVED";
    return [
      c.name.slice(0, 26).padEnd(26),
      shortAddress(c.contractId).padEnd(15),
      c.executableKind.slice(0, 14).padEnd(14),
      days.padStart(9),
      c.riskTier.padEnd(10),
      ttl,
    ].join(" | ");
  });
  return [header, divider, ...rows].join("\n");
}

function printHelp(): void {
  console.log(`
KeepAlive (TTLGuard) CLI — Stellar Protocol 30 State-Archival Scanner & Keeper Bot

Usage:
  keepalive scan        --network <mainnet|testnet> [--watchlist file | --contracts C1,C2] [--out file.json] [--rent]
  keepalive watch       --network <testnet|mainnet> --vault <C...> [--interval 30] [--dry-run] [--max-txs N] [--once]
  keepalive renew       --policy <id> --vault <C...> --network <testnet|mainnet> [--dry-run]
  keepalive extend-keys --contract <C...> --keys <keys.json> --extend-to <ledgers> --network <testnet|mainnet> [--submit]
  keepalive report      --input <evidence/mainnet-scan.json>

Security:
  Keeper secret keys are loaded ONLY from KEEPALIVE_KEEPER_SECRET in the environment.
  Never pass secret keys as CLI flags.
`);
}

async function handleScan(flags: Map<string, string | boolean>): Promise<void> {
  const { network, rpcUrl, passphrase } = getNetworkConfig(flags.get("network"), flags.get("rpc"));
  const contractsFlag = flags.get("contracts");
  const watchlistFlag = flags.get("watchlist");
  const outFlag = flags.get("out");
  const includeRent = Boolean(flags.get("rent"));

  let targets: (string | WatchlistEntry)[];
  if (typeof contractsFlag === "string") {
    targets = contractsFlag
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  } else {
    const file =
      typeof watchlistFlag === "string"
        ? resolve(watchlistFlag)
        : resolve("packages/scanner/watchlist.mainnet.json");
    const raw = await readFile(file, "utf8");
    targets = JSON.parse(raw) as WatchlistEntry[];
  }

  logInfo("scan", `Scanning ${targets.length} contract(s) on ${network}`, { rpcUrl });
  const report = await scanContracts(rpcUrl, targets, {
    network,
    networkPassphrase: passphrase,
    includeRentEstimates: includeRent,
  });

  console.log(`\nLatest ${network.toUpperCase()} Ledger: #${report.latestLedger}`);
  console.log(renderAsciiTable(report));
  console.log(
    `\nSummary: total=${report.summary.totalScanned} healthy=${report.summary.healthy} warning=${report.summary.warning} critical=${report.summary.critical} archived=${report.summary.archived} cap85=${report.summary.cap85ExternalRefs}\n`,
  );

  if (typeof outFlag === "string") {
    const bundle = await exportEvidenceBundle(report, resolve(outFlag));
    logInfo("scan", `Exported evidence bundle`, { outPath: outFlag, sha256: bundle.sha256 });
  }
}

async function handleRenew(flags: Map<string, string | boolean>): Promise<void> {
  const { network, rpcUrl, passphrase } = getNetworkConfig(flags.get("network"), flags.get("rpc"));
  const vaultId = flags.get("vault") ?? process.env.KEEPALIVE_VAULT_CONTRACT_ID;
  const policyFlag = flags.get("policy");
  const dryRun = Boolean(flags.get("dry-run"));

  if (typeof vaultId !== "string" || !vaultId) {
    throw new Error("Missing --vault <CONTRACT_ID> (or KEEPALIVE_VAULT_CONTRACT_ID env var)");
  }
  if (typeof policyFlag !== "string") {
    throw new Error("Missing --policy <POLICY_ID>");
  }

  const policyId = BigInt(policyFlag);
  const server = new rpc.Server(rpcUrl);
  const policy = await getVaultPolicy(server, vaultId, policyId, passphrase);

  const beforeScan = await scanContracts(rpcUrl, [policy.target], {
    network,
    networkPassphrase: passphrase,
  });
  const beforeRec = beforeScan.contracts[0];
  const eligibility = evaluatePolicyEligibility(
    policy,
    beforeScan.latestLedger,
    beforeRec?.effectiveLiveUntilLedger ?? null,
  );

  logInfo("renew", `Policy #${policyId} targeting ${shortAddress(policy.target)}`, {
    latestLedger: beforeScan.latestLedger,
    beforeLiveUntilLedger: beforeRec?.effectiveLiveUntilLedger ?? null,
    bountyXlm: stroopsToXlm(policy.bountyPerRenew),
    eligible: eligibility.eligible,
    reasons: eligibility.reasons,
  });

  if (dryRun) {
    const keeperPub = process.env.KEEPALIVE_KEEPER_SECRET
      ? loadKeeperKeypairFromEnv().publicKey()
      : Keypair.random().publicKey();
    const sim = await simulateRenew(server, vaultId, policyId, keeperPub, passphrase);
    logInfo("renew", "Dry-run simulation complete", sim);
    return;
  }

  const keeperKeypair = loadKeeperKeypairFromEnv();
  const sim = await simulateRenew(server, vaultId, policyId, keeperKeypair.publicKey(), passphrase);
  if (!sim.ok) {
    throw new Error(`Renewal simulation rejected before submission: ${sim.error}`);
  }

  const result = await submitRenew(server, vaultId, policyId, keeperKeypair, network, passphrase);
  const afterScan = await scanContracts(rpcUrl, [policy.target], {
    network,
    networkPassphrase: passphrase,
  });
  const afterRec = afterScan.contracts[0];
  const beforeTtl = beforeRec?.effectiveLiveUntilLedger ?? 0;
  const afterTtl = afterRec?.effectiveLiveUntilLedger ?? 0;

  logInfo("renew", "Renewal confirmed on-chain!", {
    txHash: result.txHash,
    explorerUrl: result.explorerUrl,
    bountyPaidXlm: stroopsToXlm(result.bountyPaidStroops),
    beforeLiveUntilLedger: beforeTtl,
    afterLiveUntilLedger: afterTtl,
    deltaLedgers: afterTtl - beforeTtl,
  });
}

async function handleWatch(flags: Map<string, string | boolean>): Promise<void> {
  const { network, rpcUrl, passphrase } = getNetworkConfig(flags.get("network"), flags.get("rpc"));
  const vaultId = flags.get("vault") ?? process.env.KEEPALIVE_VAULT_CONTRACT_ID;
  const intervalSec = Number(flags.get("interval") ?? 30);
  const dryRun = Boolean(flags.get("dry-run"));
  const once = Boolean(flags.get("once"));
  const maxTxs = flags.get("max-txs") ? Number(flags.get("max-txs")) : Infinity;

  if (typeof vaultId !== "string" || !vaultId) {
    throw new Error("Missing --vault <CONTRACT_ID> (or KEEPALIVE_VAULT_CONTRACT_ID env var)");
  }

  const server = new rpc.Server(rpcUrl);
  const keeperKeypair = dryRun ? null : loadKeeperKeypairFromEnv();
  const keeperPub = keeperKeypair ? keeperKeypair.publicKey() : Keypair.random().publicKey();
  let submitted = 0;

  const runPass = async () => {
    const policies = await listVaultPolicies(server, vaultId, passphrase, 1n, 50);
    if (policies.length === 0) {
      logInfo("watch", "No policies registered in vault", { vaultId });
      return;
    }

    const targets = Array.from(new Set(policies.map((p) => p.target)));
    const scan = await scanContracts(rpcUrl, targets, {
      network,
      networkPassphrase: passphrase,
    });
    const byTarget = new Map(scan.contracts.map((c) => [c.contractId, c]));

    for (const policy of policies) {
      if (submitted >= maxTxs) break;
      const health = byTarget.get(policy.target);
      const check = evaluatePolicyEligibility(
        policy,
        scan.latestLedger,
        health?.effectiveLiveUntilLedger ?? null,
      );

      if (!check.eligible) {
        logInfo("watch", `Skipping policy #${policy.id}`, {
          target: shortAddress(policy.target),
          reasons: check.reasons,
        });
        continue;
      }

      const sim = await simulateRenew(server, vaultId, policy.id, keeperPub, passphrase);
      if (!sim.ok) {
        logWarn("watch", `Simulation rejected policy #${policy.id}`, { error: sim.error });
        continue;
      }

      if (dryRun) {
        logInfo("watch", `[DRY-RUN] Would renew policy #${policy.id}`, {
          target: policy.target,
          bountyXlm: stroopsToXlm(policy.bountyPerRenew),
          estResourceFeeXlm: sim.minResourceFeeStroops ? stroopsToXlm(sim.minResourceFeeStroops) : null,
          expectedBumpLedgers: check.requiredExtensionLedgers,
        });
        continue;
      }

      const res = await submitRenew(server, vaultId, policy.id, keeperKeypair!, network, passphrase);
      submitted++;
      const post = await scanContracts(rpcUrl, [policy.target], {
        network,
        networkPassphrase: passphrase,
      });
      const beforeTtl = health?.effectiveLiveUntilLedger ?? 0;
      const afterTtl = post.contracts[0]?.effectiveLiveUntilLedger ?? 0;
      logInfo("watch", `Renewed policy #${policy.id}`, {
        txHash: res.txHash,
        explorerUrl: res.explorerUrl,
        bountyPaidXlm: stroopsToXlm(res.bountyPaidStroops),
        beforeLiveUntilLedger: beforeTtl,
        afterLiveUntilLedger: afterTtl,
        deltaLedgers: afterTtl - beforeTtl,
      });
    }
  };

  do {
    await runPass();
    if (once || submitted >= maxTxs) break;
    await new Promise((r) => setTimeout(r, intervalSec * 1000));
  } while (true);
}

async function handleExtendKeys(flags: Map<string, string | boolean>): Promise<void> {
  const { network, rpcUrl, passphrase } = getNetworkConfig(flags.get("network"), flags.get("rpc"));
  const contractId = flags.get("contract");
  const keysFile = flags.get("keys");
  const extendTo = Number(flags.get("extend-to") ?? 518_400);
  const submit = Boolean(flags.get("submit"));

  if (typeof contractId !== "string" || typeof keysFile !== "string") {
    throw new Error("Missing --contract <C...> or --keys <keys.json>");
  }

  const raw = await readFile(resolve(keysFile), "utf8");
  const keys = JSON.parse(raw) as PersistentKeySpec[];
  const signerKeypair = submit ? loadKeeperKeypairFromEnv() : undefined;

  const plan = await planAndExtendPersistentKeys({
    rpcUrl,
    network,
    networkPassphrase: passphrase,
    contractId,
    keys,
    extendToLedgers: extendTo,
    submit,
    signerKeypair,
  });

  logInfo("extend-keys", `Inspected ${keys.length} persistent key(s) on ${shortAddress(contractId)}`, {
    latestLedger: plan.latestLedger,
    liveCount: plan.liveKeys.length,
    archivedCount: plan.archivedKeys.length,
    simulatedResourceFeeXlm: plan.simulatedResourceFeeXlm,
    txHash: plan.txHash,
    explorerUrl: plan.explorerUrl,
  });

  if (plan.archivedKeys.length > 0) {
    console.log("\nArchived persistent entries detected (require RestoreFootprintOp before extension):");
    for (const k of plan.archivedKeys) {
      console.log(`  - ${k.label}: ${k.restoreCommand}`);
    }
  }
}

async function handleReport(flags: Map<string, string | boolean>): Promise<void> {
  const inputFlag = flags.get("input");
  if (typeof inputFlag !== "string") {
    throw new Error("Missing --input <evidence/mainnet-scan.json>");
  }
  const raw = await readFile(resolve(inputFlag), "utf8");
  const parsed = JSON.parse(raw) as EvidenceBundle | ScanReport;
  const report = "report" in parsed ? parsed.report : parsed;
  const sha256 = "sha256" in parsed ? parsed.sha256 : undefined;
  console.log(renderMarkdownReport(report, sha256));
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (flags.get("help") || command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  switch (command) {
    case "scan":
      await handleScan(flags);
      break;
    case "watch":
      await handleWatch(flags);
      break;
    case "renew":
      await handleRenew(flags);
      break;
    case "extend-keys":
      await handleExtendKeys(flags);
      break;
    case "report":
      await handleReport(flags);
      break;
    default:
      logError("cli", `Unknown command: ${command}`);
      printHelp();
      process.exitCode = 1;
  }
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  main().catch((err) => {
    logError("cli", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
