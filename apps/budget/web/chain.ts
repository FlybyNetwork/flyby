// A pretend Stellar for the tests: it takes each signed payment once and keeps to a budget's limits, as the contract does.

import { Client as Budget } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import {
  Account, Address, buildAuthorizationEntryPreimage, FeeBumpTransaction, hash, Keypair, nativeToScVal, type Operation, type rpc, scValToNative, SorobanDataBuilder, StrKey,
  type Transaction, TransactionBuilder, xdr,
} from "@stellar/stellar-sdk";
import { CODE } from "./budgets.ts";
import { readTransfer } from "./x402.ts";

export const NET = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "" };
export const contractAt = (byte: number) => StrKey.encodeContract(new Uint8Array(32).fill(byte));
export const TOKEN_AT = contractAt(9);
const LEDGER_MS = 5000;
const DAY_LEDGERS = 17_280;
/** What a day of keeping an entry costs, as measured on testnet. */
const DAY_FEE = 5700;

interface Limits {
  /** In seconds. */
  ends?: number;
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
  /** The ledger that took each payment, by its number at the payer and by what was signed. */
  #used = new Map<string, number>();
  #paid = new Map<string, number>();
  /** A server forgets transactions after so many ledgers, and Stellar a payment's number once its last ledger is over. */
  remembers = 120_960;
  #numbers = new Map<string, bigint>();
  /** What a transfer costs to send, if the payer's balance needs no renewal. */
  fee = 30_000;
  /** Contracts of others that say they paid whatever they are asked about, and payers that refuse in the next ledger what they agree to now. */
  liars = new Set<string>();
  refusers = new Set<string>();
  /** The last ledger that keeps a contract's balance. The token renews it for 30 days once a day of those is over. */
  #lives = new Map<string, number>();

  get ledger() {
    return Math.floor(this.ms / LEDGER_MS) - 359_000_000;
  }

  #feeOf(from: string) {
    const left = (this.#lives.get(from) ?? Infinity) - this.ledger;
    return this.fee + (left < 29 * DAY_LEDGERS ? Math.ceil(((30 * DAY_LEDGERS - left) * DAY_FEE) / DAY_LEDGERS) : 0);
  }

  /** `days` is how long Stellar keeps its balance: longer than any test takes, unless one is about that. */
  open(at: string, limits: Limits, days = 90) {
    this.#lives.set(at, this.ledger + days * DAY_LEDGERS);
    this.budgets.set(at, { ...limits, spent: 0n });
  }

  paid(from?: string) {
    this.#close();
    return this.landed.filter((one) => one.isOk && (!from || one.from === from));
  }

  /** Why the payment can't go through now. */
  #refusal(tx: Transaction, ledger = this.ledger) {
    const { from, to, amount, nonce, until, asset, call } = transferOf(tx);
    const budget = this.budgets.get(from);
    if (asset !== TOKEN_AT) return "no such token";
    if (this.#used.has(`${from}.${nonce}`)) return "Error(Auth, ExistingValue)";
    if (ledger > until) return "Error(Auth, InvalidInput)";
    const entry = call.auth![0]!;
    const { signature } = credentialsOf(entry);
    const payload = hash(buildAuthorizationEntryPreimage(entry, until, NET.passphrase).toXdr());
    // Any other payer is an ordinary account with enough.
    if (!budget) return;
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
      if (BigInt(inner.sequence) !== this.numberOf(inner.source) + 1n) continue;
      this.#numbers.set(inner.source, BigInt(inner.sequence));
      const [first] = inner.operations;
      if (first!.type === "extendFootprintTtl") {
        const [key] = (inner.toEnvelope() as any).v1.tx.ext.sorobanData.resources.footprint.readOnly;
        const [, of] = scValToNative(key.contractData.key) as [string, string];
        this.#lives.set(of, Math.max(this.#lives.get(of)!, ledger + first.extendTo));
        this.landed.push({ hash, envelope: tx.toXdr(), ledger, from: inner.source, to: of, amount: 0n, isOk: true });
        continue;
      }
      const { from, to, amount, nonce, id } = transferOf(inner);
      const isOk = !this.#refusal(inner, ledger) && !this.refusers.has(from);
      if (isOk) {
        this.#used.set(`${from}.${nonce}`, ledger);
        this.#paid.set(id, ledger);
        const budget = this.budgets.get(from);
        if (budget) budget.spent += amount;
        if (this.#feeOf(from) > this.fee) this.#lives.set(from, ledger + 30 * DAY_LEDGERS);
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
    const seen = () => this.landed.filter(({ ledger }) => ledger <= now() && ledger > now() - this.remembers);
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
        const { functionName, contractAddress, args } = (func as any).invokeContract as xdr.InvokeContractArgs;
        const ready = { ...base, minResourceFee: String(this.fee), transactionData: new SorobanDataBuilder() };
        const at = Address.fromScAddress(contractAddress).toString();
        if (functionName.toString() === "allowance") {
          const { agent, to, atOnce, total, spent, ends = Math.floor(this.ms / 1000) + 3600 } = this.budgets.get(at)!;
          const { spec } = new Budget({ contractId: at, rpcUrl: NET.rpcUrl, networkPassphrase: NET.passphrase, allowHttp: true });
          const value = { owner: contractAt(1), agent: Buffer.from(agent.rawPublicKey()), token: TOKEN_AT, to, per_minute: atOnce, total, spent, ends: BigInt(ends), full_at: 0n };
          return { ...ready, result: { auth: [], retval: spec.nativeToScVal(value, xdr.ScSpecTypeDef.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: "Allowance" }))) } };
        }
        if (functionName.toString() === "paid") {
          if (this.liars.has(at)) return { ...ready, result: { auth: [], retval: xdr.ScVal.scvU32(1) } };
          if (!this.budgets.has(at)) return { ...base, error: "HostError: Error(WasmVm, MissingValue)" };
          const ledger = this.#paid.get(Buffer.from(scValToNative(args[0]!) as Uint8Array).toString("hex"));
          return { ...ready, result: { auth: [], retval: ledger && ledger <= now() ? xdr.ScVal.scvU32(ledger) : xdr.ScVal.scvVoid() } };
        }
        const error = this.#refusal(tx);
        if (error) return { ...base, ...refusal(error, transferOf(tx).from) };
        const { from, to, amount, asset } = transferOf(tx);
        const event = { type: { name: "contract" }, contractId: (Address.fromString(asset).toScAddress() as any).contractId, body: { v0: transferEvent(from, to, amount) } };
        return { ...ready, minResourceFee: String(this.#feeOf(from)), events: [{ event }], result: { auth: [], retval: xdr.ScVal.scvVoid() } };
      },
      sendTransaction: async (tx: Transaction) => ({ status: "PENDING", hash: this.send(tx) }),
      getTransaction: async (hash: string) => {
        const found = seen().find((one) => one.hash === hash);
        const base = { latestLedgerCloseTime: Math.floor(this.ms / 1000), latestLedger: now() };
        if (!found) return { ...base, status: "NOT_FOUND" };
        return { ...base, status: found.isOk ? "SUCCESS" : "FAILED", envelopeXdr: xdr.TransactionEnvelope.fromXdr(found.envelope, "base64") };
      },
      getHealth: async () => ({ status: "healthy", latestLedger: now(), oldestLedger: now() - this.remembers + 1, ledgerRetentionWindow: this.remembers }),
      getEvents: async ({ startLedger, cursor, filters: [{ contractIds, topics: [wanted] }], limit }: any) => {
        const latestLedger = now(), [from, skip] = cursor ? cursor.split("-").map(Number) : [startLedger, 0];
        if (from <= latestLedger - this.remembers || (from > latestLedger && !cursor)) throw new Error("startLedger must be within the ledger range");
        const found = seen().filter(({ ledger, isOk, amount }) => isOk && amount && ledger >= from).map(({ hash, envelope, ...one }) => {
          const { topics, data } = transferEvent(one.from, one.to, one.amount);
          return { txHash: hash, ledger: one.ledger, value: data, topics: topics.map((topic) => topic.toXdr("base64")) };
        });
        const all = found.filter(({ topics }) => contractIds.includes(TOKEN_AT) && wanted.every((topic: string, i: number) => topic === "*" || topic === topics[i]));
        // Where it goes on: from a ledger, and how many of what was found there since were given before.
        const events = all.slice(skip, skip + limit);
        return { latestLedger, events, cursor: events.length < limit ? `${latestLedger + 1}-0` : `${from}-${skip + limit}` };
      },
      prepareTransaction: async (tx: Transaction) => tx,
      getLedgerEntries: async (key: xdr.LedgerKey) => {
        const { contract, key: name } = (key as any).contractData, latestLedger = now(), at = Address.fromScAddress(contract).toString();
        if (name.type === "scvLedgerKeyContractInstance") {
          const code = this.budgets.has(at) ? Buffer.from(CODE, "hex") : this.liars.has(at) ? Buffer.alloc(32, 7) : undefined;
          return { latestLedger, entries: code ? [{ key, val: { contractData: { val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable: xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(code)), storage: null })) } } }] : [] };
        }
        const live = this.#lives.get((scValToNative(name) as [string, string])[1]);
        return { latestLedger, entries: live === undefined ? [] : [{ key, liveUntilLedgerSeq: live }] };
      },
    } as unknown as rpc.Server;
  }
}

/** What a transaction pays, however its signature is wrapped. */
function transferOf(tx: Transaction) {
  const { credentials } = (tx.operations[0] as Operation.InvokeHostFunction).auth![0]!;
  if (credentials.type !== "sorobanCredentialsAddressWithDelegates") return readTransfer(tx.toXdr(), NET);
  const plain = xdr.TransactionEnvelope.fromXdr(tx.toXdr(), "base64");
  const { auth } = ((plain as any).v1.tx.operations[0].body.invokeHostFunctionOp) as { auth: xdr.SorobanAuthorizationEntry[] };
  auth[0] = new xdr.SorobanAuthorizationEntry({ rootInvocation: auth[0]!.rootInvocation, credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials.addressWithDelegates.addressCredentials) });
  return readTransfer(plain.toXdr("base64"), NET);
}
const credentialsOf = ({ credentials }: xdr.SorobanAuthorizationEntry) => credentials.type === "sorobanCredentialsAddressWithDelegates" ? credentials.addressWithDelegates.addressCredentials
  : credentials.type === "sorobanCredentialsAddressV2" ? credentials.addressV2 : (credentials as Extract<typeof credentials, { type: "sorobanCredentialsAddress" }>).address;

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
  const all = new Map<string, string>(), given = new Set<string>();
  const name = (one: T) => one.key ?? one.id!;
  const set = (one: T) => void all.set(name(one), JSON.stringify(one));
  return { all: () => [...all.values()].map((one) => JSON.parse(one) as T), get: (key: string) => (all.has(key) ? (JSON.parse(all.get(key)!) as T) : undefined), set, add: set, drop: (one: T) => void (all.delete(name(one)), given.delete(name(one))), give: (key: string) => !given.has(key) && !!given.add(key), isGiven: (key: string) => given.has(key) };
}

export const feeBump = (tx: Transaction, payer: Keypair) => {
  const bumped = TransactionBuilder.buildFeeBumpTransaction(payer, "100000", tx, NET.passphrase);
  bumped.sign(payer);
  return bumped;
};
