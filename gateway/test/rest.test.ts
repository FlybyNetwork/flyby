// A real engine rests for over a minute and wakes: Tapline's own contract then sells at once, as its feed never stopped.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { connect, deploy, gas, openWallet, randomProver, run, TOKEN } from "@flyby/sdk";
import { Counter, FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { PAIRS } from "../../apps/tapline/src/market.ts";
import { Tapline } from "../../apps/tapline/src/tapline.ts";
import { engineCode } from "../src/artifacts.ts";
import { startNode } from "../src/node.ts";
import { startPace } from "../src/pace.ts";
import { postPrices, together } from "../src/prices.ts";
import { TORN } from "../src/server.ts";
import { startServices } from "../src/services.ts";

/** Longer than the minute of unbroken prices that Tapline asks for. */
const RESTS_MS = 70_000;
const COLUMN = 5;

/** Asks again if a new block came in the middle of a view, as the gateway does. */
async function whole<T>(view: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++)
    try {
      return await view();
    } catch (e) {
      if (tries === 5 || !TORN.test(String(e))) throw e;
    }
}

/** The stock engine makes blocks on demand too, but takes no steady ones besides. */
async function translated(url: string) {
  const server = createServer(async (req, res) => {
    const { heartbeatMilliseconds: beat } = JSON.parse(Buffer.concat(await req.toArray()).toString()).params;
    const params = beat < 50 ? { mode: "interval", intervalMilliseconds: "10" } : { mode: "instant" };
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "dev_setBlockDriver", params });
    res.end(await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body })).text());
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => server.close() };
}

test("after a long rest the first visitor plays at once, at a price of now, and timers ran on time meanwhile", { timeout: 240_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-rest-"));
  const ends: (() => unknown)[] = [() => rmSync(dir, { recursive: true, force: true })];
  t.after(async () => {
    for (const end of ends.reverse()) await end();
  });
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  const node = await startNode({ dir, operator: toBase58(signer.publicKey.ed25519), port: 9716, blockMs: 10 });
  ends.push(node.stop);
  const client = await connect(node.url), wallet = openWallet(client, signer), me = wallet.account.address;
  const put = (name: string, first?: (at: ContractAddress) => Parameters<typeof run>[1]) => deploy(wallet, engineCode(name), 100n * TOKEN, first);
  const newFeed = () => put("flyby_feed", (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: me }));
  const [feed, other] = [await newFeed(), await newFeed()];

  const tasks = await put("flyby_tasks");
  const { key: drawn, prove } = randomProver(randomBytes(32)), key = await drawn;
  const random = await put("flyby_random", (at) => FlybyRandom.v0_1.initialize.invocation(at, gas(), { key }));
  const home = { case: "Contract", value: [new Uint8Array(32)] } as never;
  const counter = await put("flyby_counter", (at) => Counter.v0_1.initialize.invocation(at, gas(), { config: { port: me, home, tasks, random } }));
  const errors: unknown[] = [];
  const stopServices = await startServices({
    client, wallet, tasks, random, port: me, key, prove,
    blockMs: 10, owed: { block: "0", tasks: [], requests: [] }, save: () => {}, onError: (e) => errors.push(e),
  });
  ends.push(stopServices);

  const { row, more, lead } = PAIRS.btc;
  const pool = 40_000n * TOKEN;
  const dollar = await put("flyby_token", (at) => ERC20.v0_1.initialize.invocation(at, gas(), { administrator: me }));
  await run(wallet, ERC20.v0_1.mint.invocation(dollar, gas(), { receiver: me, amount: pool + TOKEN }));
  const market = await put("tapline", (at) => Tapline.v0_1.initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row, more, lead, leastStake: 1n }));
  await run(wallet, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: market, difference: pool + TOKEN }));
  await run(wallet, Tapline.v0_1.fund.invocation(market, gas(), { amount: pool }));

  const engine = node.onDemand ? { url: node.url, stop: () => {} } : await translated(node.url);
  ends.push(engine.stop);
  const pace = startPace(engine.url, 10, (e) => errors.push(e), 1000, undefined, true);
  ends.push(pace.stop);
  const source = { latest: () => ({ price: 60_000 + 3 * Math.sin(Date.now() / 700), at: Date.now() }), stop: () => {} };
  const poster = { execute: wallet.execute, join: together(wallet) };
  for (const each of [feed, other]) ends.push(postPrices(poster, each, source, pace, (e) => errors.push(e)));
  const quote = async (of = feed) => (await whole(() => FlybyFeed.v0_1.quote.view({ client, address: of, args: undefined }))).value!;
  const ageOf = async () => Date.now() - Number((await quote()).at / 1_000_000n);
  const height = async () => Number((await client.getChainTip()).blockHeight);

  await run(wallet, FlybyApp.v0_1.flybyReceive.invocation(counter, gas(), { delegation: 1n, app: home, key: new Uint8Array(), state: new Uint8Array(8), data: me }));
  await run(wallet, Counter.v0_1.countEvery.invocation(counter, gas(), { delegation: 1n, ms: 5000n, times: 1000n }));
  const counted = async () => Number((await whole(() => Counter.v0_1.count.view({ client, address: counter, args: { delegation: 1n } }))).value);

  for (const end = Date.now() + 20_000; !pace.resting(); await sleep(50)) assert(Date.now() < end, "it never rests");
  await sleep(2000);
  const { since } = await quote();
  const before = { block: await height(), count: await counted(), at: Date.now() };
  let oldest = 0;
  while (Date.now() - before.at < RESTS_MS) {
    await sleep(250);
    oldest = Math.max(oldest, await ageOf());
  }
  const seconds = (Date.now() - before.at) / 1000;
  const perSecond = ((await height()) - before.block) / seconds;
  t.diagnostic(`${perSecond.toFixed(2)} blocks a second at rest, the oldest price ${oldest} ms`);
  assert.equal((await quote()).since, since, "the feed started over");
  // One with both prices, and the timer's every five seconds.
  assert(perSecond < 1.6, `${perSecond} blocks a second`);
  assert(oldest < 3000, `a price was ${oldest} ms old, so the watch for a dead source has nothing to say`);
  assert(pace.resting());
  const ticks = (await counted()) - before.count;
  assert(Math.abs(ticks - seconds / 5) <= 1.5, `${ticks} ticks in ${seconds} s`);

  /** Opens a column, as the keeper does once somebody is there, and taps in it. */
  const play = async () => {
    const column = BigInt(Math.floor(Date.now() / 1000 / COLUMN) + 3);
    await run(wallet, Tapline.v0_1.open.invocation(market, gas(), { column }), Tapline.v0_1.open);
    const from = (await quote()).price / row - 5n;
    const { value: board } = await whole(() => Tapline.v0_1.board.view({ client, address: market, args: { column, columns: 1n, row: from, rows: 11n } }));
    // The likeliest one, as those at the edge go off sale when the price moves.
    const pays = board.map(Number), best = pays.indexOf(Math.min(...pays.filter((p) => p > 0)));
    assert(best >= 0, "no square is on sale");
    await run(wallet, Tapline.v0_1.tap.invocation(market, gas(), { column, row: from + BigInt(best), stake: TOKEN / 10n, least: 0n }), Tapline.v0_1.tap);
  };
  const visits: { woke: number; age: number; took: number; awake: number }[] = [];
  for (let i = 0; i < 5; i++) {
    const from = Date.now();
    // Two come at once, and one of them never does anything.
    await Promise.all([pace.called(), pace.called()]);
    const woke = Date.now() - from, age = await ageOf();
    await play();
    const took = Date.now() - from;
    // The same again without a rest before it, in the next column.
    for (const end = Date.now() + COLUMN * 1000; Date.now() < end; await sleep(200)) await pace.called();
    const again = Date.now();
    await play();
    visits.push({ woke, age, took, awake: Date.now() - again });
    for (const end = Date.now() + 20_000; !pace.resting(); await sleep(50)) assert(Date.now() < end, "it never rests again");
    await sleep(COLUMN * 1000);
  }
  t.diagnostic(`visits in ms: ${JSON.stringify(visits)}`);
  const middle = (of: "age" | "took") => visits.map((v) => v[of]).sort((a, b) => a - b)[2]!;
  assert(middle("age") < 500 && middle("took") < 1000, JSON.stringify(visits));
  assert.deepEqual(errors, []);
});
