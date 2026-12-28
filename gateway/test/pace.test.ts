import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import { gas } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { GAP_MS, HEARTBEAT_MS, REST_MS, startPace } from "../src/pace.ts";
import { postPrices } from "../src/prices.ts";

async function engine(t: TestContext, answersIn = 0) {
  const said = { mode: "", minGapMilliseconds: 0, heartbeatMilliseconds: 0 };
  const server = createServer(async (req, res) => {
    Object.assign(said, JSON.parse(Buffer.concat(await req.toArray()).toString()).params);
    await sleep(answersIn);
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => server.close());
  const becomes = async (minGapMilliseconds: number, heartbeatMilliseconds: number) => {
    const isSo = () => said.minGapMilliseconds === minGapMilliseconds && said.heartbeatMilliseconds === heartbeatMilliseconds;
    for (let i = 0; i < 160 && !isSo(); i++) await sleep(50);
    assert.deepEqual(said, { mode: "instant", minGapMilliseconds, heartbeatMilliseconds });
    // Until the answer is back.
    await sleep(100);
  };
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, said, becomes };
}

const failed = (e: unknown) => assert.fail(String(e));

test("an engine that makes blocks on demand makes them steadily while someone is there, and rests after", async (t) => {
  const { url, becomes } = await engine(t);
  const pace = startPace(url, 10, failed, 50, undefined, true);
  t.after(pace.stop);
  await becomes(GAP_MS, 1500);
  assert.equal(pace.blockMs(), REST_MS);
  // A page that shows the height is someone, for as long as it goes on asking.
  pace.shown();
  await becomes(GAP_MS, 9);
  assert.equal(pace.blockMs(), 10);
  // Calls end sooner than that here, and must not cut it short.
  await pace.called();
  await sleep(2500);
  await becomes(GAP_MS, 9);
  pace.spare(true);
  await becomes(500, 500);
  pace.spare(false);
  await sleep(3000);
  await becomes(GAP_MS, 1500);
  assert.equal(pace.blockMs(), REST_MS);
});

test("after a pause the steady blocks are back with the first who comes", async (t) => {
  const { url, said, becomes } = await engine(t);
  const pace = startPace(url, 10, failed, 60_000, undefined, true);
  t.after(pace.stop);
  for (const comes of [pace.called, pace.shown]) {
    await becomes(GAP_MS, 9);
    for (let i = 0; i < 160 && said.heartbeatMilliseconds === 9; i++) await sleep(50);
    // Right after the look of each second, so that the next cannot be what does it.
    assert.equal(said.heartbeatMilliseconds, HEARTBEAT_MS);
    void comes();
    assert.equal(pace.alone(), false);
    await sleep(300);
    assert.equal(said.heartbeatMilliseconds, 9);
  }
});

test("once calls make the blocks no empty ones come between, and none come steadily for nobody", async (t) => {
  const { url, said, becomes } = await engine(t);
  let [calls, each, at] = [0, 0, performance.now()];
  const sent = () => {
    const now = performance.now();
    [calls, at] = [calls + (each * (now - at)) / 1000, now];
    return calls;
  };
  const make = (perSecond: number) => {
    sent();
    each = perSecond;
  };
  const pace = startPace(url, 10, failed, 60_000, undefined, true, sent);
  const looking = setInterval(() => pace.shown(), 1000);
  t.after(() => clearInterval(looking));
  t.after(pace.stop);
  await becomes(GAP_MS, 9);
  make(50);
  await sleep(1500);
  await becomes(GAP_MS, 9);
  make(150);
  await becomes(GAP_MS, HEARTBEAT_MS);
  make(75);
  await sleep(2500);
  await becomes(GAP_MS, HEARTBEAT_MS);
  make(20);
  await becomes(GAP_MS, 9);
  assert.equal(said.mode, "instant");
  clearInterval(looking);
  await sleep(5000);
  await becomes(GAP_MS, HEARTBEAT_MS);
  assert.equal(pace.blockMs(), 10, "still awake, with nobody at it");
  await pace.called();
  await becomes(GAP_MS, 9);
});

test("a council that keeps up has the steady blocks, and one that is behind is waited for, while it rests too", async (t) => {
  let behind: number | undefined = 0;
  const { url, said, becomes } = await engine(t);
  const pace = startPace(url, 10, failed, 800, async () => behind, true);
  const waits = (heartbeat: number) => assert(said.minGapMilliseconds >= 15 && said.heartbeatMilliseconds === heartbeat, JSON.stringify(said));
  t.after(pace.stop);
  await pace.called();
  await becomes(GAP_MS, 9);
  // With too few members there, nobody knows how far behind they are.
  behind = undefined;
  const unanswered = setInterval(() => void pace.called(), 50);
  await becomes(GAP_MS, HEARTBEAT_MS);
  clearInterval(unanswered);
  behind = 5000;
  for (let i = 0; i < 100 && said.minGapMilliseconds < 15; i++) {
    await pace.called();
    await sleep(50);
  }
  waits(HEARTBEAT_MS);
  behind = 0;
  const calling = setInterval(() => void pace.called(), 50);
  await becomes(GAP_MS, 9);
  clearInterval(calling);
  await becomes(GAP_MS, 1500);
  behind = 5000;
  for (let i = 0; i < 100 && said.minGapMilliseconds < 15; i++) await sleep(50);
  waits(1500);
  behind = 0;
  await becomes(GAP_MS, 1500);
});

test("it does not rest while somebody waits for a payout, or says that something is open", async (t) => {
  const { url, becomes } = await engine(t);
  let owes = true;
  const pace = startPace(url, 10, failed, 50, undefined, true, undefined, () => owes);
  t.after(pace.stop);
  await becomes(GAP_MS, 500);
  assert.deepEqual([pace.resting(), pace.alone()], [false, true], "programs sleep all the same");
  // Prices are half a second apart then, so the first who comes waits for one all the same.
  let isIn = false;
  const forget = pace.onWake(async () => void (await sleep(100), (isIn = true)));
  await pace.called();
  assert.equal(isIn, true);
  forget();
  await becomes(GAP_MS, 500);
  owes = false;
  await becomes(GAP_MS, 1500);
  assert.equal(pace.resting(), true);
  pace.held();
  await becomes(GAP_MS, 500);
  assert.deepEqual([pace.resting(), pace.alone()], [false, true]);
  await sleep(5000);
  await becomes(GAP_MS, 1500);
});

test("all who come after a rest go on once the price of now is in, and one that never gets there holds nobody up for long", async (t) => {
  const { url, said, becomes } = await engine(t);
  const pace = startPace(url, 10, failed, 50, undefined, true);
  t.after(pace.stop);
  let posts = 0;
  let isIn = false;
  const forget = pace.onWake(async () => {
    posts++;
    await sleep(150);
    isIn = true;
  });
  await becomes(GAP_MS, 1500);
  assert.equal(posts, 0);
  const after = async () => (await pace.called(), isIn);
  assert.deepEqual(await Promise.all([after(), sleep(50).then(after)]), [true, true]);
  assert.equal(posts, 1);
  assert.equal(said.heartbeatMilliseconds, 9);
  // Both are gone at once, and it rests again.
  await becomes(GAP_MS, 1500);
  forget();
  pace.onWake(() => new Promise(() => {}));
  const from = Date.now();
  await pace.called();
  const took = Date.now() - from;
  assert.ok(posts === 1 && took >= 450 && took < 1000, `${took} ms`);
});

test("with little room left a rest is as easy to end, and slow blocks come back after", async (t) => {
  const { url, said, becomes } = await engine(t);
  const pace = startPace(url, 10, failed, 1700, undefined, true);
  t.after(pace.stop);
  pace.spare(true);
  const gaps: number[] = [];
  // As long as a call waits for at most, so that some of these see the look of each second.
  pace.onWake(async () => {
    await sleep(100);
    for (let i = 0; i < 15; i++) gaps.push((await sleep(20), said.minGapMilliseconds));
  });
  for (let i = 0; i < 4; i++) {
    await becomes(500, 1500);
    await sleep(250 * i);
    await (i % 2 ? pace.shown() : pace.called());
    assert.equal(pace.blockMs(), 10);
    await becomes(500, 500);
  }
  assert.deepEqual([gaps.length, new Set(gaps)], [60, new Set([10])]);
});

test("prices come quickly from the moment it wakes, though the engine takes its time to confirm", async (t) => {
  const { url, becomes } = await engine(t, 300);
  const pace = startPace(url, 10, failed, 50, undefined, true);
  t.after(pace.stop);
  const posts: number[] = [];
  const sent: Uint8Array[] = [];
  const execute = async ({ invocation }: { invocation: { calldata: Uint8Array } }) => void (posts.push(performance.now()), sent.push(invocation.calldata));
  const feed = new Uint8Array(32) as ContractAddress;
  let last = { price: 100, at: 0 };
  const latest = () => (last = { price: last.price + 1, at: Date.now() });
  t.after(postPrices({ execute } as never, feed, { latest, stop: () => {} }, pace, failed));
  await becomes(GAP_MS, 1500);
  await sleep(300);
  posts.length = 0;
  const from = performance.now();
  const woken = pace.called();
  // The first of them is worth nothing once it has been held up for half a second.
  const [price, seen, until] = [BigInt(last.price) * 100_000_000n, BigInt(last.at) * 1_000_000n, BigInt(last.at + 500) * 1_000_000n];
  assert.deepEqual(sent.at(-1), FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen, until }).calldata);
  await woken;
  await sleep(200);
  assert(posts.length >= 5 && posts[4]! - from < 300, `prices after ${posts.map((at) => Math.round(at - from))} ms`);
});

test("when nobody can tell whether a payout waits, it stays up and asks again", async (t) => {
  const { url, becomes } = await engine(t);
  let breaks = true;
  const errors: unknown[] = [];
  const owes = () => {
    if (breaks) throw new Error("disk I/O error");
    return false;
  };
  const pace = startPace(url, 10, (e) => errors.push(e), 50, undefined, true, undefined, owes);
  t.after(pace.stop);
  await becomes(GAP_MS, 500);
  assert.match(String(errors[0]), /disk I\/O error/);
  assert.equal(pace.resting(), false);
  breaks = false;
  await becomes(GAP_MS, 1500);
});

test("an engine that makes blocks by the clock never rests, as calls would wait for the next", async (t) => {
  const { url } = await engine(t);
  const pace = startPace(url, 10, failed, 1);
  t.after(pace.stop);
  await sleep(1500);
  assert.deepEqual([pace.blockMs(), pace.resting(), pace.alone()], [500, false, true], "though its programs may sleep");
});

test("pages that go on asking of a silent engine do not make a caller wait longer", async (t) => {
  let hangs = false;
  const server = createServer(async (req, res) => {
    await req.toArray();
    if (!hangs) res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const pace = startPace(`http://127.0.0.1:${(server.address() as { port: number }).port}`, 10, () => {}, 1);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await pace.stop();
  });
  while (pace.blockMs() !== 500) await sleep(20);
  hangs = true;
  for (let i = 0; i < 10; i++) pace.shown();
  const from = Date.now();
  await pace.called();
  // The question that is out, and one of the loop's own before it, each given up after three seconds.
  assert(Date.now() - from < 7000, `${Date.now() - from} ms`);
});
