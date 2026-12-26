import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import type { ContractRentEstimate, RentQuote } from "./types.js";

const STROOPS_PER_XLM = 10_000_000n;
const LEDGERS_PER_DAY = 17_280;

export const DEFAULT_RENT_HORIZONS: readonly { label: string; ledgers: number }[] = [
  { label: "+30d", ledgers: 30 * LEDGERS_PER_DAY }, // 518,400 ledgers
  { label: "+90d", ledgers: 90 * LEDGERS_PER_DAY }, // 1,555,200 ledgers
  { label: "Max (~180d)", ledgers: 3_110_400 }, // Protocol 30 Mainnet max TTL
];

/** Formats stroops (integer string or bigint) into human-readable XLM with up to 7 decimals. */
export function stroopsToXlm(stroops: string | bigint): string {
  const val = typeof stroops === "bigint" ? stroops : BigInt(stroops);
  const whole = val / STROOPS_PER_XLM;
  const frac = (val % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return frac.length > 0 ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Estimates actual network-quoted resource fee / rent for extending a set of read-only ledger keys
 * using real `rpc.Server.simulateTransaction` with `Operation.extendFootprintTtl`.
 *
 * Never fabricates linear estimates: if simulation fails, reports `simulated: false` with the error.
 */
export async function estimateExtendRentForContract(
  server: rpc.Server,
  readOnlyKeys: readonly xdr.LedgerKey[],
  networkPassphrase: string,
  sourcePublicKey?: string,
  horizons: readonly { label: string; ledgers: number }[] = DEFAULT_RENT_HORIZONS,
): Promise<RentQuote[]> {
  const pubKey = sourcePublicKey ?? Keypair.random().publicKey();
  const dummyAccount = new Account(pubKey, "0");

  const quotes: RentQuote[] = [];
  for (const horizon of horizons) {
    try {
      const sorobanData = new SorobanDataBuilder()
        .setReadOnly([...readOnlyKeys])
        .build();

      const tx = new TransactionBuilder(dummyAccount, {
        fee: BASE_FEE,
        networkPassphrase,
      })
        .setSorobanData(sorobanData)
        .addOperation(
          Operation.extendFootprintTtl({
            extendTo: horizon.ledgers,
          }),
        )
        .setTimeout(30)
        .build();

      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationSuccess(sim)) {
        const feeStroops = String(sim.minResourceFee);
        quotes.push({
          label: horizon.label,
          targetLedgersFromNow: horizon.ledgers,
          estimatedDays: Number((horizon.ledgers / LEDGERS_PER_DAY).toFixed(1)),
          simulated: true,
          minResourceFeeStroops: feeStroops,
          minResourceFeeXlm: stroopsToXlm(feeStroops),
        });
      } else {
        quotes.push({
          label: horizon.label,
          targetLedgersFromNow: horizon.ledgers,
          estimatedDays: Number((horizon.ledgers / LEDGERS_PER_DAY).toFixed(1)),
          simulated: false,
          minResourceFeeStroops: null,
          minResourceFeeXlm: null,
          error: rpc.Api.isSimulationError(sim) ? sim.error : "Simulation did not succeed",
        });
      }
    } catch (err) {
      quotes.push({
        label: horizon.label,
        targetLedgersFromNow: horizon.ledgers,
        estimatedDays: Number((horizon.ledgers / LEDGERS_PER_DAY).toFixed(1)),
        simulated: false,
        minResourceFeeStroops: null,
        minResourceFeeXlm: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return quotes;
}

/**
 * Convenience wrapper to estimate `ExtendFootprintTTLOp` rent for one or more contract IDs
 * by querying their live instance footprints and simulating `+30d`, `+90d`, and `Max`.
 */
export async function estimateExtendRent(
  rpcUrl: string,
  contractIds: readonly string[],
  networkPassphrase: string,
  sourcePublicKey?: string,
): Promise<ContractRentEstimate[]> {
  const server = new rpc.Server(rpcUrl);
  const results: ContractRentEstimate[] = [];

  for (const contractId of contractIds) {
    const instanceKey = new Contract(contractId).getFootprint();
    const quotes = await estimateExtendRentForContract(
      server,
      [instanceKey],
      networkPassphrase,
      sourcePublicKey,
    );
    results.push({ contractId, quotes });
  }

  return results;
}
