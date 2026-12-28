import { type ContractSigner, engineAddress, type Flyby, gas, openRpc, refill, run, type StellarSigner, TOKEN } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { scValToNative } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account, inTurn, toDeposit } from "../../account.ts";
import type { Arrival, Places } from "../../arrival.ts";
import { Told } from "../../money.ts";
import type { SignedIn } from "../../signin.ts";
import { fund } from "../../storage.ts";
import { WalletError } from "../../wallet.ts";
import { answers } from "./book.ts";
import { Exchange } from "./exchange.ts";

export const START = 1000;

/** Calls `first` before it has somebody approve anything. */
const after = (first: () => Promise<void>, signer: StellarSigner | ContractSigner): StellarSigner | ContractSigner => "payer" in signer
  ? { ...signer, approve: (tx) => first().then(() => signer.approve(tx)) }
  : { ...signer, signTransaction: (...tx) => first().then(() => signer.signTransaction(...tx)) };
/** Signs nothing, for what goes on by itself. */
const silent = (signer: StellarSigner | ContractSigner, why: Error = new WalletError("Nobody was there to approve it")) => after(() => Promise.reject(why), signer);

/** The faucet sends test dollars with what pays for storage, while it has any. */
const withDollars = (places: Places): Places => places.map(([name, about], i) =>
  [name, i < places.length - 1 ? about : about ? `${about}, with up to 1,000 TESTUSD` : "With up to 1,000 TESTUSD"]);
/** The same list each time it asks the faucet, as whoever shows the places knows them by their list. */
const LISTS = new WeakMap<Places, Places>();

/** What `bring` tells, and what it needs for a new deposit. */
export interface Steps {
  /** Gets the account that signed in ready. Without it no new deposit is made. */
  prepare?: () => Promise<void>;
  /** The account is asked to approve it now. */
  asks?: () => void;
  /** Another tab is at one, and this one waits for that. */
  waits?: () => void;
  sent?: (hash: string) => void;
}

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
        if (!(this.isComing || (await given.isHere()) || (await this.dollars()) > 0n || (await this.inPlay()))) return false;
        this.had();
        return true;
      },
      bring: (at, ...how) => given.bring((place, places) => {
        if (!LISTS.has(places)) LISTS.set(places, withDollars(places));
        at(place, LISTS.get(places)!);
      }, ...how),
    };
  }

  /** Whether they had test money here before. */
  get wasHere() {
    return localStorage.getItem(this["given"]) !== null;
  }

  /** The deposit on its way. Not among those that `balance` forgets once there is money: there may be some already. */
  private get deposit() {
    const { hub, operator } = this.flyby.status;
    // Another amount is another deposit.
    const place = `exchange-more-${START}-${hub}-${operator}-${toBase58(this.address)}-${this.account}`;
    return {
      place,
      get: () => localStorage.getItem(place),
      set: (xdr?: string) => (xdr ? localStorage.setItem(place, xdr) : localStorage.removeItem(place)),
    };
  }

  /** Whether a deposit was approved, in any tab, and has not been seen on the session yet. */
  get isComing() {
    return !!this.deposit.get();
  }

  /** Brings more from the account that signed in. The transaction is kept until the session has it. Without `prepare` it only goes
   * on with the one that is kept, once no other tab is at it, and so it does if another tab is when this is called. Returns
   * whether this tab saw one through. */
  async bring(who: SignedIn, { prepare, asks, waits, sent }: Steps = {}, fill = refill): Promise<boolean> {
    const signer = await who.signer();
    const { network, tokens } = this.flyby.status;
    const { deposit } = this;
    let [isFree, isDone] = [false, false];
    await inTurn(deposit.place, async () => {
      isFree = true;
      if (!prepare && !deposit.get()) return;
      if (prepare) {
        await fund(this.flyby, this.address).catch((e) => console.warn("No new funds:", e));
        await prepare();
        // It is test money, so nobody has to go and find some.
        const holds = "payer" in signer ? 0 : (await openRpc(network).getAccountEntry(who.address)).numSubEntries;
        await fill(network, who.address, toDeposit(BigInt(START) * TOKEN, holds));
      }
      // It is only signed anew once Stellar can't take the one that is kept any more.
      const late = new Told("The deposit you approved wasn't sent in time, so nothing was taken. Press Deposit to try again.");
      const hash = await this.flyby.deposit(prepare ? after(async () => asks?.(), signer) : silent(signer, late), tokens[0]!.stellar, this.address, BigInt(START) * TOKEN, deposit);
      sent?.(hash);
      await this.arrives(hash);
      // It is kept until their balance shows it, too.
      await this.balance();
      deposit.set();
      isDone = true;
    }, !!prepare);
    if (isFree) return isDone;
    waits?.();
    return this.bring(who, { sent });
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

  /** Lets the exchange take what is traded, if the page closed before that. It asks for no approval, as nobody pressed anything. */
  async finish(who: SignedIn) {
    await this.start(() => {}, () => {}, silent(await who.signer()));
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
