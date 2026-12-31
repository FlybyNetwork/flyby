import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { StrKey } from "@stellar/stellar-sdk";
import { calldata, contractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { HttpTransport } from "@thruputchain/client/transport";
import { connect, gas, NETWORKS, openHub, openWallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { askAll, type Block, Journal } from "../src/journal.ts";
import { checkOrder, MOST_CALL, runAgain, startMember, whole } from "../src/member.ts";
import { KEEP_FROM } from "../src/newest.ts";
import { startNode } from "../src/node.ts";
import { type Compared, ENDS, verdict } from "../src/verdict.ts";
import { OnStellar, witness } from "../src/witness.ts";
import { joined } from "./joined.ts";
import { registered } from "./registered.ts";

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

test("a read of our own that a new block breaks off is asked again, and a call is not", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  const refused = { error: { code: -32602, message: "invalid params: simulation refused: SyscallErrorCode::kSyscallErrorCodeInvalidSyscallInput" } };
  let asked = 0;
  const engine = createServer(async (request, answer) => {
    const { id } = JSON.parse(await text(request));
    answer.end(JSON.stringify({ jsonrpc: "2.0", id, ...(++asked % 4 ? refused : { result: "read" }) }));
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
  const ask = (method: string) => new HttpTransport(url, { fetch: journal.fetch }).request(method, {}).catch((e) => e.message);
  assert.equal(await ask("simulateInvocation"), "read");
  assert.equal(asked, 4);
  assert.match(await ask("getChainTip") as string, /simulation refused/);
  assert.equal(asked, 5);
});

test("whoever keeps the signatures is told once that nothing can keep them any more, and not at a stop", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const told: unknown[] = [];
  const open = (name: string) => new Journal(join(dir, name), "http://127.0.0.1:1", (why) => told.push(why));
  await open("sound.db").close();
  assert.deepEqual(told, []);
  // The journal can read this table, but its thread can't write to it, and ends.
  const other = new DatabaseSync(join(dir, "broken.db"));
  other.exec("CREATE TABLE signature (call, signature, more)");
  other.close();
  const broken = open("broken.db");
  for (let i = 0; i < 3000 && !told.length; i++) await sleep(10);
  await sleep(100);
  assert.equal(told.length, 1);
  assert.match(String(told[0]), /3 columns/);
  await broken.close();
});

test("a journal that takes no more signatures is told of after a minute, and one on a full disk isn't", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const told: unknown[] = [];
  const journal = new Journal(join(dir, "journal.db"), "http://127.0.0.1:1", (why) => told.push(why));
  t.after(async () => {
    await journal.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const other = new DatabaseSync(join(dir, "journal.db"));
  t.after(() => other.close());
  let body = "";
  const client = await connect("http://127.0.0.1:1", { fetch: async (_, request) => {
    const { id, method } = JSON.parse(body = String(request!.body));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: SAYS[method] }), { status: method === "sendTransaction" ? 500 : 200 });
  } });
  await assert.rejects(openWallet(client, Ed25519Signer.fromSeed(Buffer.alloc(32, 7))).execute({ invocation: push(), gasLimit: gas(), expiryBlocks: 100n }));
  assert.match(body, /sendTransaction/);
  /** What comes of a call. Nothing listens there, so one whose signature was kept fails later. */
  const send = () => journal.fetch("http://127.0.0.1:1", { body }).then(() => "", (e) => String(e));
  assert.doesNotMatch(await send(), /could not be kept/);
  other.exec("CREATE TRIGGER full BEFORE INSERT ON signature BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
  for (now of [1000, 200_000]) assert.match(await send(), /could not be kept: .*is full/);
  other.exec("DROP TRIGGER full; ALTER TABLE signature RENAME TO gone");
  for (now of [300_000, 359_000]) assert.match(await send(), /could not be kept: .*no such table/);
  assert.deepEqual(told, []);
  // It worked again meanwhile.
  other.exec("ALTER TABLE gone RENAME TO signature");
  now = 360_000;
  assert.doesNotMatch(await send(), /could not be kept/);
  other.exec("ALTER TABLE signature RENAME TO gone");
  const fails = async (from: number, count: number) => {
    for (now = from; now < from + count; now++) assert.match(await send(), /could not be kept: .*no such table/);
  };
  // Two single ones far apart are not yet a broken file, and nor are many at once.
  await fails(400_000, 1);
  await fails(500_000, 1);
  assert.deepEqual(told, []);
  other.exec("ALTER TABLE gone RENAME TO signature");
  assert.doesNotMatch(await send(), /could not be kept/);
  other.exec("ALTER TABLE signature RENAME TO gone");
  await fails(600_000, 20);
  assert.deepEqual(told, []);
  await fails(660_000, 3);
  assert.equal(told.length, 1);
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

const SAYS: Record<string, object> = {
  getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "faucet_requestAirdrop"] },
  getNetworkInfo: { networkHash: "1".repeat(32) },
  getChainTip: { blockHeight: "1000", blockHash: "1".repeat(32) },
};
const push = () => FlybyFeed.v0_1.push.invocation(contractAddress(new Uint8Array(32).fill(9)), gas(), { price: 1n, seen: 0n, until: 0n });

test("a call of our own whose connection breaks is not sent again, while a question is asked again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-journal-"));
  const asked: string[] = [];
  let breaks = "";
  const engine = createServer(async (req, res) => {
    const { id, method } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    asked.push(method);
    if (method === breaks) return req.socket.resetAndDestroy();
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: SAYS[method] }));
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
  breaks = "sendTransaction";
  await assert.rejects(wallet.execute({ invocation: push(), gasLimit: gas(), expiryBlocks: 100n }));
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

test("the signatures of old blocks go, and of no others", async (t) => {
  const { kept, journal, from, send, make } = await engines(t);
  const count = () => (kept.prepare("SELECT count(*) AS n FROM signature").get() as { n: number }).n;
  // More blocks than it asks about at once, with calls on either side.
  for (const [calls, blocks] of [[3, 2], [120, 110], [4, 1], [2, 1]] as const) {
    await send(calls, 0);
    await make(blocks);
  }
  await make(2);
  while ((await journal.blocks(from + 114, 1)).length < 1) await sleep(50);
  assert.equal(count(), 129);
  await journal.forget(from + 1, from + 114);
  assert.equal(count(), 2);
  assert.equal((await journal.blocks(from + 114, 1))[0]!.calls.length, 2);
  // As after a stop in the middle.
  await journal.forget(from + 1, from + 114);
  assert.equal(count(), 2);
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

test("no block makes an answer longer than a member reads", async (t) => {
  // In the order of the block, small ones first: what is read at once must not grow with them.
  const calls = [...Array(12).fill(100), ...Array(60).fill(999_000), ...Array(30).fill(100)].map((size, i) => ({ transactionHash: toBase58(new Uint8Array(32).fill(i + 1)), transactionXdr: `${i}:`.padEnd(size, "a") }));
  const answers: Record<string, (params: any) => object> = {
    getChainTip: () => ({ blockHeight: "3" }),
    getBlockByHeight: ({ blockHeight }) => ({ blockHeight, blockTimepoint: "1", txsHash: "t", eventsHash: "e", storageHash: "s" }),
    getTransactionsByBlock: ({ blockHeight }) => ({ transactions: blockHeight === "1" ? calls : [] }),
    getTransactionInput: ({ transactionHash }) => calls.find((c) => c.transactionHash === transactionHash)!,
  };
  const engine = createServer(async (request, response) => {
    response.end(JSON.stringify(JSON.parse(await text(request)).map(({ id, method, params }: any) => ({ jsonrpc: "2.0", id, result: answers[method]!(params) }))));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  const root = mkdtempSync(join(tmpdir(), "flyby-long-"));
  const journal = new Journal(join(root, "journal.db"), `http://127.0.0.1:${(engine.address() as AddressInfo).port}`);
  t.after(async () => {
    await journal.close();
    engine.close();
    engine.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  });
  let longest = 0;
  const ask = async (height: number, call?: number) => {
    const blocks = await journal.blocks(height, 2, call);
    longest = Math.max(longest, JSON.stringify(blocks).length);
    return blocks;
  };
  const [first] = await whole(await ask(1), ask);
  assert.deepEqual(first!.calls, calls.map((c) => c.transactionXdr));
  assert(longest < 5_100_000, `an answer had ${longest} characters`);
});

test("Ctrl-C before a new block came keeps what the engine has, on a slow line too", { timeout: 280_000 }, async (t) => {
  const { chains: [first], hub, is, options: { session, dir, port } } = await address(t);
  await first!.make(Date.now() - 3_600_000, 400, 1000);
  const answer = registered(hub);
  const stellar = createServer(async (request, response) => void response.end(JSON.stringify(answer(await text(request))))).listen(0, "127.0.0.1");
  await once(stellar, "listening");
  t.after(() => void stellar.close());
  let said = "";
  /** Runs it until it asks for blocks from `from` on or later, and stops it as a terminal does. */
  const run = async (from: number) => {
    [is.asked, is.from] = [0, 0];
    const child = spawn(process.execPath, [join(import.meta.dirname, "../src/witness-main.ts"), "--session", session, "--to", "4000", "--dir", dir,
      "--port", String(port), "--rpc", `http://127.0.0.1:${(stellar.address() as AddressInfo).port}`], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    for (const from of [child.stdout, child.stderr]) from.on("data", (part) => (said += part));
    const ended = once(child, "exit");
    // A slow disk may take long for all of them, but not for the next ones.
    for (let i = 0, last = 0; !is.asked || is.from < from; i++) {
      if (is.from > last) [i, last] = [0, is.from];
      assert(i < 600 && child.exitCode === null, `it asked from ${is.from}`);
      await sleep(50);
    }
    process.kill(-child.pid!, "SIGINT");
    assert.deepEqual(await ended, [ENDS.unchecked, null]);
    return is.first;
  };
  await run(390);
  [is.lagMs, is.statusLagMs] = [10_000, 500];
  const had = await run(2);
  assert(had > 300, `it goes on from ${had}. It said:\n${said}`);
  [is.lagMs, is.statusLagMs] = [0, 0];
  assert.equal(await run(2), had);
});

test("an engine that was ended keeps its blocks for one more start, and for no other if no block came of that", { timeout: 280_000 }, async (t) => {
  const { chains: [first], is, options } = await address(t);
  await first!.make(Date.now() - 3_600_000, 500, 1000);
  const { dir } = options;
  /** What its memory says of the starts that failed, after a change of it to `to`. */
  const failed = (to?: object) => {
    const db = new DatabaseSync(join(dir, "seen.db"));
    if (to) db.prepare("INSERT OR REPLACE INTO note VALUES ('failed', ?)").run(JSON.stringify(to));
    const note = db.prepare("SELECT value FROM note WHERE name = 'failed'").get()?.value as string | undefined;
    db.close();
    return JSON.parse(note ?? "null");
  };
  /** Called when a member is about to have its next blocks made. */
  let atBlocks = () => {};
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", (...asked: Parameters<typeof fetch>) => {
    if (String(asked[1]?.body).includes("dev_produceBlock")) atBlocks();
    return fetch(...asked);
  });
  /** Tells the processes of its engine that match `what`. */
  const tell = (what: string, signal: NodeJS.Signals) => {
    const pids = execFileSync("pgrep", ["-f", "--", `${what}--data-dir ${dir}/engine/chain( |$)`], { encoding: "utf8" });
    pids.trim().split("\n").forEach((pid) => process.kill(Number(pid), signal));
  };
  const [CORE, OUTER] = ["/hog-devnode --listen.*", "/thruput .*"];
  /** Runs a member until it is as far as `until` says. Gives the block that it went on from, and why it ended if its engine did. */
  const run = async (until: () => boolean, end?: "killed" | "killed as it hangs" | "Ctrl-C in a block" | "core killed in a block") => {
    [is.asked, is.from] = [0, 0];
    let why = "", noted: unknown, isInBlock = false;
    // The program ends right then.
    const onExit = (is: string) => {
      if (!why) [why, noted] = [is, failed()];
    };
    if (end?.endsWith("in a block")) atBlocks = () => {
      if (!until()) return;
      // Without its core the engine can't get on with the block, however long the signal takes.
      tell(CORE, "SIGSTOP");
      [atBlocks, isInBlock] = [() => {}, true];
    };
    const member = await startMember({ ...options, host: "127.0.0.1", isWitness: true, tip: () => 500, report: () => {}, onExit });
    const wait = async (isSo: () => unknown) => {
      for (let i = 0; !isSo(); i++) {
        assert(i < 9000, `it asked from ${is.from}`);
        await sleep(10);
      }
    };
    await wait(end?.endsWith("in a block") ? () => isInBlock : until);
    if (end) {
      if (end === "killed as it hangs") {
        tell("", "SIGSTOP");
        // It has them once it asks for the ones after.
        await wait(() => is.asked > 1);
      }
      if (end !== "killed") await sleep(500);
      if (end === "Ctrl-C in a block") tell(OUTER, "SIGINT");
      else tell(end === "core killed in a block" ? CORE : "", "SIGKILL");
      await wait(() => why);
      if (end === "Ctrl-C in a block") tell(CORE, "SIGCONT");
      assert(noted, `it wasn't noted that it ended: ${why}`);
    }
    await member.stop();
    return { from: is.first, why };
  };
  // Ctrl-C can reach the engine first, in the middle of a block.
  const { why } = await run(() => is.from > 200, "Ctrl-C in a block");
  // Its core can die there too.
  const { from: next } = await run(() => is.asked > 0, "core killed in a block");
  assert(next > 100, `it goes on from ${next}, as ${why}`);
  assert.equal((await run(() => is.asked > 0, "core killed in a block")).from, next);
  assert.equal((await run(() => is.from > 200)).from, 1);
  const { from } = await run(() => is.from > 400, "killed");
  assert(from > 100, `it goes on from ${from}, as ${why}`);
  // It ends before its first block, with a start in between that nothing ended.
  is.lagMs = 2000;
  const { from: had } = await run(() => is.asked > 0, "killed");
  assert(had > 300, `it goes on from ${had}`);
  assert.equal((await run(() => is.asked > 0)).from, had);
  // What it was given just before that may have come garbled, and then comes right.
  is.wrong = had + 5;
  assert.equal((await run(() => is.asked > 0, "killed as it hangs")).from, had);
  [is.wrong, is.lagMs] = [0, 0];
  // A failed start whose height nobody knew counts no more once a block came right.
  failed({ times: 1, height: Number.MAX_SAFE_INTEGER });
  assert.equal((await run(() => is.asked > 4 && !failed())).from, had);
  is.lagMs = 2000;
  const { from: last } = await run(() => is.asked > 0);
  assert(last > 500, `it goes on from ${last}`);
  // And twice in a row.
  assert.equal((await run(() => is.asked > 0, "killed")).from, last);
  assert.equal((await run(() => is.asked > 0, "killed")).from, last);
  assert.equal((await run(() => is.asked > 0)).from, 1);
});

test("blocks that an engine made again after a power cut are compared, also if the start that made them failed", { timeout: 280_000 }, async (t) => {
  const { chains: [first], is, options } = await address(t);
  const began = Date.now() - 3_600_000;
  await first!.make(began, 500, 1000);
  /** Runs a member until it is as far as `until` says, or ends by itself. Gives the block that it went on from, and why it ended. */
  const run = async (until: () => boolean) => {
    [is.asked, is.from] = [0, 0];
    let why = "";
    const member = await startMember({ ...options, host: "127.0.0.1", isWitness: true, tip: () => 500, report: () => {}, onExit: (is) => (why ||= is) });
    for (let i = 0; !why && !until(); i++) {
      assert(i < 3000, `it asked from ${is.from}`);
      await sleep(10);
    }
    await member.stop();
    return { from: is.first, why };
  };
  const [own, older] = [join(options.dir, "engine"), join(options.dir, "older")];
  await run(() => is.from > 200);
  // The engine opens no folder with other permissions.
  execFileSync("cp", ["-pR", own, older]);
  await run(() => is.from > 500 && is.asked > 7);
  // The disk had less of the engine than of the member's memory.
  rmSync(own, { recursive: true });
  renameSync(older, own);
  is.lagMs = 2000;
  const { from } = await run(() => is.asked > 0);
  assert(from < 300, `it goes on from ${from}`);
  // As if that start had made one more and then ended. That is the block after the one it left out.
  const engine = await startNode({ dir: own, operator: toBase58(Ed25519Signer.fromSeed(Buffer.alloc(32, 7)).publicKey.ed25519), port: 9674 });
  const { error } = (await askAll(engine.url, [["dev_produceBlock", { blockTimepoint: String(BigInt(began + (from - 1) * 1000) * 1_000_000n) }]]))[0]!;
  await engine.stop();
  assert.equal(error, undefined);
  is.lagMs = 0;
  const next = await run(() => is.from > 500 && is.asked > 7);
  assert.equal(next.from, from);
  assert.match(next.why, /has block \d+ with another time than we gave it/);
});

test("a member goes on past the blocks that its engine let go, though an older version did that before they were known to be compared", { timeout: 280_000 }, async (t) => {
  const { chains: [first], is, options } = await address(t);
  if (!first!.engine.forgets) return t.skip("This engine keeps all its blocks");
  // It keeps the newest 2048 in any case.
  const [tip, oldest] = [2500, 400];
  const began = Date.now() - 3_600_000;
  for (let i = 0; i < tip; i += 500) await first!.make(began + i * 1000, 500, 1000);
  const [seen, engine] = [join(options.dir, "seen.db"), new HttpTransport(`http://127.0.0.1:${options.port + 1}`)];
  const hasBlock = async (height: number) => (await engine.request("getBlockByHeight", { blockHeight: String(height) })) !== null;
  const note = (name: string, to?: number) => {
    const db = new DatabaseSync(seen);
    if (to) db.prepare("UPDATE note SET value = ? WHERE name = ?").run(String(to), name);
    const value = Number(db.prepare("SELECT value FROM note WHERE name = ?").get(name)!.value);
    db.close();
    return value;
  };
  /** Runs a member until it has compared all, or ends by itself. Gives the block that it went on from, and why it ended. */
  const run = async (more = async () => {}) => {
    [is.asked, is.from] = [0, 0];
    let why = "";
    const member = await startMember({ ...options, host: "127.0.0.1", isWitness: true, tip: () => tip, report: () => {}, onExit: (is) => (why ||= is) });
    for (let i = 0; !why && !(is.from > tip && note("compared") === tip); i++) {
      assert(i < 6000, `it asked from ${is.from}`);
      await sleep(10);
    }
    if (!why) await more();
    await member.stop();
    return { from: is.first, why };
  };
  assert.deepEqual(await run(async () => {
    writeFileSync(join(options.dir, "engine", KEEP_FROM), String(oldest));
    for (let i = 0; await hasBlock(oldest - 1); i++) {
      assert(i < 1000, "it lets nothing go");
      await sleep(10);
    }
    assert(await hasBlock(oldest));
  }), { from: 1, why: "" });
  note("compared", 200);
  assert.deepEqual(await run(), { from: tip + 1, why: "" });
  // Neither is there any more, so its engine begins again, once.
  note("compared", 200);
  note("height", 300);
  assert.match((await run()).why, /has no block 301 any more/);
  assert.deepEqual(await run(), { from: 1, why: "" });
  assert.deepEqual(await run(), { from: tip + 1, why: "" });
});

test("a block that our engine left out is found by the times of those after it", async (t) => {
  const { chains: [first, second] } = await address(t);
  await first!.make(Date.now() - 3_600_000, 30, 1000);
  const blocks = await first!.journal.blocks(2, 100), { url } = second!.engine, client = await connect(url);
  let answer: object = { error: { code: -32050, message: "scheduler rejected", data: { kind: "backendUnavailable" } } };
  const engine = createServer(async (request, response) => {
    const asked = JSON.parse(await text(request));
    const [{ id }] = asked.splice(4, 1);
    const answers = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(asked) })).json() as object[];
    response.end(JSON.stringify(answers.toSpliced(4, 0, { jsonrpc: "2.0", id, ...answer })));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => void engine.close());
  const proxy = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  await assert.rejects(runAgain(client, proxy, blocks.slice(0, 10)), (e: Error) => /did not make a block/.test(e.message) && e.constructor.name === "Broken");
  const tip = Number((await client.getChainTip()).blockHeight);
  assert.equal(tip, 10);
  // The next start has them, all empty.
  const isUnfit = (block: number) => (e: Error) => e.message.includes(`has block ${block} with another time`) && e.constructor.name === "Unfit";
  await assert.rejects(runAgain(client, url, blocks.slice(0, 9), tip), isUnfit(6));
  // Nor is the operator blamed if the engine says nothing of it.
  answer = { result: {} };
  await assert.rejects(runAgain(client, proxy, blocks.slice(9), tip), isUnfit(15));
});

test("the first block after a start is compared with the one before it to the nanosecond", { timeout: 120_000 }, async (t) => {
  const { chains: [first], is, options } = await address(t);
  await first!.make(Date.now() - 3_600_000, 50, 1000);
  const run = async (upTo: number) => {
    let doubt: string | undefined;
    const report = (e: object) => void ("doubt" in e && (doubt = String(e.doubt)));
    const member = await startMember({ ...options, host: "127.0.0.1", isWitness: true, tip: () => 1000, report, onExit: () => {} });
    for (let i = 0; !member.why && is.from <= upTo; i++) {
      assert(i < 6000, `it asked from ${is.from}`);
      await sleep(10);
    }
    await member.stop();
    return { why: member.why, doubt };
  };
  assert.deepEqual(await run(50), { why: undefined, doubt: undefined });
  const [last] = await first!.journal.blocks(50, 1);
  await first!.make(Date.now() - 3_500_000, 1, 1000);
  [is.early, is.from] = [{ height: 51, time: String(BigInt(last!.time) - 500_000n) }, 0];
  const { why, doubt } = await run(51);
  assert.match(why!, /Block 51 can't be run: it says that it was made 1 ms before/);
  assert.equal(doubt, "garbled");
});

test("a member calls a time or a call wrong for its form only if no engine reads it", { timeout: 120_000 }, async (t) => {
  const { second } = await engines(t);
  /** With the longest number that one of many calls can have. Too long a request ends the connection at times before it has an answer. */
  const reads = async (method: string, params: object) => {
    const answer = await fetch(second.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([{ jsonrpc: "2.0", id: 99_999, method, params }]) }).then((a) => a.json() as any, () => undefined);
    return Array.isArray(answer) && answer[0].error?.code !== -32602;
  };
  const takes = (its: object) => {
    try {
      checkOrder([{ height: 1, time: "1", txsHash: "1".repeat(32), eventsHash: "1".repeat(32), storageHash: "1".repeat(32), calls: [], ...its }], 0);
      return true;
    } catch {
      return false;
    }
  };
  const MOST_TIME = 2n ** 64n - 1n, long = "0x" + "0".repeat(MOST_CALL - 2);
  for (const [time, is] of [["0", true], ["1", true], ["00", false], ["01", false], [`0${BigInt(Date.now()) * 1_000_000n}`, false], [String(MOST_TIME + 1n), false], ["9".repeat(20), false], [String(MOST_TIME), true]] as const) {
    assert.deepEqual([await reads("dev_produceBlock", { blockTimepoint: time }), takes({ time })], [is, is], time);
  }
  for (const [call, is] of [["0x", true], ["0x00", true], ["0x09af", true], [long, true], [`${long}00`, false], ["", false], ["00", false], ["zz", false], ["0x0", false], ["0xAB", false], ["0Xab", false], ["0xzz", false], [" 0x00", false], ["0x00\n", false], ["\ud800", false]] as const) {
    assert.deepEqual([await reads("sendTransaction", { signedTransaction: call }), takes({ calls: [call] })], [is, is], `${call.slice(0, 20)}, ${call.length} long`);
  }
});

/** Two chains without a hub, the first a day old, at one address. It shows the one that `shown` names. */
async function address(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "flyby-address-"));
  const [account, NONE] = [toBase58(Ed25519Signer.fromSeed(Buffer.alloc(32, 7)).publicKey.ed25519), "1".repeat(32)];
  const chains = await Promise.all([9670, 9672].map(async (port) => {
    mkdirSync(join(root, `${port}`));
    const engine = await startNode({ dir: join(root, `${port}`), operator: account, port });
    const journal = new Journal(join(root, `${port}.db`), engine.url);
    const make = async (from: number, count: number, everyMs: number) => {
      for (const { error } of await askAll(engine.url, Array.from({ length: count }, (_, i) =>
        ["dev_produceBlock", { blockTimepoint: String(BigInt(from + i * everyMs) * 1_000_000n + 900_000n) }] as [string, object]))) assert.equal(error, undefined);
    };
    return { engine, journal, make };
  }));
  const hub = StrKey.encodeContract(Buffer.alloc(32, 1));
  const is = { shown: 0, asked: 0, given: 0, from: 0, lagMs: 0, statusLagMs: 0, first: 0, wrong: 0, early: undefined as { height: number; time: string } | undefined, refused: 0, answered: 0, pauses: [] as number[] };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://session");
    if (url.pathname === "/status") {
      await sleep(is.statusLagMs);
      return void response.end(JSON.stringify({ network: NETWORKS.testnet, hub, operator: 1 + is.shown, port: NONE, block: 5000 }));
    }
    if (is.answered) is.pauses.push(performance.now() - is.answered);
    const from = Number(url.searchParams.get("from"));
    const blocks = await chains[is.shown]!.journal.blocks(from, 100);
    is.from = from;
    if (!is.asked++) is.first = from;
    is.given += blocks.length;
    // The block that is wrong comes once, and then nothing from there on.
    const wrong = blocks.find((b) => b.height === is.wrong);
    if (is.refused || (wrong && from === is.wrong)) return void (is.refused++, response.writeHead(500).end());
    if (wrong) wrong.eventsHash = wrong.storageHash;
    for (const b of blocks) if (b.height === is.early?.height) b.time = is.early.time;
    await sleep(is.lagMs);
    response.end(JSON.stringify(blocks));
    is.answered = performance.now();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    for (const { journal, engine } of chains) {
      await journal.close();
      await engine.stop();
    }
    rmSync(root, { recursive: true, force: true });
  });
  const dir = join(root, "witness");
  mkdirSync(dir);
  joined(dir, { hub, operator: 1, account, port: NONE, tasks: NONE, random: NONE, keys: NONE, tokens: [], signer: hub });
  const session = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { chains, hub, is, options: { session, dir, port: 9676, stellar: { ...NETWORKS.testnet, rpcUrl: "http://127.0.0.1:1" } } };
}

/** What reached a hub, all of it in one transaction. */
function reached(hub: string, events: [name: string, at: number][]) {
  const { options, spec } = openHub(NETWORKS.testnet, hub);
  return new OnStellar({ options, spec, parseEvent: (_: unknown, name: string) => ({ name, data: { token: hub, player: Buffer.alloc(32, 9), to: hub, total: 5n, amount: 5n } }) } as never, 1, {
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async ({ cursor }: { cursor?: string }) => ({
      events: cursor ? [] : events.map(([value, at]) => ({ txHash: "honest", ledgerClosedAt: new Date(at).toISOString(), topic: [], value })),
      cursor: `${(100n << 32n) - 1n}-4294967295`, latestLedger: 99, latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)),
    }),
  } as never);
}

test("a block that came out differently is named if it's not given again", { timeout: 120_000 }, async (t) => {
  const { chains: [first], hub, is, options } = await address(t);
  const began = Date.now() - 3_600_000;
  await first!.make(began, 150, 1000);
  is.wrong = 50;
  let done: Compared | undefined;
  const stop = new AbortController();
  const ending = witness({ ...options, say: () => {}, onCompared: (now) => (done = now) }, stop.signal, startMember, reached(hub, [["OperatorRegistered", began - 60_000]]))
    .then(() => verdict(done), (e) => verdict(done, e));
  for (let i = 0; !is.refused || done?.block !== 41; i++) {
    assert(i < 600, "it doesn't ask again");
    await sleep(50);
  }
  stop.abort();
  const { code, text } = await ending;
  assert.equal(code, ENDS.unchecked, text);
  assert.match(text, /Block 50 came out differently, and the session has not given it again since\. It came to block 41/);
});

test("a witness doesn't hold against a session what another one at its address leaves out", { timeout: 120_000 }, async (t) => {
  const { chains: [first, second], hub, is, options } = await address(t);
  const began = Date.now() - 24 * 3_600_000;
  await first!.make(began, 300, 100);
  await second!.make(Date.now() - 60_000, 400, 100);
  // The first one paid out after its block 300, in a block that the witness never got.
  const landed = reached(hub, [["OperatorRegistered", began - 60_000], ["CashedOut", began + 600_000]]);
  let done: Compared | undefined;
  const ending = witness({ ...options, upTo: 4000, say: () => {}, onCompared: (now) => {
    done = now;
    if (now.block > 290) is.shown = 1;
  } }, new AbortController().signal, startMember, landed).then(() => verdict(done), (e) => verdict(done, e));
  const { code, text } = await ending;
  assert.equal(code, ENDS.unchecked, text);
  assert.match(text, /Another session answers at .* operator 2 /);
});

test("a witness asks a session in use for its blocks about once a second, and a member at once", { timeout: 120_000 }, async (t) => {
  const { chains: [first], is, options } = await address(t);
  let made = 150;
  await first!.make(Date.now() - 60_000, made, 1);
  // A block or more is there at each answer.
  is.lagMs = 200;
  let isOver = false;
  const goesOn = (async () => {
    for (; !isOver; made++) {
      await first!.make(Date.now(), 1, 0);
      await sleep(100);
    }
  })();
  // One that is far behind gets few blocks at a time too if they are large.
  for (const [isWitness, tip] of [[true, () => made], [true, () => 1_000_000], [false]] as const) {
    const member = await startMember({ ...options, host: "127.0.0.1", isWitness, tip, report: () => {}, onExit: (why) => assert.fail(why) });
    for (const since = Date.now(); (member.at?.block ?? 0) < made - 20; await sleep(50)) assert(Date.now() - since < 30_000, "it doesn't catch up");
    [is.asked, is.given, is.answered, is.pauses] = [0, 0, 0, []];
    const { block } = member.at!;
    const rests = tip?.() === made;
    // From an answer to the next question, so however slow the engine and the answers are.
    for (const since = Date.now(); is.pauses.length < (rests ? 5 : 15); await sleep(50)) assert(Date.now() - since < 30_000, `it asked ${is.asked} times`);
    const { asked, given } = is, pauses = is.pauses.map(Math.round).sort((a, b) => a - b);
    await member.stop();
    assert(member.at!.block > block && given > asked, `${asked} times for ${given} blocks`);
    assert(rests ? pauses[0]! > 900 : pauses[7]! < 150, `it asks after ${pauses} ms`);
  }
  isOver = true;
  await goesOn;
});
