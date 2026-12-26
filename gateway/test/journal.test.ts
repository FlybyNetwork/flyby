import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { calldata, contractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { HttpTransport } from "@thruputchain/client/transport";
import { connect, gas, openWallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { askAll, type Block, Journal } from "../src/journal.ts";
import { runAgain, whole } from "../src/member.ts";
import { startNode } from "../src/node.ts";

/** Two engines, the first with a journal, that make a block only when told to. */
async function engines(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  const key = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
  const operator = toBase58(key.publicKey.ed25519);
  for (const name of ["first", "second"]) mkdirSync(join(root, name));
  const first = await startNode({ dir: join(root, "first"), operator, port: 9670 });
  const second = await startNode({ dir: join(root, "second"), operator, port: 9672 });
  const journal = new Journal(join(root, "journal.db"), first.url);
  const kept = new DatabaseSync(join(root, "journal.db"));
  t.after(async () => {
    kept.close();
    await journal.close();
    await Promise.all([first.stop(), second.stop()]);
    rmSync(root, { recursive: true, force: true });
  });

  const client = await connect(first.url, { fetch: journal.fetch });
  const from = Number((await client.getChainTip()).blockHeight);
  const wallet = openWallet(client, key);
  const rows = kept.prepare("SELECT count(*) AS n FROM signature");
  const signed = () => (rows.get() as { n: number }).n;
  /** They fail, there being no such contract, which is all the same for this. */
  const nowhere = contractAddress(new Uint8Array(32).fill(9));
  async function send(count: number, bytes: number) {
    const all = signed() + count;
    const sent: Promise<unknown>[] = [];
    for (let i = 0; i < count; i++) {
      const push = FlybyFeed.v0_1.push.invocation(nowhere, gas(), { price: BigInt(all - i), seen: 0n, until: 0n });
      const invocation = bytes ? { ...push, calldata: calldata(new Uint8Array(bytes).fill(i)) } : push;
      sent.push(wallet.execute({ invocation, gasLimit: gas(), expiryBlocks: 100n }));
    }
    await Promise.allSettled(sent);
    assert.equal(signed(), all);
    await sleep(500);
  }
  let time = BigInt(Date.now()) * 1_000_000n;
  async function make(count: number) {
    const call = () => ["dev_produceBlock", { blockTimepoint: String(++time) }] as [string, object];
    for (const { error } of await askAll(first.url, Array.from({ length: count }, call))) assert.equal(error, undefined);
  }
  return { second, journal, kept, from, send, make };
}

test("the client hears from the engine through the journal what it would by itself", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  const engine = createServer((asked, answer) => {
    if (asked.url === "/down") return void answer.writeHead(503).end("busy");
    if (asked.url === "/silent") return;
    if (asked.url === "/odd") return void answer.end("no JSON");
    asked.on("data", (body) => answer.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: { blockHeight: "7" } })));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  const url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  const journal = new Journal(join(dir, "journal.db"), url);
  t.after(async () => {
    engine.close();
    engine.closeAllConnections();
    await journal.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ask = async (at: string, fetch?: typeof journal.fetch, signal?: AbortSignal) => {
    const transport = new HttpTransport(at, { fetch });
    return transport.request("getChainTip", {}, { signal }).catch((e) => `${e.name} ${e.code} ${e.context?.status} ${e.context?.statusText}`);
  };
  for (const at of [url, `${url}/down`, `${url}/odd`, "http://127.0.0.1:1"]) assert.deepEqual(await ask(at, journal.fetch), await ask(at), at);
  assert.deepEqual(await ask(url, journal.fetch), { blockHeight: "7" });
  const left = () => AbortSignal.timeout(100);
  assert.equal(await ask(`${url}/silent`, journal.fetch, left()), await ask(`${url}/silent`, undefined, left()));
});

// The engine takes 1000 requests at once, and answers with 10 MB at most.
for (const [what, count, bytes] of [["more calls", 1100, 0], ["longer calls", 30, 400_000]] as const)
  test(`a block with ${what} than fit one request can be read and run again`, async (t) => {
    const { second, journal, kept, from, send, make } = await engines(t);
    await send(count, bytes);
    await make(3);
    // It is told once the block after it is there too.
    let blocks: Block[] = [];
    for (let i = 0; i < 600 && !blocks.length; i++) {
      await sleep(50);
      blocks = await journal.blocks(from + 1, 1);
    }
    assert.equal(blocks[0]!.more === undefined, !bytes, "all of it fit one answer");
    blocks = await whole(blocks, (height, call) => journal.blocks(height, 1, call));
    assert.equal(blocks[0]!.calls.length, count);
    await runAgain(await connect(second.url), second.url, blocks);

    // Better no answer than a call without its signature, for which a member would blame the operator.
    kept.exec("DELETE FROM signature WHERE call = (SELECT call FROM signature LIMIT 1)");
    await assert.rejects(async () => whole(await journal.blocks(from + 1, 1), (height, call) => journal.blocks(height, 1, call)), /The signature of \w+ is lost/);
  });

test("a call of our own whose connection breaks is not sent again, while a question is asked again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  const asked: string[] = [];
  const says: Record<string, object> = {
    getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "faucet_requestAirdrop"] },
    getNetworkInfo: { networkHash: "1".repeat(32) },
    getChainTip: { blockHeight: "1000", blockHash: "1".repeat(32) },
  };
  let breaks = "";
  const engine = createServer(async (req, res) => {
    const { id, method } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    asked.push(method);
    if (method === breaks) return req.socket.resetAndDestroy();
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: says[method] }));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  const url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  const journal = new Journal(join(dir, "journal.db"), url);
  t.after(async () => {
    engine.close();
    await journal.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = await connect(url, { fetch: journal.fetch });
  const wallet = openWallet(client, Ed25519Signer.fromSeed(Buffer.alloc(32, 7)));
  const push = FlybyFeed.v0_1.push.invocation(contractAddress(new Uint8Array(32).fill(9)), gas(), { price: 1n, seen: 0n, until: 0n });
  breaks = "sendTransaction";
  await assert.rejects(wallet.execute({ invocation: push, gasLimit: gas(), expiryBlocks: 100n }));
  assert.equal(asked.filter((method) => method === breaks).length, 1);
  assert.equal(journal.sent, 1);
  await client.getChainTip();
  [breaks, asked.length] = ["getChainTip", 0];
  await assert.rejects(client.getChainTip());
  assert.deepEqual(asked, ["getChainTip", "getChainTip"]);
});

test("signatures are kept again once the disk takes them again", async (t) => {
  const { kept, send } = await engines(t);
  kept.exec("CREATE TRIGGER no BEFORE INSERT ON signature BEGIN SELECT RAISE(ABORT, 'no room'); END");
  await assert.rejects(send(1, 0));
  kept.exec("DROP TRIGGER no");
  await send(1, 0);
});

test("blocks too long for one answer come in the next, none left out", async (t) => {
  const { second, journal, from, send, make } = await engines(t);
  const calls = [1, 9, 1, 5, 5, 1];
  for (const count of calls) {
    await send(count, count > 1 ? 400_000 : 0);
    await make(1);
  }
  await make(2);
  const read: Block[] = [];
  const answers: number[] = [];
  for (let i = 0; i < 600 && read.length < calls.length; i++) {
    const ask = (height: number, call?: number) => journal.blocks(height, calls.length - read.length, call);
    const blocks = await whole(await ask(from + 1 + read.length), ask);
    if (blocks.length) answers.push(blocks.length);
    else await sleep(50);
    read.push(...blocks);
  }
  assert.deepEqual(read.map((b) => b.height), calls.map((_, i) => from + 1 + i));
  assert.deepEqual(read.map((b) => b.calls.length), calls);
  assert(answers.length > 1, "all of it fit one answer");
  await runAgain(await connect(second.url), second.url, read);
});
