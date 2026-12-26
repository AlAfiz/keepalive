import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Networks } from "@stellar/stellar-sdk";
import { exportEvidenceBundle, scanContracts, type WatchlistEntry } from "./index.js";

async function main() {
  const mainnetRpc = process.env.STELLAR_MAINNET_RPC_URL ?? "https://mainnet.sorobanrpc.com";
  const testnetRpc = process.env.STELLAR_TESTNET_RPC_URL ?? "https://soroban-testnet.stellar.org";

  const watchlistPath = resolve("packages/scanner/watchlist.mainnet.json");
  const rawWatchlist = await readFile(watchlistPath, "utf8");
  const watchlist = JSON.parse(rawWatchlist) as WatchlistEntry[];

  console.log(`[Mainnet] Scanning ${watchlist.length} verified contracts via ${mainnetRpc}...`);
  const mainnetReport = await scanContracts(mainnetRpc, watchlist, {
    network: "mainnet",
    networkPassphrase: Networks.PUBLIC,
    includeRentEstimates: true,
  });
  const mainnetBundle = await exportEvidenceBundle(mainnetReport, resolve("evidence/mainnet-scan.json"));
  console.log(
    `[Mainnet] Ledger #${mainnetReport.latestLedger} | Healthy=${mainnetReport.summary.healthy} Warning=${mainnetReport.summary.warning} Critical=${mainnetReport.summary.critical} Archived=${mainnetReport.summary.archived} CAP85=${mainnetReport.summary.cap85ExternalRefs} | sha256=${mainnetBundle.sha256.slice(0, 16)}...`,
  );

  const testnetTargets: WatchlistEntry[] = [
    {
      name: "KeepAliveVault (Testnet)",
      category: "KeepAlive Infrastructure",
      contractId:
        process.env.KEEPALIVE_VAULT_CONTRACT_ID ??
        "CABCIQT3GHYPGOAACF3XPKUIXBYKEBWZ47Z5RB57CFCRKBUSHC55SA3I",
    },
    {
      name: "DemoTarget (Testnet)",
      category: "KeepAlive Demo Target",
      contractId:
        process.env.KEEPALIVE_DEMO_TARGET_ID ??
        "CBIGVESTFAZ273AGFHAHIZND3SSOE3KJIMMJVHGS6BFQRONVBQ55EONL",
    },
    {
      name: "Native XLM SAC (Testnet)",
      category: "Native Asset",
      contractId:
        process.env.KEEPALIVE_XLM_SAC_ID ??
        "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    },
  ];

  console.log(`[Testnet] Scanning ${testnetTargets.length} deployed contracts via ${testnetRpc}...`);
  const testnetReport = await scanContracts(testnetRpc, testnetTargets, {
    network: "testnet",
    networkPassphrase: Networks.TESTNET,
    includeRentEstimates: true,
  });
  const testnetBundle = await exportEvidenceBundle(testnetReport, resolve("evidence/testnet-scan.json"));
  console.log(
    `[Testnet] Ledger #${testnetReport.latestLedger} | Healthy=${testnetReport.summary.healthy} Warning=${testnetReport.summary.warning} Critical=${testnetReport.summary.critical} Archived=${testnetReport.summary.archived} | sha256=${testnetBundle.sha256.slice(0, 16)}...`,
  );
}

main().catch((err) => {
  console.error("Scan failed:", err);
  process.exit(1);
});
