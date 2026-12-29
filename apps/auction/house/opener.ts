// Opens all bids as soon as bidding is over, on every lot, so that no bidder has to be there. Only the key in its file can read
// them before. After a restart it asks the contract what is still sealed.

import { bytes32, engineAddress, type Flyby, gas, oldestKept, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import nacl from "tweetnacl";
import { few } from "../../bring.ts";
import { type Signs, silent } from "../../alive.ts";
import { load, save } from "../../saved.ts";
import { Auction, auction as events } from "../src/auction.ts";
import { BIDDERS, heldUntil, inTime, PAGES, PAGES_MS, sinceBack } from "../src/bidder.ts";
import { readCopy, sealOf } from "../src/seal.ts";

const { sale: saleOf, bidders, bidOf, readWith, open, openAll, settle } = Auction.v0_1;
const { BidEvent } = events.v0_1;
const TICK_MS = 100;
const LOOK_MS = 1000;
/** An open lot is only looked at again so long after, or when it ends: anyone can put up hundreds, and one that ends has to come first. */
const OPEN_MS = 60_000;
const RETRY_MS = 500;
/** The session is kept awake from this long before bidding ends. */
const SOON_MS = 5000;
/** Pages have this much longer than `PAGES_MS` for each further bid that cannot be read here, as a lot opens one a block for them. */
const EACH_MS = 40;
/** A sale this long past its end has lost its timer. */
const LATE_MS = 5000;
/** A call without an answer must not use up the time that there is for opening. */
const CALL_MS = 3000;
/** Between two signs that it is there, while somebody is. A page takes it for gone after `AWAY_MS` in src/bidder.ts. */
const SIGN_MS = 10_000;
/** It asks for new bids this often while one can come, as nothing tells whether the stream of events is still there. */
const HEAR_MS = 3000;
/** It says that it is there only if it could ask in this time. */
const FRESH_MS = 10_000;
/** Nor if the session's list of events is so many blocks behind: it finds a lot by its first bid. */
const LATE = 500n;
/** So many lots are looked at together. */
const LOTS = 15;
/** The last sign, that it stops, must not hold up the stop. */
const LEAVE_MS = 3000;
/** The gateway and the SDK send a call again at once after a clash with another, but not one of more bytes than so many bids have. */
const AT_ONCE = 75;

interface Saved {
  key: string;
  /** The block of the first bid on a lot that may still be open. */
  since: string;
  /** The contract that this block is for. */
  app?: string;
}
interface Opened {
  bidder: ContractAddress;
  amount: bigint;
  salt: ReturnType<typeof bytes32>;
}
/** What a bid can be. */
interface Terms {
  least: bigint;
  top: bigint;
}
/** Something that somebody bid on. */
interface Lot {
  block: bigint;
  /** The full pages of its bidders, which stay as they are. */
  pages: ContractAddress[][];
  /** Each bid that was read and is still sealed, in the order they came. */
  bids: Map<string, Opened>;
  /** When to look at it again, by `performance.now()`: the time of day can be set back meanwhile. */
  at: number;
  /** By the session's clock, as all that has to do with a sale. */
  ends?: number;
  closes?: number;
  /** When it was first seen that bidding is over, or read again after the session was away since. */
  ended?: bigint;
  /** What the time was, once it was seen to be over. */
  over?: bigint;
  /** What it does for it now. */
  job?: Promise<void>;
}

/** Asks no more than this at once, of all lots together: the gateway has a limit for each place, which all our programs share. */
const ASKED = 30;

/** `wallet` is who deployed the contract, which lets nobody else open all at once. While `isAlone` nobody has to be
 * told that it is there. */
export async function startOpener(flyby: Flyby, app: string, wallet: ReturnType<Flyby["wallet"]>, file: string, report: (event: object) => void, isAlone = () => false, signs: Signs = silent) {
  const { client } = flyby;
  const inTurn = few(ASKED);
  const soon = <T>(ask: () => Promise<T>) => inTurn(() => inTime(ask()));
  const at = { client, address: engineAddress(app) };
  const saved = load<Saved>(file, () => ({ key: Buffer.from(nacl.randomBytes(32)).toString("hex"), since: "0" }));
  if (saved.app !== app) save(file, Object.assign(saved, { app, since: "0" }));
  const key = nacl.box.keyPair.fromSecretKey(Buffer.from(saved.key, "hex"));

  const failed = (job: string, e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
  const lots = new Map<bigint, Lot>();
  /** How far the session's clock is ahead of the one here. */
  let ahead = 0;
  const since = sinceBack();
  /** When the session made its newest block but one, which every read has seen. */
  async function time() {
    const { blockHeight } = await soon(() => client.getChainTip());
    const now = BigInt((await soon(() => client.getBlockByHeight({ blockHeight: blockHeight - 1n })))!.blockTimepoint);
    ahead = Number(now / 1_000_000n) - performance.now();
    since(now);
    return now;
  }
  let heard = BigInt(saved.since);
  /** Finds the lots with bids since the last time. */
  async function hear() {
    const { blockHeight: newest } = await soon(() => client.getChainTip());
    const filters = [BidEvent.filter({ addresses: [at.address] })];
    let cursor: string | null = null;
    let last: bigint | undefined;
    do {
      const page: Awaited<ReturnType<typeof client.getEvents>> = await soon(() => client.getEvents(
        cursor ? { filters, limit: 200, cursor } : { filters, limit: 200, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: heard } } },
      )).catch((e) => {
        const oldest = oldestKept(e);
        if (oldest !== undefined && oldest > heard) {
          if (heard) report({ kind: "unseen", from: Number(heard), until: Number(oldest) });
          heard = oldest;
        }
        throw e;
      });
      for (const { event, blockHeight: block } of page.events) {
        const bid = BidEvent.decode(event);
        if (bid && !lots.has(bid.topics.auction)) lots.set(bid.topics.auction, { block, pages: [], bids: new Map(), at: 0 });
        // Without an answer to a later page it goes on from here.
        heard = block;
      }
      // Of a block that comes while it reads on, the pages may have nothing.
      last ??= page.latestIndexedBlockHeight;
      // A page can be empty and not the last.
      cursor = page.nextCursor;
    } while (cursor);
    heard = last;
    if (last + LATE < newest) throw new Error("The session's list of events is behind");
  }

  /** What is in a bid. One that its copy does not open, or that is none here, comes with an amount of nought, so the contract gives it back. */
  async function readBid(auction: bigint, { least, top }: Terms, { bidder, seal, copy }: { bidder: ContractAddress; seal: Uint8Array; copy: Uint8Array }): Promise<Opened> {
    const secret = readCopy(key, copy);
    const isRight = !!secret && secret.amount >= least && secret.amount <= top && String(await sealOf(auction, bidder, secret)) === String(seal);
    return isRight ? { bidder, amount: secret.amount, salt: bytes32(secret.salt) } : { bidder, amount: 0n, salt: bytes32(new Uint8Array(32)) };
  }
  /** Reads the bids that are still sealed, but none twice, and gives how many are missing. An engine that crashed can have undone
   * its last block, so an open one is asked for again. */
  async function read(auction: bigint, terms: Terms, { pages, bids }: Lot) {
    let missing = 0;
    const all: ContractAddress[] = [];
    for (let i = 0; i < PAGES; i++) {
      try {
        const page = pages[i] ?? (await soon(() => bidders.view({ ...at, args: { auction, page: BigInt(i) } }))).value;
        all.push(...page);
        if (page.length < BIDDERS) break;
        pages[i] = page;
      } catch (e) {
        // Those on the next pages can be opened without it.
        missing++;
        failed(`bidders of ${auction}`, e);
      }
    }
    await Promise.all(all.filter((bidder) => !bids.has(String(bidder))).map(async (bidder) => {
      try {
        const { value: bid } = await soon(() => bidOf.view({ ...at, args: { auction, bidder } }));
        if (bid) bids.set(String(bidder), await readBid(auction, terms, { bidder, ...bid }));
      } catch (e) {
        missing++;
        failed(`bid on ${auction}`, e);
      }
    }));
    // Of equal bids at the same time the one opened first buys, and the answers come in any order.
    for (const bidder of all.map(String)) {
      const bid = bids.get(bidder);
      if (bid && bids.delete(bidder)) bids.set(bidder, bid);
    }
    return missing;
  }

  /** Does what is due for a lot, and gives in how many milliseconds to look again, or nothing once it is over. */
  async function tend(auction: bigint, lot: Lot) {
    // First, as the end can move on until the sale is read, but never back.
    const now = await time();
    const { value: sale } = await soon(() => saleOf.view({ ...at, args: { auction } }));
    if (!sale) return LOOK_MS;
    if (sale.over) {
      // An engine that crashes can lose its last block, and with it the end, so it looks once more after that.
      if (lot.over !== undefined && now > lot.over) return;
      lot.over ??= await time();
      return LOOK_MS;
    }
    lot.over = undefined;
    /** Milliseconds until then. */
    const until = (then: bigint) => Number(then - now) / 1e6;
    [lot.ends, lot.closes] = [sale.ends, sale.closes].map((then) => Number(then / 1_000_000n));
    // Anyone can read a call that is refused, so none goes out before the session's own clock says that bidding is over. That is
    // later if the session is away.
    if (now < sale.ends) {
      lot.ended = undefined;
      return Math.min(until(sale.ends), OPEN_MS);
    }
    lot.ended = since(now, lot.ended);
    if (until(sale.closes) < -LATE_MS) {
      await run(wallet, settle.invocation(at.address, gas(), { auction }), settle, CALL_MS);
      return LOOK_MS;
    }
    // What is still sealed goes back by itself now.
    if (now >= sale.closes) return LOOK_MS;
    const missing = await read(auction, sale, lot);
    // Reading many can take long.
    const then = await time();
    // After that pages open their own, so it goes on without the bids that it got no answer about, and asks for them again later.
    const left = Number(heldUntil(sale, lot.ended) - then) / 1e6;
    if (missing && left > 0) return TICK_MS;
    // Those that go back come first, so that nobody can hold one back until others are open.
    const bids = [...lot.bids.values()].sort((a, b) => Number(!!a.amount) - Number(!!b.amount));
    const unread = bids.filter(({ amount }) => !amount).length;
    const early = Math.min(Number(lot.ended - then) / 1e6 + PAGES_MS + EACH_MS * (unread - 1), left);
    if (bids.length && !bids[0]!.amount && early > 0) return Math.min(early, LOOK_MS);
    // In calls of their own: anyone can read a call before it counts, and open a bid in it that is about to go back.
    for (let i = 0; i < bids.length; ) {
      if ((await time()) >= sale.closes) return TICK_MS;
      const turn = bids.slice(i, Math.min(i + AT_ONCE, i < unread ? unread : bids.length));
      i += turn.length;
      // It passes over those that their pages opened meanwhile.
      await run(wallet, openAll.invocation(at.address, gas(), { auction, bids: turn }), openAll, CALL_MS);
      for (const { bidder } of turn) lot.bids.delete(String(bidder));
      report({ kind: "opened", auction: String(auction), bids: turn.length, unread: turn.filter(({ amount }) => !amount).length });
    }
    return missing ? RETRY_MS : LOOK_MS;
  }

  async function look(auction: bigint, lot: Lot) {
    const job = `lot ${auction}`;
    const wait = await tend(auction, lot).then((then) => (signs.went(job, true), then), (e) => (signs.went(job, false), failed(job, e), RETRY_MS));
    if (wait === undefined) {
      lots.delete(auction);
      signs.over(job);
    } else Object.assign(lot, { job: undefined, at: performance.now() + wait });
  }
  /** Bidders seal for its key, and are told whether it is there. */
  const sign = (here: boolean) => run(wallet, readWith.invocation(at.address, gas(), { key: bytes32(key.publicKey), here }), readWith, CALL_MS);
  let [hearAt, signAt, hasSigned, heardAt, isAsked] = [0, 0, false, -Infinity, true];
  let signing: Promise<void> | undefined;
  let isHearing = false;
  /** None of its jobs waits for another, as each can take seconds without an answer. */
  async function act() {
    const now = performance.now();
    const busy = [...lots.values()].filter(({ job }) => job).length;
    // Those first whose bids can be opened now, by their end. Then those that it knows nothing of yet, the newest first: after a
    // start from the first block there can be hundreds, most of them over.
    const rank = ({ ends, closes, over }: Lot) => over !== undefined ? 2 : ends === undefined ? 1 : now + ahead > ends - SOON_MS && now + ahead < closes! ? 0 : 2;
    const due = [...lots].filter(([, lot]) => !lot.job && now >= lot.at).reverse()
      .sort(([, a], [, b]) => rank(a) - rank(b) || (a.ends ?? 0) - (b.ends ?? 0));
    const jobs = due.slice(0, Math.max(0, LOTS - busy)).map(([auction, lot]) => (lot.job = look(auction, lot)));
    // Of a lot with bids somebody may still watch the page, however long nobody touched it.
    const isNeeded = !hasSigned || !isAlone() || lots.size > 0;
    if (!isNeeded) signs.over("sign");
    if (isNeeded && now >= signAt && now - heardAt < FRESH_MS) {
      signAt = now + SIGN_MS;
      signing = sign(true).then(() => { hasSigned = true; signs.went("sign", true); }, (e) => { signs.went("sign", false); failed("sign", e); signAt = performance.now() + LOOK_MS; });
      jobs.push(signing);
    }
    if ((isAsked || isNeeded) && now >= hearAt && !isHearing) {
      [hearAt, isAsked, isHearing] = [now + HEAR_MS, false, true];
      jobs.push(hear().then(() => { heardAt = now; signs.went("hear", true); }, (e) => { signs.went("hear", false); failed("hear", e); [hearAt, isAsked] = [performance.now() + LOOK_MS, true]; }).finally(() => { isHearing = false; }));
    }
    // Before it heard of the bids once it can't tell whether there is something to do.
    if (!jobs.length) return heardAt < 0 ? undefined : signs.alive();
    await Promise.all(jobs);
    signs.alive();
    // A restart reads on from here.
    const first = [...lots.values()].reduce((least, { block }) => (block < least ? block : least), heard);
    if (String(first) !== saved.since) save(file, Object.assign(saved, { since: String(first) }));
  }
  const ask = () => { [hearAt, isAsked] = [0, true]; };
  const unfollow = flyby.follow({ contracts: [at.address], connected: ask, take: ask });
  const tick = setInterval(act, TICK_MS);
  /** Whether bids open now or soon. */
  const isDue = () => {
    const now = performance.now() + ahead;
    return [...lots.values()].some(({ ends }) => !!ends && now > ends - SOON_MS && now < ends + 60_000);
  };
  const stop = () => {
    unfollow();
    clearInterval(tick);
  };
  /** Stops, and says so first, so that pages tell their bidders to stay. A lot that it opens in two calls gets the second one too. */
  const leave = async () => {
    stop();
    const said = Promise.resolve(signing).then(() => sign(false)).catch((e) => failed("sign", e));
    await Promise.race([Promise.all([said, ...[...lots.values()].map(({ job }) => job)]), new Promise((done) => setTimeout(done, LEAVE_MS))]);
  };
  return Object.assign(stop, { act, isDue, leave });
}
