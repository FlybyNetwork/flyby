// A second market maker beside the first in one book of Exchange, both with the usual settings, and somebody who keeps two small offers there.
// Says every 10 s what each has, and at the end whether the small offers stayed, and who traded with whom.
// Usage: node evidence/two-makers.ts [gateway] [minutes], while `npm start -- --apps exchange` runs in this folder.
// Only for a session of your own: the second maker gets its test money from the same faucets.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, gas, openFlyby, run } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { answers } from "../apps/exchange/src/book.ts";
import { Exchange, exchange } from "../apps/exchange/src/exchange.ts";
import { FEED, fromFeed, LOT, LOTS_PER_XLM } from "../apps/exchange/src/market.ts";

const [gateway = "http://127.0.0.1:8787", minutes = "10"] = process.argv.slice(2);
assert(["127.0.0.1", "localhost"].includes(new URL(gateway).hostname) && Number(minutes) > 0, "Usage: node evidence/two-makers.ts [gateway on this computer] [minutes]");
const market = JSON.parse(readFileSync(new URL("../apps/exchange/public/market.json", import.meta.url), "utf8"));
const flyby = await openFlyby(gateway);
const { client, status } = flyby;
const app = engineAddress(market.app), feed = engineAddress(status.feeds.find((one) => one.name === FEED)!.engine);
const [xlm, dollar] = ["XLM", "TESTUSD"].map((symbol) => engineAddress(status.tokens.find((one) => one.symbol === symbol)!.engine)) as [typeof app, typeof app];
const { place, orders } = Exchange.v0_1, { TradeEvent, PushedOutEvent } = exchange.v0_1;
const SIZE = BigInt(10 * LOTS_PER_XLM), AWAY = 0.002;

const dir = mkdtempSync(join(tmpdir(), "flyby-second-"));
const second = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "maker/main.ts", "--dir", dir, "--gateway", gateway, "--app", market.app],
  { cwd: new URL("../apps/exchange/", import.meta.url), stdio: ["ignore", "pipe", "inherit"] });
const ended = once(second, "exit");
// Each time, or a second Ctrl-C would leave the folder with its keys.
for (const sign of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sign, () => second.kill("SIGINT"));
const wallet = flyby.wallet(randomBytes(32)), me = wallet.account.address;
let isOver = false, sent: Promise<unknown> | undefined;
/** Puts these offers of the person in the place of their last ones. */
function offer(orders: { buy: boolean; price: bigint; lots: bigint; rest: boolean; until: bigint }[]) {
  const answer = run(wallet, place.invocation(app, gas(), { orders, replace: true }), place);
  sent = answer;
  return answer;
}
async function watch() {
  const address = await new Promise<string>((ready) => {
    createInterface(second.stdout).on("line", (line) => {
      console.log(`  the second maker says: ${line}`);
      const said = / (\{.*\})$/.exec(line);
      const { kind, maker } = said ? JSON.parse(said[1]!) : {};
      if (kind === "ready") ready(maker);
    });
  });
  await flyby.faucet(me);
  for (const token of [xlm, dollar]) await flyby.approve(wallet, token, app, 1n << 100n);
  const makers = [engineAddress(market.maker), engineAddress(address)], names = new Map([[market.maker, "the first maker"], [address, "the second maker"]]);
  const who = (one: typeof me) => names.get([...names.keys()].find((key) => engineAddress(key).join() === one.join()) ?? "") ?? (one.join() === me.join() ? "the person" : "somebody else");
  const now = async () => {
    const { price, at } = (await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined })).value!;
    return { price: fromFeed(Number(price)), time: Number(at / 1_000_000_000n) };
  };
  /** Those that somebody can trade with. The book keeps offers that have ended, and their tokens. */
  const live = <T extends { until: number | bigint }>(list: readonly T[], time: number) => list.filter(({ until }) => !Number(until) || Number(until) > time);
  const mine = async (owner: typeof me) => (await orders.view({ client, address: app, args: { owner } })).value;
  // Both fetch their stock first, and the faucet gives the person no XLM, so they buy some.
  for (const end = performance.now() + 180_000; ; await sleep(500)) {
    if ((await Promise.all(makers.map(mine))).every(({ bids, asks }) => bids.length && asks.length)) break;
    assert(performance.now() < end, "The makers have no offers after three minutes");
  }
  const bought = answers((await run(wallet, place.invocation(app, gas(), { orders: [{ buy: true, price: BigInt(Math.round((await now()).price * 1.02)), lots: SIZE * 5n, rest: false, until: 0n }], replace: false }), place)).receipt);
  assert(bought[0]!.traded === SIZE * 5n);
  await sleep(1000);
  const began = await client.getChainTip(), from = performance.now(), until = from + Number(minutes) * 60_000;

  const without = [0, 0], ends = new Map<string, { times: number; lots: number }>();
  let looks = 0, there = 0, placed = 0, own: { id: bigint; lots: bigint }[] = [], fresh = 0;
  const worth = async ({ price: at, time }: { price: number; time: number }) => Promise.all(makers.map(async (one) => {
    const [{ bids, asks }, coins, money] = await Promise.all([mine(one), flyby.balance(xlm, one), flyby.balance(dollar, one)]);
    const lots = Number(coins) / LOT + asks.reduce((sum, o) => sum + Number(o.lots), 0), dollars = Number(money) + bids.reduce((sum, o) => sum + Number(o.lots * o.price), 0);
    return { offers: `${live(bids, time).length} and ${live(asks, time).length}`, coins: lots / LOTS_PER_XLM, dollars: dollars / 1e7, all: (lots * at + dollars) / 1e7 };
  }));
  const said = (all: Awaited<ReturnType<typeof worth>>) => all.map((one) => `${one.offers} offers, ${one.coins.toFixed(0)} XLM, ${one.dollars.toFixed(0)} TESTUSD, worth ${one.all.toFixed(2)}`).join(" | ");
  console.log(`The person keeps a bid and an ask of 10 XLM, ${AWAY * 100}% from the price, and moves them once a minute\n  s | first maker: bids and asks, what it has | second maker | the person's offers`);
  for (let i = 0; performance.now() < until; i++) {
    const seen = await now(), { price: at, time } = seen;
    if (performance.now() >= fresh) {
      const next = [true, false].map((buy) => ({ buy, price: BigInt(Math.round(at * (buy ? 1 - AWAY : 1 + AWAY))), lots: SIZE, rest: true, until: 0n }));
      if (isOver) return;
      const got = answers((await offer(next)).receipt);
      placed += got.length;
      own = got.map(({ id }) => ({ id, lots: SIZE }));
      fresh = performance.now() + 60_000;
    }
    const [left, ...theirs] = await Promise.all([me, ...makers].map(mine)), open = [...left!.bids, ...left!.asks];
    looks += 2;
    there += own.filter(({ id }) => open.some((o) => o.id === id && o.lots === SIZE)).length;
    theirs.forEach(({ bids, asks }, k) => void (live(bids, time).length && live(asks, time).length ? 0 : without[k]!++));
    if (i % 10 === 0) console.log(`  ${((performance.now() - from) / 1000).toFixed(0)} | ${said(await worth(seen))} | ${open.length}`);
    await sleep(1000);
  }

  // The list of what happened can be a moment behind.
  await sleep(3000);
  const filters = [TradeEvent.filter({ addresses: [app] }), PushedOutEvent.filter({ addresses: [app] })];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(cursor ? { filters, cursor } : { filters, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: began.blockHeight } } });
    for (const { event } of page.events) {
      const trade = TradeEvent.decode(event), out = PushedOutEvent.decode(event);
      const what = trade ? `${who(trade.topics.taker)} took an offer of ${who(trade.topics.maker)}` : `an offer of ${who(out!.topics.owner)} was pushed out`;
      const { times, lots } = ends.get(what) ?? { times: 0, lots: 0 };
      ends.set(what, { times: times + 1, lots: lots + Number((trade ?? out!).fields.lots) });
    }
    cursor = page.nextCursor;
  } while (cursor);
  console.log(`After ${minutes} minutes: ${said(await worth(await now()))}`);
  console.log(`The person placed ${placed} offers. They were there, whole, in ${there} of ${looks} looks (${((100 * there) / looks).toFixed(1)}%)`);
  console.log(`Looks at which a maker had no offers on a side: the first ${without[0]}, the second ${without[1]}, of ${looks / 2}`);
  console.log(ends.size ? [...ends].map(([what, { times, lots }]) => `${times} times ${what}, ${(lots / LOTS_PER_XLM).toFixed(0)} XLM in all`).join("\n") : "Nobody traded, and no offer was pushed out");
}
try {
  await Promise.race([watch(), ended.then(() => Promise.reject(new Error("The second maker has ended, so this run ends too")))]);
} finally {
  isOver = true;
  second.kill("SIGINT");
  await ended;
  rmSync(dir, { recursive: true, force: true });
  // They have no end, and nobody else has the person's key.
  if (sent) await sent.catch(() => {}).then(() => offer([]));
}
process.exit();
