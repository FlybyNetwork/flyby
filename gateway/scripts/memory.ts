// Fills an engine until it stops, and tells how large the files of its memory were.
// Usage: ENGINE_MEMORY=1G node scripts/memory.ts [seconds] [code|entries]

import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { connect, deploy, fund, gas, openWallet, run, TOKEN } from "@flyby/sdk";
import { FlybyTasks } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { engineCode } from "../src/artifacts.ts";
import { startNode } from "../src/node.ts";

const seconds = Number(process.argv[2] ?? 60);
const what = process.argv[3] ?? "code";
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
let gone = "";
const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9613, blockMs: 50, onExit: (log) => (gone = log) });
const client = await connect(node.url);
const me = openWallet(client, key);
const code = engineCode("tapline");
// The text of an error. No two codes may be alike, as the engine keeps the same one once.
const text = code.indexOf("AlreadyInitialized");
const another = () => {
  const copy = Buffer.from(code);
  copy.write(randomBytes(4).toString("hex"), text, "latin1");
  return copy;
};
const wallets = Array.from({ length: 40 }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
for (const wallet of wallets) await fund(me, wallet.account.address, 100_000n * TOKEN);
const files = () => readdirSync(join(dir, "chain/ramdb")).map((name) => {
  const { size, mtimeMs } = statSync(join(dir, "chain/ramdb", name));
  return `${name} ${(size / 1e6).toFixed(1)} MB ${((Date.now() - mtimeMs) / 1000).toFixed(0)} s old`;
});
const tasks = await deploy(me, engineCode("flyby_tasks"), 1_000_000n * TOKEN);
let tag = 0n;
let [stored, count, failed] = [0, 0, 0];
const began = performance.now();
const past = () => (performance.now() - began) / 1000;
const show = () => console.log(`${past().toFixed(0)} s: ${count} stored, ${(stored / 1e6).toFixed(0)} MB of code, ${failed} failed; ${files().join(", ")}`);
const showing = setInterval(show, 5000);
await Promise.all(wallets.map(async (wallet) => {
  while (past() < seconds && !gone) {
    try {
      if (what === "code") {
        await deploy(wallet, another(), TOKEN);
        stored += code.length;
      } else await Promise.all(Array.from({ length: 8 }, () => run(wallet, FlybyTasks.v0_1.schedule.invocation(tasks, gas(), { tag: tag++, everyMs: 4_000_000_000n, times: 1n })))).then(() => (count += 7));
      count++;
    } catch (e) {
      if (!failed++) console.dir(e, { depth: 9 });
    }
  }
}));
clearInterval(showing);
show();
if (gone) console.log(`The engine stopped: ${gone.slice(-600)}`);
await node.stop();
rmSync(dir, { recursive: true, force: true });
process.exit();
