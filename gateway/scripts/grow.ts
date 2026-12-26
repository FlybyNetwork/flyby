// Keeps an engine at work and tells what its memory grows by with each block and call. On Linux.
// Usage: node scripts/grow.ts [seconds] [wallets]

import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { connect, fund, openWallet, TOKEN } from "@flyby/sdk";
import { ENGINE_MEMORY, startNode } from "../src/node.ts";
import { bytesOf, usedOf } from "../src/space.ts";

const seconds = Number(process.argv[2] ?? 120);
const many = Number(process.argv[3] ?? 8);
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9614, blockMs: 50 });
const client = await connect(node.url);
const me = openWallet(client, key);
const wallets = Array.from({ length: many }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
for (const wallet of wallets) await fund(me, wallet.account.address, 1_000_000n * TOKEN);

const pid = readFileSync(join(dir, "chain", "hog-devnode.pid"), "utf8").trim();
let calls = 0;
async function look() {
  const anon = Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]) * 1024;
  const db = usedOf(readFileSync(`/proc/${pid}/smaps`, "utf8"), bytesOf(ENGINE_MEMORY)) ?? 0;
  return { blocks: Number((await client.getChainTip()).blockHeight), calls, db, rest: anon - db };
}

const ends = performance.now() + seconds * 1000;
const work = wallets.map(async (wallet) => {
  while (performance.now() < ends) {
    await fund(wallet, me.account.address, 1n);
    calls++;
  }
});
// The first seconds fill caches that grow no further.
let before = await look();
while (performance.now() < ends) {
  await sleep(Math.min(15_000, Math.max(100, ends - performance.now())));
  const now = await look();
  const per = (what: "db" | "rest", by: "blocks" | "calls") => Math.round((now[what] - before[what]) / Math.max(1, now[by] - before[by]));
  console.log(`${now.blocks} blocks, ${now.calls} calls: ${(now.db / 1e6).toFixed(0)} MB of state, ${(now.rest / 1e6).toFixed(0)} MB beside it; since the last line ${per("db", "blocks")} and ${per("rest", "blocks")} bytes a block, ${per("rest", "calls")} a call`);
  before = now;
}
await Promise.all(work);
await node.stop();
rmSync(dir, { recursive: true, force: true });
process.exit();
