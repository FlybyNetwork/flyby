// Fills an engine's index with calls, and tells how evenly blocks come meanwhile, what its logs take and how long the next start takes.
// Usage: FLYBY_ENGINE=<folder> node scripts/index-log.ts <folder for the session> [seconds] [programs]
// A folder that is there goes on, so two engines can be given copies of one.

import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";
import { connect, fund, gas, openWallet, run, TOKEN } from "@flyby/sdk";
import { startNode } from "../src/node.ts";

const WALLETS = 100;
const url = "http://127.0.0.1:9815";
if (process.send) {
  const seeds = ((await once(process, "message"))[0] as string[]).map((seed) => Buffer.from(seed, "hex"));
  const client = await connect(url);
  let [ran, failed] = [0, 0];
  setInterval(() => process.send!([ran, failed]), 1000);
  await Promise.all(seeds.map(async (seed) => {
    const wallet = openWallet(client, Ed25519Signer.fromSeed(seed));
    for (;;) {
      // A new account pays for its own place, from what it gets.
      const receiver = new Uint8Array(randomBytes(32)) as ContractAddress;
      await run(wallet, ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount: TOKEN })).then(() => ran++, (e) => failed++ || console.error(e));
    }
  }));
}

const dir = process.argv[2]!;
const [seconds = 600, programs = 5] = process.argv.slice(3).map(Number);
mkdirSync(dir, { recursive: true });
// The same one each time, as the folder belongs to it.
const key = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
const start = async () => {
  const began = performance.now();
  const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9815, blockMs: 10 });
  return { node, took: ((performance.now() - began) / 1000).toFixed(1) };
};
const logs = () => {
  const db = join(dir, "chain/indexer/indexer-db");
  const all = readdirSync(db).filter((name) => name.endsWith(".log")).map((name) => statSync(join(db, name)).size);
  return `${all.length} logs, ${(all.reduce((a, b) => a + b, 0) / 2 ** 30).toFixed(2)} GiB`;
};
const { node, took } = await start();
console.log(`started in ${took} s: ${logs()}`);
const client = await connect(url);
const owner = openWallet(client, key);
const height = async () => Number((await client.getChainTip()).blockHeight);
const players = programs ? Array.from({ length: programs }, () => fork(import.meta.filename)) : [];
const counts = players.map(() => [0, 0]);
for (const [i, player] of players.entries()) {
  const seeds = Array.from({ length: WALLETS }, () => randomBytes(32));
  await Promise.all(seeds.map((seed) => fund(owner, openWallet(client, Ed25519Signer.fromSeed(seed)).account.address, 100_000n * TOKEN)));
  player.on("message", (now) => (counts[i] = now as number[]));
  player.send(seeds.map((seed) => seed.toString("hex")));
}
await sleep(3000);
const sum = (n: number) => counts.reduce((all, one) => all + one[n]!, 0);
const [began, first, ran] = [performance.now(), await height(), sum(0)];
/** How long each new height was waited for, in ms. */
const gaps: number[] = [];
let [last, at, said] = [first, began, began];
while (performance.now() - began < seconds * 1000) {
  const now = await height();
  const time = performance.now();
  if (now > last) {
    gaps.push(time - at);
    [last, at] = [now, time];
  }
  if (time - said > 60_000) {
    said = time;
    console.log(`${((time - began) / 1000).toFixed(0)} s: ${logs()}, ${sum(0) - ran} calls`);
  }
  await sleep(1);
}
const spent = (performance.now() - began) / 1000;
const slow = (ms: number) => gaps.filter((gap) => gap > ms).length;
gaps.sort((a, b) => a - b);
const part = (q: number) => gaps[Math.floor(q * (gaps.length - 1))]!.toFixed(1);
console.log(`${((last - first) / spent).toFixed(1)} blocks a second, ${((sum(0) - ran) / spent).toFixed(0)} calls a second, ${sum(1)} failed`);
console.log(`between blocks: median ${part(0.5)} ms, p99 ${part(0.99)}, p99.9 ${part(0.999)}, worst ${part(1)}; over 50 ms ${slow(50)}, over 200 ms ${slow(200)}`);
for (const player of players) player.kill();
await node.stop();
console.log(`stopped: ${logs()}`);
const next = await start();
console.log(`started again in ${next.took} s: ${logs()}`);
await next.node.stop();
process.exit();
