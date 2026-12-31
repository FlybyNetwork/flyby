// Sells on Stellar as whoever signed in, and bids on the session with this browser's key.

import { bytes32, checkAllowed, clientOptions, type ContractSigner, engineAddress, type Flyby, gas, readOptions, signFor, type StellarSigner, toEngine, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import type { contract } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { Told } from "../../money.ts";
import { onlyTheirs } from "../../passkey.ts";
import { past } from "../../past.ts";
import { unsure } from "../../send.ts";
import { isStuckAt, THEIRS_LOCKED } from "../../trust.ts";
import { Auction, auction as events } from "./auction.ts";
import { copyFor, sealOf, type Secret } from "./seal.ts";

const { sale, bidOf, bidders, reader, bid, open, settle } = Auction.v0_1;
const { BidEvent, OpenEvent, RefuseEvent } = events.v0_1;
/** What its keys in the browser start with. */
export const NAME = "auction";
export const START = 100;
/** The lowest top price, as in contract/src/lib.rs. */
export const LEAST = TOKEN;
/** How long bids are opened, as in contract/src/lib.rs. If the session is away then, it starts again. */
export const OPENING_MS = 30_000;
/** This part of the lowest price is lost with a bid that our program finds to be none, as in contract/src/lib.rs. */
export const FORFEIT = 10n;
/** With bids among them that it cannot read, our program opens none for this long at most, so that their pages can open those. */
const HOLD_MS = 4000;
/** A page has at least this long to open a bid that our program cannot read, as when the key was lost. */
export const PAGES_MS = 1500;
/** Pages open what our program can read only so long after it stopped waiting. Earlier, somebody could still choose which of their
 * own to open once they know what others bid. */
const AFTER_MS = 1500;
/** After so long without an answer the session may have been away, as in contract/src/lib.rs. */
const GONE_MS = 3000;
/** For our program and for a page: gives when either saw that bidding is over, or first read the session again after it may have been
 * away. Each has to read it more often than every `GONE_MS` while that counts. */
export function sinceBack() {
  let [heard, back] = [-Infinity, 0n];
  return (now: bigint, seen = now) => {
    if (performance.now() - heard > GONE_MS) back = now;
    heard = performance.now();
    return seen > back ? seen : back;
  };
}
/** Until then our program waits, and every page goes by the same. `seen` is what `sinceBack` gives. If the
 * session was away at the end, `closes` moves on only some blocks after it is back, so it counts from there too, but leaves time to
 * open bids in any case. */
export function heldUntil({ closes }: { closes: bigint }, seen: bigint) {
  const ms = (time: number) => BigInt(time) * 1_000_000n;
  const [held, first, latest] = [closes - ms(OPENING_MS - HOLD_MS), seen + ms(PAGES_MS), closes - ms(2 * AFTER_MS)];
  const back = first < latest ? first : latest;
  return held > back ? held : back;
}
/** A page looks at its lots again this often. */
const LOOK_MS = 3000;
/** And this often while its bid waits to be opened. */
const WAIT_MS = 1000;
/** Our program says every 10 seconds that it is there, and also when it stops. */
const AWAY_MS = 25_000;
/** One call without an answer must not use up the time that there is for the others. */
const CALL_MS = 3000;
/** A lot takes one bid a block, and opens one a block for its pages, so the last of 150 that come at once can take over 6 seconds. */
const BID_MS = 8000;
/** An answer to a question takes no longer, or it is asked again. */
const READ_MS = 1500;
/** By then its timer would have ended a sale. */
const LATE_MS = 5000;
/** Where what was sealed is kept, by contract, session, lot and player. */
const BIDS = "auction-bids-";
/** None of two lists is lost: without its secret number a page cannot open a bid. */
const both = (one: string, other: string) => JSON.stringify([...new Set([...JSON.parse(one), ...JSON.parse(other)])]);
/** The bidders in a full page from the session, as in contract/src/lib.rs. */
export const BIDDERS = 30;
/** So many full pages of bidders a lot can have. */
export const PAGES = 5;
export const MOST_BIDS = PAGES * BIDDERS;
/** Most lots in one answer from Stellar. */
export const PAGE = 20n;

/** What a page keeps of a bid it sealed: also the key it gave our program a copy for, none if there was no program. */
export interface Kept extends Secret {
  key?: Uint8Array;
}
type Reader = { key: Uint8Array; at: bigint } | undefined;
/** Whether our program can read a bid, unless it said that it stops. Of one sealed elsewhere this page cannot tell, so it takes that
 * for right. */
const isRead = (reader: Reader, kept: Kept | undefined): reader is NonNullable<Reader> => !!reader?.at && (!kept?.key || String(kept.key) === String(reader.key));
/** Whether a bid opens without its page: our program is there at that time on the session, and can read it. */
export const opensAlone = (reader: Reader, kept: Kept | undefined, now: bigint) => isRead(reader, kept) && now < reader.at + BigInt(AWAY_MS) * 1_000_000n;

/** Everyone who bid on a lot, in the order they came. Nobody ever leaves, so it goes on from who is `known`, but reads the last
 * full page again: an engine that crashed can have undone its last block, and with it the last bid there. */
export async function everyone(read: (page: bigint) => Promise<{ value: ContractAddress[] }>, known: ContractAddress[] = []) {
  const all = known.slice(0, Math.max(0, Math.floor(known.length / BIDDERS) - 1) * BIDDERS);
  for (let page; !page || page.length === BIDDERS; all.push(...page)) page = (await read(BigInt(all.length / BIDDERS))).value;
  return all;
}

/** Whoever signed in, ready to approve what they sell. */
export type Owner = StellarSigner | ContractSigner;

/** Who bid on a lot, and what became of each bid, by bidder. */
interface Bids {
  all: ContractAddress[];
  sealed: Map<string, Uint8Array>;
  amounts: Map<string, bigint>;
  /** With what the seller kept of it. */
  back: Map<string, bigint>;
}

/** The timer goes with the answer, or tests with many bids would wait for all of them. */
export const inTime = <T>(answer: Promise<T>) => new Promise<T>((done, failed) => {
  const late = setTimeout(() => failed(new Error("No answer in time")), READ_MS);
  answer.then(done, failed).finally(() => clearTimeout(late));
});

export class Bidder extends Account {
  #home: string;
  /** Who bid on a lot, as far as it was read. */
  #known = new Map<bigint, ContractAddress[]>();
  /** The sales that were seen to be over: in which block, and what became of their bids once that is read. */
  #over = new Map<bigint, Bids | bigint>();
  /** What the time was on the session, once a sale was seen to be over. */
  #ended = new Map<bigint, bigint>();
  /** When this page first saw that bidding on a lot is over, or read the session again after it was away since. */
  #closed = new Map<bigint, bigint>();
  #since = sinceBack();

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

  /** Everyone's bids, in the order they came. An amount is there only once it was opened.
   * One that `isBack` never was. `bots` are ours. */
  async bids(auction: bigint, bots: string[] = []) {
    const over = this.#over.get(auction);
    const { all, sealed, amounts, back } = typeof over === "object" ? over : await this.#bids(auction);
    // Of a sale from long ago, the contract still knows who bid, while the rest may be too far back to look up.
    return all.map((bidder) => {
      const who = String(bidder);
      const isMine = who === String(this.address);
      const address = toBase58(bidder);
      return { address, name: isMine ? "You" : bots.includes(address) ? "Our bot" : "", isMine, seal: sealed.get(who), amount: amounts.get(who), isBack: back.has(who), kept: back.get(who) ?? 0n };
    });
  }

  async #bids(auction: bigint): Promise<Bids> {
    const { client } = this.flyby;
    const over = this.#over.get(auction);
    const all = await everyone((page) => bidders.view({ client, address: this.app, args: { auction, page } }), this.#known.get(auction));
    const [sealed, amounts, back] = [new Map<string, Uint8Array>(), new Map<string, bigint>(), new Map<string, bigint>()];
    const found = { all, sealed, amounts, back };
    if (!all.length) return found;
    this.#known.set(auction, all);
    const about = { addresses: [this.app], topics: { auction } };
    /** How far the session's list of events went at the first page, which has the newest. */
    let until = 0n;
    const getEvents: typeof client.getEvents = (...asked) => client.getEvents(...asked).then((page) => (until ||= page.latestIndexedBlockHeight, page));
    // From the newest back to the first bid, before which nothing was opened.
    await past({ getEvents }, [BidEvent.filter(about), OpenEvent.filter(about), RefuseEvent.filter(about)], (event) => {
      const [bid, open, refused] = [BidEvent.decode(event), OpenEvent.decode(event), RefuseEvent.decode(event)];
      if (bid) sealed.set(String(bid.fields.bidder), bid.fields.seal);
      if (open) amounts.set(String(open.fields.bidder), open.fields.amount);
      if (refused) back.set(String(refused.fields.bidder), refused.fields.kept);
      return true;
    }, () => sealed.size >= all.length);
    // Each bid is opened or given back by then. An event that is still on its way is looked for again, one from too far back is not. The last
    // block on the list can still get more.
    if (typeof over === "bigint" && until > over) this.#over.set(auction, found);
    return found;
  }

  /** The auction, this player's bid and who else can open it, as they stand on the session. */
  async look(auction: bigint) {
    const ask = { client: this.flyby.client, address: this.app };
    const [found, mine, { value: opener }] = await Promise.all([
      sale.view({ ...ask, args: { auction } }),
      bidOf.view({ ...ask, args: { auction, bidder: this.address } }),
      reader.view({ ...ask, args: undefined }),
    ]);
    // A session that crashed may have lost its last blocks, and with them the end of a sale.
    if (!found.value?.over) this.#over.delete(auction);
    else if (!this.#over.has(auction)) this.#over.set(auction, found.stateBlockHeight);
    return { sale: found.value ?? undefined, bid: mine.value ?? undefined, reader: opener ?? undefined };
  }

  /** Whether a lot takes no more bids. */
  async isFull(auction: bigint) {
    return (await bidders.view({ client: this.flyby.client, address: this.app, args: { auction, page: BigInt(PAGES - 1) } })).value.length === BIDDERS;
  }

  async sell(seller: Owner, { title, least, top, length }: { title: string; least: bigint; top: bigint; length: number }) {
    await this.flyby.hasRoom();
    const id = (await this.#send(seller, (home) => home.open({ seller: seller.address, title, least, top, time_ms: length }))).unwrap();
    this.#remember(id);
    return id;
  }

  async cancel(seller: Owner, id: bigint) {
    (await this.#send(seller, (home) => home.cancel({ id }))).unwrap();
  }

  /** Whether this player sold it here, or bid on it. */
  has = (id: bigint) => this.#mine.includes(id);

  /** Whether this player has seen what came of a lot of theirs. */
  hasSeen = (id: bigint) => this.#seen.includes(String(id));

  see(id: bigint) {
    if (this.has(id) && !this.hasSeen(id)) localStorage.setItem(this.#seenAt, JSON.stringify([...this.#seen, String(id)]));
  }

  isSeller = (lot: { seller: string }) => lot.seller === this.account;

  async bid({ id, auction }: { id: bigint; auction: bigint }, amount: bigint) {
    onlyTheirs(this.account);
    // What they win goes there.
    if (await isStuckAt(this.flyby.status.network, this.account)) throw new Told(`${THEIRS_LOCKED} Log in with another account to bid.`);
    this.#remember(id);
    const { value: opener } = await reader.view({ client: this.flyby.client, address: this.app, args: undefined });
    const secret = { amount, salt: crypto.getRandomValues(new Uint8Array(32)) };
    // Kept before it is sent, so that this page can open it too.
    this.#keep(auction, [...this.#secrets(auction), { ...secret, key: new Uint8Array(opener?.key ?? []) }]);
    const [seal, copy] = [await sealOf(auction, this.address, secret), opener ? copyFor(opener.key, secret) : new Uint8Array()];
    await this.call(bid.invocation(this.app, gas(), { auction, seal, copy, buyer: toEngine(this.account) }), bid, BID_MS);
  }

  /** Does by itself what else nobody might do for a lot of this player: opens their bid, ends a sale whose timer stopped. Gives the time on the session at which to look again, or nothing if there is no more to do. */
  async tend(auction: bigint) {
    await this.turn();
    const now = await this.#time();
    this.#since(now);
    const { sale, bid, reader } = await inTime(this.look(auction));
    const after = (ms: number) => BigInt(ms) * 1_000_000n;
    if (!sale) return now + after(LATE_MS);
    if (sale.over) {
      // A session that crashes can lose its last block, and with it the end, so it looks once more after that.
      const seen = this.#ended.get(auction);
      if (seen !== undefined && now > seen) return;
      if (seen === undefined) this.#ended.set(auction, await this.#time());
      return now + after(LOOK_MS);
    }
    this.#ended.delete(auction);
    const kept = bid && (await this.secret(auction, bid.seal));
    // Everyone can read a call that is refused, so none is sent before the session's own clock says that bidding is over.
    if (now < sale.ends) {
      this.#closed.delete(auction);
      return sale.ends;
    }
    // What our program cannot read has to be open before it gives that back. Whether it still runs nobody can tell for sure: its last
    // sign is old as well if the session was away.
    const seen = this.#since(now, this.#closed.get(auction));
    this.#closed.set(auction, seen);
    const due = isRead(reader, kept) ? heldUntil(sale, seen) + after(AFTER_MS) : now;
    if (now < due) return due < now + after(WAIT_MS) ? due : now + after(WAIT_MS);
    if (now > sale.closes + after(LATE_MS)) await this.call(settle.invocation(this.app, gas(), { auction }), settle, CALL_MS);
    if (kept && now < sale.closes) {
      const secret = { amount: kept.amount, salt: bytes32(kept.salt) };
      const left = Number(sale.closes - now) / 1e6;
      try {
        await this.callNow(open.invocation(this.app, gas(), { auction, bidder: this.address, ...secret }), open, Math.min(BID_MS, left));
      } catch (e) {
        console.warn("The bid did not open:", e);
        // Again at once, but not all pages in the same moment.
        return now + after(Math.round(Math.random() * 500));
      }
    }
    return now + after(LOOK_MS);
  }

  /** When the session made its newest block but one, which every read has seen. */
  async #time() {
    const { client } = this.flyby;
    const { blockHeight } = await inTime(client.getChainTip());
    return BigInt((await inTime(client.getBlockByHeight({ blockHeight: blockHeight - 1n })))!.blockTimepoint);
  }

  get #lots() {
    return this.mine(`auction-lots-${this.#home}`, both);
  }

  get #seenAt() {
    return this.mine(`auction-seen-${this.#home}`);
  }

  get #seen(): string[] {
    return JSON.parse(localStorage.getItem(this.#seenAt) ?? "[]");
  }

  get #mine(): bigint[] {
    return JSON.parse(localStorage.getItem(this.#lots) ?? "[]").map(BigInt);
  }

  /** Keeps a lot on this player's list, however many come after it. */
  #remember(id: bigint) {
    localStorage.setItem(this.#lots, JSON.stringify([...new Set([...this.#mine, id])].map(String)));
  }

  #place = (auction: bigint) => this.mine(`${BIDS}${this.#home}-${this.flyby.status.operator}-${auction}`, both);

  #secrets(auction: bigint): Kept[] {
    const saved: { amount: string; salt: number[]; key?: number[] }[] = JSON.parse(localStorage.getItem(this.#place(auction)) ?? "[]");
    return saved.map(({ amount, salt, key }) => ({ amount: BigInt(amount), salt: Uint8Array.from(salt), key: key && Uint8Array.from(key) }));
  }

  /** What this browser sealed as `seal`, if it still knows. */
  async secret(auction: bigint, seal?: Uint8Array) {
    for (const secret of this.#secrets(auction)) if (String(await sealOf(auction, this.address, secret)) === String(seal)) return secret;
  }

  #keep(auction: bigint, secrets: Kept[]) {
    const plain = secrets.map(({ amount, salt, key }) => ({ amount: String(amount), salt: [...salt], key: key && [...key] }));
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
