// Plays a running market with several players at once, then checks its books.
// Usage: node keeper/play.ts [gateway] [players] [seconds]
// Others must not be playing: their open bets are not counted.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { engineAddress, gas, openFlyby, run } from "@flyby/sdk";
import { COLUMN, COLUMNS, columnAt, ROW, XLM } from "../src/market.ts";
import { Tapline } from "../src/tapline.ts";
import { decodeTap } from "../src/taps.ts";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";

const [url = "http://127.0.0.1:8787", players = "4", seconds = "30"] = process.argv.slice(2);
const flyby = await openFlyby(url);
const { client, status } = flyby;
const market = JSON.parse(readFileSync(new URL("../public/market.json", import.meta.url), "utf8"));
const app = engineAddress(market.app);
const feed = engineAddress(status.feeds[0]!.engine);
const token = status.tokens[0]!;
const coin = engineAddress(token.engine);
const view = { client, address: app };
const quote = async () => (await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined })).value;

const made = { taps: 0, hits: 0, misses: 0, refunds: 0, staked: 0n, paid: 0n };
const mine = new Set<string>();
let ready = false;
const unfollow = flyby.follow({
  contracts: [app],
  connected: () => {
    ready = true;
  },
  take: (events) => {
    for (const e of events) {
      const event = decodeTap(e);
      if (!event || !mine.has(event.topics.player.join())) continue;
      if (event.name === "TapEvent") {
        made.taps++;
        made.staked += event.fields.stake;
      } else {
        made.paid += event.fields.paid;
        if (event.fields.paid === 0n) made.misses++;
        else if (event.fields.paid === event.fields.stake) made.refunds++;
        else made.hits++;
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
  const bank = Keypair.random();
  await flyby.faucet(me, bank.publicKey());
  await flyby.deposit(bank, token.stellar, me, 100n * XLM);
  while (!(await flyby.balance(coin, me))) await sleep(100);
  await flyby.approve(wallet, coin, app, 100n * XLM);
  while (Date.now() < end) {
    const price = (await quote())!.price / ROW;
    const column = BigInt(columnAt(Date.now()) + 2 + Math.floor(Math.random() * (COLUMNS - 2)));
    const row = price - 6n;
    const args = { column, columns: 1n, row, rows: 13n };
    const board = (await Tapline.v0_1.board.view({ ...view, args })).value;
    const boxes = board.flatMap((pays, i) => (pays ? [{ row: row + BigInt(i), pays }] : []));
    const box = boxes[Math.floor(Math.random() * boxes.length)];
    if (!box) {
      await sleep(250);
      continue;
    }
    const least = (box.pays * 9n) / 10n;
    const from = performance.now();
    try {
      await run(wallet, Tapline.v0_1.tap.invocation(app, gas(), { column, row: box.row, stake: XLM, least }), Tapline.v0_1.tap);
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
    async (column) => (await Tapline.v0_1.room.view({ ...view, args: { column } })).value ?? 0n,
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
times.sort((a, b) => a - b);
const at = (q: number) => times[Math.floor(q * (times.length - 1))]?.toFixed(0);
console.log(
  `${made.taps} taps: ${made.hits} hits, ${made.misses} misses, ${made.refunds} refunds; ` +
    `staked ${Number(made.staked) / 1e7}, paid ${Number(made.paid) / 1e7} XLM`,
);
console.log(`tap to confirmed: median ${at(0.5)} ms, p95 ${at(0.95)} ms`);
if (refused.size) console.log("refused:", Object.fromEntries(refused));
const unsettled = made.taps - made.hits - made.misses - made.refunds;
if (left !== 0n || unsettled || !made.taps) {
  console.log(`FAILED: books off by ${left}, ${unsettled} taps unsettled`);
  process.exit(1);
}
console.log("books balance, every tap settled");
