import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { stroopsToXlm, type NetworkName } from "@keepalive/scanner";
import { explorerTxUrl } from "./logger.js";

export type PersistentKeySpec =
  | { type: "symbol"; value: string; label?: string }
  | { type: "demo_entry"; key: string; label?: string }
  | { type: "xdr"; base64: string; label?: string };

export interface InspectedPersistentKey {
  label: string;
  keyXdrBase64: string;
  ledgerKey: xdr.LedgerKey;
  liveUntilLedger: number | null;
  ledgersRemaining: number | null;
  archived: boolean;
  restoreCommand?: string;
}

export interface ExtendKeysPlan {
  contractId: string;
  latestLedger: number;
  extendToLedgers: number;
  liveKeys: InspectedPersistentKey[];
  archivedKeys: InspectedPersistentKey[];
  simulatedResourceFeeStroops: string | null;
  simulatedResourceFeeXlm: string | null;
  simulationError?: string;
  txHash?: string;
  explorerUrl?: string;
}

/** Encodes a `PersistentKeySpec` into a Soroban `xdr.ScVal`. */
export function encodePersistentKeyScVal(spec: PersistentKeySpec): xdr.ScVal {
  switch (spec.type) {
    case "symbol":
      return xdr.ScVal.scvSymbol(spec.value);
    case "demo_entry":
      // Matches Rust `#[contracttype] enum DemoKey { Entry(Symbol) }` -> Vec([Symbol("Entry"), Symbol(key)])
      return nativeToScVal([xdr.ScVal.scvSymbol("Entry"), xdr.ScVal.scvSymbol(spec.key)]);
    case "xdr":
      return xdr.ScVal.fromXdr(spec.base64, "base64");
  }
}

/** Builds a persistent `LedgerKey.contractData` for an external contract storage key. */
export function buildPersistentLedgerKey(contractId: string, spec: PersistentKeySpec): xdr.LedgerKey {
  const scKey = encodePersistentKeyScVal(spec);
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: scKey,
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** Formats the exact CLI recovery command for an archived persistent entry (`RestoreFootprintOp`). */
export function formatRestoreCommand(
  contractId: string,
  keyXdrBase64: string,
  network: NetworkName,
): string {
  return `stellar contract restore --network ${network} --source <YOUR_ACCOUNT> --id ${contractId} --key-xdr ${keyXdrBase64} --durability persistent`;
}

/**
 * Inspects arbitrary external persistent `ContractData` keys via RPC, separates live vs. archived
 * entries, simulates `ExtendFootprintTTLOp` for live keys, and optionally submits it.
 */
export async function planAndExtendPersistentKeys(params: {
  rpcUrl: string;
  network: NetworkName;
  networkPassphrase: string;
  contractId: string;
  keys: PersistentKeySpec[];
  extendToLedgers: number;
  submit: boolean;
  signerKeypair?: Keypair;
}): Promise<ExtendKeysPlan> {
  const server = new rpc.Server(params.rpcUrl);
  const latest = await server.getLatestLedger();
  const latestLedger = latest.sequence;

  const built = params.keys.map((spec, idx) => {
    const scVal = encodePersistentKeyScVal(spec);
    const ledgerKey = buildPersistentLedgerKey(params.contractId, spec);
    const label =
      spec.label ??
      (spec.type === "symbol"
        ? spec.value
        : spec.type === "demo_entry"
          ? `Entry(${spec.key})`
          : `xdr#${idx + 1}`);
    return {
      label,
      keyXdrBase64: scVal.toXdr("base64"),
      ledgerKey,
      ledgerKeyB64: ledgerKey.toXdr("base64"),
    };
  });

  const resp = await server.getLedgerEntries(...built.map((b) => b.ledgerKey));
  const entryMap = new Map<string, rpc.Api.LedgerEntryResult>();
  for (const e of resp.entries ?? []) {
    entryMap.set(e.key.toXdr("base64"), e);
  }

  const liveKeys: InspectedPersistentKey[] = [];
  const archivedKeys: InspectedPersistentKey[] = [];

  for (const item of built) {
    const entry = entryMap.get(item.ledgerKeyB64);
    const liveUntil = entry?.liveUntilLedgerSeq ?? null;
    const archived = liveUntil === null || liveUntil <= latestLedger;
    const record: InspectedPersistentKey = {
      label: item.label,
      keyXdrBase64: item.keyXdrBase64,
      ledgerKey: item.ledgerKey,
      liveUntilLedger: liveUntil,
      ledgersRemaining: liveUntil !== null ? Math.max(0, liveUntil - latestLedger) : null,
      archived,
      ...(archived
        ? { restoreCommand: formatRestoreCommand(params.contractId, item.keyXdrBase64, params.network) }
        : {}),
    };

    if (archived) {
      archivedKeys.push(record);
    } else {
      liveKeys.push(record);
    }
  }

  if (liveKeys.length === 0) {
    return {
      contractId: params.contractId,
      latestLedger,
      extendToLedgers: params.extendToLedgers,
      liveKeys,
      archivedKeys,
      simulatedResourceFeeStroops: null,
      simulatedResourceFeeXlm: null,
      simulationError: "No live persistent entries to extend (all entries are missing or archived).",
    };
  }

  const sorobanData = new SorobanDataBuilder()
    .setReadOnly(liveKeys.map((k) => k.ledgerKey))
    .build();

  const sourcePub = params.signerKeypair
    ? params.signerKeypair.publicKey()
    : Keypair.random().publicKey();
  const simAccount = new Account(sourcePub, "0");

  const simTx = new TransactionBuilder(simAccount, {
    fee: BASE_FEE,
    networkPassphrase: params.networkPassphrase,
  })
    .setSorobanData(sorobanData)
    .addOperation(Operation.extendFootprintTtl({ extendTo: params.extendToLedgers }))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(simTx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    return {
      contractId: params.contractId,
      latestLedger,
      extendToLedgers: params.extendToLedgers,
      liveKeys,
      archivedKeys,
      simulatedResourceFeeStroops: null,
      simulatedResourceFeeXlm: null,
      simulationError: rpc.Api.isSimulationError(sim) ? sim.error : "Simulation failed",
    };
  }

  const feeStroops = String(sim.minResourceFee);
  const feeXlm = stroopsToXlm(feeStroops);

  if (!params.submit) {
    return {
      contractId: params.contractId,
      latestLedger,
      extendToLedgers: params.extendToLedgers,
      liveKeys,
      archivedKeys,
      simulatedResourceFeeStroops: feeStroops,
      simulatedResourceFeeXlm: feeXlm,
    };
  }

  if (!params.signerKeypair) {
    throw new Error(
      "Cannot submit ExtendFootprintTTLOp without KEEPALIVE_KEEPER_SECRET environment variable.",
    );
  }

  const liveAccount = await server.getAccount(params.signerKeypair.publicKey());
  const tx = new TransactionBuilder(liveAccount, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .setSorobanData(sorobanData)
    .addOperation(Operation.extendFootprintTtl({ extendTo: params.extendToLedgers }))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(params.signerKeypair);
  const sendResp = await server.sendTransaction(prepared);
  if (sendResp.status === "ERROR") {
    throw new Error(`ExtendFootprintTTLOp rejected: ${JSON.stringify(sendResp.errorResult)}`);
  }

  for (let i = 0; i < 30; i++) {
    const polled = await server.getTransaction(sendResp.hash);
    if (polled.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        contractId: params.contractId,
        latestLedger,
        extendToLedgers: params.extendToLedgers,
        liveKeys,
        archivedKeys,
        simulatedResourceFeeStroops: feeStroops,
        simulatedResourceFeeXlm: feeXlm,
        txHash: sendResp.hash,
        explorerUrl: explorerTxUrl(params.network, sendResp.hash),
      };
    }
    if (polled.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`ExtendFootprintTTLOp ${sendResp.hash} failed on-chain`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  throw new Error(`Timed out waiting for ExtendFootprintTTLOp ${sendResp.hash}`);
}
