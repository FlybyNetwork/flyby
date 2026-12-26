import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { GAP_MS, HEARTBEAT_MS, SHOWN_MS, startPace } from "../src/pace.ts";

test("an engine that makes blocks on demand rests between calls without answering slower, and slows down only to spare the disk", async (t) => {
  let behind = 0;
  let said = { mode: "", minGapMilliseconds: 0, heartbeatMilliseconds: 0 };
  const engine = createServer(async (req, res) => {
    said = JSON.parse(Buffer.concat(await req.toArray()).toString()).params;
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => engine.once("listening", ok));
  const pace = startPace(`http://127.0.0.1:${(engine.address() as { port: number }).port}`, 10, (e) => assert.fail(String(e)), 50, async () => behind, true);
  t.after(async () => {
    await pace.stop();
    engine.close();
  });
  const becomes = async (gap: number, heartbeat: number) => {
    const isSo = () => said.minGapMilliseconds === gap && said.heartbeatMilliseconds === heartbeat;
    for (let i = 0; i < 60 && !isSo(); i++) await sleep(50);
    assert.deepEqual(said, { mode: "instant", minGapMilliseconds: gap, heartbeatMilliseconds: heartbeat });
  };
  await becomes(GAP_MS, 500);
  await pace.called();
  await becomes(GAP_MS, HEARTBEAT_MS);
  await becomes(GAP_MS, 500);
  pace.spare(true);
  await becomes(500, 500);
  pace.spare(false);
  await becomes(GAP_MS, 500);
  behind = 5000;
  // It waits for the council while it rests too, as background programs go on.
  for (let i = 0; i < 100 && said.minGapMilliseconds < 15; i++) await sleep(50);
  assert(said.minGapMilliseconds >= 15 && said.heartbeatMilliseconds === 500, JSON.stringify(said));
  behind = 0;
  await becomes(GAP_MS, 500);
  pace.shown();
  await becomes(GAP_MS, SHOWN_MS);
  // Calls make the blocks themselves, and would only wait for the empty ones.
  const playing = setInterval(() => void pace.called(), 10);
  await becomes(GAP_MS, HEARTBEAT_MS);
  clearInterval(playing);
  pace.shown();
  await becomes(GAP_MS, SHOWN_MS);
  pace.spare(true);
  await becomes(500, 500);
  pace.spare(false);
  // Nobody says that it is shown any more.
  await sleep(5000);
  await becomes(GAP_MS, 500);
});
