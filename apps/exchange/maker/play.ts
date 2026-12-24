// Trades on a running book with several accounts at once, then checks its books.
// Usage: node maker/play.ts [gateway] [traders] [seconds]
// The trades are real ones, on the test network, and count as other people's volume:
// use it on a session of your own.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, gas, openFlyby, run, TOKEN } from "@flyby/sdk";
import { DefaultWallet } from "@thruputchain/client/contracts";
import { Exchange } from "../src/exchange.ts";
import { LEAST, LOT } from "../src/market.ts";

const [url = "http://127.0.0.1:8787", traders = "4", seconds = "30"] = process.argv.slice(2);
const flyby = await openFlyby(url);
const { client, status } = flyby;
const market = JSON.parse(readFileSync(new URL("../public/market.json", import.meta.url), "utf8"));
const app = engineAddress(market.app);
const token = (symbol: string) => engineAddress(status.tokens.find((t) => t.symbol === symbol)!.engine);
const [base, quote] = [token("XLM"), token("TESTUSD")];
const { place, cancel, depth, orders } = Exchange.v0_1;
const book = async () => (await depth.view({ client, address: app, args: undefined })).value;

const times: number[] = [];
const refused = new Map<string, number>();
const made = { orders: 0, trades: 0, cancelled: 0 };
/** Prices a side that the book shows at most. */
const SHOWN = 24;
const end = Date.now() + Number(seconds) * 1000;

async function trade() {
  const wallet = flyby.wallet(randomBytes(32));
  const me = wallet.account.address;
  await flyby.faucet(me);
  for (const t of [base, quote]) await flyby.approve(wallet, t, app, 1n << 100n);
  while (Date.now() < end) {
    const { bids, asks } = await book();
    const [bid, ask] = [bids[0], asks[0]];
    const xlm = Number(await flyby.balance(base, me)) / LOT;
    const buy = xlm < 10 * LEAST || Math.random() < 0.5;
    const near = buy ? (ask ?? bid) : (bid ?? ask);
    if (!near) {
      await sleep(500);
      continue;
    }
    const off = Math.floor((Math.random() - 0.3) * Number(near.price) * 0.002);
    const price = Math.max(1, Number(near.price) + (buy ? -off : off));
    const dollars = Number(await flyby.balance(quote, me));
    const most = buy ? dollars / price : xlm;
    const lots = Math.floor(most * Math.random() * 0.4);
    const began = performance.now();
    try {
      if (Math.random() < 0.15) {
        const { value } = await orders.view({ client, address: app, args: { owner: me } });
        const mine = [...value.bids, ...value.asks][0];
        if (!mine) continue;
        await run(wallet, cancel.invocation(app, gas(), { order: mine.id }), cancel);
        made.cancelled++;
      } else if (lots >= LEAST) {
        const order = { buy, price: BigInt(price), lots: BigInt(lots), rest: Math.random() < 0.6 };
        const { receipt } = await run(wallet, place.invocation(app, gas(), { orders: [order], replace: false }), place);
        made.orders++;
        const [answer] = DefaultWallet.v0_1.execute.decodeReceipt(receipt).value;
        if (place.decodeReturn(answer!)[0]!.traded) made.trades++;
        times.push(performance.now() - began);
      }
    } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)).replace(/transaction \w+/, "a transaction");
      refused.set(why, (refused.get(why) ?? 0) + 1);
    }
    await sleep(200);
  }
}

/** The tokens held, less what every open order would pay out. */
async function gap() {
  const [{ bids, asks }, held, money] = await Promise.all([book(), flyby.balance(base, app), flyby.balance(quote, app)]);
  if (Math.max(bids.length, asks.length) >= SHOWN) throw new Error("The book is too deep to add up");
  const xlm = asks.reduce((left, o) => left - o.lots * BigInt(LOT), held);
  return [xlm, bids.reduce((left, o) => left - o.lots * o.price, money)] as const;
}
// The reads are of different blocks, so one taken while the maker moves its offers is off.
const settled = async () => {
  for (let i = 0, last = await gap(); ; i++) {
    await sleep(500);
    const now = await gap();
    if (i >= 20 || (now[0] === last[0] && now[1] === last[1])) return now;
    last = now;
  }
};
// Anyone can send the contract more than its offers promise, but trading must not change by how much.
const before = await settled();
await Promise.all(Array.from({ length: Number(traders) }, trade));
const wrong = (now: Awaited<ReturnType<typeof gap>>) => now.some((n, i) => n < 0n || n !== before[i]);
let left = await gap();
for (let i = 0; wrong(left) && i < 20; i++) {
  await sleep(500);
  left = await gap();
}
times.sort((a, b) => a - b);
const at = (q: number) => times[Math.floor(q * (times.length - 1))]?.toFixed(0);
console.log(`${made.orders} orders, ${made.trades} traded, ${made.cancelled} cancelled; order to confirmed: median ${at(0.5)} ms, p95 ${at(0.95)} ms`);
if (refused.size) console.log("refused:", Object.fromEntries(refused));
if (!made.trades) {
  console.log("FAILED: nothing traded");
  process.exit(1);
}
if (wrong(left)) {
  console.log(`FAILED: ${left[0]} XLM and ${left[1]} TESTUSD units over what the offers promise, and ${before[0]} and ${before[1]} before`);
  process.exit(1);
}
console.log(`books balance: ${Number(await flyby.balance(base, app)) / Number(TOKEN)} XLM held for open orders`);
