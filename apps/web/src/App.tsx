import { useEffect, useState } from "react";
import { Activity, LogOut, Shield, ShieldCheck, Vault, Wallet } from "lucide-react";
import { MainnetAuditTab } from "./components/MainnetAuditTab";
import { TestnetVaultTab } from "./components/TestnetVaultTab";
import { JudgeModeTab } from "./components/JudgeModeTab";
import { CONFIG, fetchLatestLedgerNumber } from "./lib/stellar";
import { connectWallet, disconnectWallet } from "./lib/wallet";
import { formatNumber, shortAddress } from "./lib/format";

type TabId = "mainnet" | "testnet" | "judge";

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("mainnet");
  const [mainnetLedger, setMainnetLedger] = useState<number | null>(null);
  const [testnetLedger, setTestnetLedger] = useState<number | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);

  useEffect(() => {
    void fetchLatestLedgerNumber(CONFIG.mainnetRpcUrl)
      .then(setMainnetLedger)
      .catch(() => setMainnetLedger(null));
    void fetchLatestLedgerNumber(CONFIG.testnetRpcUrl)
      .then(setTestnetLedger)
      .catch(() => setTestnetLedger(null));
  }, []);

  const handleConnect = async () => {
    setWalletError(null);
    try {
      const addr = await connectWallet();
      setWalletAddress(addr);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDisconnect = async () => {
    await disconnectWallet();
    setWalletAddress(null);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight text-slate-100">KeepAlive</span>
                <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  TTLGuard · Protocol 30
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Soroban State-Archival Scanner, CAP-78 Renewal Vault &amp; Permissionless Keeper
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] md:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              <span className="text-slate-400">Mainnet</span>
              <span className="text-slate-200">
                {mainnetLedger ? `#${formatNumber(mainnetLedger)}` : "..."}
              </span>
              <span className="text-slate-700">|</span>
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span className="text-slate-400">Testnet</span>
              <span className="text-slate-200">
                {testnetLedger ? `#${formatNumber(testnetLedger)}` : "..."}
              </span>
            </div>

            {walletAddress ? (
              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 font-mono text-xs text-emerald-200">
                <Wallet className="h-3.5 w-3.5 text-emerald-400" />
                <span>{shortAddress(walletAddress)}</span>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  className="ml-1 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                  title="Disconnect wallet"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnect()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
              >
                <Wallet className="h-3.5 w-3.5" />
                Connect Wallet
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Verbatim Plain-English Product Story Banner */}
        <section className="rounded-xl border border-slate-800 bg-gradient-to-r from-slate-900 via-slate-900 to-emerald-950/30 p-4">
          <p className="text-sm leading-relaxed text-slate-200">
            On Stellar Soroban, smart contract data quietly expires and gets archived unless someone
            pays rent — like a domain name expiring and knocking your app offline.{" "}
            <strong className="text-emerald-300">KeepAlive</strong> scans real mainnet contracts for
            expiring state, lets teams pre-fund a safe XLM renewal vault, and pays permissionless
            keepers a capped bounty to extend TTLs automatically.
          </p>
        </section>

        {walletError && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            {walletError}
          </div>
        )}

        {/* 3 Focused Tabs */}
        <nav className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          <button
            type="button"
            onClick={() => setActiveTab("mainnet")}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "mainnet"
                ? "border border-sky-500/40 bg-sky-500/15 text-sky-200"
                : "border border-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Activity className="h-4 w-4" />
            1. Mainnet Health Audit
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300">
              READ-ONLY
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("testnet")}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "testnet"
                ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                : "border border-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Vault className="h-4 w-4" />
            2. Testnet Keeper Vault
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-emerald-300">
              LIVE ON-CHAIN
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("judge")}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "judge"
                ? "border border-amber-500/40 bg-amber-500/15 text-amber-200"
                : "border border-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Shield className="h-4 w-4" />
            3. Adversarial &quot;Judge Mode&quot;
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
              7 PROOFS
            </span>
          </button>
        </nav>

        {/* Active Tab View */}
        {activeTab === "mainnet" && <MainnetAuditTab />}
        {activeTab === "testnet" && (
          <TestnetVaultTab
            walletAddress={walletAddress}
            onConnectWallet={() => void handleConnect()}
          />
        )}
        {activeTab === "judge" && <JudgeModeTab />}
      </main>

      <footer className="mt-10 border-t border-slate-900 py-6 text-center text-[11px] text-slate-500">
        KeepAlive (TTLGuard) · Stellar Protocol 30 (&quot;Bell&quot;) · Mainnet Telemetry is
        strictly Read-Only · Interactive Vault &amp; Keeper Executions run live on Stellar Testnet.
      </footer>
    </div>
  );
}

export default App;
