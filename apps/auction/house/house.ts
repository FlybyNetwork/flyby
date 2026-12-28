// Keeps something for sale while someone is on the session, and bids on it as two computers, so that nobody comes to an
// empty house. What is sold to a visitor or to a computer is paid to the seller, whose money the computers bid with.

import { createHmac, randomBytes } from "node:crypto";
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
/** What a computer brings from Stellar when it has too little to bid. */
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
/** A session makes about two blocks a second while it rests, and ours and other programs' calls add a few. With someone
 * there it makes ten at least. */
const RESTING = 8;

interface Saved {
  stellar: string;
  /** Each with the deposit under way, so that a restart does not make a second one. */
  bidders: { engine: string; deposit?: string }[];
  /** The auctions that may take their tokens. */
  app?: string;
  /** What it put up that is not over, also in auctions that these replaced. */
  lots: { app: string; auction: string; at: number }[];
}

/** What a computer does about a lot. It follows from its key, so after a restart it knows whether it bid. */
export function plan(key: string, app: string, auction: string) {
  const random = createHmac("sha512", key).update(`${app} ${auction}`).digest();
  const pick = (at: number, from: number, to: number) => from + (random.readUInt32BE(at) % (to - from + 1));
  const tenth = TOKEN / 10n;
  return {
    amount: BigInt(pick(32, 10, Number(MOST / tenth))) * tenth, salt: new Uint8Array(random.subarray(0, 32)),
    bidMs: pick(40, 3000, 40_000),
  };
}

export async function startHouse(flyby: Flyby, { app, home, isOld = false }: { app: string; home: string; isOld?: boolean }, file: string, report: (event: object) => void, isAlone = () => false) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), bidders: [{ engine: seed() }, { engine: seed() }], lots: [] }));
  const store = () => save(file, saved);
  const { client, status } = flyby;
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const wallets = saved.bidders.map(({ engine }) => flyby.wallet(Buffer.from(engine, "hex")));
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
    if (saved.lots.filter((lot) => lot.app === app).length >= LOTS) return Date.now() + 30_000;
    await flyby.hasRoom();
    const title = NAMES[Number(count % BigInt(NAMES.length))]!;
    const id = (await (await shop.open({ seller: owner.publicKey(), title, top: MOST, time_ms: LENGTH_MS })).signAndSend()).result.unwrap();
    const { auction } = (await shop.lot({ id })).result.unwrap();
    saved.lots.push({ app, auction: String(auction), at: Date.now() });
    store();
    report({ kind: "selling", title, lot: String(id) });
    return Date.now() + 2 * LEAD_MS;
  }

  /** Does what is due for a computer on a lot, and gives when to look again, or nothing once all is done. The opener does the rest. */
  async function step({ app: of, auction: number, at }: Saved["lots"][number], i: number) {
    const [wallet, address, auction] = [wallets[i]!, engineAddress(of), BigInt(number)];
    const me = wallet.account.address;
    const { value: sale } = await saleOf.view({ client, address, args: { auction } });
    const now = Date.now();
    if (!sale) return now - at > LOST_MS ? undefined : now + 1000;
    if (sale.over) return;
    // It has to end also without a bid, for which the opener would look.
    if (i === 0 && now > ms(sale.closes) + LATE_MS) {
      await run(wallet, settle.invocation(address, gas(), { auction }), settle);
      return now + LOOK_MS;
    }
    if (isOld) return Math.max(ms(sale.closes), now) + LOOK_MS;
    const { value: mine } = await bidOf.view({ client, address, args: { auction, bidder: me } });
    const [{ amount, salt, bidMs }, ends] = [plan(saved.bidders[i]!.engine, of, number), ms(sale.ends)];
    if (mine || now >= ends) return Math.max(ends, now) + LOOK_MS;
    const due = ends - LENGTH_MS + bidMs;
    if (now < due) return due;
    const { value: opener } = await reader.view({ client, address, args: undefined });
    if (!opener || saved.app !== of || (await flyby.balance(coin, me)) < sale.top) return ends;
    const [seal, copy] = [await sealOf(auction, me, { amount, salt }), copyFor(opener.key, { amount, salt })];
    await run(wallet, bid.invocation(address, gas(), { auction, seal, copy, buyer: toEngine(owner.publicKey()) }), bid);
    return ends + LOOK_MS;
  }

  const failed = (job: string, e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
  const due = new Map<string, number>();
  let isPlaying = false;
  async function play() {
    if (isPlaying) return;
    isPlaying = true;
    for (const lot of [...saved.lots]) {
      const names = wallets.map((_, i) => `${lot.app} ${lot.auction} ${i}`);
      for (const [i, name] of names.entries()) {
        if (Date.now() < (due.get(name) ?? 0)) continue;
        due.set(name, await step(lot, i).then((next) => next ?? Infinity, (e) => {
          failed(`lot ${name}`, e);
          // A contract from before may be laid out in another way.
          return Date.now() - lot.at > LOST_MS ? Infinity : Date.now() + (lot.app === app ? LOOK_MS : 60_000);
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
    const now = { height: (await client.getChainTip()).blockHeight, at: Date.now() };
    const rate = before ? (Number(now.height - before.height) * 1000) / Math.max(1, now.at - before.at) : 0;
    before = now;
    return rate >= RESTING;
  }

  let [stockAt, sellAt, isTrading] = [0, 0, false];
  /** All that the seller's account on Stellar sends, one thing after another, or two would take the same number. The bids go
   * on beside it. */
  async function trade() {
    if (isTrading || Date.now() < sellAt) return;
    isTrading = true;
    sellAt = Date.now() + LOOK_MS;
    const awake = await isAwake().catch((e) => failed("look", e));
    if (awake && Date.now() >= stockAt) {
      stockAt = Date.now() + STOCK_MS;
      await approve().then(fill).catch((e) => failed("stock", e));
    }
    if (awake) sellAt = await sell().catch((e) => (failed("sell", e), Date.now() + 30_000));
    isTrading = false;
  }

  const act = () => Promise.all([play(), trade()]);
  const tick = setInterval(act, 1000);
  return Object.assign(() => clearInterval(tick), { act, seller: owner.publicKey(), bots: wallets.map(({ account }) => toBase58(account.address)) });
}
