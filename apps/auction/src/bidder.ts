// Sells on Stellar and bids on the session, from the page's own test account.

import { bytes32, clientOptions, engineAddress, type Flyby, gas, readOptions, toEngine, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import { Account } from "../../account.ts";
import { send } from "../../send.ts";
import { Auction } from "./auction.ts";

const { sale, bidOf, bid, show, refund, settle } = Auction.v0_1;
export const START = 100;

/** What was sealed. Without it a bid cannot be shown, so it is kept before the bid is sent. */
interface Secret {
  amount: bigint;
  salt: Uint8Array;
}

export class Bidder extends Account {
  #home: string;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "auction", start: BigInt(START) * TOKEN, spends: [token] });
    this.#home = contracts.home;
  }

  /** The newest twenty and every one this browser bid on, newest first. */
  async lots() {
    const home = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#home });
    const count = (await home.lots()).result;
    const from = count > 20n ? count - 20n : 0n;
    const lots = (await home.page({ from })).result.unwrap();
    const older = await Promise.all(
      this.#mine.filter((id) => id < from).map(async (id) => ({ ...(await home.lot({ id })).result.unwrap(), id })),
    );
    return [...lots.map((lot, i) => ({ ...lot, id: from + BigInt(i) })).reverse(), ...older.reverse()];
  }

  /** The auction and this player's bid, as they stand on the session. */
  async look(auction: bigint) {
    const ask = { client: this.flyby.client, address: this.app };
    const [found, mine] = await Promise.all([
      sale.view({ ...ask, args: { auction } }),
      bidOf.view({ ...ask, args: { auction, bidder: this.address } }),
    ]);
    return { sale: found.value ?? undefined, bid: mine.value ?? undefined };
  }

  async sell(title: string, phaseMs: number) {
    const tx = await this.#seller.open({ seller: this.stellar.publicKey(), title, phase_ms: phaseMs });
    return (await send(tx)).unwrap();
  }

  async cancel(id: bigint) {
    (await send(await this.#seller.cancel({ id }))).unwrap();
  }

  isSeller = (lot: { seller: string }) => lot.seller === this.stellar.publicKey();

  async bid({ id, auction }: { id: bigint; auction: bigint }, amount: bigint, deposit: bigint) {
    if (deposit < amount) throw new Error("The deposit has to cover the bid");
    if (!this.#mine.includes(id)) localStorage.setItem(this.#lots, JSON.stringify([...this.#mine, id].map(String)));
    const secret = { amount, salt: crypto.getRandomValues(new Uint8Array(32)) };
    this.#keep(auction, [...this.#secrets(auction), secret]);
    const seal = await this.#seal(auction, secret);
    await this.call(bid.invocation(this.app, gas(), { auction, seal, deposit }), bid);
  }

  /** Shows the bid that is sealed on the session. If it wins, the lot is for `this.account`. */
  async show(auction: bigint) {
    const seal = String((await this.look(auction)).bid?.seal);
    for (const { amount, salt } of this.#secrets(auction)) {
      if (String(await this.#seal(auction, { amount, salt })) !== seal) continue;
      const args = { auction, amount, salt: bytes32(salt), buyer: toEngine(this.account) };
      try {
        return await this.call(show.invocation(this.app, gas(), args), show);
      } catch (e) {
        if (!(e instanceof Error) || e.message !== "Away") throw e;
        // The timer has not looked for a while. This does the same, in case it is gone.
        await this.settle(auction);
        throw new Error("The session was away. Your bid is still sealed: show it again while there is time");
      }
    }
    throw new Error("This browser no longer knows what was sealed");
  }

  /** Ends the auction, in case the timer did not. */
  async settle(auction: bigint) {
    await this.call(settle.invocation(this.app, gas(), { auction }), settle);
  }

  async refund(auction: bigint) {
    await this.call(refund.invocation(this.app, gas(), { auction }), refund);
  }

  /** The same bytes as `seal` in contract/src/lib.rs. */
  async #seal(auction: bigint, { amount, salt }: Secret) {
    const sealed = new Uint8Array(88);
    const numbers = new DataView(sealed.buffer);
    numbers.setBigUint64(0, auction);
    sealed.set(this.address, 8);
    numbers.setBigInt64(40, amount >> 64n);
    numbers.setBigUint64(48, BigInt.asUintN(64, amount));
    sealed.set(salt, 56);
    return bytes32(new Uint8Array(await crypto.subtle.digest("SHA-256", sealed)));
  }

  get #lots() {
    return `auction-lots-${this.#home}`;
  }

  get #mine(): bigint[] {
    return JSON.parse(localStorage.getItem(this.#lots) ?? "[]").map(BigInt);
  }

  #place = (auction: bigint) => `auction-bids-${this.#home}-${auction}`;

  #secrets(auction: bigint): Secret[] {
    const saved: { amount: string; salt: number[] }[] = JSON.parse(localStorage.getItem(this.#place(auction)) ?? "[]");
    return saved.map(({ amount, salt }) => ({ amount: BigInt(amount), salt: Uint8Array.from(salt) }));
  }

  #keep(auction: bigint, secrets: Secret[]) {
    const plain = secrets.map(({ amount, salt }) => ({ amount: String(amount), salt: [...salt] }));
    localStorage.setItem(this.#place(auction), JSON.stringify(plain));
  }

  get #seller() {
    return new Home({ ...clientOptions(this.flyby.status.network, this.stellar), contractId: this.#home });
  }
}
