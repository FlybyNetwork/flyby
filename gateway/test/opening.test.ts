// The half hour that a session may say nothing for while it opens. Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, type Status } from "@flyby/sdk";

/** Lets a half hour that runs be over at SIGUSR2. */
const CLOCK = `data:text/javascript,${encodeURIComponent(`
  const [set, clear, running] = [setTimeout, clearTimeout, new Map()];
  globalThis.setTimeout = (run, ms, ...its) => {
    if (ms !== 1_800_000) return set(run, ms, ...its);
    const timer = set(() => {}, 2 ** 31 - 1);
    running.set(timer, run);
    return timer;
  };
  globalThis.clearTimeout = (timer) => (running.delete(timer), clear(timer));
  process.on("SIGUSR2", () => [...running.values()].forEach((run) => run()));
`)}`;

function open(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-opening-"));
  const gateway = spawn("node", ["--import", CLOCK, join(import.meta.dirname, "../src/main.ts"), "--dir", dir, "--port", "9644"], { stdio: ["ignore", "pipe", "ignore"] });
  const it = { gateway, dir, said: "", ended: new Promise<number | null>((done) => gateway.once("exit", done)) };
  gateway.stdout.on("data", (some) => (it.said += some));
  t.after(async () => {
    gateway.kill("SIGINT");
    await it.ended;
    rmSync(dir, { recursive: true, force: true });
  });
  return it;
}

test("a session that said nothing for half an hour before it was ready ends", { timeout: 240_000 }, async (t) => {
  const it = open(t);
  // Its engine is up, so its clock is there to hear the signal.
  while (!(await connect("http://127.0.0.1:9645").catch(() => {}))) await sleep(50);
  while (it.gateway.exitCode === null) {
    it.gateway.kill("SIGUSR2");
    await sleep(50);
  }
  assert.equal(await it.ended, 1);
  assert.match(it.said, /said nothing for half an hour/);
  assert.doesNotMatch(it.said, /"ready"/);
});

test("one that is ready may be silent for as long as it likes", { timeout: 240_000 }, async (t) => {
  const it = open(t);
  writeFileSync(join(it.dir, "stopped-feeds.json"), '["BTC/USD","XLM-USD"]');
  while (!it.said.includes('"ready"')) {
    assert.equal(it.gateway.exitCode, null, it.said);
    await sleep(100);
  }
  assert.match(it.said, /Stopped by stopped-feeds\.json: BTC\/USD"/);
  assert.match(it.said, /stops nothing by it: XLM-USD/);
  it.gateway.kill("SIGUSR2");
  await sleep(1000);
  const { tokens, cashOuts } = await (await fetch("http://127.0.0.1:9644/status")).json() as Status;
  assert(tokens.length);
  assert.deepEqual(cashOuts.unpaid, Object.fromEntries(tokens.map(({ stellar }) => [stellar, { amount: "0" }])));
  assert(cashOuts.unpaidAge! < 10, `${cashOuts.unpaidAge}`);
  assert.doesNotMatch(it.said, /half an hour/);
});
