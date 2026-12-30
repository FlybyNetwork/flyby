// Keeps something for sale while someone is on the session, and bids on it as two bots, so that nobody comes to an
// empty house. What is sold to a visitor or to a bot is paid to the seller, whose money the bots bid with. On Stellar each bot
// buys under an address of its own, so that such a sale can be told from one to a visitor.

import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { clientOptions, engineAddress, type Flyby, gas, lasting, NotTaken, refill, run, toEngine, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { Auction } from "../src/auction.ts";
import { PAGE } from "../src/bidder.ts";
import { copyFor, sealOf } from "../src/seal.ts";

const { sale: saleOf, bidOf, reader, bid, settle } = Auction.v0_1;
export const NAMES = [
  "A red kite", "A brass compass", "A paper boat", "A blue lamp", "A tin robot", "A jar of marbles", "A wooden whistle", "A map of the Moon",
];
/** For bidding. */
export const LENGTH_MS = 60_000;
/** The top price of its lots: low, so that a visitor's first 100 XLM go far. */
export const MOST = 10n * TOKEN;
/** Its lowest price, and the least that a bot bids. */
export const LOWEST = TOKEN;
/** What a bot brings from Stellar when it has too little to bid. */
const PURSE = 200n * TOKEN;
const FOREVER = 1n << 60n;
/** Between two looks at the purses, as also one that fails may take from the faucet. */
const STOCK_MS = 300_000;
/** Between two looks at whether someone is there. */
const LOOK_MS = 5000;
/** A lot takes about this long to reach the session. */
const LEAD_MS = 10_000;
/** No more than this many of its own are ever under way, also when none of them gets there. */
const LOTS = 4;
/** One that has not by now never will. */
const LOST_MS = 600_000;
/** A sale this long past its end has lost its timer. */
const LATE_MS = 5000;
/** A session makes a block or two a second while it rests, and ours and other programs' calls add a few. With someone
* there it makes ten at least. */
const RESTING = 8;

interface Saved {
  stellar: string;
  /** Each with the deposit under way, so that a restart does not make a second one. */
  bidders: { engine: string; deposit?: string }[];
  /** The auctions that may take their tokens. */
  app?: string;
  /** What it put up that is not over. */
  lots: { app: string; auction: string; at: number; isRead?: boolean }[];
}

/** What a bot does about a lot. It follows from its key, so after a restart it knows whether it bid. */
export function plan(key: string, app: string, auction: string) {
  const random = createHmac("sha512", key).update(`${app} ${auction}`).digest();
  const pick = (at: number, from: number, to: number) => from + (random.readUInt32BE(at) % (to - from + 1));
  const tenth = TOKEN / 10n;
  return {
    amount: BigInt(pick(32, Number(LOWEST / tenth), Number(MOST / tenth))) * tenth, salt: new Uint8Array(random.subarray(0, 32)),
    bidMs: pick(40, 3000, 40_000),
  };
}

/** Takes back what a page that stays up says of this program: that it opens the bids on `app`. Without the file the page asks
 * bidders to keep it open. */
export function leave(app: string, files: URL[]) {
  for (const file of files) if (existsSync(file) && JSON.parse(readFileSync(file, "utf8")).app === app) rmSync(file);
}

export async function startHouse(flyby: Flyby, { app, home }: { app: string; home: string }, file: string, report: (event: object) => void, isAlone = () => false) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), bidders: [{ engine: seed() }, { engine: seed() }], lots: [] }));
  const store = () => save(file, saved);
  // Lots on a contract that was replaced are not looked after: they have to be over before that.
  saved.lots = saved.lots.filter((lot) => lot.app === app);
  const { client, status } = flyby;
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const wallets = saved.bidders.map(({ engine }) => flyby.wallet(Buffer.from(engine, "hex")));
  const buyers = saved.bidders.map(({ engine }) => Keypair.fromRawEd25519Seed(Buffer.from(engine, "hex")).publicKey());
  const { stellar, engine } = status.tokens[0]!;
  const coin = engineAddress(engine);
  const shop = new Home({ ...clientOptions(status.network, owner), contractId: home });
  const ms = (at: bigint) => Number(at / 1_000_000n);

  async function approve() {
    if (saved.app === app) return;
    for (const wallet of wallets) {
      // One who was here before may need nothing more.
      await flyby.faucet(wallet.account.address, owner.publicKey()).catch((e) => {
        if (!(e instanceof NotTaken)) throw e;
      });
      await flyby.approve(wallet, coin, engineAddress(app), FOREVER);
    }
    await lasting(flyby);
    saved.app = app;
    store();
  }

  async function fill() {
    if (saved.app !== app) return;
    for (const [i, bidder] of saved.bidders.entries()) {
      const { address } = wallets[i]!.account;
      if (!bidder.deposit) {
        if ((await flyby.balance(coin, address)) >= 2n * MOST) continue;
        await refill(status.network, owner.publicKey(), PURSE + 10n * TOKEN);
      }
      await flyby.deposit(owner, stellar, address, PURSE, {
        get: () => bidder.deposit,
        set: (xdr) => {
          bidder.deposit = xdr;
          store();
        },
      });
      bidder.deposit = undefined;
      store();
      report({ kind: "stocked", bidder: i, symbol: "XLM" });
    }
  }

  /** Puts something up if nothing takes bids, and gives when to look again. */
  async function sell() {
    const count = (await shop.lots()).result;
    const newest = (await shop.page({ from: count > PAGE ? count - PAGE : 0n })).result.unwrap();
    for (const { over, operator, auction } of newest) {
      if (over || operator !== status.operator) continue;
      const { value } = await saleOf.view({ client, address: engineAddress(app), args: { auction } });
      const left = value && !value.over ? ms(value.ends) - LEAD_MS - Date.now() : 0;
      // It may be called off before.
      if (left > 0) return Date.now() + Math.min(left, 30_000);
    }
    if (saved.lots.length >= LOTS) return Date.now() + 30_000;
    await flyby.hasRoom();
    const title = NAMES[Number(count % BigInt(NAMES.length))]!;
    const id = (await (await shop.open({ seller: owner.publicKey(), title, least: LOWEST, top: MOST, time_ms: LENGTH_MS })).signAndSend()).result.unwrap();
    const { auction } = (await shop.lot({ id })).result.unwrap();
    saved.lots.push({ app, auction: String(auction), at: Date.now() });
    store();
    report({ kind: "selling", title, lot: String(id) });
    return Date.now() + 2 * LEAD_MS;
  }

  /** Does what is due for a bot on a lot, and gives when to look again, or nothing once all is done. The opener does the rest. */
  async function step(lot: Saved["lots"][number], i: number) {
    const { app: of, auction: number, at } = lot;
    const [wallet, address, auction] = [wallets[i]!, engineAddress(of), BigInt(number)];
    const me = wallet.account.address;
    const [{ value: sale }, { value: mine }] = await Promise.all([
      saleOf.view({ client, address, args: { auction } }),
      bidOf.view({ client, address, args: { auction, bidder: me } }),
    ]);
    const now = Date.now();
    if (!sale) return now - at > LOST_MS ? undefined : now + 1000;
    if (!lot.isRead) {
      lot.isRead = true;
      store();
    }
    if (sale.over) return;
    // It has to end also without a bid, for which the opener would look.
    if (i === 0 && now > ms(sale.closes) + LATE_MS) {
      await run(wallet, settle.invocation(address, gas(), { auction }), settle);
      return now + LOOK_MS;
    }
    const [{ amount, salt, bidMs }, ends] = [plan(saved.bidders[i]!.engine, of, number), ms(sale.ends)];
    if (mine || now >= ends) return Math.max(ends, now) + LOOK_MS;
    const due = ends - LENGTH_MS + bidMs;
    if (now < due) return due;
    const { value: opener } = await reader.view({ client, address, args: undefined });
    if (!opener || saved.app !== of || (await flyby.balance(coin, me)) < sale.top) return ends;
    const [seal, copy] = [await sealOf(auction, me, { amount, salt }), copyFor(opener.key, { amount, salt })];
    await run(wallet, bid.invocation(address, gas(), { auction, seal, copy, buyer: toEngine(buyers[i]!) }), bid);
    return ends + LOOK_MS;
  }

  const failed = (job: string, e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
  /** A time of day by the clock that nobody sets, which all waits go by. */
  const steady = (at: number) => performance.now() + at - Date.now();
  const due = new Map<string, number>();
  let isPlaying = false;
  async function play() {
    if (isPlaying) return;
    isPlaying = true;
    for (const lot of [...saved.lots]) {
      // Noted by a clock that was ahead, it would never count as lost.
      lot.at = Math.min(lot.at, Date.now());
      const names = wallets.map((_, i) => `${lot.app} ${lot.auction} ${i}`);
      for (const [i, name] of names.entries()) {
        if (performance.now() < (due.get(name) ?? 0)) continue;
        due.set(name, await step(lot, i).then((next) => steady(next ?? Infinity), (e) => {
          failed(`lot ${name}`, e);
          // One that could be read once is there, however long the session is away.
          return !lot.isRead && Date.now() - lot.at > LOST_MS ? Infinity : performance.now() + LOOK_MS;
        }));
      }
      if (names.some((name) => due.get(name) !== Infinity)) continue;
      for (const name of names) due.delete(name);
      saved.lots = saved.lots.filter((other) => other !== lot);
      store();
    }
    isPlaying = false;
  }

  let before: { height: bigint; at: number } | undefined;
  /** Whether somebody is there. A session that does not say when it rests makes few blocks then. */
  async function isAwake() {
    if (isAlone()) return false;
    const now = { height: (await client.getChainTip()).blockHeight, at: performance.now() };
    const rate = before ? (Number(now.height - before.height) * 1000) / Math.max(1, now.at - before.at) : 0;
    before = now;
    return rate >= RESTING;
  }

  let [stockAt, sellAt, isTrading] = [0, 0, false];
  /** All that the seller's account on Stellar sends, one thing after another, or two would take the same number. The bids go
   * on beside it. */
  async function trade() {
    if (isTrading || performance.now() < sellAt) return;
    isTrading = true;
    sellAt = performance.now() + LOOK_MS;
    const awake = await isAwake().catch((e) => failed("look", e));
    if (awake && performance.now() >= stockAt) {
      stockAt = performance.now() + STOCK_MS;
      await approve().then(fill).catch((e) => failed("stock", e));
    }
    if (awake) sellAt = await sell().then(steady, (e) => (failed("sell", e), performance.now() + 30_000));
    isTrading = false;
  }

  const act = () => Promise.all([play(), trade()]);
  const tick = setInterval(act, 1000);
  return Object.assign(() => clearInterval(tick), { act, seller: owner.publicKey(), bots: wallets.map(({ account }) => toBase58(account.address)), buyers });
}
