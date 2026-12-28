// Opens all bids as soon as bidding is over, on every lot, so that no bidder has to be there. Only the key in its file can read
// them before. What is still sealed it asks the contract each time, and keeps no account of its own.

import { bytes32, engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import nacl from "tweetnacl";
import { load, save } from "../../saved.ts";
import { Auction, auction as events } from "../src/auction.ts";
import { BIDDERS, everyone } from "../src/bidder.ts";
import { readCopy, sealOf } from "../src/seal.ts";

const { sale: saleOf, bidders, bidOf, readWith, open, openAll, settle } = Auction.v0_1;
const { BidEvent } = events.v0_1;
const TICK_MS = 100;
const LOOK_MS = 1000;
const RETRY_MS = 500;
/** The session is kept awake from this long before bidding ends. */
const SOON_MS = 5000;
/** A page has this long to open a bid that cannot be read here, as when the key was lost. Until then all others stay sealed. */
const PAGES_MS = 1500;
/** A sale this long past its end has lost its timer. */
const LATE_MS = 5000;
/** A call without an answer must not use up the time that there is for opening. */
const CALL_MS = 3000;
/** Between two signs that it is there. A page takes it for gone after `AWAY_MS` in src/bidder.ts. */
const SIGN_MS = 45_000;
/** The gateway and the SDK send a call again at once after a clash with another, but not one of more bytes than so many bids have. */
const AT_ONCE = 75;

interface Saved {
  key: string;
  /** The block of the first bid on a lot that may still be open. */
  since: string;
}
/** Something that somebody bid on. */
interface Lot {
  block: bigint;
  /** When to look at it again, by the clock here. */
  at: number;
  /** By the session's clock, as all that has to do with a sale. */
  ends?: number;
  isBusy?: boolean;
}

/** Does the work for all, but asks no more than this at once: the gateway has a limit for each place, which all our programs share. */
async function inTurns<T, R>(all: T[], work: (one: T) => Promise<R>) {
  const done: R[] = [];
  for (let i = 0; i < all.length; i += BIDDERS) done.push(...(await Promise.all(all.slice(i, i + BIDDERS).map(work))));
  return done;
}

/** `wallet` is who deployed the contract, which lets nobody else open all at once. */
export async function startOpener(flyby: Flyby, app: string, wallet: ReturnType<Flyby["wallet"]>, file: string, report: (event: object) => void) {
  const { client } = flyby;
  const at = { client, address: engineAddress(app) };
  const saved = load<Saved>(file, () => ({ key: Buffer.from(nacl.randomBytes(32)).toString("hex"), since: "0" }));
  const key = nacl.box.keyPair.fromSecretKey(Buffer.from(saved.key, "hex"));

  const failed = (job: string, e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
  const lots = new Map<bigint, Lot>();
  /** How far the session's clock is ahead of the one here. */
  let ahead = 0;
  /** When the session made its newest block but one, which every read has seen. */
  async function time() {
    const { blockHeight } = await client.getChainTip();
    const now = BigInt((await client.getBlockByHeight({ blockHeight: blockHeight - 1n }))!.blockTimepoint);
    ahead = Number(now / 1_000_000n) - Date.now();
    return now;
  }
  let heard = BigInt(saved.since);
  /** Finds the lots with bids since the last time. */
  async function hear() {
    const filters = [BidEvent.filter({ addresses: [at.address] })];
    let cursor: string | null = null;
    let last: bigint | undefined;
    do {
      const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor ? { filters, limit: 200, cursor } : { filters, limit: 200, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: heard } } },
      );
      for (const { event, blockHeight: block } of page.events) {
        const bid = BidEvent.decode(event);
        if (bid && !lots.has(bid.topics.auction)) lots.set(bid.topics.auction, { block, at: 0 });
      }
      // Of a block that comes while it reads on, the pages may have nothing.
      last ??= page.latestIndexedBlockHeight;
      // A page can be empty and not the last.
      cursor = page.nextCursor;
    } while (cursor);
    heard = last;
  }

  /** What is in a bid. One that its copy does not open comes with an amount of nought, so the contract gives it back. */
  async function readBid(auction: bigint, top: bigint, { bidder, seal, copy }: { bidder: ContractAddress; seal: Uint8Array; copy: Uint8Array }) {
    const secret = readCopy(key, copy);
    const isRight = !!secret && secret.amount > 0n && secret.amount <= top && String(await sealOf(auction, bidder, secret)) === String(seal);
    return isRight ? { bidder, amount: secret.amount, salt: bytes32(secret.salt) } : { bidder, amount: 0n, salt: bytes32(new Uint8Array(32)) };
  }
  /** The bids still sealed. */
  async function read(auction: bigint, top: bigint) {
    const all = await everyone((page) => bidders.view({ ...at, args: { auction, page } }));
    const found = await inTurns(all, async (bidder) => {
      const { value: bid } = await bidOf.view({ ...at, args: { auction, bidder } });
      // Its own page was first.
      return bid ? [await readBid(auction, top, { bidder, ...bid })] : [];
    });
    return found.flat();
  }

  /** Does what is due for a lot, and gives in how many milliseconds to look again, or nothing once it is over. */
  async function tend(auction: bigint, lot: Lot) {
    // First, as the end can move on until the sale is read, but never back.
    const now = await time();
    const { value: sale } = await saleOf.view({ ...at, args: { auction } });
    if (!sale) return LOOK_MS;
    if (sale.over) return;
    /** Milliseconds until then. */
    const until = (then: bigint) => Number(then - now) / 1e6;
    lot.ends = Number(sale.ends / 1_000_000n);
    // Anyone can read a call that is refused, so none goes out before the session's own clock says that bidding is over. That is
    // sooner if it is called off, and later if the session is away.
    if (now < sale.ends) return Math.min(until(sale.ends), LOOK_MS);
    if (until(sale.closes) < -LATE_MS) {
      await run(wallet, settle.invocation(at.address, gas(), { auction }), settle, CALL_MS);
      return LOOK_MS;
    }
    // What is still sealed goes back by itself now.
    if (now >= sale.closes) return LOOK_MS;
    // Those that go back come first, so that nobody can hold one back until others are open.
    const bids = (await read(auction, sale.top)).sort((a, b) => Number(!!a.amount) - Number(!!b.amount));
    if (!bids.length) return LOOK_MS;
    // Reading many can take long.
    const early = Number(sale.ends - (await time())) / 1e6 + PAGES_MS;
    if (!bids[0]!.amount && early > 0) return early;
    for (let i = 0; i < bids.length; i += AT_ONCE) {
      if ((await time()) >= sale.closes) return TICK_MS;
      const turn = bids.slice(i, i + AT_ONCE);
      // It passes over those that their pages opened meanwhile.
      await run(wallet, openAll.invocation(at.address, gas(), { auction, bids: turn }), openAll, CALL_MS);
      report({ kind: "opened", auction: String(auction), bids: turn.length, unread: turn.filter(({ amount }) => !amount).length });
    }
    return LOOK_MS;
  }

  async function look(auction: bigint, lot: Lot) {
    lot.isBusy = true;
    const wait = await tend(auction, lot).catch((e) => (failed(`lot ${auction}`, e), RETRY_MS));
    if (wait === undefined) lots.delete(auction);
    else Object.assign(lot, { isBusy: false, at: Date.now() + wait });
  }
  /** Bidders seal for its key, and are told whether it is there. */
  const sign = () => run(wallet, readWith.invocation(at.address, gas(), { key: bytes32(key.publicKey) }), readWith);
  let [hearAt, signAt] = [0, 0];
  let isHearing = false;
  /** None of its jobs waits for another, as each can take seconds without an answer. */
  async function act() {
    const now = Date.now();
    const jobs = [...lots].filter(([, lot]) => !lot.isBusy && now >= lot.at).map((lot) => look(...lot));
    if (now >= signAt) {
      signAt = now + SIGN_MS;
      jobs.push(sign().then(() => {}, (e) => { failed("sign", e); signAt = Date.now() + LOOK_MS; }));
    }
    if (now >= hearAt && !isHearing) {
      [hearAt, isHearing] = [Infinity, true];
      jobs.push(hear().catch((e) => { failed("hear", e); hearAt = Date.now() + LOOK_MS; }).finally(() => { isHearing = false; }));
    }
    if (!jobs.length) return;
    await Promise.all(jobs);
    // A restart reads on from here.
    const first = [...lots.values()].reduce((least, { block }) => (block < least ? block : least), heard);
    if (String(first) !== saved.since) save(file, Object.assign(saved, { since: String(first) }));
  }
  const ask = () => { hearAt = 0; };
  const unfollow = flyby.follow({ contracts: [at.address], connected: ask, take: ask });
  const tick = setInterval(act, TICK_MS);
  /** Whether bids open now or soon. */
  const isDue = () => {
    const now = Date.now() + ahead;
    return [...lots.values()].some(({ ends }) => !!ends && now > ends - SOON_MS && now < ends + 60_000);
  };
  return Object.assign(() => {
    unfollow();
    clearInterval(tick);
  }, { act, isDue });
}
