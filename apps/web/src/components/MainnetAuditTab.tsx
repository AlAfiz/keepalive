import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  createEvidenceBundle,
  scanContracts,
  type ContractHealthRecord,
  type EvidenceBundle,
  type RiskTier,
  type ScanReport,
} from "@keepalive/scanner";
import cachedMainnetBundle from "../../../../evidence/mainnet-scan.json";
import watchlistMainnet from "../../../../packages/scanner/watchlist.mainnet.json";
import {
  explorerContractUrl,
  formatNumber,
  riskBadgeClasses,
  riskBarClasses,
  shortAddress,
  ttlProgressPercent,
} from "../lib/format";
import { CONFIG } from "../lib/stellar";

type SortKey = "days" | "name" | "risk";

const RISK_ORDER: Record<RiskTier, number> = {
  ARCHIVED: 0,
  CRITICAL: 1,
  WARNING: 2,
  HEALTHY: 3,
};

export function MainnetAuditTab() {
  const initialBundle = cachedMainnetBundle as unknown as EvidenceBundle;
  const [report, setReport] = useState<ScanReport>(initialBundle.report);
  const [sha256, setSha256] = useState<string>(initialBundle.sha256);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>(
    `Cached live scan (${initialBundle.report.generatedAt.slice(0, 19).replace("T", " ")} UTC)`,
  );
  const [scanning, setScanning] = useState(false);
  const [customId, setCustomId] = useState("");
  const [customBusy, setCustomBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterRisk, setFilterRisk] = useState<RiskTier | "ALL">("ALL");
  const [sortBy, setSortBy] = useState<SortKey>("days");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleRescanLive = async () => {
    setScanning(true);
    setError(null);
    try {
      const fresh = await scanContracts(CONFIG.mainnetRpcUrl, watchlistMainnet, {
        network: "mainnet",
        networkPassphrase: CONFIG.mainnetPassphrase,
        includeRentEstimates: true,
      });
      const bundle = await createEvidenceBundle(fresh);
      setReport(fresh);
      setSha256(bundle.sha256);
      setDataSourceLabel(`Live Mainnet RPC (${new Date().toISOString().slice(11, 19)} UTC)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleScanCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customId.trim().toUpperCase();
    if (!/^C[A-Z2-7]{55}$/.test(trimmed)) {
      setError("Enter a valid 56-character Soroban Contract ID starting with C...");
      return;
    }
    setCustomBusy(true);
    setError(null);
    try {
      const single = await scanContracts(
        CONFIG.mainnetRpcUrl,
        [{ name: `Custom ${shortAddress(trimmed)}`, category: "Custom Scan", contractId: trimmed }],
        {
          network: "mainnet",
          networkPassphrase: CONFIG.mainnetPassphrase,
          includeRentEstimates: true,
        },
      );
      const entry = single.contracts[0];
      if (!entry) throw new Error("No entry returned from RPC.");
      const mergedContracts = [
        entry,
        ...report.contracts.filter((c) => c.contractId !== entry.contractId),
      ];
      const updatedReport: ScanReport = {
        ...report,
        latestLedger: single.latestLedger,
        generatedAt: single.generatedAt,
        contracts: mergedContracts,
        summary: {
          totalScanned: mergedContracts.length,
          healthy: mergedContracts.filter((c) => c.riskTier === "HEALTHY").length,
          warning: mergedContracts.filter((c) => c.riskTier === "WARNING").length,
          critical: mergedContracts.filter((c) => c.riskTier === "CRITICAL").length,
          archived: mergedContracts.filter((c) => c.riskTier === "ARCHIVED").length,
          cap85ExternalRefs: mergedContracts.filter((c) => c.isCap85ExternalRef).length,
        },
      };
      const bundle = await createEvidenceBundle(updatedReport);
      setReport(updatedReport);
      setSha256(bundle.sha256);
      setCustomId("");
      setDataSourceLabel(`Live Mainnet RPC + Custom Scan (#${single.latestLedger})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCustomBusy(false);
    }
  };

  const handleDownloadBundle = async () => {
    const bundle: EvidenceBundle = { report, sha256 };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `keepalive-mainnet-audit-${report.latestLedger}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async (id: string) => {
    await navigator.clipboard.writeText(id);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const visibleContracts = useMemo(() => {
    const filtered =
      filterRisk === "ALL"
        ? report.contracts
        : report.contracts.filter((c) => c.riskTier === filterRisk);
    return [...filtered].sort((a: ContractHealthRecord, b: ContractHealthRecord) => {
      if (sortBy === "days") {
        return (a.estimatedDaysRemaining ?? -1) - (b.estimatedDaysRemaining ?? -1);
      }
      if (sortBy === "risk") {
        return RISK_ORDER[a.riskTier] - RISK_ORDER[b.riskTier];
      }
      return a.name.localeCompare(b.name);
    });
  }, [report.contracts, filterRisk, sortBy]);

  return (
    <div className="space-y-6">
      {/* Top Status & Actions */}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-xs font-semibold tracking-wide text-sky-300">
              MAINNET · READ-ONLY
            </span>
            <span className="font-mono text-xs text-slate-400">
              Ledger #{formatNumber(report.latestLedger)}
            </span>
            <span className="text-xs text-slate-500">· {dataSourceLabel}</span>
          </div>
          <p className="text-xs text-slate-400">
            Evidence SHA-256: <code className="text-slate-300">{sha256.slice(0, 24)}...</code> ·
            Day estimates assume ~5s/ledger (17,280 ledgers/day).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRescanLive}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? "Scanning Mainnet..." : "Re-scan Live RPC"}
          </button>
          <button
            type="button"
            onClick={handleDownloadBundle}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            Download JSON Audit Bundle
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="text-xs font-medium text-slate-400">Contracts Scanned</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-100">
            {report.summary.totalScanned}
          </div>
          <div className="mt-1 text-xs text-emerald-400">
            {report.summary.healthy} Healthy (&ge; 30d)
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Critical / Warning</span>
            <AlertTriangle className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-300">
            {report.summary.critical + report.summary.warning}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            <span className="text-rose-400">{report.summary.critical} Critical (&lt;7d)</span> ·{" "}
            <span className="text-amber-300">{report.summary.warning} Warning (&lt;30d)</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>CAP-85 External Refs</span>
            <ShieldCheck className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
            {report.summary.cap85ExternalRefs}
          </div>
          <div className="mt-1 text-xs text-slate-400">Protocol 28 ref + Wasm detection</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Archived</span>
            <ShieldAlert className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-1 font-mono text-2xl font-bold text-rose-300">
            {report.summary.archived}
          </div>
          <div className="mt-1 text-xs text-slate-400">Require RestoreFootprintOp</div>
        </div>
      </div>

      {/* Custom Mainnet Scanner + Filter Bar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <form onSubmit={handleScanCustom} className="flex flex-1 items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={customId}
              onChange={(e) => setCustomId(e.target.value)}
              placeholder="Scan any Mainnet Soroban contract ID live (C...)"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pl-9 pr-3 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={customBusy}
            className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            {customBusy ? "Scanning..." : "Scan Live"}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={filterRisk}
            onChange={(e) => setFilterRisk(e.target.value as RiskTier | "ALL")}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="ALL">All Tiers ({report.contracts.length})</option>
            <option value="CRITICAL">Critical</option>
            <option value="WARNING">Warning</option>
            <option value="HEALTHY">Healthy</option>
            <option value="ARCHIVED">Archived</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="days">Sort: Expiring Soonest</option>
            <option value="risk">Sort: Risk Tier</option>
            <option value="name">Sort: Contract Name</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Mainnet Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/50">
        <table className="w-full min-w-[920px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400">
              <th className="px-4 py-3 font-semibold">Contract</th>
              <th className="px-4 py-3 font-semibold">Contract ID</th>
              <th className="px-4 py-3 font-semibold">Instance TTL</th>
              <th className="px-4 py-3 font-semibold">Code TTL</th>
              <th className="px-4 py-3 font-semibold">CAP-85 Ref</th>
              <th className="px-4 py-3 font-semibold">Risk</th>
              <th className="px-4 py-3 font-semibold">Live Rent (+30d / +90d)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {visibleContracts.map((c) => {
              const q30 = c.rentQuotes?.find((q) => q.label === "+30d");
              const q90 = c.rentQuotes?.find((q) => q.label === "+90d");
              const pct = ttlProgressPercent(c.estimatedDaysRemaining);

              return (
                <tr key={c.contractId} className="transition hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-100">{c.name}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      {c.category} · {c.executableKind}
                    </div>
                  </td>

                  <td className="px-4 py-3 font-mono text-slate-300">
                    <div className="flex items-center gap-1.5">
                      <span>{shortAddress(c.contractId)}</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(c.contractId)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        title="Copy full contract ID"
                      >
                        {copiedId === c.contractId ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <a
                        href={explorerContractUrl("mainnet", c.contractId)}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                        title="View on Stellar Expert"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </td>

                  <td className="px-4 py-3">
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="font-semibold text-slate-100">
                        {c.estimatedDaysRemaining !== null
                          ? `${c.estimatedDaysRemaining.toFixed(1)}d`
                          : "0.0d"}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {c.instanceLiveUntilLedger !== null
                          ? `#${formatNumber(c.instanceLiveUntilLedger)}`
                          : "ARCHIVED"}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-36 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full rounded-full ${riskBarClasses(c.riskTier)}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </td>

                  <td className="px-4 py-3 font-mono text-slate-300">
                    {c.executableKind === "STELLAR_ASSET" ? (
                      <span className="text-slate-500">Built-in SAC</span>
                    ) : c.codeLiveUntilLedger !== null ? (
                      `#${formatNumber(c.codeLiveUntilLedger)}`
                    ) : (
                      <span className="text-rose-400">ARCHIVED</span>
                    )}
                  </td>

                  <td className="px-4 py-3 font-mono text-slate-400">
                    {c.isCap85ExternalRef ? (
                      <span className="text-sky-300">
                        #{formatNumber(c.cap85RefLiveUntilLedger)} ({c.cap85Tag})
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>

                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${riskBadgeClasses(c.riskTier)}`}
                    >
                      {c.riskTier}
                    </span>
                  </td>

                  <td className="px-4 py-3 font-mono text-[11px] text-slate-200">
                    {q30?.simulated && q90?.simulated ? (
                      <div className="space-y-0.5">
                        <div>
                          <span className="text-slate-500">+30d: </span>
                          {c.estimatedDaysRemaining !== null && c.estimatedDaysRemaining >= 30 ? (
                            <span className="text-slate-400">No-op (already &ge; 30d)</span>
                          ) : (
                            <span className="text-slate-100">{q30.minResourceFeeXlm} XLM</span>
                          )}
                        </div>
                        <div>
                          <span className="text-slate-500">+90d: </span>
                          {c.estimatedDaysRemaining !== null && c.estimatedDaysRemaining >= 90 ? (
                            <span className="text-slate-400">No-op (already &ge; 90d)</span>
                          ) : (
                            <span className="text-emerald-300">{q90.minResourceFeeXlm} XLM</span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-500">Unavailable</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
