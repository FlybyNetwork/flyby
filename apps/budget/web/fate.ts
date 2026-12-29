import { readOptions, type StellarNetwork } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import { Address, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import type { Transfer } from "./x402.ts";

/** "waits" can still be paid, and "over" never was and never will be. "unknown" can't be told any more. */
export type Fate = "paid" | "waits" | "over" | "unknown";

/** What became of a payment, as Stellar has it. Both the buyer and the shop go by this alone, and not by what the other says or by a
 * transaction that they know of: anybody can send a signed payment, in a transaction of any form. */
export async function fateOf(net: StellarNetwork, server: rpc.Server, { from, nonce, until, id }: Pick<Transfer, "from" | "nonce" | "until" | "id">): Promise<Fate> {
  const told = StrKey.isValidContract(from) ? await remembered(net, server, from, id) : undefined;
  if (told) return told.isPaid ? "paid" : told.ledger > until ? "over" : "waits";
  // Any other account's payments are remembered only by their number, which Stellar drops with the last ledger that takes them.
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: Address.fromString(from).toScAddress(), key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })), durability: xdr.ContractDataDurability.temporary,
  }));
  const { entries, latestLedger } = await server.getLedgerEntries(key);
  return entries.length ? "paid" : latestLedger > until ? "unknown" : "waits";
}

/** What a budget's contract says of a payment, and as of which ledger. Undefined for a contract of another kind. */
async function remembered(net: StellarNetwork, server: rpc.Server, budget: string, id: string) {
  const { simulation } = await new Account({ ...readOptions(net), server, contractId: budget }).paid({ payload: Buffer.from(id, "hex") });
  if (!simulation || !("result" in simulation) || !simulation.result) return;
  return { isPaid: simulation.result.retval.type === "scvU32", ledger: simulation.latestLedger };
}
