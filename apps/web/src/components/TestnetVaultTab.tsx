import { useCallback, useEffect, useState } from "react";
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import {
  ArrowRight,
  ExternalLink,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Wallet,
  Zap,
} from "lucide-react";
import {
  CONFIG,
  fetchVaultSnapshot,
  invokeVaultWithWallet,
  simulateExtendPersistentKey,
  submitExtendPersistentKeyWithWallet,
  type VaultSnapshot,
} from "../lib/stellar";
import {
  LEDGERS_PER_DAY,
  explorerContractUrl,
  formatNumber,
  shortAddress,
  stroopsToXlm,
  xlmToStroops,
} from "../lib/format";

interface Props {
  walletAddress: string | null;
  onConnectWallet: () => void;
}

interface RenewalReceipt {
  policyId: number;
  txHash: string;
  explorerUrl: string;
  bountyXlm: string;
  beforeLiveUntil: number | null;
  afterLiveUntil: number | null;
}

export function TestnetVaultTab({ walletAddress, onConnectWallet }: Props) {
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RenewalReceipt | null>(null);
  const [txNotice, setTxNotice] = useState<{ label: string; url: string; hash: string } | null>(
    null,
  );

  // Create Policy Form state
  const [targetAddr, setTargetAddr] = useState<string>(CONFIG.demoTargetId);
  const [extendTo, setExtendTo] = useState("2500000");
  const [minExt, setMinExt] = useState("1000");
  const [maxExt, setMaxExt] = useState("50000");
  const [cooldown, setCooldown] = useState("20");
  const [bountyXlm, setBountyXlm] = useState("1");
  const [depositXlm, setDepositXlm] = useState("5");

  // Persistent key ExtendFootprintTTLOp simulation state
  const [keyExtendTo, setKeyExtendTo] = useState("518400");
  const [keySimResult, setKeySimResult] = useState<{
    ok: boolean;
    feeXlm?: string;
    error?: string;
  } | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await fetchVaultSnapshot();
      setSnapshot(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const validateCreateForm = (): string | null => {
    if (!/^C[A-Z2-7]{55}$/.test(targetAddr.trim())) {
      return "Target must be a valid 56-char Soroban contract ID (C...).";
    }
    const ext = Number(extendTo);
    const min = Number(minExt);
    const max = Number(maxExt);
    const cd = Number(cooldown);
    if (!Number.isInteger(min) || min <= 0) return "min_extension must be > 0.";
    if (!Number.isInteger(max) || max < min) return "max_extension must be >= min_extension.";
    if (!Number.isInteger(ext) || ext < max) return "extend_to must be >= max_extension.";
    if (!Number.isInteger(cd) || cd <= 0) return "cooldown_ledgers must be > 0.";
    try {
      const b = xlmToStroops(bountyXlm);
      if (b <= 0n) return "bounty_per_renew must be > 0 XLM.";
      const d = xlmToStroops(depositXlm);
      if (d < 0n) return "initial_deposit cannot be negative.";
    } catch (e) {
      return e instanceof Error ? e.message : "Invalid XLM number.";
    }
    return null;
  };

  const handleCreatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walletAddress) {
      onConnectWallet();
      return;
    }
    const validationErr = validateCreateForm();
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setBusyAction("create");
    setError(null);
    try {
      const res = await invokeVaultWithWallet(walletAddress, "create_policy", [
        Address.fromString(walletAddress).toScVal(),
        Address.fromString(targetAddr.trim()).toScVal(),
        nativeToScVal(Number(extendTo), { type: "u32" }),
        nativeToScVal(Number(minExt), { type: "u32" }),
        nativeToScVal(Number(maxExt), { type: "u32" }),
        nativeToScVal(Number(cooldown), { type: "u32" }),
        nativeToScVal(xlmToStroops(bountyXlm), { type: "i128" }),
        nativeToScVal(xlmToStroops(depositXlm), { type: "i128" }),
      ]);
      setTxNotice({ label: `Policy created (#${String(res.returnValue)})`, url: res.explorerUrl, hash: res.txHash });
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRenew = async (policyId: number, targetContract: string) => {
    if (!walletAddress) {
      onConnectWallet();
      return;
    }
    setBusyAction(`renew-${policyId}`);
    setError(null);
    setReceipt(null);
    try {
      const beforeLive =
        targetContract === CONFIG.demoTargetId
          ? (snapshot?.demoTarget.instanceLiveUntilLedger ?? null)
          : null;

      const res = await invokeVaultWithWallet(walletAddress, "renew", [
        nativeToScVal(BigInt(policyId), { type: "u64" }),
        Address.fromString(walletAddress).toScVal(),
      ]);

      const fresh = await fetchVaultSnapshot();
      setSnapshot(fresh);
      const afterLive =
        targetContract === CONFIG.demoTargetId
          ? fresh.demoTarget.instanceLiveUntilLedger
          : null;

      setReceipt({
        policyId,
        txHash: res.txHash,
        explorerUrl: res.explorerUrl,
        bountyXlm: stroopsToXlm(String(res.returnValue ?? "0")),
        beforeLiveUntil: beforeLive,
        afterLiveUntil: afterLive,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFund = async (policyId: number) => {
    if (!walletAddress) {
      onConnectWallet();
      return;
    }
    setBusyAction(`fund-${policyId}`);
    setError(null);
    try {
      const res = await invokeVaultWithWallet(walletAddress, "fund_policy", [
        nativeToScVal(BigInt(policyId), { type: "u64" }),
        Address.fromString(walletAddress).toScVal(),
        nativeToScVal(xlmToStroops("2"), { type: "i128" }),
      ]);
      setTxNotice({ label: `Sponsored +2 XLM into Policy #${policyId}`, url: res.explorerUrl, hash: res.txHash });
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePause = async (policyId: number, nextPaused: boolean) => {
    if (!walletAddress) {
      onConnectWallet();
      return;
    }
    setBusyAction(`pause-${policyId}`);
    setError(null);
    try {
      const res = await invokeVaultWithWallet(walletAddress, "pause", [
        nativeToScVal(BigInt(policyId), { type: "u64" }),
        nativeToScVal(nextPaused, { type: "bool" }),
      ]);
      setTxNotice({
        label: nextPaused ? `Paused Policy #${policyId}` : `Unpaused Policy #${policyId}`,
        url: res.explorerUrl,
        hash: res.txHash,
      });
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleWithdraw = async (policyId: number, amountStroops: bigint) => {
    if (!walletAddress) {
      onConnectWallet();
      return;
    }
    setBusyAction(`withdraw-${policyId}`);
    setError(null);
    try {
      const res = await invokeVaultWithWallet(walletAddress, "withdraw", [
        nativeToScVal(BigInt(policyId), { type: "u64" }),
        nativeToScVal(amountStroops, { type: "i128" }),
      ]);
      setTxNotice({
        label: `Withdrew ${stroopsToXlm(amountStroops)} XLM from Policy #${policyId}`,
        url: res.explorerUrl,
        hash: res.txHash,
      });
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateKeyExtend = async () => {
    setBusyAction("sim-key");
    setKeySimResult(null);
    try {
      const res = await simulateExtendPersistentKey(
        CONFIG.demoTargetId,
        "price_feed",
        Number(keyExtendTo),
      );
      setKeySimResult({ ok: res.ok, feeXlm: res.minResourceFeeXlm, error: res.error });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitKeyExtend = async () => {
    if (!walletAddress) {
      onConnectWallet();
      return;
    }
    setBusyAction("submit-key");
    setError(null);
    try {
      const res = await submitExtendPersistentKeyWithWallet(
        walletAddress,
        CONFIG.demoTargetId,
        "price_feed",
        Number(keyExtendTo),
      );
      setTxNotice({
        label: "Extended DemoTarget persistent key (ExtendFootprintTTLOp)",
        url: res.explorerUrl,
        hash: res.txHash,
      });
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const demoInstDays =
    snapshot?.demoTarget.instanceLiveUntilLedger
      ? ((snapshot.demoTarget.instanceLiveUntilLedger - snapshot.latestLedger) / LEDGERS_PER_DAY).toFixed(2)
      : "—";
  const demoKeyDays =
    snapshot?.demoTarget.priceFeedLiveUntilLedger
      ? ((snapshot.demoTarget.priceFeedLiveUntilLedger - snapshot.latestLedger) / LEDGERS_PER_DAY).toFixed(2)
      : "—";

  return (
    <div className="space-y-6">
      {/* Header Status */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold tracking-wide text-emerald-300">
            TESTNET · LIVE ON-CHAIN
          </span>
          <span className="font-mono text-xs text-slate-400">
            Ledger #{formatNumber(snapshot?.latestLedger)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!walletAddress && (
            <button
              type="button"
              onClick={onConnectWallet}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <Wallet className="h-3.5 w-3.5" />
              Connect Varial / Wallet to Sign
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh State
          </button>
        </div>
      </div>

      {/* Live Vault & DemoTarget Cards */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">KeepAliveVault (Testnet)</h3>
            <a
              href={explorerContractUrl("testnet", CONFIG.vaultContractId)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-xs text-sky-400 hover:text-sky-300"
            >
              {shortAddress(CONFIG.vaultContractId)}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">Live XLM Vault Balance</div>
              <div className="mt-1 font-mono text-lg font-bold text-emerald-300">
                {snapshot ? `${stroopsToXlm(snapshot.vaultBalanceStroops)} XLM` : "Loading..."}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">Active Policies</div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-100">
                {snapshot ? snapshot.policyCount : "—"}
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">DemoTarget (Live TTL Telemetry)</h3>
            <a
              href={explorerContractUrl("testnet", CONFIG.demoTargetId)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-xs text-sky-400 hover:text-sky-300"
            >
              {shortAddress(CONFIG.demoTargetId)}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">Instance + Code TTL (CAP-78)</div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-100">
                #{formatNumber(snapshot?.demoTarget.instanceLiveUntilLedger)}
              </div>
              <div className="mt-0.5 text-[11px] text-amber-300">~{demoInstDays} days left</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">
                Persistent <code className="text-slate-300">price_feed</code> TTL
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-100">
                #{formatNumber(snapshot?.demoTarget.priceFeedLiveUntilLedger)}
              </div>
              <div className="mt-0.5 text-[11px] text-sky-300">
                ~{demoKeyDays}d · val: {snapshot?.demoTarget.priceFeedValue ?? "—"}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Live Receipts / Errors */}
      {receipt && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs text-emerald-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-emerald-300">
              Keeper Renewal Confirmed! Policy #{receipt.policyId} · Bounty Paid: {receipt.bountyXlm} XLM
            </div>
            <a
              href={receipt.explorerUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-emerald-300 underline"
            >
              View TX {shortAddress(receipt.txHash, 8, 6)}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          {receipt.beforeLiveUntil !== null && receipt.afterLiveUntil !== null && (
            <div className="mt-2 flex items-center gap-2 font-mono text-xs">
              <span>Before: #{formatNumber(receipt.beforeLiveUntil)}</span>
              <ArrowRight className="h-3.5 w-3.5 text-emerald-400" />
              <span>After: #{formatNumber(receipt.afterLiveUntil)}</span>
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-200">
                +{formatNumber(receipt.afterLiveUntil - receipt.beforeLiveUntil)} ledgers
              </span>
            </div>
          )}
        </div>
      )}

      {txNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200">
          <span>{txNotice.label}</span>
          <a
            href={txNotice.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono underline"
          >
            {shortAddress(txNotice.hash, 8, 6)} <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Live On-Chain Policies Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50">
        <div className="border-b border-slate-800 px-4 py-3">
          <h3 className="text-sm font-semibold text-slate-100">On-Chain Renewal Policies</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/80 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="px-4 py-2.5">ID</th>
                <th className="px-4 py-2.5">Target / Owner</th>
                <th className="px-4 py-2.5">CAP-78 Window</th>
                <th className="px-4 py-2.5">Bounty / Budget</th>
                <th className="px-4 py-2.5">Cooldown / Renewals</th>
                <th className="px-4 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {(snapshot?.policies ?? []).map((p) => {
                const isOwner = walletAddress === p.owner;
                const cooldownLeft = p.hasRenewed
                  ? Math.max(0, p.lastRenewLedger + p.cooldownLedgers - (snapshot?.latestLedger ?? 0))
                  : 0;
                return (
                  <tr key={p.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3 font-mono font-bold text-slate-100">
                      #{p.id}
                      {p.paused && (
                        <span className="ml-1.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                          PAUSED
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono">
                      <div className="text-slate-200">Target: {shortAddress(p.target)}</div>
                      <div className="text-[11px] text-slate-500">Owner: {shortAddress(p.owner)}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      <div>extend_to: {formatNumber(p.extendTo)}</div>
                      <div className="text-[11px] text-slate-400">
                        min {formatNumber(p.minExtension)} / max {formatNumber(p.maxExtension)}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono">
                      <div className="text-emerald-300">{stroopsToXlm(p.bountyPerRenew)} XLM / renew</div>
                      <div className="text-[11px] text-slate-400">
                        Budget: {stroopsToXlm(p.budgetRemaining)} XLM
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      <div>
                        {cooldownLeft > 0 ? (
                          <span className="text-amber-300">{cooldownLeft} ledgers cooldown</span>
                        ) : (
                          <span className="text-emerald-400">Ready</span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {p.totalRenewals} renewals (cd: {p.cooldownLedgers})
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleRenew(p.id, p.target)}
                          disabled={busyAction !== null || p.paused}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                        >
                          <Zap className="h-3 w-3" />
                          {busyAction === `renew-${p.id}` ? "Signing..." : "Run Keeper Renewal"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleFund(p.id)}
                          disabled={busyAction !== null}
                          className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                        >
                          +2 XLM Sponsor
                        </button>
                        {isOwner && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleTogglePause(p.id, !p.paused)}
                              disabled={busyAction !== null}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20"
                            >
                              {p.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                              {p.paused ? "Unpause" : "Pause"}
                            </button>
                            {p.budgetRemaining > 0n && (
                              <button
                                type="button"
                                onClick={() => void handleWithdraw(p.id, p.budgetRemaining)}
                                disabled={busyAction !== null}
                                className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                              >
                                Withdraw All
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Two-Column Bottom: Create Policy + Persistent Keys ExtendFootprintTTLOp */}
      <div className="grid gap-4 lg:grid-cols-2">
        <form
          onSubmit={handleCreatePolicy}
          className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4"
        >
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-100">Create Renewal Policy</h3>
          </div>
          <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
            <label className="sm:col-span-2">
              <span className="text-slate-400">Target Contract ID (C...)</span>
              <input
                value={targetAddr}
                onChange={(e) => setTargetAddr(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <label>
              <span className="text-slate-400">extend_to (ledgers)</span>
              <input
                value={extendTo}
                onChange={(e) => setExtendTo(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <label>
              <span className="text-slate-400">max_extension (CAP-78 clamp)</span>
              <input
                value={maxExt}
                onChange={(e) => setMaxExt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <label>
              <span className="text-slate-400">min_extension (no-op floor)</span>
              <input
                value={minExt}
                onChange={(e) => setMinExt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <label>
              <span className="text-slate-400">cooldown_ledgers</span>
              <input
                value={cooldown}
                onChange={(e) => setCooldown(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <label>
              <span className="text-slate-400">bounty_per_renew (XLM)</span>
              <input
                value={bountyXlm}
                onChange={(e) => setBountyXlm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <label>
              <span className="text-slate-400">initial_deposit (XLM)</span>
              <input
                value={depositXlm}
                onChange={(e) => setDepositXlm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={busyAction !== null}
            className="w-full rounded-lg bg-emerald-500 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {busyAction === "create" ? "Signing Policy Creation..." : "Create & Fund Policy"}
          </button>
        </form>

        {/* Persistent Keys Panel (Protocol Boundary Honesty) */}
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              External Persistent Keys (
              <code className="font-mono text-sky-300">ExtendFootprintTTLOp</code>)
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            <strong className="text-slate-200">Protocol Boundary:</strong> Cross-contract{" "}
            <code className="text-emerald-300">extend_ttl_with_limits</code> extends a target&apos;s{" "}
            <strong>instance, Wasm code, and CAP-85 executable ref</strong>, but Soroban forbids
            cross-contract calls from extending another contract&apos;s arbitrary persistent{" "}
            <code className="text-slate-300">ContractData</code> keys. Use{" "}
            <code className="text-sky-300">ExtendFootprintTTLOp</code> below (or{" "}
            <code className="text-sky-300">keepalive extend-keys</code>) to keep persistent keys
            like <code className="text-slate-200">DemoTarget::Entry(&quot;price_feed&quot;)</code>{" "}
            alive.
          </p>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 font-mono text-xs">
            <div className="text-slate-400">
              Key: <span className="text-slate-100">DemoKey::Entry(Symbol(&quot;price_feed&quot;))</span>
            </div>
            <div className="mt-1 text-slate-400">
              Live Until:{" "}
              <span className="text-sky-300">
                #{formatNumber(snapshot?.demoTarget.priceFeedLiveUntilLedger)}
              </span>{" "}
              (~{demoKeyDays} days)
            </div>
          </div>

          <div className="flex items-end gap-2 text-xs">
            <label className="flex-1">
              <span className="text-slate-400">Target extendTo (ledgers from now)</span>
              <input
                value={keyExtendTo}
                onChange={(e) => setKeyExtendTo(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-slate-100"
              />
            </label>
            <button
              type="button"
              onClick={() => void handleSimulateKeyExtend()}
              disabled={busyAction !== null}
              className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-500/25"
            >
              Simulate Rent
            </button>
            <button
              type="button"
              onClick={() => void handleSubmitKeyExtend()}
              disabled={busyAction !== null}
              className="rounded-lg bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-sky-400"
            >
              Sign &amp; Extend
            </button>
          </div>

          {keySimResult && (
            <div
              className={`rounded-lg border px-3 py-2 font-mono text-xs ${
                keySimResult.ok
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                  : "border-rose-500/40 bg-rose-500/10 text-rose-200"
              }`}
            >
              {keySimResult.ok
                ? `Live Simulation OK — Network Resource Fee: ${keySimResult.feeXlm} XLM`
                : `Simulation Error: ${keySimResult.error}`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
