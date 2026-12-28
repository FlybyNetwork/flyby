// Opens all bids as soon as bidding is over, on every lot, so that no bidder has to be there. Only the key in its file can read
// them before. What is still sealed it asks the contract each time, and keeps no account of its own.

import { bytes32, engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import { type ContractAddress, isThruputError, toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { load, save } from "../../saved.ts";
import { Auction, auction as events } from "../src/auction.ts";
import { everyone } from "../src/bidder.ts";
import { readCopy, sealOf } from "../src/seal.ts";

const { sale: saleOf, bidders, bidOf, readWith, open, openAll, settle } = Auction.v0_1;
const { BidEvent } = events.v0_1;
const TICK_MS = 100;
const LOOK_MS = 1000;
const RETRY_MS = 500;
/** Until it tries again what a contract from before may never answer. */
const SLOW_MS = 60_000;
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

interface Saved {
  key: string;
  /** The block of the first bid on a lot that may still be open. */
  since: string;
}
/** Something that somebody bid on. */
interface Lot {
  app: ContractAddress;
  auction: bigint;
  block: bigint;
  /** When to look at it again, by the clock here. */
  at: number;
  /** By the session's clock, as all that has to do with a sale. */
  ends?: number;
  isBusy?: boolean;
}

/** `wallet` is who deployed the contracts, which let nobody else open all at once. After the first come those it replaced, where
 * something may still be up for sale. */
export async function startOpener(flyby: Flyby, contracts: string[], wallet: ReturnType<Flyby["wallet"]>, file: string, report: (event: object) => void) {
  const { client } = flyby;
  const apps = contracts.map(engineAddress);
  const saved = load<Saved>(file, () => ({ key: Buffer.from(nacl.randomBytes(32)).toString("hex"), since: "0" }));
  const key = nacl.box.keyPair.fromSecretKey(Buffer.from(saved.key, "hex"));

  const failed = (job: string, e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
  const lots = new Map<string, Lot>();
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
  /** All bids from a block on, of one lot or of every, and up to which block that is. */
  async function bidsFrom(blockHeight: bigint, addresses = apps, topics: { auction?: bigint } = {}) {
    const filters = [BidEvent.filter({ addresses, topics })];
    const found: { app: ContractAddress; block: bigint; auction: bigint; bidder: ContractAddress; seal: Uint8Array; copy: Uint8Array }[] = [];
    let cursor: string | null = null;
    let last: bigint | undefined;
    do {
      const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor ? { filters, limit: 200, cursor } : { filters, limit: 200, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight } } },
      );
      for (const { event, blockHeight: block } of page.events) {
        const bid = BidEvent.decode(event);
        if (bid) found.push({ app: engineAddress(toBase58(event.address)), block, ...bid.topics, ...bid.fields });
      }
      // Of a block that comes while it reads on, the pages may have nothing.
      last ??= page.latestIndexedBlockHeight;
      // A page can be empty and not the last.
      cursor = page.nextCursor;
    } while (cursor);
    return { found, last };
  }
  /** Finds the lots with bids since the last time. */
  async function hear() {
    const { found, last } = await bidsFrom(heard);
    for (const { app, block, auction } of found) {
      const name = `${toBase58(app)} ${auction}`;
      if (!lots.has(name)) lots.set(name, { app, auction, block, at: 0 });
    }
    heard = last;
  }

  /** What is in a bid. One that its copy does not open comes with an amount of nought, so the contract gives it back. */
  async function readBid(auction: bigint, top: bigint, { bidder, seal, copy }: { bidder: ContractAddress; seal: Uint8Array; copy: Uint8Array }) {
    const secret = readCopy(key, copy);
    const isRight = !!secret && secret.amount > 0n && secret.amount <= top && String(await sealOf(auction, bidder, secret)) === String(seal);
    return isRight ? { bidder, amount: secret.amount, salt: bytes32(secret.salt) } : { bidder, amount: 0n, salt: bytes32(new Uint8Array(32)) };
  }
  /** The bids still sealed. */
  async function read({ app, auction }: Lot, top: bigint) {
    const at = { client, address: app };
    const all = await everyone((page) => bidders.view({ ...at, args: { auction, page } }));
    const found = await Promise.all(all.map(async (bidder) => {
      const { value: bid } = await bidOf.view({ ...at, args: { auction, bidder } });
      // Its own page was first.
      return bid ? [await readBid(auction, top, { bidder, ...bid })] : [];
    }));
    return found.flat();
  }

  /** On a contract from before `open_all`: each by itself, the highest first, so that the right one wins if time runs out. Says
   * whether all are open. */
  async function openEach({ app, auction, block }: Lot, top: bigint) {
    const { found } = await bidsFrom(block, [app], { auction });
    const bids = (await Promise.all(found.map((bid) => readBid(auction, top, bid)))).filter(({ amount }) => amount);
    const [first, ...others] = bids.sort((a, b) => Number(b.amount - a.amount)).map((bid) => () =>
      run(wallet, open.invocation(app, gas(), { auction, ...bid }), open, CALL_MS).then(() => true, (e: Error) =>
        // Its own page was first.
        /NoBid/.test(e.message) || (failed(`open ${auction}`, e), false)));
    return !!(await first?.()) && (await Promise.all(others.map((send) => send()))).every(Boolean);
  }

  /** Does what is due for a lot, and gives in how many milliseconds to look again, or nothing once it is over. */
  async function tend(lot: Lot) {
    const { app, auction } = lot;
    const [{ value: sale }, now] = await Promise.all([saleOf.view({ client, address: app, args: { auction } }), time()]);
    if (!sale) return LOOK_MS;
    if (sale.over) return;
    /** Milliseconds until then. */
    const until = (then: bigint) => Number(then - now) / 1e6;
    lot.ends = Number(sale.ends / 1_000_000n);
    // Anyone can read a call that is refused, so none goes out before the session's own clock says that bidding is over. That is
    // sooner if it is called off, and later if the session is away.
    if (now < sale.ends) return Math.min(until(sale.ends), LOOK_MS);
    if (until(sale.closes) < -LATE_MS) {
      await run(wallet, settle.invocation(app, gas(), { auction }), settle, CALL_MS);
      return LOOK_MS;
    }
    const bids = await read(lot, sale.top).catch((e) => {
      if (isThruputError(e, "contractViewFailed")) return;
      throw e;
    });
    if (!bids) return (await openEach(lot, sale.top)) ? Math.max(LOOK_MS, until(sale.closes)) : RETRY_MS;
    if (!bids.length) return LOOK_MS;
    const unread = bids.filter(({ amount }) => !amount).length;
    if (unread && until(sale.ends) > -PAGES_MS) return TICK_MS;
    await run(wallet, openAll.invocation(app, gas(), { auction, bids }), openAll, CALL_MS);
    report({ kind: "opened", auction: String(auction), bids: bids.length, unread });
    return LOOK_MS;
  }

  async function look(name: string, lot: Lot) {
    lot.isBusy = true;
    const wait = await tend(lot).catch((e) => {
      failed(`lot ${lot.auction}`, e);
      return isThruputError(e, "contractDecodeFailed") || isThruputError(e, "contractViewFailed") ? SLOW_MS : RETRY_MS;
    });
    if (wait === undefined) lots.delete(name);
    else Object.assign(lot, { isBusy: false, at: Date.now() + wait });
  }
  /** Bidders seal for its key, and are told whether it is there. */
  const sign = () => Promise.all(apps.map((app) => run(wallet, readWith.invocation(app, gas(), { key: bytes32(key.publicKey) }), readWith)));
  let [hearAt, signAt, signIn] = [0, 0, LOOK_MS];
  let isHearing = false;
  /** None of its jobs waits for another, as each can take seconds without an answer. */
  async function act() {
    const now = Date.now();
    const jobs = [...lots].filter(([, lot]) => !lot.isBusy && now >= lot.at).map((lot) => look(...lot));
    if (now >= signAt) {
      signAt = now + SIGN_MS;
      jobs.push(sign().then(() => { signIn = LOOK_MS; }, (e) => {
        failed("sign", e);
        signAt = Date.now() + signIn;
        signIn = Math.min(2 * signIn, SIGN_MS);
      }));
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
  const unfollow = flyby.follow({ contracts: apps, connected: ask, take: ask });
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
