// Plays a running market with several players at once, then checks its books.
// Usage: node keeper/play.ts [gateway] [players] [seconds]
// Others must not be playing: their open bets are not counted.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, gas, openFlyby, run } from "@flyby/sdk";
import { COLUMN, COLUMNS, columnAt, DOLLAR, dollarOf, leastFor, type OpenTap, tapKey } from "../src/market.ts";
import { STORAGE } from "../../storage.ts";
import { Tapline } from "../src/tapline.ts";
import { decodeTap } from "../src/taps.ts";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";

const [url = "http://127.0.0.1:8787", players = "4", seconds = "30"] = process.argv.slice(2);
const flyby = await openFlyby(url);
const { client, status } = flyby;
const market = JSON.parse(readFileSync(new URL("../public/market.json", import.meta.url), "utf8"));
const app = engineAddress(market.app);
const feed = engineAddress(status.feeds[0]!.engine);
const coin = engineAddress(dollarOf(flyby).engine);
const view = { client, address: app };
const quote = async () => (await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined })).value;

const made = { taps: 0, hits: 0, misses: 0, refunds: 0, staked: 0n, paid: 0n };
const mine = new Set<string>();
/** Squares not settled yet, how many taps each has, and when a price first touched it. */
const open = new Map<string, OpenTap & { height: bigint; taps: number; touched?: number }>();
/** Milliseconds from the price that touched a square to its payment, both as this program hears of them. */
const waits: number[] = [];
let last = 0n;
let ready = false;
const unfollow = flyby.follow({
  contracts: [app, feed],
  connected: () => {
    ready = true;
  },
  take: (events) => {
    for (const e of events) {
      const quote = flyby_engine.v0_1.PriceEvent.decode(e);
      if (quote) {
        const { price, at } = quote.fields;
        const [low, high] = [last || price, price].sort((a, b) => Number(a - b)) as [bigint, bigint];
        last = price;
        const column = at / BigInt(COLUMN * 1_000_000_000);
        for (const tap of open.values()) if (tap.column === column && high >= tap.row * tap.height && low < (tap.row + 1n) * tap.height) tap.touched ??= performance.now();
        continue;
      }
      const event = decodeTap(e, e.block);
      if (!event || !mine.has(event.topics.player.join())) continue;
      if (event.name === "LandEvent") continue;
      const tap = { ...event.fields, player: event.topics.player };
      if (event.name === "TapEvent") {
        open.set(tapKey(tap), { ...tap, taps: (open.get(tapKey(tap))?.taps ?? 0) + 1 });
        made.taps++;
        made.staked += event.fields.stake;
      } else {
        const square = open.get(tapKey(tap));
        const { counted, paid, stake } = event.fields;
        // One that didn't count comes back by itself, and the others on its square go on.
        const taps = counted ? (square?.taps ?? 1) : 1;
        if (square && square.taps > taps) square.taps -= taps;
        else open.delete(tapKey(tap));
        if (counted && square?.touched && paid) waits.push(performance.now() - square.touched);
        made.paid += paid;
        if (paid === 0n) made.misses += taps;
        else if (paid === stake) made.refunds += taps;
        else made.hits += taps;
      }
    }
  },
});

const times: number[] = [];
const refused = new Map<string, number>();
async function play() {
  const wallet = flyby.wallet(randomBytes(32));
  const me = wallet.account.address;
  mine.add(me.join());
  await flyby.faucet(me, undefined, STORAGE);
  while (!(await flyby.balance(coin, me))) await sleep(100);
  await flyby.approve(wallet, coin, app, 1000n * DOLLAR);
  while (Date.now() < end) {
    const middle = (await quote())!.price;
    const column = BigInt(columnAt(Date.now()) + 2 + Math.floor(Math.random() * (COLUMNS - 2)));
    const args = { column, columns: 1n, middle, rows: 13n };
    const [line] = (await Tapline.v0_1.board.view({ ...view, args })).value;
    const boxes = line!.pays.flatMap((pays, i) => (pays ? [{ row: line!.row + BigInt(i), pays }] : []));
    const box = boxes[Math.floor(Math.random() * boxes.length)];
    if (!box) {
      await sleep(250);
      continue;
    }
    const from = performance.now();
    try {
      await run(wallet, Tapline.v0_1.tap.invocation(app, gas(), { column, row: box.row, stake: DOLLAR, least: BigInt(leastFor(Number(box.pays))) }), Tapline.v0_1.tap);
      times.push(performance.now() - from);
    } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)).replace(/transaction \w+/, "a transaction");
      refused.set(why, (refused.get(why) ?? 0) + 1);
    }
    // About as fast as a person taps.
    await sleep(400);
  }
}

while (!ready) await sleep(10);
const warm = (await quote())!.since + 61n;
let end = Math.max(Date.now(), Number(warm) * 1000) + Number(seconds) * 1000 + 8000;
await Promise.all(Array.from({ length: Number(players) }, play));
while (made.hits + made.misses + made.refunds < made.taps && Date.now() < end + 60_000) await sleep(250);
unfollow();

// Every token the market holds is free, set aside for a column, or owed to a tap.
async function gap() {
  const now = columnAt(Date.now());
  const rooms = Array.from({ length: COLUMNS + 4 }, (_, i) => BigInt(now - 3 + i)).map(
    async (column) => {
      const rooms = [false, true].map((isAbove) => Tapline.v0_1.room.view({ ...view, args: { column, isAbove } }));
      return (await Promise.all(rooms)).reduce((sum, { value }) => sum + (value ?? 0n), 0n);
    },
  );
  const [held, free, ...set] = await Promise.all([
    flyby.balance(coin, app),
    Tapline.v0_1.free.view({ ...view, args: undefined }).then((r) => r.value),
    ...rooms,
  ]);
  return held - free - set.reduce((a, b) => a + b, 0n);
}
// The reads are of different blocks, so one taken while a column opens or closes is off.
let left = await gap();
for (let i = 0; left !== 0n && i < 20; i++) {
  await sleep(COLUMN * 50);
  left = await gap();
}
const at = (list: number[], q: number) => list.sort((a, b) => a - b)[Math.floor(q * (list.length - 1))]?.toFixed(0);
console.log(
  `${made.taps} taps: ${made.hits} hits, ${made.misses} misses, ${made.refunds} refunds; ` +
    `staked $${Number(made.staked) / 1e7}, paid $${Number(made.paid) / 1e7}`,
);
console.log(`tap to confirmed: median ${at(times, 0.5)} ms, p95 ${at(times, 0.95)} ms`);
console.log(`touch to paid: median ${at(waits, 0.5)} ms, p95 ${at(waits, 0.95)} ms, over ${waits.length}`);
if (refused.size) console.log("refused:", Object.fromEntries(refused));
const unsettled = made.taps - made.hits - made.misses - made.refunds;
if (left !== 0n || unsettled || !made.taps) {
  console.log(`FAILED: books off by ${left}, ${unsettled} taps unsettled`);
  process.exit(1);
}
console.log("books balance, every tap settled");
