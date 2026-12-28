import { type ContractSigner, engineAddress, type Flyby, gas, openRpc, refill, run, type StellarSigner, TOKEN } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { scValToNative } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account, inTurn, TooLittle } from "../../account.ts";
import type { Arrival } from "../../arrival.ts";
import type { SignedIn } from "../../signin.ts";
import { WalletError } from "../../wallet.ts";
import { answers } from "./book.ts";
import { Exchange } from "./exchange.ts";

export const START = 1000;

export const steps = (how: SignedIn["how"]) => [
  "Getting your account ready",
  `Approve ${START.toLocaleString("en")} test XLM ${how === "wallet" ? "in your wallet" : "with your passkey"}`,
  `Depositing ${START.toLocaleString("en")} test XLM`,
  "Letting the exchange take what you trade",
];

/** Signs nothing, for what goes on by itself. */
function silent(signer: StellarSigner | ContractSigner): StellarSigner | ContractSigner {
  const no = () => Promise.reject(new WalletError("Nobody was there to approve it"));
  return "payer" in signer ? { ...signer, approve: no } : { ...signer, signTransaction: no };
}

type At = (step: number) => void;
type Sent = (hash: string) => void;

export interface NewOrder {
  buy: boolean;
  price: number;
  lots: number;
  /** Whether what does not trade at once stays on offer. */
  rest: boolean;
}

export class Trader extends Account {
  private dollar: ContractAddress;

  constructor(flyby: Flyby, app: ContractAddress) {
    const token = (symbol: string) => {
      const found = flyby.status.tokens.find((t) => t.symbol === symbol);
      if (!found) throw new Error(`This session has no ${symbol}`);
      return engineAddress(found.engine);
    };
    const dollar = token("TESTUSD");
    super(flyby, app, { name: "exchange", start: BigInt(START) * TOKEN, spends: [token("XLM"), dollar] });
    this.dollar = dollar;
  }

  /** Where this browser keeps what they had when money last came or went: for this exchange only, as another one starts from nothing. */
  get sinceAt() {
    return `exchange-put-in-${toBase58(this.app)}-${toBase58(this.address)}`;
  }

  dollars() {
    return this.flyby.balance(this.dollar, this.address, this.since);
  }

  /** What the exchange may still take of whichever token it may take less of. */
  async mayTrade() {
    const [xlm, dollars] = await Promise.all([this.allowed(), this.allowed(this.dollar)]);
    return xlm < dollars ? xlm : dollars;
  }

  async orders() {
    const call = { client: this.flyby.client, address: this.app, args: { owner: this.address } };
    for (const end = Date.now() + 2000; ; await new Promise((done) => setTimeout(done, 10))) {
      const { value, stateBlockHeight } = await Exchange.v0_1.orders.view(call);
      if (stateBlockHeight >= this.since) return value;
      if (Date.now() > end) throw new Error("The session does not show the last order yet");
    }
  }

  /** Not for one who holds dollars or offers alone, or whose own deposit is on its way. */
  override arrival(beside: HTMLElement): Arrival {
    const given = super.arrival(beside);
    return {
      ...given,
      isHere: async () => {
        if (!(this.isComing || this.isMoreComing || (await given.isHere()) || (await this.dollars()) > 0n || (await this.inPlay()))) return false;
        this.had();
        return true;
      },
    };
  }

  /** Whether a deposit of whoever signed in was approved, and has not been seen on the session yet. */
  get isComing() {
    return !!this["kept"](this.account).get();
  }

  /** Whether they had test money here before. */
  get wasHere() {
    return localStorage.getItem(this["given"]) !== null;
  }

  /** Not among the deposits that `balance` forgets once there is money: there may be some already. */
  private get more() {
    const { hub, operator } = this.flyby.status;
    // Another amount is another deposit.
    const place = `exchange-more-${START}-${hub}-${operator}-${toBase58(this.address)}-${this.account}`;
    return {
      place,
      get: () => localStorage.getItem(place),
      set: (xdr?: string) => (xdr ? localStorage.setItem(place, xdr) : localStorage.removeItem(place)),
    };
  }

  /** Whether `bringMore` was approved, and has not been seen on the session yet. */
  get isMoreComing() {
    return !!this.more.get();
  }

  /** Deposits once more, for one who has money here. The transaction is kept until the session has it: pressing again, or
   * after a reload, goes on with that one and makes no second. With `isResuming` it asks for nothing. Tabs do it one after the
   * other, so `came` hears of each deposit once. Returns whether this tab saw one through. */
  async bringMore(who: SignedIn, sent: Sent, came: () => Promise<void>, isResuming = false, fill = refill) {
    const signer = await who.signer();
    const { network, tokens } = this.flyby.status;
    const { more } = this;
    let isDone = false;
    await inTurn(more.place, async () => {
      if (isResuming && !more.get()) return;
      if (!more.get() && !("payer" in signer)) await fill(network, who.address, 2n * BigInt(START) * TOKEN);
      const hash = await this.flyby.deposit(isResuming ? silent(signer) : signer, tokens[0]!.stellar, this.address, BigInt(START) * TOKEN, more);
      sent(hash);
      await this.arrives(hash);
      await came();
      more.set();
      isDone = true;
    });
    return isDone;
  }

  /** Waits until the session has the deposit that Stellar has in this transaction. */
  private async arrives(hash: string) {
    const { network, port } = this.flyby.status;
    const call = { client: this.flyby.client, address: engineAddress(port), args: undefined };
    let arrival: bigint | undefined;
    for (const end = Date.now() + 90_000; ; await new Promise((done) => setTimeout(done, 300))) {
      // The hub numbers what comes to a session, and the session takes it in that order. A server that is behind does not know it yet.
      const found = arrival === undefined ? await openRpc(network).getTransaction(hash) : undefined;
      if (found?.status === "SUCCESS") arrival = scValToNative(found.returnValue!) as bigint;
      const { value, stateBlockHeight } = await FlybyPort.v0_1.nextArrival.view(call);
      if (arrival !== undefined && value > arrival) return this.changed(stateBlockHeight);
      if (Date.now() > end) throw new Error("The deposit has not arrived");
    }
  }

  cashOutDollars(to: string, paid?: () => void) {
    return this.cashOut(to, paid, this.dollar);
  }

  /** Moves the deposit from the account that signed in, which has to approve it, and lets the exchange take what is traded. */
  async bring(who: SignedIn, at: At, sent: Sent, fill = refill) {
    const signer = await who.signer();
    try {
      await this.start(at, sent, signer);
    } catch (e) {
      if (!(e instanceof TooLittle)) throw e;
      // It is test money, so nobody has to go and find some.
      await fill(this.flyby.status.network, who.address, 2n * BigInt(START) * TOKEN);
      await this.start(at, sent, signer);
    }
  }

  /** Goes on with what `bring` had begun when the page was closed. It asks for no approval, as nobody pressed anything. */
  async finish(who: SignedIn, at: At, sent: Sent) {
    await this.start(at, sent, silent(await who.signer()));
  }

  protected override async inPlay() {
    const { bids, asks } = await this.orders();
    return bids.length + asks.length > 0;
  }

  /** What became of the order, and the block it was matched in. */
  place({ buy, price, lots, rest }: NewOrder) {
    const { place } = Exchange.v0_1;
    const orders = [{ buy, price: BigInt(price), lots: BigInt(lots), rest, until: 0n }];
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, place.invocation(this.app, gas(), { orders, replace: false }), place);
      this.changed(receipt.blockHeight);
      return { ...answers(receipt)[0]!, block: receipt.blockHeight };
    });
  }

  cancel(order: bigint) {
    const { cancel } = Exchange.v0_1;
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, cancel.invocation(this.app, gas(), { order }), cancel);
      this.changed(receipt.blockHeight);
    });
  }
}
