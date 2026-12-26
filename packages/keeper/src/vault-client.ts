import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import type { NetworkName } from "@keepalive/scanner";
import { explorerTxUrl } from "./logger.js";

export interface VaultPolicy {
  id: bigint;
  owner: string;
  target: string;
  extendTo: number;
  minExtension: number;
  maxExtension: number;
  cooldownLedgers: number;
  bountyPerRenew: bigint;
  budgetRemaining: bigint;
  lastRenewLedger: number;
  hasRenewed: boolean;
  totalRenewals: number;
  paused: boolean;
}

export interface PolicyEligibility {
  eligible: boolean;
  reasons: string[];
  requiredExtensionLedgers: number | null;
}

export interface RenewTxResult {
  txHash: string;
  explorerUrl: string;
  ledger: number | null;
  bountyPaidStroops: string;
}

const READONLY_SOURCE = Keypair.random().publicKey();

function normalizePolicy(raw: Record<string, unknown>): VaultPolicy {
  return {
    id: BigInt(raw.id as string | number | bigint),
    owner: String(raw.owner),
    target: String(raw.target),
    extendTo: Number(raw.extend_to),
    minExtension: Number(raw.min_extension),
    maxExtension: Number(raw.max_extension),
    cooldownLedgers: Number(raw.cooldown_ledgers),
    bountyPerRenew: BigInt(raw.bounty_per_renew as string | number | bigint),
    budgetRemaining: BigInt(raw.budget_remaining as string | number | bigint),
    lastRenewLedger: Number(raw.last_renew_ledger),
    hasRenewed: Boolean(raw.has_renewed),
    totalRenewals: Number(raw.total_renewals),
    paused: Boolean(raw.paused),
  };
}

/**
 * Evaluates whether an on-chain policy is currently eligible for a keeper renewal:
 * (a) unpaused, (b) funded (`budgetRemaining >= bountyPerRenew`), (c) off cooldown,
 * and (d) target actually needs an extension >= `minExtension` (so CAP-78 will bump TTL).
 */
export function evaluatePolicyEligibility(
  policy: VaultPolicy,
  latestLedger: number,
  targetEffectiveLiveUntilLedger: number | null,
): PolicyEligibility {
  const reasons: string[] = [];

  if (policy.paused) {
    reasons.push("Policy is paused");
  }
  if (policy.budgetRemaining < policy.bountyPerRenew) {
    reasons.push(
      `Insufficient budget (${policy.budgetRemaining.toString()} < ${policy.bountyPerRenew.toString()} stroops)`,
    );
  }
  if (policy.hasRenewed) {
    const nextAllowed = policy.lastRenewLedger + policy.cooldownLedgers;
    if (latestLedger < nextAllowed) {
      reasons.push(`Cooldown active (${nextAllowed - latestLedger} ledgers remaining)`);
    }
  }

  let requiredExtensionLedgers: number | null = null;
  if (targetEffectiveLiveUntilLedger === null || targetEffectiveLiveUntilLedger <= latestLedger) {
    reasons.push("Target contract is archived (requires RestoreFootprintOp first)");
  } else {
    const currentTtl = targetEffectiveLiveUntilLedger - latestLedger;
    const needed = Math.max(0, policy.extendTo - currentTtl);
    requiredExtensionLedgers = Math.min(needed, policy.maxExtension);
    if (requiredExtensionLedgers < policy.minExtension) {
      reasons.push(
        `TTL already healthy (effective extension ${requiredExtensionLedgers} < min_extension ${policy.minExtension})`,
      );
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    requiredExtensionLedgers,
  };
}

async function simulateReadOnly(
  server: rpc.Server,
  vaultId: string,
  networkPassphrase: string,
  method: string,
  args: ReturnType<typeof nativeToScVal>[] = [],
): Promise<unknown> {
  const contract = new Contract(vaultId);
  const dummy = new Account(READONLY_SOURCE, "0");
  const tx = new TransactionBuilder(dummy, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    const errMsg = rpc.Api.isSimulationError(sim) ? sim.error : "Simulation failed";
    throw new Error(`Vault read ${method}() failed: ${errMsg}`);
  }
  return scValToNative(sim.result.retval);
}

export async function readPolicyCount(
  server: rpc.Server,
  vaultId: string,
  networkPassphrase: string,
): Promise<bigint> {
  const raw = await simulateReadOnly(server, vaultId, networkPassphrase, "get_policy_count");
  return BigInt(raw as string | number | bigint);
}

export async function listVaultPolicies(
  server: rpc.Server,
  vaultId: string,
  networkPassphrase: string,
  startId = 1n,
  limit = 50,
): Promise<VaultPolicy[]> {
  const raw = (await simulateReadOnly(server, vaultId, networkPassphrase, "list_policies", [
    nativeToScVal(startId, { type: "u64" }),
    nativeToScVal(limit, { type: "u32" }),
  ])) as Record<string, unknown>[];
  return (raw ?? []).map(normalizePolicy);
}

export async function getVaultPolicy(
  server: rpc.Server,
  vaultId: string,
  policyId: bigint,
  networkPassphrase: string,
): Promise<VaultPolicy> {
  const raw = (await simulateReadOnly(server, vaultId, networkPassphrase, "get_policy", [
    nativeToScVal(policyId, { type: "u64" }),
  ])) as Record<string, unknown>;
  return normalizePolicy(raw);
}

export async function simulateRenew(
  server: rpc.Server,
  vaultId: string,
  policyId: bigint,
  keeperPublicKey: string,
  networkPassphrase: string,
): Promise<{
  ok: boolean;
  minResourceFeeStroops: string | null;
  bountyStroops: string | null;
  error?: string;
}> {
  const contract = new Contract(vaultId);
  const dummy = new Account(keeperPublicKey, "0");
  const tx = new TransactionBuilder(dummy, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      contract.call(
        "renew",
        nativeToScVal(policyId, { type: "u64" }),
        Address.fromString(keeperPublicKey).toScVal(),
      ),
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    return {
      ok: false,
      minResourceFeeStroops: null,
      bountyStroops: null,
      error: rpc.Api.isSimulationError(sim) ? sim.error : "Simulation failed",
    };
  }

  const retval = sim.result ? scValToNative(sim.result.retval) : null;
  return {
    ok: true,
    minResourceFeeStroops: String(sim.minResourceFee),
    bountyStroops: retval !== null ? String(retval) : null,
  };
}

export async function submitRenew(
  server: rpc.Server,
  vaultId: string,
  policyId: bigint,
  keeperKeypair: Keypair,
  network: NetworkName,
  networkPassphrase: string,
): Promise<RenewTxResult> {
  const keeperPub = keeperKeypair.publicKey();
  const account = await server.getAccount(keeperPub);
  const contract = new Contract(vaultId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase,
  })
    .addOperation(
      contract.call(
        "renew",
        nativeToScVal(policyId, { type: "u64" }),
        Address.fromString(keeperPub).toScVal(),
      ),
    )
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keeperKeypair);

  const sendResp = await server.sendTransaction(prepared);
  if (sendResp.status === "ERROR") {
    throw new Error(`sendTransaction rejected: ${JSON.stringify(sendResp.errorResult)}`);
  }

  const txHash = sendResp.hash;
  for (let i = 0; i < 30; i++) {
    const polled = await server.getTransaction(txHash);
    if (polled.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const bounty =
        polled.returnValue !== undefined ? String(scValToNative(polled.returnValue)) : "0";
      return {
        txHash,
        explorerUrl: explorerTxUrl(network, txHash),
        ledger: polled.ledger ?? null,
        bountyPaidStroops: bounty,
      };
    }
    if (polled.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction ${txHash} failed on-chain`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  throw new Error(`Timed out waiting for transaction ${txHash}`);
}
