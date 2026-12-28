import { engineAddress, type Flyby, gas, openRpc, refill, run, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account, toDeposit } from "../../account.ts";
import type { Arrival, Places } from "../../arrival.ts";
import { bringMore, silent, type Steps } from "../../deposit.ts";
import type { SignedIn } from "../../signin.ts";
import { fund } from "../../storage.ts";
import { answers } from "./book.ts";
import { Exchange } from "./exchange.ts";

export const START = 1000;

/** The faucet sends test dollars with what pays for storage, while it has any. */
const withDollars = (places: Places): Places => places.map(([name, about], i) =>
  [name, i < places.length - 1 ? about : about ? `${about}, with up to 1,000 TESTUSD` : "With up to 1,000 TESTUSD"]);
/** The same list each time it asks the faucet, as whoever shows the places knows them by their list. */
const LISTS = new WeakMap<Places, Places>();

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

  /** Brings more from the account that signed in, or without `prepare` only goes on with the deposit on its way. */
  bring(who: SignedIn, steps: Steps = {}, fill = refill) {
    const { network, tokens } = this.flyby.status;
    const sum = BigInt(START) * TOKEN;
    return bringMore({
      flyby: this.flyby, me: this, who, token: tokens[0]!.stellar, deposit: this.deposit,
      sum: async (signer, isNew) => {
        if (!isNew) return sum;
        await fund(this.flyby, this.address).catch((e) => console.warn("No new funds:", e));
        // It is test money, so nobody has to go and find some.
        const holds = "payer" in signer ? 0 : (await openRpc(network).getAccountEntry(who.address)).numSubEntries;
        await fill(network, who.address, toDeposit(sum, holds));
        return sum;
      },
      again: "Press Deposit to try again.",
      seen: () => this.balance(),
    }, steps);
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
