// Has hundreds of calls lose their turn to each other, as the timers of apps without a record from Stellar can, and times calls beside them.
// Usage: node scripts/turns.ts [how often each is looked after, in ms] [calls at once] [seconds]

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { connect, deploy, fund, gas, openWallet, run, TOKEN, type Wallet } from "@flyby/sdk";
import { FlybyTasks } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { engineCode } from "../src/artifacts.ts";
import { startNode } from "../src/node.ts";

const [every = 5, calls = 500, seconds = 10] = process.argv.slice(2).map(Number);
let asked = 0;
const plain = globalThis.fetch;
globalThis.fetch = (...call) => (asked++, plain(...call));
const dir = mkdtempSync(join(tmpdir(), "flyby-turns-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9618, blockMs: 10 });
try {
  const client = await connect(node.url);
  const [owner, other] = [openWallet(client, key), openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)))];
  await fund(owner, other.account.address, 100_000n * TOKEN);
  const tasks = await deploy(owner, engineCode("flyby_tasks"), 1000n * TOKEN);
  // All write the same timer, so one of them runs in a block.
  const set = (wallet: Wallet, forMs = 60_000, pollMs?: number) => run(wallet, FlybyTasks.v0_1.schedule.invocation(tasks, gas(), { tag: 1n, everyMs: 4_000_000_000n, times: 1n }), undefined, forMs, pollMs);
  await set(owner);
  let [ran, lost, isOver] = [0, 0, false];
  const losing = Array.from({ length: calls }, async () => {
    while (!isOver) await set(owner, 3000, every).then(() => ran++, () => lost++);
  });
  await sleep(2000);
  const [from, cpu, before] = [performance.now(), process.cpuUsage(), { asked, ran, lost }];
  const times: number[] = [];
  while (performance.now() - from < seconds * 1000) {
    const began = performance.now();
    await set(other);
    times.push(performance.now() - began);
    await sleep(50);
  }
  const took = (performance.now() - from) / 1000;
  const { user, system } = process.cpuUsage(cpu);
  const a = (n: number) => (n / took).toFixed(0);
  times.sort((x, y) => x - y);
  const at = (q: number) => times[Math.floor(q * (times.length - 1))]!.toFixed(1);
  console.log(`${calls} calls looked after every ${every} ms: ${a(asked - before.asked)} questions a second, ${((user + system) / 1e4 / took).toFixed(0)}% of a core, ${a(ran - before.ran)} ran and ${a(lost - before.lost)} were given up a second`);
  console.log(`${times.length} calls beside them: median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms`);
  isOver = true;
  await Promise.all(losing);
} finally {
  await node.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit();
