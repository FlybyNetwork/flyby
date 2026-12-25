// Sells on Stellar and bids on the session, from the page's own test account.

import { bytes32, clientOptions, engineAddress, type Flyby, gas, readOptions, toEngine, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import { Account } from "../../account.ts";
import { send } from "../../send.ts";
import { Auction } from "./auction.ts";

const { sale, bidOf, bid, show, refund, settle } = Auction.v0_1;
export const START = 100;
/** As in contract/src/lib.rs. */
export const LEAST = TOKEN;
/** Most lots in one answer from Stellar. */
const PAGE = 20n;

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

  /** The newest lots, `pages` times twenty, and every one this browser sold or bid on, or has a link
   * to. Open ones come first, then the newest. `more` says whether there are older ones. */
  async lots(pages = 1, linked?: bigint) {
    const home = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#home });
    const count = (await home.lots()).result;
    const most = PAGE * BigInt(pages);
    const from = count > most ? count - most : 0n;
    const starts = Array.from({ length: Number((count - from + PAGE - 1n) / PAGE) }, (_, i) => from + PAGE * BigInt(i));
    const newest = await Promise.all(starts.map(async (start) =>
      (await home.page({ from: start })).result.unwrap().map((lot, i) => ({ ...lot, id: start + BigInt(i) }))));
    const kept = new Set(linked === undefined ? this.#mine : [...this.#mine, linked]);
    const older = await Promise.all(
      [...kept].filter((id) => id < from).map(async (id) => ({ ...(await home.lot({ id })).result.unwrap(), id })),
    );
    const lots = [...older, ...newest.flat()].sort((a, b) => Number(a.over) - Number(b.over) || Number(b.id - a.id));
    return { lots, more: from > 0n };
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
    await this.flyby.hasRoom();
    const tx = await this.#seller.open({ seller: this.stellar.publicKey(), title, phase_ms: phaseMs });
    const id = (await send(tx)).unwrap();
    this.#remember(id);
    return id;
  }

  async cancel(id: bigint) {
    (await send(await this.#seller.cancel({ id }))).unwrap();
  }

  isSeller = (lot: { seller: string }) => lot.seller === this.stellar.publicKey();

  async bid({ id, auction }: { id: bigint; auction: bigint }, amount: bigint, deposit: bigint) {
    if (deposit < amount) throw new Error("The deposit has to cover the bid");
    if (deposit < LEAST) throw new Error("The deposit has to be at least 1 XLM");
    this.#remember(id);
    const secret = { amount, salt: crypto.getRandomValues(new Uint8Array(32)) };
    this.#keep(auction, [...this.#secrets(auction), secret]);
    const seal = await this.#seal(auction, secret);
    await this.call(bid.invocation(this.app, gas(), { auction, seal, deposit }), bid);
  }

  /** Shows the bid that is sealed on the session. If it wins, the lot is for `this.account`. */
  async show(auction: bigint) {
    // Everyone can read a call that is refused, so it is not sent before the session's own clock says
    // that bidding is over: the page's can run ahead. The time is read first, as `shows` can still move until then.
    const now = await this.#time();
    const { sale, bid } = await this.look(auction);
    if (!sale || now < sale.shows) throw new Error("The session still takes bids. Show yours in a moment");
    const seal = String(bid?.seal);
    for (const { amount, salt } of this.#secrets(auction)) {
      if (String(await this.#seal(auction, { amount, salt })) !== seal) continue;
      const args = { auction, amount, salt: bytes32(salt), buyer: toEngine(this.account) };
      return this.call(show.invocation(this.app, gas(), args), show);
    }
    throw new Error("This browser no longer knows what was sealed");
  }

  /** When the session made its newest block but one, which every read has seen. */
  async #time() {
    const { client } = this.flyby;
    const { blockHeight } = await client.getChainTip();
    return BigInt((await client.getBlockByHeight({ blockHeight: blockHeight - 1n }))!.blockTimepoint);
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

  /** Keeps a lot on this browser's list, however many come after it. */
  #remember(id: bigint) {
    localStorage.setItem(this.#lots, JSON.stringify([...new Set([...this.#mine, id])].map(String)));
  }

  #place = (auction: bigint) => `auction-bids-${this.#home}-${this.flyby.status.operator}-${auction}`;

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
