// The stock engine and our own take turns on one session's folder, as its operator may let them.
// Runs where FLYBY_ENGINE names our own.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";
import { connect, gas, openWallet, TOKEN } from "@flyby/sdk";
import type * as Node from "../src/node.ts";

const OURS = process.env.FLYBY_ENGINE;
/** More than our engine looks at when it starts. */
const RECORDS = 1100;

test("the stock engine and ours take turns on one folder, and each reads all that the other wrote", { skip: !OURS && "FLYBY_ENGINE is not set", timeout: 280_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-engines-"));
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  let node: Awaited<ReturnType<typeof Node.startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    process.env.FLYBY_ENGINE = OURS;
    rmSync(dir, { recursive: true, force: true });
  });
  const known = new Map<string, string>();
  let tip = 0n;

  const turn = async (engine: "stock" | "ours", { until = 0, calls = 0, killed = false } = {}) => {
    if (engine === "ours") process.env.FLYBY_ENGINE = OURS;
    else delete process.env.FLYBY_ENGINE;
    // It looks for its engine once, when it is loaded.
    const { startNode }: typeof Node = await import(`../src/node.ts?${engine}`);
    node = await startNode({ dir, operator: toBase58(signer.publicKey.ed25519), port: 9695, blockMs: 10 });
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
