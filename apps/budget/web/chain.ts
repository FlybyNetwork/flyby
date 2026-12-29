// A pretend Stellar for the tests: it takes each signed payment once and keeps to a budget's limits, as the contract does.

import { Client as Budget } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import {
  Account, Address, buildAuthorizationEntryPreimage, FeeBumpTransaction, hash, Keypair, nativeToScVal, type Operation, type rpc, scValToNative, SorobanDataBuilder, StrKey,
  type Transaction, TransactionBuilder, xdr,
} from "@stellar/stellar-sdk";
import { readTransfer } from "./x402.ts";

export const NET = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "" };
export const contractAt = (byte: number) => StrKey.encodeContract(new Uint8Array(32).fill(byte));
export const TOKEN_AT = contractAt(9);
const LEDGER_MS = 5000;

interface Limits {
  agent: Keypair;
  to: string[];
  atOnce: bigint;
  total: bigint;
}

export class Chain {
  ms = 1_800_000_000_000;
  budgets = new Map<string, Limits & { spent: bigint }>();
  /** The transactions that landed. */
  landed: { hash: string; envelope: string; ledger: number; from: string; to: string; amount: bigint; isOk: boolean }[] = [];
  /** Those that were sent land in the next ledger. */
  #sent = new Map<string, { tx: Transaction | FeeBumpTransaction; ledger: number }>();
  #used = new Set<string>();
  #numbers = new Map<string, bigint>();
  /** What a transfer costs to send. */
  fee = 30_000;

  get ledger() {
    return Math.floor(this.ms / LEDGER_MS) - 359_000_000;
  }

  open(at: string, limits: Limits) {
    this.budgets.set(at, { ...limits, spent: 0n });
  }

  paid(from?: string) {
    this.#close();
    return this.landed.filter((one) => one.isOk && (!from || one.from === from));
  }

  /** Why the payment can't go through now. */
  #refusal(tx: Transaction, ledger = this.ledger) {
    const { from, to, amount, nonce, until, asset, call } = readTransfer(tx.toXdr(), NET);
    const budget = this.budgets.get(from);
    if (!budget || asset !== TOKEN_AT) return "no such budget";
    if (this.#used.has(`${from}.${nonce}`)) return "Error(Auth, ExistingValue)";
    if (ledger > until) return "Error(Auth, InvalidInput)";
    const entry = call.auth![0]!;
    const { signature } = entry.credentials.type === "sorobanCredentialsAddressV2" ? entry.credentials.addressV2 : (entry.credentials as any).address;
    const payload = hash(buildAuthorizationEntryPreimage(entry, until, NET.passphrase).toXdr());
    if (signature.type !== "scvBytes" || !budget.agent.verify(payload, scValToNative(signature))) return "Error(Crypto, InvalidInput)";
    if (!budget.to.includes(to)) return "Error(Contract, #6)";
    if (budget.spent + amount > budget.atOnce) return "Error(Contract, #8)";
    if (budget.spent + amount > budget.total) return "Error(Contract, #9)";
  }

  /** The number of an account's last transaction. */
  numberOf(account: string) {
    return this.#numbers.get(account) ?? 1n;
  }

  #close() {
    for (const [hash, { tx, ledger }] of this.#sent) {
      if (ledger > this.ledger) continue;
      this.#sent.delete(hash);
      const inner = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
      const { from, to, amount, nonce } = readTransfer(inner.toXdr(), NET);
      if (BigInt(inner.sequence) !== this.numberOf(inner.source) + 1n) continue;
      this.#numbers.set(inner.source, BigInt(inner.sequence));
      const isOk = !this.#refusal(inner, ledger);
      if (isOk) {
        this.#used.add(`${from}.${nonce}`);
        this.budgets.get(from)!.spent += amount;
      }
      this.landed.push({ hash, envelope: tx.toXdr(), ledger, from, to, amount, isOk });
    }
  }

  send(tx: Transaction | FeeBumpTransaction) {
    const hash = Buffer.from(tx.hash()).toString("hex");
    if (!this.landed.some((one) => one.hash === hash)) this.#sent.set(hash, { tx, ledger: this.ledger + 1 });
    return hash;
  }

  /** `isBehind` makes a server that hasn't heard of the last ledgers. */
  server(behind = 0) {
    const now = () => (this.#close(), this.ledger - behind);
    const seen = () => this.landed.filter(({ ledger }) => ledger <= now());
    return {
      getLatestLedger: async () => ({ sequence: now(), closeTime: String(Math.floor(this.ms / 1000)) }),
      getLedgers: async ({ startLedger }: { startLedger: number }) => ({
        latestLedgerCloseTime: String(Math.floor(this.ms / 1000)),
        ledgers: [{ sequence: startLedger, ledgerCloseTime: String(Math.floor(this.ms / 1000) - (now() - startLedger) * 5) }],
      }),
      getAccount: async (address: string) => (now(), new Account(address, String(this.numberOf(address)))),
      getNetwork: async () => ({ passphrase: NET.passphrase }),
      simulateTransaction: async (tx: Transaction) => {
        const { func } = tx.operations[0] as Operation.InvokeHostFunction;
        const base = { _parsed: true, id: "1", latestLedger: now(), events: [] as unknown[] };
        const { functionName, contractAddress } = (func as any).invokeContract as xdr.InvokeContractArgs;
        const ready = { ...base, minResourceFee: String(this.fee), transactionData: new SorobanDataBuilder() };
        if (functionName.toString() === "allowance") {
          const at = Address.fromScAddress(contractAddress).toString();
          const { agent, to, atOnce, total, spent } = this.budgets.get(at)!;
          const { spec } = new Budget({ contractId: at, rpcUrl: NET.rpcUrl, networkPassphrase: NET.passphrase, allowHttp: true });
          const value = { owner: contractAt(1), agent: Buffer.from(agent.rawPublicKey()), token: TOKEN_AT, to, per_minute: atOnce, total, spent, ends: 0n, full_at: 0n };
          return { ...ready, result: { auth: [], retval: spec.nativeToScVal(value, xdr.ScSpecTypeDef.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: "Allowance" }))) } };
        }
        const error = this.#refusal(tx);
        if (error) return { ...base, ...refusal(error, readTransfer(tx.toXdr(), NET).from) };
        const { from, to, amount, asset } = readTransfer(tx.toXdr(), NET);
        const event = { type: { name: "contract" }, contractId: (Address.fromString(asset).toScAddress() as any).contractId, body: { v0: transferEvent(from, to, amount) } };
        return { ...ready, events: [{ event }], result: { auth: [], retval: xdr.ScVal.scvVoid() } };
      },
      sendTransaction: async (tx: Transaction) => ({ status: "PENDING", hash: this.send(tx) }),
      getTransaction: async (hash: string) => {
        const found = seen().find((one) => one.hash === hash);
        const base = { latestLedgerCloseTime: Math.floor(this.ms / 1000), latestLedger: now() };
        if (!found) return { ...base, status: "NOT_FOUND" };
        return { ...base, status: found.isOk ? "SUCCESS" : "FAILED", envelopeXdr: xdr.TransactionEnvelope.fromXdr(found.envelope, "base64") };
      },
      getEvents: async ({ startLedger }: { startLedger: number }) => ({
        latestLedger: now(), oldestLedger: 1, cursor: "",
        events: seen().filter(({ ledger, isOk }) => isOk && ledger >= startLedger).map(({ hash, ledger }) => ({ txHash: hash, ledger })),
      }),
    } as unknown as rpc.Server;
  }
}

/** Stellar says that a contract refused in what it logged, and else only that the payment wasn't authorised. */
function refusal(error: string, at: string) {
  const code = Number(/Contract, #(\d+)/.exec(error)?.[1]);
  const topics = [nativeToScVal("error", { type: "symbol" }), xdr.ScVal.scvError(xdr.ScError.sceContract(code))];
  const event = { contractId: (Address.fromString(at).toScAddress() as any).contractId, body: { v0: { topics } } };
  return { error: `HostError: ${code ? "Error(Auth, InvalidAction)" : error}\nmore`, events: code ? [{ event }] : [] };
}

const transferEvent = (from: string, to: string, amount: bigint) => ({
  topics: [nativeToScVal("transfer", { type: "symbol" }), Address.fromString(from).toScVal(), Address.fromString(to).toScVal(), nativeToScVal("native")],
  data: nativeToScVal(amount, { type: "i128" }),
});

/** Keeps in memory what the programs keep in files. */
export function memory<T extends { id?: string; key?: string }>() {
  const all = new Map<string, string>();
  const name = (one: T) => one.key ?? one.id!;
  const set = (one: T) => void all.set(name(one), JSON.stringify(one));
  return { all: () => [...all.values()].map((one) => JSON.parse(one) as T), set, add: set, drop: (one: T) => void all.delete(name(one)) };
}

export const feeBump = (tx: Transaction, payer: Keypair) => {
  const bumped = TransactionBuilder.buildFeeBumpTransaction(payer, "100000", tx, NET.passphrase);
  bumped.sign(payer);
  return bumped;
};
