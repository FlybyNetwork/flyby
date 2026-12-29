import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { RequestListener } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { lateBy, openRpc, sendSurely, type StellarNetwork } from "@flyby/sdk";
import { Address, type Keypair, Operation, rpc, scValToNative, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { save } from "../../saved.ts";
import { stellarSays } from "./fate.ts";
import { type Asked, LEDGER_S, networkOf, type Offer, pack, type Payment, PAYMENT_ID, readTransfer, SCHEME, type Settled, type Transfer, unpack, VERSION } from "./x402.ts";

/** So long a buyer's signature may last. */
const PAY_S = 60;
/** The most that sending a payment may cost the shop, 0.005 XLM, and what of it is for a place in a ledger. */
const [MOST_FEE, PLACE_FEE] = [50_000, 1000];
/** Ledgers that a buyer's server may be ahead of the shop's. */
const AHEAD = 2;
/** An answer that was paid for is kept so long for whoever lost it. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
/** So many old ones go with each sale: more than come, and never enough to keep a buyer waiting. */
const TIDY = 20;
/** Payments that one account may have in hand. It sends one in each ledger, and a signature has to last until its turn. */
const IN_HAND = 6;

/** What is sold at one address. */
export interface Goods {
  url: string;
  /** In the token's smallest part. */
  amount: bigint;
  about: string;
  work: () => Promise<string>;
}

/** A payment that the shop took on. It's named by what was signed, so whatever else changes in the shop, its answer is found. */
interface Sale {
  key: string;
  /** What the buyer calls it. Payments are public on Stellar, and this isn't: it tells the buyer from anyone who saw one. */
  id?: string;
  payment: string;
  payer: string;
  /** What it's paid for: the price can be another one by the time that it lands. */
  answer?: string;
  at: number;
  /** The shop's transaction, while it isn't known to have landed. */
  sent?: string;
  isPaid?: boolean;
  /** The number of the shop's transaction, or of the one that the payment landed in. None if only the payer's budget knows. */
  transaction?: string;
}

export interface Kept {
  /** One after the other, as there can be more than fit into memory. */
  all(): Iterable<Sale>;
  get(key: string): Sale | undefined;
  set(sale: Sale): void;
  drop(sale: Sale): void;
  /** Notes for good that the answer to one without `id` went to somebody, and says whether this was the first to note it, among all
   * processes that share these sales. It's apart from the sale, which each of them writes as it knows it. */
  give(key: string): boolean;
  isGiven(key: string): boolean;
}

/** Keeps sales in a folder, a file for each. */
export function inFolder(folder: string): Kept {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const fileOf = (key: string) => join(folder, `${key}.json`), givenOf = (key: string) => join(folder, `${key}.given`);
  const read = (file: string) => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Sale) : undefined);
  return {
    all: function* () {
      for (const name of readdirSync(folder)) {
        const sale = name.endsWith(".json") && read(join(folder, name));
        if (sale) yield sale;
      }
    },
    get: (key) => read(fileOf(key)),
    set: (sale) => save(fileOf(sale.key), sale),
    drop: ({ key }) => [fileOf(key), givenOf(key)].forEach((file) => rmSync(file, { force: true })),
    give: (key) => {
      try {
        writeFileSync(givenOf(key), "", { flag: "wx", mode: 0o600, flush: true });
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e;
      }
    },
    isGiven: (key) => existsSync(givenOf(key)),
  };
}

/** Why a payment isn't good for an answer. `status` is what x402 has for it. */
class Refused extends Error {
  readonly reason: string;
  readonly status: number;
  readonly transaction: string;
  constructor(reason: string, message: string, { status = 402, transaction = "" } = {}) {
    super(message);
    this.reason = reason;
    this.status = status;
    this.transaction = transaction;
  }
}

const alreadyUsed = () => new Refused("invalid_exact_stellar_payload_already_used", "That payment was used already, and one without an identifier is answered once");

/** The shop takes no more just now. Nothing was paid, and nothing has to be. */
class Busy extends Error {}

/** An account that sends payments. Its transactions go one after the other, as their numbers do. */
interface Sender {
  key: Keypair;
  turn: Promise<unknown>;
  inHand: number;
}

/** Sells answers for payments by x402 on Stellar. It checks each payment and sends it itself, and pays the fee, as x402's facilitators do. */
export class Till {
  #net: StellarNetwork;
  #server: rpc.Server;
  #senders: Sender[];
  #to: string;
  #asset: string;
  #goods: Map<string, Goods>;
  #kept: Kept;
  /** The payment that each identifier belongs to. */
  #ids = new Map<string, string>();
  /** The payments that are being answered now, and whether somebody waits for the answer. */
  #busy = new Map<string, { sale: Sale; work: Promise<Sale>; isAsked?: boolean }>();
  /** When it took on each that it may still have, the oldest first. */
  #since = new Map<string, number>();

  /** `keys` send the payments, one in each ledger each, and `to` gets them, which has to be another account. */
  constructor(net: StellarNetwork, { keys, to, asset, goods, kept }: { keys: Keypair[]; to: string; asset: string; goods: Goods[]; kept: Kept }, server = openRpc(net)) {
    if (keys.some((key) => to === key.publicKey())) throw new Error("What sends the payments can't be what gets them");
    // To a contract, a payment now and then costs more than any price here, as it renews what Stellar keeps.
    if (!StrKey.isValidEd25519PublicKey(to)) throw new Error("The payments have to go to an account, G…");
    this.#net = net;
    this.#server = server;
    this.#senders = keys.map((key) => ({ key, turn: Promise.resolve(), inHand: 0 }));
    this.#to = to;
    this.#asset = asset;
    this.#goods = new Map(goods.map((one) => [pathOf(one.url), one]));
    this.#kept = kept;
    const [since, sent]: [[string, number][], Sale[]] = [[], []];
    for (const sale of kept.all()) {
      since.push([sale.key, sale.at]);
      if (sale.id !== undefined) this.#ids.set(sale.id, sale.key);
      if (sale.sent) sent.push(sale);
    }
    this.#since = new Map(since.sort(([, one], [, other]) => one - other));
    // What was sent before it stopped, whether its buyer comes back or not.
    for (const sale of sent) this.#take(sale).catch((e) => console.warn("Could not finish a sale yet:", e));
  }

  listener(): RequestListener {
    return async (request, response) => {
      const say = (status: number, body: string, headers: Record<string, string> = {}) =>
        response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(body);
      const network = networkOf(this.#net);
      const goods = this.#goods.get(request.url ?? "");
      try {
        const header = request.headers["payment-signature"];
        if (header && request.method === "GET") {
          const sale = await this.#sell(goods, String(header));
          const { key, id, answer, payer, transaction = "" } = sale;
          // Unless whoever asked has gone.
          if (id === undefined && !response.destroyed && !this.#kept.give(key)) throw alreadyUsed();
          return say(200, answer!, { "payment-response": pack({ success: true, payer, transaction, network }) });
        }
        if (!goods) return say(404, JSON.stringify({ error: "Nothing is sold here" }));
        if (request.method !== "GET") return say(405, JSON.stringify({ error: "Only GET is answered here" }), { allow: "GET" });
        // Nobody is asked to pay while it can't be taken, or for an answer that can't be given now.
        this.#free();
        await goods.work();
        const asked = this.#asked(goods);
        say(402, JSON.stringify(asked), { "payment-required": pack(asked) });
      } catch (e) {
        if (e instanceof Busy) return say(503, JSON.stringify({ error: e.message }), { "retry-after": "5" });
        if (!(e instanceof Refused)) {
          console.warn("Could not answer:", e);
          return say(500, JSON.stringify({ error: "The shop can't answer now. Send the same payment again: it's taken once" }));
        }
        const settled: Settled = { success: false, errorReason: e.reason, errorMessage: e.message, transaction: e.transaction, network };
        const asked = goods && e.status === 402 ? this.#asked(goods, e.message) : undefined;
        say(e.status, JSON.stringify(asked ?? { error: e.message }), { "payment-response": pack(settled), ...(asked ? { "payment-required": pack(asked) } : {}) });
      }
    };
  }

  #offer({ amount }: Goods): Offer {
    return {
      scheme: SCHEME, network: networkOf(this.#net), amount: String(amount), asset: this.#asset, payTo: this.#to,
      maxTimeoutSeconds: PAY_S, extra: { areFeesSponsored: true },
    };
  }

  #asked(goods: Goods, error = "This has to be paid for"): Asked {
    const properties = { required: { type: "boolean" }, id: { type: "string", minLength: 16, maxLength: 128 } };
    return {
      x402Version: VERSION, error,
      resource: { url: goods.url, description: goods.about, mimeType: "application/json" },
      accepts: [this.#offer(goods)],
      extensions: {
        [PAYMENT_ID]: { info: { required: false }, schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties, required: ["required"] } },
      },
    };
  }

  async #sell(goods: Goods | undefined, header: string): Promise<Sale> {
    let payment: Payment;
    try {
      payment = unpack(header) as Payment;
      if (typeof payment !== "object" || !payment) throw new Error("Not an object");
    } catch {
      throw new Refused("invalid_payload", "The payment isn't JSON in base64", { status: 400 });
    }
    if (payment.x402Version !== VERSION) throw new Refused("invalid_x402_version", "This shop speaks version 2 of x402", { status: 400 });
    const id = payment.extensions?.[PAYMENT_ID]?.info?.id;
    if (id !== undefined && (typeof id !== "string" || !/^[\w-]{16,128}$/.test(id))) {
      throw new Refused("invalid_payload", "The payment's identifier has to be 16 to 128 letters, digits, - or _", { status: 400 });
    }
    const transfer = this.#read(payment);
    const { id: key } = transfer;

    // A payment that it took on before is good for its answer whatever is sold now, and at what price.
    const busy = this.#busy.get(key), known = this.#taken(busy?.sale ?? this.#kept.get(key), id);
    // It may be on Stellar already, where everybody can read it. So its answer goes to one only.
    if (busy?.isAsked && id === undefined) {
      throw new Refused("settlement_pending", "That payment is being answered already, and one without an identifier is answered once", { status: 503 });
    }
    if (known) return known.isPaid ? known : this.#answer(known);
    if (id !== undefined && (this.#ids.get(id) ?? key) !== key) {
      throw new Refused("payment_identifier_conflict", "That identifier belongs to another payment", { status: 409 });
    }
    if (!goods) throw new Refused("invalid_payment_requirements", "Nothing is sold here", { status: 404 });
    this.#fits(payment, transfer, goods);
    return this.#answer({ key, ...(id === undefined ? {} : { id }), payment: payment.payload.transaction, payer: transfer.from, at: Date.now() }, goods);
  }

  /** A payment that was taken on before, if it's the same buyer who asks. Throws if not. */
  #taken(known: Sale | undefined, id?: string) {
    // Everybody can read a payment on Stellar. Without an identifier nothing tells its buyer from them, so its answer is given once.
    if (known && (known.id !== id || (id === undefined && this.#kept.isGiven(known.key)))) throw alreadyUsed();
    return known;
  }

  #answer(sale: Sale, goods?: Goods) {
    const work = this.#take(sale, goods);
    this.#busy.get(sale.key)!.isAsked = true;
    return work;
  }

  /** Has a payment land once, however many ask for it. */
  #take(sale: Sale, goods?: Goods): Promise<Sale> {
    const busy = this.#busy.get(sale.key);
    if (busy) return busy.work;
    const sender = this.#free(sale);
    sender.inHand++;
    if (sale.id !== undefined) this.#ids.set(sale.id, sale.key);
    if (!this.#since.has(sale.key)) this.#since.set(sale.key, sale.at);
    const work = this.#settle(sale, sender, goods).finally(() => {
      sender.inHand--;
      this.#busy.delete(sale.key);
    });
    this.#busy.set(sale.key, { sale, work });
    return work;
  }

  /** The account with the least to do, or the one that sent this already. */
  #free({ sent }: Partial<Sale> = {}) {
    const by = sent && (TransactionBuilder.fromXdr(sent, this.#net.passphrase) as Transaction).source;
    const least = this.#senders.reduce((one, other) => (other.inHand < one.inHand ? other : one));
    if (sent) return this.#senders.find(({ key }) => key.publicKey() === by) ?? least;
    if (least.inHand >= IN_HAND) throw new Busy("The shop has all the buyers that it can serve in time. Nothing was paid. Ask again in a few seconds");
    return least;
  }

  #read({ payload }: Payment): Transfer {
    try {
      return readTransfer(payload?.transaction, this.#net);
    } catch (e) {
      throw new Refused((e as Error).message, "That isn't one signed transfer", { status: 400 });
    }
  }

  #isOurs = (address: string) => this.#senders.some(({ key }) => key.publicKey() === address);

  /** Throws if it isn't what the shop asks for now, as far as that can be told without Stellar. */
  #fits({ accepted }: Payment, { asset, to, from, amount, sources, isSigned }: Transfer, goods: Goods) {
    if (!isDeepStrictEqual(accepted, this.#offer(goods))) throw new Refused("invalid_payment_requirements", "That isn't what this shop asks for");
    const wrong = (what: string, message: string) => new Refused(`invalid_exact_stellar_payload_${what}`, message);
    if (sources.some(this.#isOurs)) throw wrong("unsafe_tx_or_op_source", "The payment names the shop's own account as its sender");
    if (this.#isOurs(from)) throw wrong("facilitator_is_payer", "The payment is from the shop's own account");
    if (asset !== accepted.asset) throw wrong("wrong_asset", "The payment is in another token");
    if (to !== accepted.payTo) throw wrong("wrong_recipient", "The payment is to another address");
    if (amount !== BigInt(accepted.amount)) throw wrong("wrong_amount", "The payment isn't what this costs");
    if (!isSigned) throw wrong("missing_payer_signature", "The payment isn't signed");
  }

  /** Has the payment land on Stellar and returns the sale. What became of it is told by Stellar alone: the shop's own transaction may fail
   * because somebody else sent the same payment. */
  async #settle(sale: Sale, sender: Sender, goods?: Goods): Promise<Sale> {
    const transfer = readTransfer(sale.payment, this.#net);
    const landing = sender.turn.then(() => sendSurely(this.#net, () => this.#sign(sale, transfer, sender.key, goods), {
      get: () => sale.sent,
      set: (sent) => {
        // Before it's sent, so that a shop that stops here still knows what it owes. If it can't be kept, it isn't sent.
        if (sent) {
          sale.transaction = Buffer.from(TransactionBuilder.fromXdr(sent, this.#net.passphrase).hash()).toString("hex");
          this.#kept.set({ ...sale, sent });
        }
        sale.sent = sent;
      },
    }, this.#server));
    sender.turn = landing.catch(() => {});
    try {
      sale.transaction = await landing;
    } catch (e) {
      if (!sale.transaction) {
        // It was never sent from here. If it's paid, that was for something else, or another process with this folder has it.
        this.#unlearn(sale);
        const theirs = this.#taken(this.#kept.get(sale.key), sale.id);
        if (theirs?.isPaid && theirs.id !== undefined) return theirs;
        if (theirs) throw new Refused("settlement_pending", "Another process of this shop has the payment. Send the same one again", { status: 503 });
        throw e;
      }
      const { fate, transaction, by } = await stellarSays(this.#net, this.#server, transfer).catch((e) => {
        console.warn("Could not see what became of a payment:", e);
        return { fate: undefined, transaction: undefined, by: undefined };
      });
      // Or one payment would buy at each shop that is paid at the same account. The shop's keys may be other ones than when it sent it.
      if (by && !this.#isOurs(by) && transaction !== sale.transaction) {
        this.#forget(sale);
        throw new Refused("invalid_exact_stellar_payload_already_used", "Somebody else sent that payment to Stellar, so it doesn't count here");
      }
      if (fate === "over" || fate === "unknown") this.#forget(sale);
      if (!fate || (fate === "waits" && sale.sent)) {
        throw new Refused("settlement_pending", "Stellar doesn't say yet whether the payment landed. Send the same one again", { status: 503, transaction: sale.transaction });
      }
      if (fate === "unknown") throw new Refused("settle_exact_stellar_transaction_failed", "That payment is so old that Stellar's server can't say whether it landed");
      if (fate !== "paid") {
        // The answer stays while somebody else may still send the payment.
        if (fate === "waits") this.#kept.set(sale);
        throw e instanceof Refused ? e : new Refused("settle_exact_stellar_transaction_failed", `The payment didn't land: ${(e as Error).message}`);
      }
      sale.transaction = transaction;
    }
    delete sale.sent;
    // Its week begins now, however long it took to settle.
    Object.assign(sale, { isPaid: true, at: Date.now() });
    this.#since.delete(sale.key);
    this.#since.set(sale.key, sale.at);
    this.#kept.set(sale);
    this.#tidy();
    return sale;
  }

  #unlearn({ key, id }: Sale) {
    if (id !== undefined && this.#ids.get(id) === key) this.#ids.delete(id);
    this.#since.delete(key);
  }

  #forget(sale: Sale) {
    this.#unlearn(sale);
    this.#kept.drop(sale);
  }

  /** Drops the oldest answers, if they are old enough. */
  #tidy() {
    let left = TIDY;
    for (const [key, at] of this.#since) {
      if (!left-- || Date.now() - at <= KEEP_MS) return;
      const sale = this.#kept.get(key);
      this.#since.delete(key);
      // One that isn't settled is looked at again a week later.
      if (sale?.sent) this.#since.set(key, Date.now());
      else if (sale) this.#forget(sale);
    }
  }

  /** The payment in a transaction of the shop's own, which pays the fee. */
  async #sign(sale: Sale, transfer: Transfer, key: Keypair, goods?: Goods) {
    const data = await this.#check(transfer, key);
    // Before it's paid, as there may be none, and only now, as it had to wait its turn.
    if (goods) sale.answer = await goods.work();
    const tx = new TransactionBuilder(await this.#server.getAccount(key.publicKey()), {
      fee: String(PLACE_FEE), networkPassphrase: this.#net.passphrase, sorobanData: data,
    })
      .addOperation(Operation.invokeHostFunction({ func: transfer.call.func, auth: transfer.call.auth }))
      .setTimeout(PAY_S + (await lateBy(this.#server)))
      .build();
    tx.sign(key);
    return tx;
  }

  /** Asks Stellar whether the payment would go through now, as this one transfer and nothing else. */
  async #check({ call, from, to, asset, amount, until }: Transfer, key: Keypair) {
    const wrong = (what: string, message: string) => new Refused(`invalid_exact_stellar_${what}`, message);
    const tx = new TransactionBuilder(await this.#server.getAccount(key.publicKey()), { fee: "100", networkPassphrase: this.#net.passphrase })
      .addOperation(Operation.invokeHostFunction({ func: call.func, auth: call.auth }))
      .setTimeout(0)
      .build();
    const tried = await this.#server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(tried)) {
      if (!rpc.Api.isSimulationError(tried)) throw new Error("Stellar's server gives no answer to a dry run");
      throw wrong("payload_simulation_failed", `Stellar refuses the payment: ${tried.error.split("\n")[0]}`);
    }
    const fee = Number(tried.minResourceFee) + PLACE_FEE;
    if (!(fee <= MOST_FEE)) throw wrong("payload_fee_exceeds_maximum", `Sending the payment would cost the shop ${fee} stroops, and it pays ${MOST_FEE} at the most`);
    const last = tried.latestLedger + Math.ceil(PAY_S / (await this.#ledgerSeconds(tried.latestLedger))) + AHEAD;
    if (until > last) throw wrong("signature_expiration_too_far", `The signature lasts for more than ${PAY_S} seconds`);
    const moved = tried.events.map(({ event }) => event).filter(({ type }) => type.name === "contract").map(({ contractId, body }) => {
      const [name, source, target] = body.v0.topics.map((topic) => scValToNative(topic));
      return { name, source, target, token: contractId && Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(contractId)).toString(), data: scValToNative(body.v0.data) };
    });
    const [one, ...more] = moved;
    if (!one || more.length || one.name !== "transfer" || one.source !== from || one.target !== to || one.token !== asset || one.data !== amount) {
      throw wrong("payload_event_not_transfer", "The payment does more than one transfer");
    }
    return tried.transactionData.build();
  }

  /** How long a ledger takes, rounded up as x402's own code does. */
  async #ledgerSeconds(latest: number) {
    try {
      const { ledgers, latestLedgerCloseTime } = await this.#server.getLedgers({ startLedger: latest - 20, pagination: { limit: 1 } });
      const { sequence, ledgerCloseTime } = ledgers[0]!;
      return Math.max(1, Math.ceil((Number(latestLedgerCloseTime) - Number(ledgerCloseTime)) / (latest - sequence)));
    } catch {
      return LEDGER_S;
    }
  }
}

function pathOf(url: string) {
  const { pathname, search } = new URL(url);
  return pathname + search;
}
