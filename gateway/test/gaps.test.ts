import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { tellGaps } from "../src/gaps.ts";
import { calm, postPrices } from "../src/prices.ts";
import { bothClocks } from "./clocks.ts";

/** A session whose prices are posted as in main.ts, each in a block 10 ms later, and the time in it. */
function session(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  bothClocks(t);
  const it = { hears: true, takes: true, answers: true, rests: false, blockMs: 10 };
  const landed: number[] = [], said: string[] = [];
  const execute = async () => void (it.takes && landed.push(Date.now() + 10));
  const source = calm({ latest: () => (it.hears ? { price: 100, at: Date.now() } : undefined), why: () => (it.hears ? undefined : "Too few exchanges are heard"), stop: () => {} });
  const first = async (at: number) => {
    if (!it.answers) throw new Error("no answer");
    return landed.find((ms) => ms >= at && ms <= Date.now());
  };
  const pace = { blockMs: () => it.blockMs, resting: () => it.rests };
  const gaps = tellGaps("BTC/USD", source, first, pace, ({ kind, why }) => said.push(`${kind}: ${why}`));
  t.after(gaps.stop);
  t.after(postPrices({ execute, join: execute } as never, new Uint8Array(32) as ContractAddress, gaps.source, pace, assert.ifError));
  const pass = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      t.mock.timers.tick(10);
      await new Promise((done) => setImmediate(done));
    }
  };
  return { it, said, pass };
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
  const { it, said, pass } = session(t);
  await pass(2000);
  for (let i = 0; i < 5; i++) {
    it.hears = false;
    await pass(350);
    it.hears = true;
    await pass(400);
  }
  it.rests = true;
  await pass(5000);
  it.rests = false;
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
  const { said, pass } = session(t);
  await pass(2000);
  const now = Date.now;
  // The clock goes on, and no timer runs meanwhile.
  t.mock.method(Date, "now", () => now() + 800);
  await pass(2000);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /: the gateway stood still for 8\d\d ms$/);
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
