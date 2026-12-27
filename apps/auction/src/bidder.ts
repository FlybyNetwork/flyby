// Sells on Stellar as whoever signed in, and bids on the session with this browser's key.

import { bytes32, checkAllowed, clientOptions, type ContractSigner, engineAddress, type Flyby, gas, readOptions, signFor, type StellarSigner, toEngine, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import type { contract } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { unsure } from "../../send.ts";
import { Auction, auction as events } from "./auction.ts";

const { sale, bidOf, bid, show, refund, settle } = Auction.v0_1;
const { BidEvent, ShowEvent } = events.v0_1;
/** What its keys in the browser start with. */
export const NAME = "auction";
export const START = 100;
/** As in contract/src/lib.rs. */
export const LEAST = TOKEN;
/** Where what was sealed is kept, by contract, session, lot and player. */
const BIDS = "auction-bids-";
/** None of two lists is lost: without its secret number a bid cannot be shown. */
const both = (one: string, other: string) => JSON.stringify([...new Set([...JSON.parse(one), ...JSON.parse(other)])]);
/** Most lots in one answer from Stellar. */
export const PAGE = 20n;

/** What was sealed. Without it a bid cannot be shown, so it is kept before the bid is sent. */
interface Secret {
  amount: bigint;
  salt: Uint8Array;
}

/** The same bytes as `seal` in contract/src/lib.rs. */
export async function sealOf(auction: bigint, bidder: ContractAddress, { amount, salt }: Secret) {
  const sealed = new Uint8Array(88);
  const numbers = new DataView(sealed.buffer);
  numbers.setBigUint64(0, auction);
  sealed.set(bidder, 8);
  numbers.setBigInt64(40, amount >> 64n);
  numbers.setBigUint64(48, BigInt.asUintN(64, amount));
  sealed.set(salt, 56);
  return bytes32(new Uint8Array(await crypto.subtle.digest("SHA-256", sealed)));
}

/** Whoever signed in, ready to approve what they sell. */
export type Owner = StellarSigner | ContractSigner;

export class Bidder extends Account {
  #home: string;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: NAME, start: BigInt(START) * TOKEN, spends: [token] });
    this.#home = contracts.home;
    // What is from before there was a sign-in is this player's, also what they do not look at now.
    void this.#lots;
    for (const key of Object.keys(localStorage)) if (key.startsWith(BIDS) && key.slice(BIDS.length).split("-").length === 3) this.mine(key, both);
  }

  /** The newest lots, `pages` times twenty, and every one this player sold or bid on here, or has a link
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

  /** Everyone's bids, or the newest two hundred, in the order they came. An amount is there only once it was shown.
   * `computers` are ours. */
  async bids(auction: bigint, computers: string[] = []) {
    const about = {
      addresses: [this.app], topics: { auction }, start: { order: "descending", anchor: { kind: "atEnd" } }, limit: 200,
    } as const;
    const { client } = this.flyby;
    const [sealed, shown] = await Promise.all([
      client.getContractEvents({ event: BidEvent, ...about }),
      client.getContractEvents({ event: ShowEvent, ...about }),
    ]);
    const amounts = new Map(shown.events.map(({ fields }) => [String(fields.bidder), fields.amount]));
    return sealed.events.reverse().map(({ fields: { bidder, deposit } }) => {
      const isMine = String(bidder) === String(this.address);
      const address = toBase58(bidder);
      // It breaks there in a narrow column.
      return { address, name: isMine ? "You" : computers.includes(address) ? "Com\u00adputer" : undefined, isMine, deposit, amount: amounts.get(String(bidder)) };
    });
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

  async sell(seller: Owner, title: string, phaseMs: number) {
    await this.flyby.hasRoom();
    const id = (await this.#send(seller, (home) => home.open({ seller: seller.address, title, phase_ms: phaseMs }))).unwrap();
    this.#remember(id);
    return id;
  }

  async cancel(seller: Owner, id: bigint) {
    (await this.#send(seller, (home) => home.cancel({ id }))).unwrap();
  }

  /** Whether this player sold it here, or bid on it. */
  has = (id: bigint) => this.#mine.includes(id);

  isSeller = (lot: { seller: string }) => lot.seller === this.account;

  async bid({ id, auction }: { id: bigint; auction: bigint }, amount: bigint, deposit: bigint) {
    if (deposit < amount) throw new Error("The deposit has to cover the bid");
    if (deposit < LEAST) throw new Error("The deposit has to be at least 1 XLM");
    this.#remember(id);
    const secret = { amount, salt: crypto.getRandomValues(new Uint8Array(32)) };
    this.#keep(auction, [...this.#secrets(auction), secret]);
    const seal = await sealOf(auction, this.address, secret);
    await this.call(bid.invocation(this.app, gas(), { auction, seal, deposit }), bid);
  }

  /** Shows the bid that is sealed on the session. If it wins, the lot is for `this.account`. */
  async show(auction: bigint) {
    // Everyone can read a call that is refused, so it is not sent before the session's own clock says
    // that bidding is over: the page's can run ahead. The time is read first, as `shows` can still move until then.
    const now = await this.#time();
    const { sale, bid } = await this.look(auction);
    if (!sale || now < sale.shows) throw new Error("The session still takes bids. Show yours in a moment");
    const secret = await this.secret(auction, bid?.seal);
    if (!secret) throw new Error("This browser no longer knows what was sealed");
    const args = { auction, amount: secret.amount, salt: bytes32(secret.salt), buyer: toEngine(this.account) };
    return this.call(show.invocation(this.app, gas(), args), show);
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

  get #lots() {
    return this.mine(`auction-lots-${this.#home}`, both);
  }

  get #mine(): bigint[] {
    return JSON.parse(localStorage.getItem(this.#lots) ?? "[]").map(BigInt);
  }

  /** Keeps a lot on this player's list, however many come after it. */
  #remember(id: bigint) {
    localStorage.setItem(this.#lots, JSON.stringify([...new Set([...this.#mine, id])].map(String)));
  }

  #place = (auction: bigint) => this.mine(`${BIDS}${this.#home}-${this.flyby.status.operator}-${auction}`, both);

  #secrets(auction: bigint): Secret[] {
    const saved: { amount: string; salt: number[] }[] = JSON.parse(localStorage.getItem(this.#place(auction)) ?? "[]");
    return saved.map(({ amount, salt }) => ({ amount: BigInt(amount), salt: Uint8Array.from(salt) }));
  }

  /** What this browser sealed as `seal`, if it still knows. */
  async secret(auction: bigint, seal?: Uint8Array) {
    for (const secret of this.#secrets(auction)) if (String(await sealOf(auction, this.address, secret)) === String(seal)) return secret;
  }

  #keep(auction: bigint, secrets: Secret[]) {
    const plain = secrets.map(({ amount, salt }) => ({ amount: String(amount), salt: [...salt] }));
    localStorage.setItem(this.#place(auction), JSON.stringify(plain));
  }

  /** Has the seller approve a call, sends it to Stellar and gives what it returned. */
  async #send<T>(seller: Owner, call: (home: Home) => Promise<contract.AssembledTransaction<T>>) {
    const { network, tokens } = this.flyby.status;
    const tx = await call(new Home({ ...clientOptions(network, "payer" in seller ? seller.payer : seller), contractId: this.#home }));
    // The session names the Stellar server, which says what there is to approve: this call, and at most a payment of nothing.
    checkAllowed(tx, tokens[0]!.stellar, seller.address, seller.address, 0n);
    await signFor(tx, seller);
    return (await tx.send().catch(unsure)).result;
  }
}
