import { readOptions, type StellarNetwork } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import { Address, Contract, FeeBumpTransaction, nativeToScVal, type Operation, rpc, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { CODE } from "./budgets.ts";
import { signedOf, type Transfer } from "./x402.ts";

/** "waits" can still be paid, and "over" never was and never will be. "unknown" was so long ago that Stellar's server doesn't have that
 * time any more. */
export type Fate = "paid" | "waits" | "over" | "unknown";

/** The most ledgers before its last one that a payment can land in: a shop takes no signature that lasts for more than a minute, and
 * a ledger takes a second at least. */
const LASTS = 65;
/** Events that Stellar's server gives at once. */
const PAGE = 1000;
/** Transactions that it is asked for at once. */
const ABREAST = 10;

/** What a budget's own contract says of a payment. It remembers each one. The contract has to be known: any other can say anything. */
export async function budgetSays(net: StellarNetwork, server: rpc.Server, { from, until, id }: Pick<Transfer, "from" | "until" | "id">): Promise<Fate> {
  const { simulation } = await new Account({ ...readOptions(net), server, contractId: from }).paid({ payload: Buffer.from(id, "hex") });
  if (!simulation || !("result" in simulation) || !simulation.result) throw new Error("The budget doesn't say whether it paid");
  return simulation.result.retval.type === "scvU32" ? "paid" : simulation.latestLedger > until ? "over" : "waits";
}

/** `by` is the account whose transaction a payment landed in. */
export interface Landed { fate: Fate; transaction?: string; by?: string }

/** What Stellar says of a payment from anybody. A shop goes by this alone, and never by what the payer or its contract says. */
export async function stellarSays(net: StellarNetwork, server: rpc.Server, transfer: Transfer): Promise<Landed> {
  const said = (await isBudget(server, transfer.from)) ? await budgetSays(net, server, transfer) : undefined;
  if (said && said !== "paid") return { fate: said };
  const landed = await find(net, server, transfer, !!said);
  if (!said || landed.fate === "paid") return landed;
  // A budget knows it for longer than Stellar's server, and is never wrong about it: that server doesn't show it yet.
  return { fate: landed.fate === "unknown" ? said : "waits" };
}

/** Finds the transaction that a payment landed in, by its transfer. Of one that surely landed, `isPaid`, it's also one with other signatures of
 * the payer beside it. */
async function find(net: StellarNetwork, server: rpc.Server, transfer: Transfer, isPaid: boolean): Promise<Landed> {
  const { asset, from, to, amount, id, until } = transfer;
  const topics = [[nativeToScVal("transfer", { type: "symbol" }), Address.fromString(from).toScVal(), Address.fromString(to).toScVal()].map((topic) => topic.toXdr("base64")).concat("*")];
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [asset], topics }];
  const start = Math.max(until - LASTS, 1);
  let latest = Infinity;
  let among: Landed | undefined;
  for (let cursor: string | undefined; ;) {
    const page = await server.getEvents({ filters, limit: PAGE, ...(cursor ? { cursor } : { startLedger: start }) } as rpc.Server.GetEventsRequest).catch(async (e) => {
      if ((await server.getHealth()).oldestLedger <= start) throw e;
    });
    if (!page) return { fate: "unknown" };
    latest = Math.min(latest, page.latestLedger);
    const same = page.events.filter(({ value }) => {
      const moved = scValToNative(value) as bigint | { amount: bigint };
      return (typeof moved === "bigint" ? moved : moved.amount) === amount;
    });
    for (let i = 0; i < same.length; i += ABREAST) {
      const found = await Promise.all(same.slice(i, i + ABREAST).map(async ({ txHash }) => {
        const tx = await server.getTransaction(txHash);
        if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error("Stellar's server doesn't have a transaction that it told of");
        // The transfer is for one payment only: what a payer signed with it could else count as well.
        const { signed, by } = readSigned(tx.envelopeXdr, net, from);
        return signed.includes(id) ? { isAlone: signed.length === 1, landed: { fate: "paid" as const, transaction: txHash, by } } : undefined;
      }));
      const alone = found.find((one) => one?.isAlone);
      if (alone) return alone.landed;
      among ??= found.find(Boolean)?.landed;
    }
    if (page.events.length < PAGE) return isPaid && among ? among : { fate: latest > until ? "over" : "waits" };
    cursor = page.cursor;
  }
}

/** Whether an address is a budget: its code is ours, which nobody can change. */
async function isBudget(server: rpc.Server, address: string) {
  if (!StrKey.isValidContract(address)) return false;
  const { entries: [entry] } = await server.getLedgerEntries(new Contract(address).getFootprint());
  const instance = (entry?.val as (xdr.LedgerEntryData & { contractData?: xdr.ContractDataEntry }) | undefined)?.contractData?.val;
  const code = instance?.type === "scvContractInstance" ? instance.instance.executable : undefined;
  return code?.type === "contractExecutableWasm" && Buffer.from(code.wasmHash.toBytes()).toString("hex") === CODE;
}

/** What `from` signed in a transaction, by what each signature is of, and whose transaction it is, whoever paid its fee. */
function readSigned(envelope: xdr.TransactionEnvelope, { passphrase }: StellarNetwork, from: string) {
  const tx = TransactionBuilder.fromXdr(envelope.toXdr("base64"), passphrase);
  const { operations: [call], source: by } = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
  const signed = ((call as Operation.InvokeHostFunction).auth ?? []).flatMap((entry) => {
    const signed = signedOf(entry, passphrase);
    return signed?.address === from ? [signed.id] : [];
  });
  return { signed, by };
}
