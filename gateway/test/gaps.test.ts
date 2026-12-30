import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { tellGaps } from "../src/gaps.ts";
import { calm, postPrices } from "../src/prices.ts";
import { bothClocks } from "./clocks.ts";

/** A session whose prices are posted as in main.ts, each in a block 10 ms later, and the time in it. The time of its blocks never goes back,
 * and its feed takes no price that is half a second older than its block, and keeps the last of them only. */
function session(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const set = bothClocks(t);
  const it = { hears: true, takes: true, answers: true, rests: false, blockMs: 10, keeps: 4096, landMs: 10, isBetween: false, asked: 0 };
  const landed: number[] = [], said: string[] = [];
  let block = 0;
  const execute = async () => {
    const at = Date.now() + it.landMs;
    block = Math.max(block, at);
    if (it.takes && block <= at + 500) landed.push(block);
    if (landed.length > it.keeps) landed.shift();
  };
  const source = calm({ latest: () => (it.hears ? { price: 100, at: Date.now() } : undefined), why: () => (it.hears ? undefined : "Too few exchanges are heard"), stop: () => {} });
  const first = async (at: number) => {
    it.asked = at;
    if (!it.answers) throw new Error("no answer");
    if (it.isBetween && at >= Date.now() - 500) {
      // The first price in a long time lands just before the newest one is asked for.
      landed.push((block = Date.now()));
      [it.isBetween, it.takes] = [false, true];
    }
    // It has nothing to say of a time before the prices it keeps.
    if (landed.length === it.keeps && landed[0]! > at) return undefined;
    return landed.find((ms) => ms >= at && ms <= Math.max(block, Date.now()));
  };
  let post: () => Promise<unknown> = async () => {};
  const pace = { blockMs: () => it.blockMs, resting: () => it.rests, onWake: (does: () => Promise<unknown>) => ((post = does), () => {}) };
  const gaps = tellGaps("BTC/USD", source, first, pace, ({ kind, why }) => said.push(`${kind}: ${why}`));
  t.after(gaps.stop);
  t.after(postPrices({ execute, join: execute } as never, new Uint8Array(32) as ContractAddress, gaps.source, pace, assert.ifError));
  const pass = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      t.mock.timers.tick(10);
      await new Promise((done) => setImmediate(done));
    }
  };
  return { it, said, pass, set, landed, wake: () => { it.rests = false; void post(); } };
}

/** Both clocks go on, and no timer runs meanwhile. */
function stall(t: TestContext, ms: number) {
  for (const clock of [Date, performance]) {
    const now = clock.now.bind(clock);
    t.mock.method(clock, "now", () => now() + ms);
  }
}

test("a feed that got no price for more than half a second is told of once, with what its source said", async (t) => {
  const { it, said, pass } = session(t);
  await pass(3000);
  it.hears = false;
  await pass(700);
  assert.deepEqual(said, []);
  it.hears = true;
  await pass(3000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /^note: BTC\/USD got no price for (7|8)\d\d ms from 1970-01-01T00:16:4[23]\.\d{3}Z: its source had none for (69|70|71)0 ms \(Too few exchanges are heard\)$/);
});

test("nothing is told of prices that come within half a second, nor of a session at rest or with slow blocks", async (t) => {
  const { it, said, pass, wake } = session(t);
  await pass(2000);
  for (let i = 0; i < 5; i++) {
    it.hears = false;
    await pass(350);
    it.hears = true;
    await pass(400);
  }
  it.rests = true;
  await pass(5000);
  wake();
  await pass(2000);
  it.blockMs = 1000;
  await pass(5000);
  it.blockMs = 10;
  await pass(2000);
  assert.deepEqual(said, []);
});

test("prices that were sent and did not land are told apart from a source that had none", async (t) => {
  const { it, said, pass } = session(t);
  await pass(2000);
  it.takes = false;
  await pass(900);
  it.takes = true;
  await pass(1500);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /got no price for \d{3,4} ms from [^ ]+: what was sent landed late or was refused$/);
});

test("a gateway that stood still says so", async (t) => {
  const { it, said, pass } = session(t);
  await pass(2000);
  // Wherever it is when that begins, also with a price on its way.
  for (const [landMs, after] of [[10, 0], [70, 10], [70, 40], [70, 70], [70, 100]] as const) {
    it.landMs = landMs;
    await pass(1000 + after);
    stall(t, 800);
    await pass(1500);
    assert.equal(said.length, 1, `${landMs} and ${after}: ${said.join("\n")}`);
    assert.match(said.pop()!, /: the gateway stood still for [789]\d\d ms$/);
  }
});

test("a feed that can't be read for a while hides no gap", async (t) => {
  const { it, said, pass } = session(t);
  await pass(2000);
  it.answers = it.hears = false;
  await pass(1000);
  it.hears = true;
  await pass(5000);
  assert.deepEqual(said, []);
  it.answers = true;
  await pass(1000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /its source had none for \d+ ms/);
});

test("a clock that is set ahead leaves no gap, and one that is set back is named as the cause of the one it makes", async (t) => {
  const { said, pass, set } = session(t);
  await pass(2000);
  set(10_000);
  await pass(3000);
  assert.deepEqual(said, [], "prices went on landing");
  set(-10_000);
  await pass(8000);
  assert.deepEqual(said, [], "no price has landed since");
  await pass(5000);
  assert.equal(said.length, 1, said.join("\n"));
  const [, ms, why] = /got no price for (\d+) ms from [^ ]+: (.*)$/.exec(said[0]!)!;
  assert(Number(ms) > 9000 && Number(ms) < 10_300, `${ms} ms`);
  assert.equal(why, "this computer's clock was set back by 10000 ms");
});

test("a clock that is set while prices are missing changes neither how long that was nor its cause", async (t) => {
  const { it, said, pass, set } = session(t);
  await pass(2000);
  it.hears = false;
  await pass(500);
  set(60_000);
  await pass(500);
  it.hears = true;
  await pass(2000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /got no price for 1[01]\d\d ms from [^ ]+: this computer's clock was set ahead by 60000 ms, and its source had none for (99|100|101)0 ms/);
});

test("a feed that forgot the last price that was looked at is watched from the newest on", async (t) => {
  const { it, said, pass } = session(t);
  it.keeps = 100;
  await pass(2000);
  it.answers = false;
  await pass(70_000);
  it.answers = true;
  await pass(2000);
  assert.deepEqual(said, []);
  it.hears = false;
  await pass(1000);
  it.hears = true;
  await pass(2000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /its source had none/);
});

test("a feed that forgot the last price that was looked at, but not the next one, is watched on", async (t) => {
  const { it, said, pass, landed } = session(t);
  it.keeps = 100;
  await pass(2000);
  it.answers = false;
  // Each look ends with a question for a price 400 ms after the last one.
  const last = it.asked - 400;
  while (landed.at(-1)! <= last) await pass(10);
  it.hears = false;
  await pass(1000);
  it.hears = true;
  while (landed[0]! <= last) await pass(10);
  assert(landed[0]! < last + 400 && landed.find((at) => at >= last + 400)! > last + 500, "the feed knows of one before the gap, and not of the last one");
  // It forgets no more until the next look.
  [it.answers, it.takes] = [true, false];
  await pass(500);
  it.takes = true;
  await pass(2000);
  said.length = 0;
  it.hears = false;
  await pass(1000);
  it.hears = true;
  await pass(2000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /its source had none/);
});

test("two minutes without a price are told of, also if they end between two questions to the feed", async (t) => {
  for (const rests of [false, true]) {
    const { it, said, pass } = session(t);
    await pass(2000);
    it.takes = false;
    await pass(120_000);
    [it.isBetween, it.rests] = [true, rests];
    await pass(3000);
    assert.equal(it.isBetween, false);
    assert.equal(said.length, 1, `rests: ${rests}, ${said.join()}`);
    assert.match(said[0]!, /got no price for 12\d\d\d\d ms .*landed late or was refused/);
    t.mock.timers.reset();
    t.mock.restoreAll();
  }
});

test("prices that are missing when the session comes to rest are told of then, and the pace of a session at rest is no gap", async (t) => {
  const { it, said, pass, wake } = session(t);
  await pass(2000);
  it.hears = false;
  await pass(5000);
  it.rests = true;
  await pass(3000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /got no price for 5\d\d\d ms from [^ ]+ until the session came to rest or slowed down: its source had none for 5\d\d\d ms/);
  it.hears = true;
  await pass(2000);
  wake();
  await pass(3000);
  for (let i = 0; i < 10; i++) {
    it.rests = true;
    await pass(1700 + 100 * i);
    wake();
    await pass(1700);
  }
  assert.equal(said.length, 1, said.join("\n"));
});
