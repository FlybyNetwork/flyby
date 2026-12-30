// The stock engine and our own take turns on one session's folder, as its operator may let them.
// Runs where FLYBY_ENGINE names our own.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";
import { connect, deploy, gas, openWallet, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { engineCode } from "../src/artifacts.ts";
import { type Block, Journal } from "../src/journal.ts";
import { runAgain, whole } from "../src/member.ts";
import { findEngine } from "../src/install.ts";
import { type NodeOptions, startNode } from "../src/node.ts";
import { Race } from "./race/race.ts";

const OURS = process.env.FLYBY_ENGINE;
type Engine = "stock" | "ours";
/** Starts a node on this engine, as it looks for one at each start. */
async function start(engine: Engine, options: NodeOptions) {
  delete process.env.FLYBY_ENGINE;
  const folder = engine === "ours" ? OURS : (await findEngine(true))?.folder;
  assert(folder, "`npm start -- --release` first: it gets Thruput's release");
  process.env.FLYBY_ENGINE = folder;
  return startNode(options);
}
/** More than our engine looks at when it starts. */
const RECORDS = 1100;

test("the stock engine and ours take turns on one folder, and each reads all that the other wrote", { skip: !OURS && "FLYBY_ENGINE is not set", timeout: 280_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-engines-"));
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    process.env.FLYBY_ENGINE = OURS;
    rmSync(dir, { recursive: true, force: true });
  });
  const known = new Map<string, string>();
  let tip = 0n;

  const turn = async (engine: Engine, { until = 0, calls = 0, killed = false } = {}) => {
    node = await start(engine, { dir, operator: toBase58(signer.publicKey.ed25519), port: 9695, blockMs: 10 });
    assert.equal(node.onDemand, engine === "ours", "that is the other engine");
    const client = await connect(node.url), wallet = openWallet(client, signer);
    const ask = async (method: string, params: object) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
      const answer = await (await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body })).json();
      assert(!answer.error, `${method}: ${JSON.stringify(answer.error)}`);
      return JSON.stringify(answer.result);
    };
    const height = async () => (await client.getChainTip()).blockHeight;
    const holds = async (receiver: ContractAddress) => (await client.getBalance({ address: receiver })).rawBalance;

    for (const end = Date.now() + 20_000; (await height()) < tip && Date.now() < end; ) await sleep(20);
    assert((await height()) >= tip, "blocks that were read before are gone");
    for (const [what, was] of known) {
      const [method, params] = JSON.parse(what);
      assert.equal(await ask(method, params), was, `${engine} reads ${what} differently`);
    }
    for (const [receiver, amount] of paid) assert.equal(await holds(receiver), amount);

    for (let i = 0; i < 20; i++) {
      const receiver = new Uint8Array(randomBytes(32)) as ContractAddress, amount = TOKEN * BigInt(i + 1);
      const { receipt } = await wallet.executeAndWait({ invocation: ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount }), gasLimit: gas(50_000_000n) });
      paid.push([receiver, await holds(receiver)]);
      assert(paid.at(-1)![1] > 0n);
      for (const [method, params] of [["getTransactionReceipt", { transactionHash: toBase58(receipt.transactionHash) }], ["getBlockByHeight", { blockHeight: String(receipt.blockHeight) }]] as const)
        known.set(JSON.stringify([method, params]), await ask(method, params));
    }
    const many = { invocation: ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver: wallet.account.address, amount: 0n }), gasLimit: gas(50_000_000n) };
    for (let left = calls; left > 0; left -= 200) await Promise.all(Array.from({ length: 200 }, () => wallet.executeAndWait(many)));
    if (calls) console.log(`${calls} calls, at block ${await height()}\n${execFileSync("sh", ["-c", `find ${dir} -type f | xargs ls -la | awk '{print $5, $9}' | sort -n | tail -12`], { encoding: "utf8" })}`);
    while ((await height()) < until) await sleep(100);
    tip = await height();
    if (killed) for (const pid of execFileSync("pgrep", ["-f", "--", dir], { encoding: "utf8" }).trim().split("\n")) process.kill(Number(pid), "SIGKILL");
    else await node.stop();
    node = undefined;
  };
  const paid: [ContractAddress, bigint][] = [];

  await turn("stock", { until: RECORDS });
  await turn("ours", { killed: true });
  await turn("stock");
  await turn("ours", { calls: 20_000 });
  await turn("stock", { killed: true });
  await turn("ours");
  await turn("stock");
});

// A council member may run either, and signs only if each block comes out the same.
for (const [made, again] of [["ours", "stock"], ["stock", "ours"]] as const)
  test(`blocks that ${made} made come out the same on ${again}`, { skip: !OURS && "FLYBY_ENGINE is not set", timeout: 280_000 }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "flyby-agree-")), ends: (() => unknown)[] = [];
    t.after(async () => {
      for (const end of ends.reverse()) await end();
      process.env.FLYBY_ENGINE = OURS;
      rmSync(root, { recursive: true, force: true });
    });
    const signer = Ed25519Signer.fromSeed(Buffer.alloc(32, 7)), operator = toBase58(signer.publicKey.ed25519);
    const begin = async (engine: Engine, port: number, blockMs?: number) => {
      const dir = join(root, engine);
      mkdirSync(dir);
      const node = await start(engine, { dir, operator, port, blockMs });
      ends.push(node.stop);
      return node;
    };
    const first = await begin(made, 9752, 10), second = await begin(again, 9754);
    const journal = new Journal(join(root, "journal.db"), first.url);
    ends.push(() => journal.close());

    const client = await connect(first.url, { fetch: journal.fetch }), wallet = openWallet(client, signer);
    const copy = await connect(second.url), from = Number((await copy.getChainTip()).blockHeight);
    const feed = await deploy(wallet, engineCode("flyby_feed"), 10n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }));
    const until = 2n ** 64n - 1n;
    for (let round = 0; round < 10; round++)
      await Promise.allSettled(Array.from({ length: 40 }, (_, i) => wallet.executeAndWait({
        gasLimit: gas(50_000_000n),
        // Money that moves, a record that all of them change, and calls that are refused.
        invocation: i % 4 === 0
          ? FlybyFeed.v0_1.push.invocation(feed, gas(), { price: BigInt(i), seen: 0n, until })
          : ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(50_000_000n), { receiver: new Uint8Array(randomBytes(32)) as ContractAddress, amount: i % 7 ? TOKEN : 2n ** 100n }),
      })));
    const tip = Number((await client.getChainTip()).blockHeight), blocks: Block[] = [];
    const ask = (height: number, call?: number) => journal.blocks(height, tip - height, call);
    for (const end = Date.now() + 30_000; from + blocks.length + 1 < tip && Date.now() < end; ) blocks.push(...(await whole(await ask(from + 1 + blocks.length), ask)));
    assert.equal(blocks.length, tip - 1 - from);
    const calls = blocks.reduce((sum, block) => sum + block.calls.length, 0);
    assert(calls > 300, `${calls} calls in ${blocks.length} blocks`);
    await runAgain(copy, second.url, blocks);
    // And it would tell if one did not.
    const other = { ...blocks.at(-1)!, eventsHash: blocks[0]!.eventsHash === blocks.at(-1)!.eventsHash ? "" : blocks[0]!.eventsHash };
    await assert.rejects(runAgain(copy, second.url, [other], tip), /came out differently/);
  });

test("a contract can't see which of two calls in a block came first, as another engine would see it otherwise", { skip: !OURS && "FLYBY_ENGINE is not set", timeout: 280_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-race-")), ends: (() => unknown)[] = [];
  t.after(async () => {
    for (const end of ends.reverse()) await end();
    rmSync(root, { recursive: true, force: true });
  });
  const signer = Ed25519Signer.fromSeed(Buffer.alloc(32, 7)), operator = toBase58(signer.publicKey.ed25519);
  const begin = async (name: string, port: number, blockMs?: number) => {
    mkdirSync(join(root, name));
    const node = await start("ours", { dir: join(root, name), operator, port, blockMs });
    ends.push(node.stop);
    return node;
  };
  const first = await begin("first", 9756, 50), second = await begin("second", 9758);
  const journal = new Journal(join(root, "journal.db"), first.url);
  ends.push(() => journal.close());
  const client = await connect(first.url, { fetch: journal.fetch }), wallet = openWallet(client, signer);
  const copy = await connect(second.url), from = Number((await copy.getChainTip()).blockHeight);
  // Built from the folder beside it, with `thruput build --package race --bindings ts`.
  const race = await deploy(wallet, readFileSync(new URL("race/race.rv32a", import.meta.url)), 10n * TOKEN);
  let lane = 0n;
  for (let round = 0; round < 10; round++) {
    const lanes = Array.from({ length: 50 }, () => lane++);
    await Promise.allSettled([Race.v0_1.put, Race.v0_1.take].flatMap((call) => lanes.map((lane) =>
      wallet.executeAndWait({ gasLimit: gas(50_000_000n), invocation: call.invocation(race, gas(), { lane }) }))));
  }
  const tip = Number((await client.getChainTip()).blockHeight), blocks: Block[] = [];
  const ask = (height: number, call?: number) => journal.blocks(height, tip - height, call);
  for (const end = Date.now() + 30_000; from + blocks.length + 1 < tip && Date.now() < end; ) blocks.push(...(await whole(await ask(from + 1 + blocks.length), ask)));
  assert(Math.max(...blocks.map((block) => block.calls.length)) >= 50, "no block had many of them");
  await runAgain(copy, second.url, blocks);
});
