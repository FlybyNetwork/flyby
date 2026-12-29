import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { RequestListener } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { lateBy, openRpc, sendSurely, type StellarNetwork } from "@flyby/sdk";
import { Address, type Keypair, Operation, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { save } from "../../saved.ts";
import { type Asked, LEDGER_S, networkOf, type Offer, pack, type Payment, PAYMENT_ID, readTransfer, SCHEME, type Settled, type Transfer, unpack, VERSION } from "./x402.ts";

/** So long a buyer's signature may last. */
const PAY_S = 60;
/** The most that sending a payment may cost the shop, 0.005 XLM, and what of it is for a place in a ledger. */
const [MOST_FEE, PLACE_FEE] = [50_000, 1000];
/** Ledgers that a buyer's server may be ahead of the shop's. */
const AHEAD = 2;
/** An answer that was paid for is kept so long for whoever lost it. */
const KEEP_MS = 7 * 24 * 60 * 60_000;

/** What is sold at one address. */
export interface Goods {
  url: string;
  /** In the token's smallest part. */
  amount: bigint;
  about: string;
  work: () => Promise<string>;
}

/** A payment that the shop took on. */
interface Sale {
  key: string;
  url: string;
  /** What the buyer calls it. Payments are public on Stellar, and this isn't: it tells the buyer from anyone who saw one. */
  id?: string;
  payment: string;
  payer: string;
  answer: string;
  at: number;
  /** The shop's transaction, while it isn't known to have landed. */
  sent?: string;
  /** Its number on Stellar, once it has. */
  transaction?: string;
}

export interface Kept {
  all(): Sale[];
  set(sale: Sale): void;
  drop(sale: Sale): void;
}

/** Keeps sales in a folder, a file for each. */
export function inFolder(folder: string): Kept {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const fileOf = ({ key }: Sale) => join(folder, `${key}.json`);
  return {
    all: () => readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(folder, name), "utf8"))),
    set: (sale) => save(fileOf(sale), sale),
    drop: (sale) => rmSync(fileOf(sale), { force: true }),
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

/** Sells answers for payments by x402 on Stellar. It checks each payment and sends it itself, and pays the fee, as x402's facilitators do. */
export class Till {
  #net: StellarNetwork;
  #server: rpc.Server;
  #key: Keypair;
  #to: string;
  #asset: string;
  #goods: Map<string, Goods>;
  #kept: Kept;
  #sales = new Map<string, Sale>();
  /** The payments that are being answered now. */
  #busy = new Map<string, Promise<Sale>>();
  /** Its transactions go one after the other, as their numbers do. */
  #turn: Promise<unknown> = Promise.resolve();

  /** `key` sends the payments, and `to` gets them, which has to be another address. */
  constructor(net: StellarNetwork, { key, to, asset, goods, kept }: { key: Keypair; to: string; asset: string; goods: Goods[]; kept: Kept }, server = openRpc(net)) {
    if (to === key.publicKey()) throw new Error("What sends the payments can't be what gets them");
    this.#net = net;
    this.#server = server;
    this.#key = key;
    this.#to = to;
    this.#asset = asset;
    this.#goods = new Map(goods.map((one) => [pathOf(one.url), one]));
    this.#kept = kept;
    for (const sale of kept.all()) {
      if (sale.transaction && Date.now() - sale.at > KEEP_MS) kept.drop(sale);
      else this.#sales.set(sale.key, sale);
    }
  }

  listener(): RequestListener {
    return async (request, response) => {
      const say = (status: number, body: string, headers: Record<string, string> = {}) =>
        response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(body);
      const goods = this.#goods.get(pathOf(new URL(request.url ?? "/", "http://shop").href));
      if (!goods) return say(404, JSON.stringify({ error: "Nothing is sold here" }));
      if (request.method !== "GET") return say(405, JSON.stringify({ error: "Only GET is answered here" }), { allow: "GET" });
      const network = networkOf(this.#net);
      try {
        const header = request.headers["payment-signature"];
        if (!header) {
          // Nobody is asked to pay for an answer that can't be given now.
          await goods.work();
          const asked = this.#asked(goods);
          return say(402, JSON.stringify(asked), { "payment-required": pack(asked) });
        }
        const { answer, payer, transaction } = await this.#sell(goods, String(header));
        say(200, answer, { "payment-response": pack({ success: true, payer, transaction: transaction!, network }) });
      } catch (e) {
        if (!(e instanceof Refused)) {
          console.warn("Could not answer:", e);
          return say(500, JSON.stringify({ error: "The shop can't answer now. Send the same payment again: it's taken once" }));
        }
        const settled: Settled = { success: false, errorReason: e.reason, errorMessage: e.message, transaction: e.transaction, network };
        const asked = this.#asked(goods, e.message);
        say(e.status, JSON.stringify(asked), { "payment-response": pack(settled), ...(e.status === 402 ? { "payment-required": pack(asked) } : {}) });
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

  async #sell(goods: Goods, header: string): Promise<Sale> {
    let payment: Payment;
    try {
      payment = unpack(header) as Payment;
      if (typeof payment !== "object" || !payment) throw new Error("Not an object");
    } catch {
      throw new Refused("invalid_payload", "The payment isn't JSON in base64", { status: 400 });
    }
    if (payment.x402Version !== VERSION) throw new Refused("invalid_x402_version", "This shop speaks version 2 of x402", { status: 400 });
    if (!isDeepStrictEqual(payment.accepted, this.#offer(goods))) throw new Refused("invalid_payment_requirements", "That isn't what this shop asks for");
    const id = payment.extensions?.[PAYMENT_ID]?.info?.id;
    if (id !== undefined && (typeof id !== "string" || !/^[\w-]{16,128}$/.test(id))) {
      throw new Refused("invalid_payload", "The payment's identifier has to be 16 to 128 letters, digits, - or _", { status: 400 });
    }
    const transfer = this.#read(payment);
    const key = `${transfer.from}.${transfer.nonce}`;

    const known = this.#sales.get(key);
    if (known && (id === undefined || known.id !== id || known.url !== goods.url)) {
      throw new Refused("invalid_exact_stellar_payload_already_used", "That payment was used already");
    }
    if (known?.transaction) return known;
    const { transaction } = payment.payload;
    if (id !== undefined && [...this.#sales.values()].some((sale) => sale.id === id && (sale.key !== key || sale.payment !== transaction))) {
      throw new Refused("payment_identifier_conflict", "That identifier belongs to another payment", { status: 409 });
    }
    const sale: Sale = known ?? { key, url: goods.url, ...(id === undefined ? {} : { id }), payment: transaction, payer: transfer.from, answer: "", at: Date.now() };
    // At once, so that the same payment sent twice is one sale.
    this.#sales.set(key, sale);
    let work = this.#busy.get(key);
    if (!work) {
      work = this.#settle(sale, transfer, goods).finally(() => this.#busy.delete(key));
      this.#busy.set(key, work);
    }
    return work;
  }

  /** What can be told without asking Stellar. */
  #read({ accepted, payload }: Payment): Transfer {
    let transfer: Transfer;
    try {
      transfer = readTransfer(payload?.transaction, this.#net);
    } catch (e) {
      throw new Refused((e as Error).message, "That isn't one signed transfer", { status: 400 });
    }
    const wrong = (what: string, message: string) => new Refused(`invalid_exact_stellar_payload_${what}`, message);
    const { asset, to, from, amount, sources, isSigned } = transfer;
    const ours = this.#key.publicKey();
    if (sources.includes(ours)) throw wrong("unsafe_tx_or_op_source", "The payment names the shop's own account as its sender");
    if (from === ours) throw wrong("facilitator_is_payer", "The payment is from the shop's own account");
    if (asset !== accepted.asset) throw wrong("wrong_asset", "The payment is in another token");
    if (to !== accepted.payTo) throw wrong("wrong_recipient", "The payment is to another address");
    if (amount !== BigInt(accepted.amount)) throw wrong("wrong_amount", "The payment isn't what this costs");
    if (!isSigned) throw wrong("missing_payer_signature", "The payment isn't signed");
    return transfer;
  }

  /** Has the payment land on Stellar and returns the sale. Nothing is kept of one that surely didn't. */
  async #settle(sale: Sale, transfer: Transfer, goods: Goods) {
    try {
      if (!sale.sent) {
        // It would only take the turn of one that is good.
        await this.#check(transfer);
        // Before it's paid, as there may be none.
        sale.answer = await goods.work();
      }
    } catch (e) {
      this.#sales.delete(sale.key);
      throw e;
    }
    const landing = this.#turn.then(() => sendSurely(this.#net, () => this.#sign(transfer), {
      get: () => sale.sent,
      set: (sent) => {
        if (!sent) return void delete sale.sent;
        sale.sent = sent;
        // Before it's sent, so that a shop that stops here still knows what it owes.
        this.#kept.set(sale);
      },
    }, this.#server));
    this.#turn = landing.catch(() => {});
    try {
      sale.transaction = await landing;
    } catch (e) {
      // Nobody knows yet: the same payment asks again.
      if (sale.sent) {
        const hash = Buffer.from(TransactionBuilder.fromXdr(sale.sent, this.#net.passphrase).hash()).toString("hex");
        throw new Refused("settlement_pending", "Stellar doesn't say yet whether the payment landed. Send the same one again", { transaction: hash });
      }
      this.#sales.delete(sale.key);
      this.#kept.drop(sale);
      throw e instanceof Refused ? e : new Refused("settle_exact_stellar_transaction_failed", `The payment didn't land: ${(e as Error).message}`);
    }
    delete sale.sent;
    this.#kept.set(sale);
    return sale;
  }

  /** The payment in a transaction of the shop's own, which pays the fee. */
  async #sign(transfer: Transfer) {
    const data = await this.#check(transfer);
    const tx = new TransactionBuilder(await this.#server.getAccount(this.#key.publicKey()), {
      fee: String(PLACE_FEE), networkPassphrase: this.#net.passphrase, sorobanData: data,
    })
      .addOperation(Operation.invokeHostFunction({ func: transfer.call.func, auth: transfer.call.auth }))
      .setTimeout(PAY_S + (await lateBy(this.#server)))
      .build();
    tx.sign(this.#key);
    return tx;
  }

  /** Asks Stellar whether the payment would go through now, as this one transfer and nothing else. */
  async #check({ call, from, to, asset, amount, until }: Transfer) {
    const wrong = (what: string, message: string) => new Refused(`invalid_exact_stellar_${what}`, message);
    const tx = new TransactionBuilder(await this.#server.getAccount(this.#key.publicKey()), { fee: "100", networkPassphrase: this.#net.passphrase })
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
