import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { GAP_MS, HEARTBEAT_MS, startPace } from "../src/pace.ts";

async function engine(t: TestContext) {
  const said = { mode: "", minGapMilliseconds: 0, heartbeatMilliseconds: 0 };
  const server = createServer(async (req, res) => {
    Object.assign(said, JSON.parse(Buffer.concat(await req.toArray()).toString()).params);
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => server.close());
  const becomes = async (minGapMilliseconds: number, heartbeatMilliseconds: number) => {
    const isSo = () => said.minGapMilliseconds === minGapMilliseconds && said.heartbeatMilliseconds === heartbeatMilliseconds;
    for (let i = 0; i < 60 && !isSo(); i++) await sleep(50);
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
  await becomes(GAP_MS, 500);
  assert.equal(pace.blockMs(), 500);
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
  await becomes(GAP_MS, 500);
  assert.equal(pace.blockMs(), 500);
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
  await becomes(GAP_MS, 500);
  behind = 5000;
  for (let i = 0; i < 100 && said.minGapMilliseconds < 15; i++) await sleep(50);
  waits(500);
  behind = 0;
  await becomes(GAP_MS, 500);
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
