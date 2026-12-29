import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BID, openRpc, readOptions, type StellarNetwork } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import { Address, authorizeInvocation, type Keypair, nativeToScVal, Operation, rpc, scValToNative, Account as Source, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { save } from "../../saved.ts";
import { type Asked, LEDGER_S, networkOf, type Offer, pack, type Payment, PAYMENT_ID, readTransfer, SCHEME, type Settled, signedIn, unpack, VERSION } from "./x402.ts";

/** A signature lasts no longer than this, whatever the shop allows. */
const LONGEST_S = 300;
const ASK_MS = 30_000;
/** So long it asks for an answer that it paid for, at the most. A signature is over well before that. */
const PATIENCE_MS = 900_000;
/** The most of an answer that it takes, in bytes. */
const MOST_BYTES = 1_000_000;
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
  /** The ledger it was signed in, and the last one that takes it. */
  since: number;
  until: number;
}

export interface Kept {
  all(): Signed[];
  add(signed: Signed): void;
  drop(signed: Signed): void;
}

/** Keeps them in a folder, a file for each. */
export function inFolder(folder: string): Kept {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const fileOf = (id: string) => join(folder, `${id}.json`);
  return {
    all: () => readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(folder, name), "utf8"))),
    add: (signed) => save(fileOf(signed.id), signed),
    drop: ({ id }) => rmSync(fileOf(id), { force: true }),
  };
}

export interface Bought {
  answer: Buffer;
  /** The payment on Stellar, as the shop names it. None if it asked for nothing. */
  transaction?: string;
  amount: bigint;
}

/** Surely nothing was paid for this. */
export class NotPaid extends Error {}
/** It was paid and there is no answer, or nobody knows yet whether it was paid. It's kept, and asked for again before anything else is bought there. */
export class Owed extends Error {}

/** What a shop says may hold anything. */
const plain = (text: unknown) => String(text).replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
const because = (e: unknown) => plain(e instanceof Error ? e.message : e);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Buys at web addresses that ask for payment by x402, from a budget on Stellar. The budget's contract holds the limits: nothing
 * here can pay more than it allows. */
export class Buyer {
  #net: StellarNetwork;
  #server: rpc.Server;
  #budget: string;
  #key: Keypair;
  #kept: Kept;
  /** Those that this program is asking for now. */
  #busy = new Set<string>();

  /** `budget` is the address of its contract, and `key` the program's. */
  constructor(net: StellarNetwork, budget: string, key: Keypair, kept: Kept, server = openRpc(net)) {
    this.#net = net;
    this.#server = server;
    this.#budget = budget;
    this.#key = key;
    this.#kept = kept;
  }

  /** The budget as it stands. */
  async look() {
    return (await new Account({ ...readOptions(this.#net), server: this.#server, contractId: this.#budget }).allowance()).result;
  }

  /** Gets what is at `url`, and pays `most` for it at the most. What was paid there before without an answer comes first, instead of
   * a new payment. Throws `NotPaid` or `Owed` without an answer. */
  async buy(url: string, most: bigint): Promise<Bought> {
    for (const signed of this.#kept.all()) {
      if (signed.url !== url || this.#busy.has(signed.id)) continue;
      try {
        return await this.#finish(signed);
      } catch (e) {
        if (!(e instanceof NotPaid)) throw e;
      }
    }
    const first = await ask(url).catch((e) => {
      throw new NotPaid(`Nothing was paid. ${plain(url)} doesn't answer: ${because(e)}`, { cause: e });
    });
    if (first.status !== 402) {
      if (!first.isOk) throw new NotPaid(`Nothing was paid. ${plain(url)} answers ${first.status}`);
      return { answer: first.body, amount: 0n };
    }
    const signed = await this.#sign(url, first.headers.get("payment-required"), most).catch((e) => {
      throw e instanceof NotPaid ? e : new NotPaid(`Nothing was paid: ${because(e)}`, { cause: e });
    });
    this.#busy.add(signed.id);
    // Before it's sent: what isn't kept could be paid twice.
    this.#kept.add(signed);
    return this.#finish(signed);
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
    const { sequence: since } = await this.#server.getLatestLedger();
    const until = since + Math.ceil(Math.min(offer.maxTimeoutSeconds, LONGEST_S) / LEDGER_S);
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
      id, url, since, until,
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
    const no = (why: string) => new NotPaid(`Nothing was paid: ${why}`);
    const network = networkOf(this.#net);
    const known = offers.filter((offer) => offer?.scheme === SCHEME && offer.network === network && offer.extra?.areFeesSponsored === true);
    if (!known.length) throw no(`the shop takes no payment by x402's "${SCHEME}" on ${network}`);
    const inToken = known.filter(({ asset }) => asset === token);
    if (!inToken.length) throw no(`the shop wants another token, ${plain(known[0]!.asset)}`);
    const ours = inToken.find(({ payTo }) => to.includes(payTo));
    if (!ours) throw no(`the shop wants it paid to ${plain(inToken[0]!.payTo)}, which the budget's owner didn't name`);
    const { amount, maxTimeoutSeconds } = ours;
    if (typeof amount !== "string" || !/^[1-9]\d{0,30}$/.test(amount) || !Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds <= 0) {
      throw no("the shop's price can't be read");
    }
    if (BigInt(amount) > most) throw no(`the shop asks for ${amount}, and you pay ${most} at the most`);
    return ours;
  }

  /** Sends one payment until its answer is here. Stellar takes it once, however often it's sent, so no other is signed before it's sure
   * that this one can't be paid any more. */
  async #finish(signed: Signed): Promise<Bought> {
    this.#busy.add(signed.id);
    try {
      const amount = BigInt(signed.payment.accepted.amount);
      const start = Date.now();
      let why = "";
      for (let wait = 1000; ; wait = Math.min(wait * 2, 5000)) {
        // Before the shop is asked, so that its last answer is from after the end.
        const isOver = await this.#server.getLatestLedger().then(({ sequence }) => sequence > signed.until, () => false);
        try {
          const { status, isOk, headers, body } = await ask(signed.url, signed.payment);
          const settled = read(headers.get("payment-response"));
          if (isOk) {
            this.#kept.drop(signed);
            return { answer: body, amount, ...(settled?.success ? { transaction: plain(settled.transaction) } : {}) };
          }
          why = plain(settled?.errorMessage ?? settled?.errorReason ?? `it answers ${status}`);
        } catch (e) {
          why = because(e);
        }
        const paid = isOver ? await this.#landed(signed).catch(() => undefined) : undefined;
        if (paid === false) {
          this.#kept.drop(signed);
          throw new NotPaid(`Nothing was paid. The shop says: ${why}`);
        }
        if (paid) throw new Owed(`Paid ${amount} in ${paid}, but there's no answer from the shop: ${why}. Ask again later: it isn't paid twice`);
        if (Date.now() - start > PATIENCE_MS) throw new Owed(`Nobody says whether ${amount} was paid: ${why}. Ask again later: it isn't paid twice`);
        await sleep(wait);
      }
    } finally {
      this.#busy.delete(signed.id);
    }
  }

  /** The transaction that this payment was made in, or false if there is none. Only once its last ledger is over. */
  async #landed({ payment, since, until }: Signed) {
    const { from, to, asset, nonce } = readTransfer(payment.payload.transaction, this.#net);
    const topics = [[nativeToScVal("transfer", { type: "symbol" }), Address.fromString(from).toScVal(), Address.fromString(to).toScVal()].map((topic) => topic.toXdr("base64")).concat("**")];
    const asked = { filters: [{ type: "contract" as const, contractIds: [asset], topics }], limit: 100 };
    let page = await this.#server.getEvents({ ...asked, startLedger: since });
    // It throws for ledgers that it doesn't have any more, and one that's behind doesn't have them yet.
    if (page.latestLedger <= until || page.oldestLedger > since) throw new Error("Stellar's server doesn't have those ledgers");
    for (;;) {
      for (const { txHash } of page.events.filter(({ ledger }) => ledger <= until)) {
        const found = await this.#server.getTransaction(txHash);
        if (found.status !== "SUCCESS") throw new Error("Stellar's server doesn't have that transaction");
        if (signedIn(found.envelopeXdr.toXdr("base64"), this.#net).some((one) => one.address === from && one.nonce === nonce)) return txHash;
      }
      const last = page.events.at(-1);
      if (page.events.length < asked.limit || last!.ledger > until) return false;
      page = await this.#server.getEvents({ ...asked, cursor: page.cursor });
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
    headers: payment ? { "payment-signature": pack(payment) } : {}, redirect: "manual", signal: AbortSignal.timeout(ASK_MS),
  });
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    if ((size += part.length) > MOST_BYTES) throw new Error(`its answer is over ${MOST_BYTES} bytes`);
    parts.push(part);
  }
  return { status: response.status, isOk: response.ok, headers: response.headers, body: Buffer.concat(parts) };
}
