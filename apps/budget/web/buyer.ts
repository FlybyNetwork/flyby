import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BID, openRpc, readOptions, type StellarNetwork } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import { Address, authorizeInvocation, type Keypair, nativeToScVal, Operation, rpc, scValToNative, Account as Source, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { exact } from "../../money.ts";
import { save } from "../../saved.ts";
import { budgetSays } from "./fate.ts";
import { type Asked, LEDGER_S, networkOf, type Offer, pack, type Payment, PAYMENT_ID, readTransfer, SCHEME, type Settled, unpack, VERSION } from "./x402.ts";

/** A signature lasts no longer than this, whatever the shop allows. */
const LONGEST_S = 300;
/** So long the shop has for its offer, and for an answer that it lands a payment for first. */
const [OFFER_MS, ANSWER_MS] = [30_000, 120_000];
/** So long it asks for an answer once it's paid, and at the most if nobody says whether it is. By then a signature is over. */
const [PAID_MS, PATIENCE_MS] = [30_000, (LONGEST_S + 60) * 1000];
/** After that it no longer asks for an answer that it paid for. Our shop keeps one so long. */
const GIVE_UP_MS = 7 * 24 * 60 * 60_000;
/** The most that it reads of an offer, and of an answer that it paid for, in bytes. */
const [OFFER_BYTES, ANSWER_BYTES] = [1_000_000, 100_000_000];
/** What the lock of a folder says if another process has it. */
const SQLITE_BUSY = 5;
/** The transaction needs a sender until the shop puts its own in. Nobody has the key of this one. */
const NOBODY = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

/** What the budget says about a payment that it doesn't allow, by the numbers in stellar/allowance. */
const REFUSED: Record<number, string> = {
  6: "the budget's owner didn't name this shop",
  8: "it's more than the budget allows at once, or for now",
  9: "less is left in the budget",
  10: "the budget's time is up",
};

/** A payment that was signed. It's kept until its answer is here. */
export interface Signed {
  id: string;
  url: string;
  payment: Payment;
  at: number;
  /** Once it's here, in base64, until whoever bought it has it. */
  answer?: string;
  transaction?: string;
}

export interface Kept<T = Signed> {
  all(): T[];
  /** Again takes the place of the one before. */
  add(one: T): void;
  drop(one: T): void;
}

/** Keeps them in a folder, a file for each. */
export function inFolder<T extends { id: string } = Signed>(folder: string): Kept<T> {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const fileOf = (id: string) => join(folder, `${id}.json`);
  return {
    all: () => readdirSync(folder).filter((name) => name.endsWith(".json")).flatMap((name) => {
      try {
        return JSON.parse(readFileSync(join(folder, name), "utf8")) as T;
      } catch (e) {
        // Another program with this folder has just dropped it.
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
    }),
    add: (one) => save(fileOf(one.id), one),
    drop: ({ id }) => rmSync(fileOf(id), { force: true }),
  };
}

/** Open for as long as the process is, which then lets go of the locks, however it ends. */
const locks: DatabaseSync[] = [];
/** Has this process be the only one with a folder, or throws. Two at once could take the answer to one payment for two purchases, and the
 * one that forgets its own would pay again. */
export function alone(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(folder, "lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    lock.close();
    throw (e as { errcode?: number }).errcode === SQLITE_BUSY ? new Error("Nothing was bought: another program is buying with this key now. Start this one again once that has ended", { cause: e }) : e;
  }
  locks.push(lock);
}

export interface Bought {
  /** The same each time that the same answer is given. */
  id: string;
  answer: Buffer;
  /** The payment on Stellar, as the shop names it. None if it asked for nothing. */
  transaction?: string;
  amount: bigint;
}

/** `said` is what the shop says of it, apart from our own words: it can be anything, also an order to whoever reads it. */
class Failed extends Error {
  readonly own: string;
  readonly said: string | undefined;
  constructor(own: string, { said, ...options }: ErrorOptions & { said?: string } = {}) {
    super(said ? `${own}. The shop: ${said}` : own, options);
    this.own = own;
    this.said = said;
  }
}
/** Surely nothing was paid for this. */
export class NotPaid extends Failed {}
/** It was paid and there is no answer, or nobody knows yet whether it was paid. It's kept, and asked for again before anything else is bought there. */
export class Owed extends Failed {}

/** Whether its time is up. Then it pays nothing more, and what was left may be with its owner. */
export const isOver = ({ ends }: { ends: bigint }) => Number(ends) * 1000 <= Date.now();

/** What a shop says may hold anything. */
const plain = (text: unknown) => String(text).replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
const because = (e: unknown) => plain(e instanceof Error ? e.message : e);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The payments that are being asked about now, for each `kept`: of all buyers that share one, only one may take an answer. */
const asking = new WeakMap<Kept, Set<string>>();

/** Buys at web addresses that ask for payment by x402, from a budget on Stellar. The budget's contract holds the limits: nothing
 * here can pay more than it allows. */
export class Buyer {
  #net: StellarNetwork;
  #server: rpc.Server;
  #budget: string;
  #key: Keypair;
  #kept: Kept;
  #busy: Set<string>;

  /** `budget` is the address of its contract, and `key` the program's. `kept` is one for all budgets of the program: an answer that is
   * still owed comes first, whichever of them paid. */
  constructor(net: StellarNetwork, budget: string, key: Keypair, kept: Kept, server = openRpc(net)) {
    this.#net = net;
    this.#server = server;
    this.#budget = budget;
    this.#key = key;
    this.#kept = kept;
    this.#busy = asking.get(kept) ?? new Set();
    asking.set(kept, this.#busy);
  }

  /** The budget as it stands. */
  async look() {
    return (await new Account({ ...readOptions(this.#net), server: this.#server, contractId: this.#budget }).allowance()).result;
  }

  /** What is left, to say at the end. If nobody can tell, what was done before is done all the same. */
  async left() {
    return this.look().then((budget) => (isOver(budget) ? "The budget's time is up" : `${exact(budget.total - budget.spent)} of ${exact(budget.total)} XLM is left in the budget`), (e) => `Stellar doesn't say what is left in the budget: ${because(e)}`);
  }

  /** What an address sells, as its shop says: the prices that the budget can pay, in its token's smallest part, and why it can't pay the
   * others. Nothing is signed. */
  async offers(url: string) {
    const { status, headers } = await ask(url);
    if (status !== 402) return { about: "", prices: [], others: [] };
    const { resource, accepts } = unpack(headers.get("payment-required")!) as Asked;
    const budget = await this.look();
    const all = accepts.map((offer) => ({ price: String(offer?.amount), why: this.#whyNot(offer, budget) }));
    return { about: plain(resource?.description ?? ""), prices: all.flatMap(({ price, why }) => (why ? [] : [BigInt(price)])), others: all.flatMap(({ why }) => why ?? []) };
  }

  /** Gets what is at `url`, and pays `most` for it at the most. What was paid there before without an answer comes first, instead of
   * a new payment. An answer is kept until `take` is done with it, so a program that stops before has it the next time. Throws `NotPaid` or
   * `Owed` without an answer. */
  async buy(url: string, most: bigint, take: (bought: Bought) => void | Promise<void>): Promise<Bought> {
    const tried = new Set<string>();
    let owed: unknown;
    // Read again each time: another purchase may have got its answer meanwhile.
    for (let signed; (signed = this.#kept.all().find(({ url: at, id }) => at === url && !tried.has(id) && !this.#busy.has(id))); tried.add(signed.id)) {
      try {
        return await this.#finish(signed, most, take);
      } catch (e) {
        if (!(e instanceof NotPaid)) owed ??= e;
      }
    }
    if (owed) throw owed;
    const first = await ask(url).catch((e) => {
      throw new NotPaid(`Nothing was paid. ${plain(url)} doesn't answer: ${because(e)}`, { cause: e });
    });
    if (first.status !== 402) {
      if (!first.isOk) throw new NotPaid(`Nothing was paid. ${plain(url)} answers ${first.status}`);
      const free = { id: randomUUID(), answer: first.body, amount: 0n };
      await take(free);
      return free;
    }
    const signed = await this.#sign(url, first.headers.get("payment-required"), most).catch((e) => {
      throw e instanceof NotPaid ? e : new NotPaid(`Nothing was paid: ${because(e)}`, { cause: e });
    });
    this.#busy.add(signed.id);
    // Before it's sent: what isn't kept could be paid twice.
    this.#kept.add(signed);
    return this.#finish(signed, most, take);
  }

  /** Signs for what the shop asks, if the budget would pay it. Nothing is sent. */
  async #sign(url: string, header: string | null, most: bigint): Promise<Signed> {
    let asked: Asked;
    try {
      asked = unpack(header!) as Asked;
      if (asked.x402Version !== VERSION || !Array.isArray(asked.accepts)) throw new Error("Another version");
    } catch (e) {
      throw new NotPaid("Nothing was paid: the shop doesn't say what it wants as x402's version 2 does", { cause: e });
    }
    const offer = this.#choose(asked.accepts, await this.look(), most);
    const args = new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(offer.asset).toScAddress(),
      functionName: "transfer",
      args: [Address.fromString(this.#budget).toScVal(), Address.fromString(offer.payTo).toScVal(), nativeToScVal(BigInt(offer.amount), { type: "i128" })],
    });
    const { sequence } = await this.#server.getLatestLedger();
    const until = sequence + Math.ceil(Math.min(offer.maxTimeoutSeconds, LONGEST_S) / LEDGER_S);
    const entry = await authorizeInvocation({
      signer: async (_, payload) => ({ signatureScVal: xdr.ScVal.scvBytes(this.#key.sign(payload)) }),
      validUntilLedgerSeq: until,
      invocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(args), subInvocations: [] }),
      networkPassphrase: this.#net.passphrase,
      publicKey: this.#budget,
    });
    const tx = new TransactionBuilder(new Source(NOBODY, "0"), { fee: BID, networkPassphrase: this.#net.passphrase })
      .addOperation(Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(args), auth: [entry] }))
      .setTimeout(0)
      .build();
    const tried = await this.#server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(tried)) {
      throw new NotPaid(`Nothing was paid: ${REFUSED[codeOf(tried, this.#budget)] ?? `Stellar refuses it: ${plain(tried.error)}`}`, { cause: tried.error });
    }
    const id = randomUUID();
    const known = asked.extensions?.[PAYMENT_ID];
    return {
      id, url, at: Date.now(),
      payment: {
        x402Version: VERSION,
        resource: asked.resource,
        accepted: offer,
        payload: { transaction: rpc.assembleTransaction(tx, tried).build().toXdr() },
        ...(known ? { extensions: { [PAYMENT_ID]: { ...known, info: { ...known.info, id } } } } : {}),
      },
    };
  }

  #choose(offers: Offer[], { token, to }: { token: string; to: string[] }, most: bigint) {
    const [ours] = offers.filter((offer) => !this.#whyNot(offer, { token, to })).sort((one, other) => Number(BigInt(one.amount) - BigInt(other.amount)));
    if (!ours) {
      const said = offers.map((offer) => this.#whyNot(offer, { token, to })).join("; ");
      throw new NotPaid(`Nothing was paid: ${said ? "the budget can't pay what the shop asks for" : "the shop takes no payment"}`, { said });
    }
    if (BigInt(ours.amount) > most) throw new NotPaid(`Nothing was paid: the shop asks for ${ours.amount}, and you pay ${most} at the most`);
    return ours;
  }

  /** Why the budget can't pay an offer, whatever it costs. */
  #whyNot(offer: Offer | undefined, { token, to }: { token: string; to: string[] }) {
    const network = networkOf(this.#net);
    if (offer?.scheme !== SCHEME || offer.network !== network || offer.extra?.areFeesSponsored !== true) {
      return `it takes no payment by x402's "${SCHEME}" on ${network} with its own fee, but by "${plain(offer?.scheme)}" on ${plain(offer?.network)}`;
    }
    if (offer.asset !== token) return `it wants another token, ${plain(offer.asset)}`;
    if (!to.includes(offer.payTo)) return `it wants to be paid at ${plain(offer.payTo)}, which the budget's owner didn't name`;
    const { amount, maxTimeoutSeconds } = offer;
    if (typeof amount !== "string" || !/^[1-9]\d{0,30}$/.test(amount) || !Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds <= 0) return "its price can't be read";
  }

  /** Sends one payment until its answer is here. Stellar takes it once, however often it's sent, and it's given up only when the
   * budget says that it wasn't paid and can't be any more. */
  async #finish(signed: Signed, most: bigint, take: (bought: Bought) => void | Promise<void>): Promise<Bought> {
    this.#busy.add(signed.id);
    try {
      const { accepted, payload } = signed.payment;
      const amount = BigInt(accepted.amount), transfer = readTransfer(payload.transaction, this.#net);
      const start = Date.now();
      let paidAt: number | undefined;
      let why = "it doesn't answer";
      const give = async ({ answer, transaction }: Signed) => {
        const bought = { id: signed.id, answer: Buffer.from(answer!, "base64"), amount, ...(transaction ? { transaction } : {}) };
        await take(bought);
        this.#kept.drop(signed);
        return bought;
      };
      if (signed.answer !== undefined) return await give(signed);
      for (let wait = 1000; ; wait = Math.min(wait * 2, 5000)) {
        // Before the shop is asked, so that its last answer is from after the payment.
        const fate = await budgetSays(this.#net, this.#server, transfer).catch(() => undefined);
        if (fate === "over") {
          this.#kept.drop(signed);
          throw new NotPaid("Nothing was paid", { said: why });
        }
        const isTooMuch = amount > most && fate !== "paid";
        if (isTooMuch && Date.now() - signed.at < GIVE_UP_MS) {
          throw new Owed(`A payment of ${amount} that was signed there before can still be made, and you pay ${most} at the most. Ask again in a few minutes`);
        }
        const said = isTooMuch ? undefined : await ask(signed.url, signed.payment).catch((e) => void (why = because(e)));
        if (said) {
          const settled = read(said.headers.get("payment-response"));
          // Anything can stand in front of a shop and answer in its place, such as a page that says it's closed for now.
          if (said.isOk && settled?.success === true && settled.network === accepted.network && (settled.payer ?? transfer.from) === transfer.from) {
            const transaction = settled.transaction ? { transaction: plain(settled.transaction) } : {};
            const answered = { ...signed, answer: said.body.toString("base64"), ...transaction };
            // Before anything else can fail: a shop may give it only once.
            this.#kept.add(answered);
            return await give(answered);
          }
          why = plain(settled?.errorMessage ?? settled?.errorReason ?? `it answers ${said.status}${said.isOk ? ", but not that it got the payment" : ""}`);
        }
        if (fate === "paid" && Date.now() - (paidAt ??= Date.now()) > PAID_MS) {
          if (Date.now() - signed.at < GIVE_UP_MS) throw new Owed(`Paid ${amount}, but there's no answer to it yet. Ask again later: it isn't paid twice`, { said: why });
          this.#kept.drop(signed);
          throw new Owed(`Paid ${amount} a week ago, and the shop never gave an answer. It isn't asked for any more`, { said: why });
        }
        if (Date.now() - start > PATIENCE_MS) {
          if (Date.now() - signed.at < GIVE_UP_MS) throw new Owed(`Stellar doesn't say whether ${amount} was paid. Ask again later: it isn't paid twice`, { said: why });
          // As after a reset of testnet, which takes the budget with it.
          this.#kept.drop(signed);
          throw new Owed(`Stellar has not said for a week whether ${amount} was paid, and the shop never gave an answer. It isn't asked for any more`, { said: why });
        }
        await sleep(wait);
      }
    } finally {
      this.#busy.delete(signed.id);
    }
  }
}

/** The number of the error that a contract refused with. Stellar's own message only says that the payment wasn't authorised. */
function codeOf({ events }: rpc.Api.SimulateTransactionErrorResponse, contract: string) {
  for (const { event: { contractId, body } } of events) {
    const [name, error] = body.v0.topics;
    const isHere = contractId && Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(contractId)).toString() === contract;
    if (isHere && error?.type === "scvError" && error.error.type === "sceContract" && scValToNative(name!) === "error") return error.error.contractCode;
  }
  return 0;
}

function read(header: string | null) {
  try {
    return header ? (unpack(header) as Settled) : undefined;
  } catch {}
}

async function ask(url: string, payment?: Payment) {
  // It isn't followed to another address, which would get the payment too.
  const response = await fetch(url, {
    headers: payment ? { "payment-signature": pack(payment) } : {}, redirect: "manual", signal: AbortSignal.timeout(payment ? ANSWER_MS : OFFER_MS),
  });
  const parts: Uint8Array[] = [], most = payment ? ANSWER_BYTES : OFFER_BYTES;
  let size = 0;
  for await (const part of response.body ?? []) {
    if ((size += part.length) > most) throw new Error(`its answer is over ${most} bytes`);
    parts.push(part);
  }
  return { status: response.status, isOk: response.ok, headers: response.headers, body: Buffer.concat(parts) };
}
