import assert from "node:assert/strict";
import { type ChildProcess, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import fs, { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, deserializeSignedTransaction, Ed25519Signer, fromHex0x, hashTransaction, type Invocation, toBase58 } from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";
import { connect, deploy, fund, gas, NoAnswer, NotTaken, openWallet, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { engineCode } from "../src/artifacts.ts";
import { askAll } from "../src/journal.ts";
import { stateAfter } from "../src/results.ts";
import { takeFirst } from "../src/session.ts";
import { BUILDS } from "../src/build.ts";
import { buildOf } from "../src/install.ts";
import { checkForCouncil, checkForRecent, dropOrphan, FIRST_KEY, holdFolder, keepIndex, records, REPEATS, startNode } from "../src/node.ts";
import { CORE, THRUPUT } from "../src/version.ts";

test("a second gateway cannot open a folder in use, and one after a kill can", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hold = `import { holdFolder } from ${JSON.stringify(join(import.meta.dirname, "../src/node.ts"))}; holdFolder(${JSON.stringify(dir)});`;
  const other = (then = "") => execFileSync(process.execPath, ["--input-type=module", "-e", hold + then], { stdio: "pipe" });
  assert.throws(() => other("process.kill(process.pid, 'SIGKILL')"), { signal: "SIGKILL" });
  const letGo = holdFolder(dir);
  assert.throws(() => other(), /Another gateway is using/);
  assert.throws(() => holdFolder(dir, "maker"), { message: `Another maker is using ${dir}` });
  letGo();
  other();
  writeFileSync(join(dir, "lock.db"), "nonsense".repeat(1000));
  assert.throws(() => holdFolder(dir), /not a database/);
});

test("two engines of one operator begin with the same state, and the key that everyone knows is left with nothing", { timeout: 280_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-same-"));
  const nodes: Awaited<ReturnType<typeof startNode>>[] = [];
  t.after(async () => {
    await Promise.all(nodes.map((node) => node.stop()));
    rmSync(root, { recursive: true, force: true });
  });
  const key = Ed25519Signer.fromSeed(randomBytes(32));
  const firsts: string[] = [];
  for (const [name, port] of [["one", 9658], ["two", 9660]] as const) {
    mkdirSync(join(root, name));
    const node = await startNode({ dir: join(root, name), operator: toBase58(key.publicKey.ed25519), port, blockMs: 10 });
    nodes.push(node);
    assert(node.hasFirstKey);
    firsts.push(Buffer.from(await stateAfter(await connect(node.url), 1n)).toString("hex"));
  }
  assert.equal(firsts[0], firsts[1]);

  const client = await connect(nodes[0]!.url);
  const [ours, first] = [openWallet(client, key).account.address, openWallet(client, FIRST_KEY).account.address];
  const has = async (address: ContractAddress) => (await client.getBalance({ address })).rawBalance;
  const [mine, theirs] = [await has(ours), await has(first)];
  assert(theirs > 1000n * TOKEN);
  await takeFirst(client, ours);
  assert(await has(first) < TOKEN);
  assert(await has(ours) > mine + theirs - TOKEN);

  // Anyone can send it more, which must not hold up a later start.
  for (const some of [2n, 5n, 9n, 12n]) {
    await fund(openWallet(client, key), first, some * TOKEN);
    await takeFirst(client, ours);
    assert(await has(first) <= 10n * TOKEN);
  }
});

test("a session that let blocks go is not started by an engine that needs them all, and loses no record to repairs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-gone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outbox = join(dir, "chain/events/indexer-outbox");
  mkdirSync(outbox, { recursive: true });
  for (let n = 5000; n <= 5005; n++) writeFileSync(join(outbox, `committed-${String(n).padStart(20, "0")}.outbox`), "");
  // The state is behind the newest record or ahead of it.
  for (const block of [5004n, 5006n]) assert.equal(dropOrphan(dir, block), false);
  assert.equal(records(dir).count, 6);
  assert.equal(dropOrphan(dir, 5005n), true);
  // It made no other one in its place.
  assert.equal(dropOrphan(dir, 5005n), false);
  assert.equal(records(dir).count, 5);

  if (await checkForRecent().then(() => true, () => false)) return t.skip("This engine can start it");
  writeFileSync(join(dir, "chain/events/keep-from"), "5000");
  const operator = toBase58(Ed25519Signer.fromSeed(Buffer.alloc(32, 7)).publicKey.ed25519);
  await assert.rejects(startNode({ dir, operator, port: 9662 }), /has let old blocks go/);
});

test("a call signed on a session from before they had hashes of their own runs on another such one too, until its last block and if its contract is there", { timeout: 280_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-two-"));
  const nodes: Awaited<ReturnType<typeof startNode>>[] = [];
  t.after(async () => {
    await Promise.all(nodes.map((node) => node.stop()));
    rmSync(root, { recursive: true, force: true });
  });
  const key = Ed25519Signer.fromSeed(randomBytes(32));
  const start = async (name: string, port: number, blockMs?: number) => {
    mkdirSync(join(root, name));
    const node = await startNode({ dir: join(root, name), operator: toBase58(key.publicKey.ed25519), port, blockMs });
    nodes.push(node);
    return node.url;
  };
  const url = await start("first", 9654, 10), other = await start("second", 9656);
  let signed = "";
  const here = await connect(url, { fetch: (at, init) => {
    const { method, params } = JSON.parse(String(init!.body));
    if (method === "sendTransaction") signed = params.signedTransaction;
    return fetch(at, init);
  } });
  const there = await connect(other);
  assert.deepEqual(here.network.networkHash, there.network.networkHash);

  const wallet = openWallet(here, key);
  const send = async (invocation: Invocation, expiryBlocks: bigint) => {
    await wallet.executeAndWait({ invocation, gasLimit: gas(), expiryBlocks });
    return signed;
  };
  const receiver = new Uint8Array(randomBytes(32)) as ContractAddress;
  const pay = ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount: TOKEN });
  const feed = await deploy(wallet, engineCode("flyby_feed"), 10n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }));
  const push = await send(FlybyFeed.v0_1.push.invocation(feed, gas(), { price: 1n, seen: 0n, until: 2n ** 64n - 1n }), 1_000_000n);
  const paid = await send(pay, 1_000_000n);
  // An account's first payment comes with a little less than was sent.
  const { rawBalance: once } = await here.getBalance({ address: receiver });
  assert(once > 0n);
  const late = await send(pay, 100n);

  let time = BigInt(Date.now()) * 1_000_000n;
  const make = (count: number) => askAll(other, Array.from({ length: count }, () => ["dev_produceBlock", { blockTimepoint: String(++time) }] as [string, object]));
  /** What a call signed on the first did on the second. */
  const copied = async (signedTransaction: string) => {
    await askAll(other, [["sendTransaction", { signedTransaction }]]);
    await make(3);
    await sleep(500);
    return (await there.getTransactionReceipt({ transactionHash: hashTransaction(deserializeSignedTransaction(fromHex0x(signedTransaction)).tx) }))?.execution;
  };
  const held = async () => (await there.getBalance({ address: receiver })).rawBalance;
  const { result } = (await copied(paid)) as { result: string };
  assert.deepEqual([result, await held()], ["return", once]);
  assert.notEqual(((await copied(push)) as { result?: string } | undefined)?.result, "return");
  const last = deserializeSignedTransaction(fromHex0x(late)).tx.uniquifier.block_expiry_height;
  for (let tip = 0n; tip <= last; tip = (await there.getChainTip()).blockHeight) await make(500);
  assert.equal(await copied(late), undefined);
  assert.equal(await held(), once);
});

test("a call signed for one session is refused by another, and a page that is still open when a new one takes its place says so", { timeout: 280_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-own-hash-"));
  const nodes: Awaited<ReturnType<typeof startNode>>[] = [];
  t.after(async () => {
    await Promise.all(nodes.map((node) => node.stop()));
    rmSync(root, { recursive: true, force: true });
  });
  const key = Ed25519Signer.fromSeed(randomBytes(32));
  const start = async (name: string, port: number) => {
    mkdirSync(join(root, name), { recursive: true });
    const networkHash = toBase58(randomBytes(32));
    const node = await startNode({ dir: join(root, name), operator: toBase58(key.publicKey.ed25519), port, blockMs: 10, networkHash });
    nodes.push(node);
    return [node.url, networkHash] as const;
  };
  const [[first, hash], [second, other]] = [await start("first", 9660), await start("second", 9662)];
  const there = await connect(second);
  assert.equal(toBase58(there.network.networkHash), other);

  // As a gateway's address, where the second session takes the place of the first.
  let [at, signed, isLost] = [first, "", false];
  const page = await connect("http://127.0.0.1:1", { fetch: async (_, init) => {
    const { method, params } = JSON.parse(String(init!.body));
    if (method === "sendTransaction") {
      signed = params.signedTransaction;
      if (isLost) [at, isLost] = [second, false];
      // It had taken the call, and ended before it could say more of it.
      else return fetch(at, init);
      return fetch(first, init);
    }
    return fetch(at, init);
  } });
  assert.equal(toBase58(page.network.networkHash), hash);
  const wallet = openWallet(page, key);
  const receiver = new Uint8Array(randomBytes(32)) as ContractAddress;
  const pay = () => wallet.executeAndWait({ invocation: ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount: TOKEN }), gasLimit: gas(), expiryBlocks: 1_000_000n });
  await pay();
  // The very bytes, to the other session.
  await assert.rejects(there.sendTransaction({ signedTransaction: fromHex0x(signed) as Parameters<typeof there.sendTransaction>[0]["signedTransaction"] }));
  const none = async () => assert.equal((await there.getBalance({ address: receiver })).rawBalance, 0n);
  await sleep(300);
  await none();

  const timed = async (is: typeof NotTaken | typeof NoAnswer) => {
    const began = performance.now();
    await assert.rejects(pay(), (e: Error) => (assert(e instanceof is, String(e)), assert.match(e.message, /Another session runs here now/), true));
    assert(performance.now() - began < 10_000, `${performance.now() - began} ms`);
  };
  isLost = true;
  await timed(NoAnswer);
  await timed(NotTaken);
  await none();

  // Started again without being told, it still has its own.
  await nodes.pop()!.stop();
  writeFileSync(join(root, "second/session.json"), "{}");
  nodes.push(await startNode({ dir: join(root, "second"), operator: toBase58(key.publicKey.ed25519), port: 9662, blockMs: 10, networkHash: hash }));
  assert.equal(toBase58((await connect(second)).network.networkHash), other);
});

/** So that the engine can't open it. */
const damage = (index: string) => {
  const db = join(index, "indexer-db");
  for (const file of readdirSync(db).filter((f) => f.startsWith("MANIFEST"))) writeFileSync(join(db, file), "");
};

for (const [copied, how, damaged = [], isCut, isStopped] of [
  ["index-before", ""],
  ["index-old", ", while its copies changed places"],
  ["", ", with no copy of its index"],
  ["index-before", ", with the start killed right after the repair", [], true],
  ["index-before", ", with its index damaged too", ["chain/indexer"]],
  ["index-before", ", with its index damaged too and the start killed right after the repair", ["chain/indexer"], true],
  ["index-before", ", with its index and the copy damaged too", ["chain/indexer", "index-before"]],
  ["", ", with its index damaged too and no copy of it", ["chain/indexer"]],
  ["index-before", ", with the start stopped before the repair", [], false, true],
  ["index-before", ", with its index damaged too and the start stopped before the repair", ["chain/indexer"], false, true],
] as [string, string, string[]?, boolean?, boolean?][])
  test(`an engine killed between saving a block's events and its state runs again${how}`, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-node-"));
  const first = join(root, "first");
  const killed = join(root, "killed");
  const operator = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const start = async (dir: string) => {
    node = await startNode({ dir, operator: toBase58(operator.publicKey.ed25519), port: 9650, blockMs: 50 });
  };
  const records = (dir: string) =>
    readdirSync(join(dir, "chain/events/indexer-outbox")).filter((f) => f.endsWith(".outbox") && f.startsWith("committed-")).sort();

  mkdirSync(first);
  await start(first);
  for (let i = 0; i < 2; i++) {
    await sleep(1000);
    for (let n = 0; !existsSync(join(first, "chain/indexer/indexer-db")) && n < 300; n++) await sleep(100);
    if (copied) await keepIndex(first);
  }
  await node!.stop();
  execFileSync("cp", ["-Rp", first, killed]);
  if (copied) renameSync(join(killed, "index-before"), join(killed, copied));
  await start(first);
  await sleep(1000);
  await node!.stop();

  // One block's events without its state, as a kill leaves them. The stop above may have left such a block already, and there is never more than one.
  const events = "chain/events";
  const left = readdirSync(first).find((f) => /^orphan-committed-\d+\.outbox$/.test(f))?.slice("orphan-".length);
  const orphan = left ?? records(first)[records(killed).length]!;
  if (left) assert.equal(records(killed).at(-1), left);
  else {
    cpSync(join(first, events, "indexer-outbox", orphan), join(killed, events, "indexer-outbox", orphan));
    cpSync(join(first, events, "indexer-outbox", orphan), join(killed, events, "indexer-outbox", `${orphan}.tmp..1.0`));
    for (const file of readdirSync(join(first, events)).filter((f) => f.endsWith(".events"))) {
      if (!existsSync(join(killed, events, file))) cpSync(join(first, events, file), join(killed, events, file));
    }
  }

  const index = "chain/indexer";
  const identity = () => readFileSync(join(killed, index, "indexer-db/IDENTITY"), "utf8");
  const old = identity();
  for (const name of damaged) damage(join(killed, name));
  const bytes = (name: string) => readFileSync(join(killed, events, "indexer-outbox", name));
  const final = records(killed).filter((name) => name < orphan).map((name) => [name, bytes(name)] as const), stray = bytes(orphan);

  if (isCut) {
    const move = fs.renameSync;
    const cut = t.mock.method(fs, "renameSync", (from: string, to: string) => {
      move(from, to);
      if (to.includes("/orphan-") && !readdirSync(join(killed, events, "indexer-outbox")).some((f) => f.startsWith(orphan))) throw new Error("Killed");
    });
    syncBuiltinESMExports();
    await assert.rejects(start(killed), /Killed/);
    cut.mock.restore();
    syncBuiltinESMExports();
  }
  if (isStopped) {
    const stop = new AbortController();
    const warn = t.mock.method(console, "warn", (text: string) => {
      // The engine still says at which block it is.
      if (/with its full log/.test(text)) setTimeout(() => stop.abort(), 200);
    });
    await assert.rejects(startNode({ dir: killed, operator: toBase58(operator.publicKey.ed25519), port: 9650, blockMs: 50, signal: stop.signal }));
    warn.mock.restore();
    assert(stop.signal.aborted);
    assert.deepEqual(readdirSync(killed).filter((f) => /^orphan-|^index-aside$/.test(f)), []);
    assert(existsSync(join(killed, index)));
  }
  const said = t.mock.method(console, "warn");
  await start(killed);
  // Making the index again takes hours on a long history.
  const hasCopy = copied !== "" && !damaged.includes(copied);
  assert.equal(identity() === old, hasCopy);
  assert.equal(said.mock.calls.some((call) => /can take hours/.test(String(call.arguments[0]))), !hasCopy);
  assert(!existsSync(join(killed, "index-aside")));
  // One record went, that of the block that never was, and the block that took its place has its own.
  assert.deepEqual(readdirSync(killed).filter((f) => /^orphan-.*\.outbox$/.test(f)), [`orphan-${orphan}`]);
  assert.deepEqual(readFileSync(join(killed, `orphan-${orphan}`)), stray);
  assert.notDeepEqual(bytes(orphan), stray);
  for (const [name, was] of final) assert.deepEqual(bytes(name), was, name);
  await sleep(1000);
  await node!.stop();
  await start(killed);
  const before = records(killed).length;
  await sleep(1000);
  assert(records(killed).length > before && existsSync(join(killed, `orphan-${orphan}`)));
});

test("a start takes no record of a finished block away, whichever of them is damaged or missing", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-kept-"));
  const [first, dir] = [join(root, "first"), join(root, "second")];
  const operator = toBase58(Ed25519Signer.fromSeed(Buffer.alloc(32, 7)).publicKey.ed25519);
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(first);
  node = await startNode({ dir: first, operator, port: 9650, blockMs: 50 });
  for (let i = 0; i < 2; i++) {
    await sleep(1000);
    for (let n = 0; !existsSync(join(first, "chain/indexer/indexer-db")) && n < 300; n++) await sleep(100);
    await keepIndex(first);
  }
  await node.stop();

  const outbox = join(dir, "chain/events/indexer-outbox");
  const all = () => readdirSync(outbox).filter((f) => /^committed-\d+\.outbox$/.test(f)).sort().map((name) => [name, readFileSync(join(outbox, name))] as const);
  const paths = (from: number, to?: number) => all().slice(from, to).map(([name]) => join(outbox, name));
  const faults = {
    "one is cut": () => paths(-6, -5).forEach((path) => truncateSync(path, statSync(path).size >> 1)),
    "one is missing": () => paths(-6, -5).forEach((path) => rmSync(path)),
    // The kill may have left the newest one, so the state is one ahead of the rest at least.
    "the last ones are missing": () => paths(-3).forEach((path) => rmSync(path)),
  };
  for (const [what, spoil] of Object.entries(faults)) {
    for (const isDamaged of [false, true]) {
      rmSync(dir, { recursive: true, force: true });
      execFileSync("cp", ["-Rp", first, dir]);
      spoil();
      if (isDamaged) damage(join(dir, "chain/indexer"));
      const had = all();
      const said = t.mock.method(console, "warn");
      await assert.rejects(startNode({ dir, operator, port: 9650, blockMs: 50 }), /did not start/, what);
      // It reads all its blocks back for that.
      assert.equal(said.mock.calls.filter((call) => /with its full log/.test(String(call.arguments[0]))).length, what === "the last ones are missing" ? 1 : 0, what);
      said.mock.restore();
      assert.deepEqual(all(), had, what);
      assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("orphan-")), [], what);
    }
  }
});

test("a start on saved blocks says that they are read back first, and a first start does not", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-again-"));
  const operator = toBase58(Ed25519Signer.fromSeed(Buffer.alloc(32, 7)).publicKey.ed25519);
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const said = t.mock.method(console, "warn", () => {});
  const start = async () => {
    node = await startNode({ dir, operator, port: 9650, blockMs: 50 });
  };
  await start();
  assert.equal(said.mock.callCount(), 0);
  await sleep(1000);
  await node!.stop();
  await start();
  assert.match(String(said.mock.calls[0]?.arguments[0]), /reads back its \d+ blocks.*many minutes/);
});

test("the last of very many records is found without holding all their names", () => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-names-"));
  try {
    const outbox = join(dir, "chain/events/indexer-outbox");
    mkdirSync(outbox, { recursive: true });
    const name = (height: number) => join(outbox, `committed-${String(height).padStart(20, "0")}.outbox`);
    for (let height = 0; height < 60_000; height++) {
      // As many links as one file can have on every disk.
      const first = height - (height % 30_000);
      if (height === first) writeFileSync(name(height), "");
      else linkSync(name(first), name(height));
    }
    writeFileSync(`${name(60_000)}.tmp..1.0`, "");
    // The most that outlived a collection. What the process takes from the system depends too much on the machine.
    const peak = (use: string) => {
      const code = `import { readdirSync } from "node:fs"; import { GCProfiler } from "node:v8"; import { records } from ${JSON.stringify(join(import.meta.dirname, "../src/node.ts"))};
        gc(); const before = process.memoryUsage().heapUsed, profiler = new GCProfiler(); profiler.start(); const last = ${use};
        console.log(JSON.stringify({ last, bytes: Math.max(...profiler.stop().statistics.map((s) => s.afterGC.heapStatistics.usedHeapSize)) - before }));`;
      return JSON.parse(execFileSync(process.execPath, ["--expose-gc", "--max-semi-space-size=1", "--input-type=module", "-e", code], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as { last: string; bytes: number };
    };
    const one = peak(`records(${JSON.stringify(dir)}).last`);
    const all = peak(`readdirSync(${JSON.stringify(outbox)}).sort().findLast((f) => f.endsWith(".outbox"))`);
    assert.equal(one.last, "committed-00000000000000059999.outbox");
    assert.equal(all.last, one.last);
    assert.ok(one.bytes < all.bytes * 0.2, `${one.bytes} bytes, and all at once ${all.bytes}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an engine with a damaged index starts from a copy of it, and without one if that is damaged too", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-index-"));
  const operator = toBase58(Ed25519Signer.fromSeed(Buffer.alloc(32, 7)).publicKey.ed25519);
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const start = async () => void (node = await startNode({ dir, operator, port: 9650, blockMs: 50 }));
  const index = join(dir, "chain/indexer/indexer-db");
  const identity = () => readFileSync(join(index, "IDENTITY"), "utf8");
  await start();
  for (let i = 0; i < 2; i++) {
    await sleep(1000);
    for (let n = 0; !existsSync(index) && n < 300; n++) await sleep(100);
    await keepIndex(dir);
  }
  const old = identity();
  await node!.stop();

  damage(join(dir, "chain/indexer"));
  await start();
  assert.equal(identity(), old);
  await node!.stop();

  for (const name of ["chain/indexer", "index-before"]) damage(join(dir, name));
  await start();
  for (let n = 0; !existsSync(join(index, "IDENTITY")) && n < 300; n++) await sleep(100);
  assert.notEqual(identity(), old);
});

/** Cuts a log of RocksDB in two, as if the engine had started another one there. */
function cutLog(log: Buffer) {
  const BLOCK = 32_768;
  const HEADER = 7;
  let at = 0;
  // A record that fills the start of its block has room for the filler below in its place.
  for (let next = 0; next < log.length * 0.5 || log[next + 6]! > 2 || next % BLOCK < HEADER; at = next) {
    const left = BLOCK - (next % BLOCK);
    next += left < HEADER ? left : HEADER + log.readUInt16LE(next + 4);
  }
  const rest = Buffer.from(log.subarray(at - (at % BLOCK)));
  // One of a type that readers pass over, with its checksum.
  const filler = rest.subarray(0, at % BLOCK);
  filler.writeUInt16LE(filler.length - HEADER, 4);
  filler[6] = 255;
  let crc = ~0;
  for (const byte of filler.subarray(6)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
  }
  crc = ~crc;
  filler.writeUInt32LE((((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0, 0);
  return [log.subarray(0, at), rest] as const;
}

/** If the test fails, says how each engine that it started began. `startNode` keeps only the end of what one says, and one that dies ends
 * with a long list of its open files, so why it died is not in there. */
function tellStarts(t: TestContext) {
  const MOST = 20_000;
  const starts: string[] = [];
  const hear = (message: unknown) => {
    const { process: child } = message as { process: ChildProcess };
    // It is told of before it has its streams.
    process.nextTick(() => {
      const nth = starts.push("") - 1;
      for (const from of [child.stdout, child.stderr]) from?.on("data", (part) => (starts[nth] = (starts[nth] + part).slice(0, MOST)));
    });
  };
  subscribe("child_process", hear);
  t.after(() => {
    unsubscribe("child_process", hear);
    if (!t.passed) for (const [nth, said] of starts.entries()) if (said) console.log(`Start ${nth + 1} said first:\n${said}`);
  });
}

test("a copy of the index links its finished logs, and a killed engine starts from it with the same balances and events", async (t) => {
  tellStarts(t);
  const dir = mkdtempSync(join(tmpdir(), "flyby-logs-"));
  const operator = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const start = async () => {
    node = await startNode({ dir, operator: toBase58(operator.publicKey.ed25519), port: 9650, blockMs: 50 });
    return connect(node.url);
  };
  const [index, before] = [join(dir, "chain/indexer/indexer-db"), join(dir, "index-before/indexer-db")];
  const receiver = new Uint8Array(randomBytes(32)) as ContractAddress;
  const state = async (client: Awaited<ReturnType<typeof connect>>) => {
    const filters = [{ addresses: [NATIVE_TOKEN_ADDRESS] }];
    const { events } = await client.getEvents({ filters, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: 0n } }, limit: 200 });
    return { events, balance: (await client.getBalance({ address: receiver })).rawBalance };
  };

  let client = await start();
  const wallet = openWallet(client, operator);
  for (let i = 0; i < 20; i++) await wallet.executeAndWait({ invocation: ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount: TOKEN }), gasLimit: gas() });
  await sleep(1000);
  const [was, { blockHeight }] = [await state(client), await client.getChainTip()];
  assert(was.events.length >= 20 && was.balance > 19n * TOKEN);
  const pids = execFileSync("pgrep", ["-f", "--", `${dir}/`], { encoding: "utf8" }).trim().split("\n");
  for (const pid of pids) process.kill(Number(pid), "SIGKILL");
  await sleep(500);

  // An engine starts another log only after hours.
  const [log] = readdirSync(index).filter((f) => f.endsWith(".log"));
  const [first, rest] = cutLog(readFileSync(join(index, log!)));
  const [second, third] = cutLog(rest);
  const logs = { [log!]: first, "999999.log": second, "1000000.log": third };
  // Killed while it wrote a table, which its next start makes again from the logs.
  const files = { ...logs, "1000001.sst": Buffer.from("half a table") };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(index, name), bytes);
  // What a kill in the middle of an earlier copy left, with the newest log linked.
  const cut = join(dir, "index-next.made.new/indexer-db");
  mkdirSync(cut, { recursive: true });
  linkSync(join(index, "1000000.log"), join(cut, "1000000.log"));
  for (let i = 0; i < 2; i++) await keepIndex(dir);
  const isLinked = (name: string) => statSync(join(index, name)).ino === statSync(join(before, name)).ino;
  assert.deepEqual(Object.keys(files).map(isLinked), [true, true, false, true]);

  for (const file of readdirSync(index).filter((f) => f.startsWith("MANIFEST") || f === "1000000.log")) writeFileSync(join(index, file), "");
  const identity = () => readFileSync(join(index, "IDENTITY"), "utf8");
  const old = identity();
  client = await start();
  assert.equal(identity(), old);
  const said = readFileSync(join(index, "LOG"), "utf8");
  for (const name of Object.keys(logs)) assert.match(said, new RegExp(`Recovering log #${parseInt(name)} `));
  assert.deepEqual(await state(client), was);
  assert((await client.getChainTip()).blockHeight >= blockHeight);
  // The engine changes nothing in the files that a copy shares with it.
  for (const [name, bytes] of Object.entries(files)) assert(readFileSync(join(before, name)).equals(bytes), name);
});

test("an engine whose core dies is over, though calls to it are open", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-node-"));
  const operator = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
  let onExit!: (log: string) => void;
  const exited = new Promise<string>((done) => (onExit = done));
  const node = await startNode({ dir, operator: toBase58(operator.publicKey.ed25519), port: 9651, blockMs: 50, onExit });
  t.after(async () => {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = await connect(node.url);
  const core = execFileSync("pgrep", ["-f", `^[^ ]*hog-devnode .*${dir}/`], { encoding: "utf8" }).trim();
  const filters = [{ addresses: [new Uint8Array(32) as ContractAddress] }];
  const start = { order: "ascending", anchor: { kind: "atHeight", blockHeight: 0n } } as const;
  // Stopped first, so that the calls are surely open when it dies.
  process.kill(Number(core), "SIGSTOP");
  for (let i = 0; i < 20; i++) void client.getEvents({ filters, start, limit: 1 }).catch(() => {});
  await sleep(500);
  process.kill(Number(core), "SIGKILL");
  assert.match(await Promise.race([exited, sleep(20_000, "still there", { ref: false })]), /exited/);
});

test("a first start that was cut short is made again, but never one that a session was opened on", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-first-"));
  const operator = toBase58(Ed25519Signer.fromSeed(randomBytes(32)).publicKey.ed25519);
  const start = () => startNode({ dir, operator, port: 9651, blockMs: 50 });
  let node: Awaited<ReturnType<typeof start>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  node = await start();
  await node.stop();
  node = undefined;
  // The engine writes these last when it makes a chain.
  const last = join(dir, "chain/groundhog-funding.json");
  rmSync(last);
  rmSync(join(dir, "chain/groundhog-faucet.key"));
  rmSync(join(dir, "chain/hog-devnode-data.json"));
  writeFileSync(join(dir, "session.json"), "{}");
  await assert.rejects(start(), /no public bootstrap metadata/);
  assert(!existsSync(last));
  rmSync(join(dir, "session.json"));
  node = await start();
  assert(existsSync(last));
});

test("a chain whose first start was cut short before it had its hash gets one of its own", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-half-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const operator = toBase58(Ed25519Signer.fromSeed(randomBytes(32)).publicKey.ed25519);
  for (const killedAfterMs of [undefined, 0, 5, 20]) {
    const dir = join(root, String(killedAfterMs)), chain = join(dir, "chain");
    mkdirSync(dir);
    if (killedAfterMs === undefined) mkdirSync(chain);
    else {
      const stop = new AbortController();
      const first = startNode({ dir, operator, port: 9651, blockMs: 50, networkHash: toBase58(randomBytes(32)), signal: stop.signal });
      const ended = assert.rejects(first);
      while (!existsSync(chain)) await sleep(1);
      await sleep(killedAfterMs);
      for (const pid of execFileSync("pgrep", ["-f", "--", `--data-dir ${chain}( |$)`], { encoding: "utf8" }).trim().split("\n")) process.kill(Number(pid), "SIGKILL");
      stop.abort();
      await ended;
    }
    const networkHash = toBase58(randomBytes(32));
    const node = await startNode({ dir, operator, port: 9651, blockMs: 50, networkHash });
    try {
      assert.equal(toBase58((await connect(node.url)).network.networkHash), networkHash, `killed after ${killedAfterMs} ms`);
    } finally {
      await node.stop();
    }
  }
});

test("the engine that a member's image and the operator page name is one that a council takes", () => {
  const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [image, page] = [read("live/member.Dockerfile"), read("site/docs/operator/index.html")];
  const [, build] = /releases\/download\/engine-flyby\.(\d+)\//.exec(image)!;
  assert(Number(build) >= REPEATS, `the image has flyby.${build}, and a council needs flyby.${REPEATS}`);
  const patches = readdirSync(new URL("../../engine-patches/thruput/", import.meta.url)).sort().map((name) => read(`engine-patches/thruput/${name}`)).join("");
  assert.equal([...patches.matchAll(/^\+const BUILD_NAME: &str = "flyby\.(\d+)";$/gm)].at(-1)?.[1], build, "engine-patches build another version");
  assert.deepEqual([...new Set(page.match(/engine-flyby\.\d+/g))], [`engine-flyby.${build}`]);
  // What `npm start` fetches, the image and the page are the same files.
  const fetched = read("gateway/src/build.ts");
  assert.deepEqual([...new Set(fetched.match(/engine-flyby\.\d+/g))], [`engine-flyby.${build}`]);
  assert.equal(/^ARG ENGINE_SHA256=([0-9a-f]{64})$/m.exec(image)![1], BUILDS["linux-x64"]!.sha256);
  const named = [...page.matchAll(/([0-9a-f]{64})  (flyby-engine-\S+\.tgz)/g)].map(([, sha256, file]) => `${file} ${sha256}`);
  assert.deepEqual([...new Set(named)].sort(), Object.values(BUILDS).map(({ file, sha256 }) => `${file} ${sha256}`).sort());
});

test("an engine that hangs is over too, and another version is not started", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-hang-"));
  const operator = toBase58(Ed25519Signer.fromSeed(randomBytes(32)).publicKey.ed25519);
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const old = join(dir, "old");
  mkdirSync(old);
  writeFileSync(join(old, "thruput"), "#!/bin/sh\necho 'thruput 0.48.0 (x)'\n", { mode: 0o755 });
  const named = process.env.FLYBY_ENGINE;
  t.after(() => (named === undefined ? delete process.env.FLYBY_ENGINE : (process.env.FLYBY_ENGINE = named)));
  process.env.FLYBY_ENGINE = old;
  await assert.rejects(startNode({ dir, operator, port: 9651 }), /which has no thruput 0\.49.* Build it again/);
  writeFileSync(join(old, "thruput"), `#!/bin/sh\necho 'thruput ${THRUPUT} (x) flyby.1'\n`);
  await assert.rejects(startNode({ dir, operator, port: 9651 }), /or not the hog-devnode that belongs to it/);
  writeFileSync(join(old, "hog-devnode"), "#!/bin/sh\necho 'hog-devnode 0.1.30'\n", { mode: 0o755 });
  await assert.rejects(startNode({ dir, operator, port: 9651 }), /or not the hog-devnode that belongs to it/);
  for (const [name, build] of [["", 0], [" flyby.1", 1], [" flyby.2", 2], [" flyby.12", 12]] as const) assert.equal(buildOf({ folder: old, version: `thruput ${THRUPUT} (x)${name}`, core: [] }), build);
  writeFileSync(join(old, "hog-devnode"), `#!/bin/sh\necho 'hog-devnode ${CORE}'\n`);
  await assert.rejects(checkForCouncil("testnet"), /flyby\.2 or newer/);
  await checkForCouncil("local");
  if (named === undefined) delete process.env.FLYBY_ENGINE;
  else process.env.FLYBY_ENGINE = named;

  let over = () => {};
  const ended = new Promise<string>((done) => (over = () => done("over")));
  await startNode({ dir, operator, port: 9651, blockMs: 50, stuckMs: 6000, onExit: over });
  const pids = execFileSync("pgrep", ["-f", "--", `--data-dir ${dir}/chain( |$)`], { encoding: "utf8" }).trim().split("\n").map(Number);
  t.after(() => pids.forEach((pid) => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }));
  // It runs on for longer than a hang may last.
  assert.equal(await Promise.race([ended, sleep(8000, "runs")]), "runs");
  for (const pid of pids) process.kill(pid, "SIGSTOP");
  assert.equal(await Promise.race([ended, sleep(30_000, "nobody noticed")]), "over");
});

/** The processes of the engine in this folder. */
function engineIn(dir: string) {
  try {
    return execFileSync("pgrep", ["-f", "--", `--data-dir ${dir}/chain( |$)`], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {
    return [];
  }
}

test("an engine that answers but makes no block at its start is ended and started again", { timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-stall-"));
  const operator = toBase58(Ed25519Signer.fromSeed(randomBytes(32)).publicKey.ed25519);
  t.after(() => {
    for (const pid of engineIn(dir)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const start = () => startNode({ dir, operator, port: 9658, blockMs: 2000, stuckMs: 3000 });
  await (await start()).stop();
  const said = t.mock.method(console, "warn", () => {});
  const plain = globalThis.fetch;
  let isPaused = false;
  t.mock.method(globalThis, "fetch", (...ask: Parameters<typeof plain>) => {
    // It answered what came before this.
    if (!isPaused && String(ask[1]?.body).includes("getEvents")) {
      isPaused = true;
      for (const pid of engineIn(dir)) process.kill(pid, "SIGSTOP");
    }
    return plain(...ask);
  });
  await (await start()).stop();
  assert(isPaused);
  assert.match(said.mock.calls.map(({ arguments: [...all] }) => all.join(" ")).join("\n"), /trying once more:.*It answered, and then indexed no new block for 30 s/s);
});

test("an engine that hangs before it answers is ended after a day, and started again without its index", { timeout: 120_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-late-"));
  const operator = toBase58(Ed25519Signer.fromSeed(randomBytes(32)).publicKey.ed25519);
  t.after(() => {
    for (const pid of engineIn(dir)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const start = () => startNode({ dir, operator, port: 9658, blockMs: 100 });
  await (await start()).stop();
  const said = t.mock.method(console, "warn", () => {});
  const started = start();
  while (!engineIn(dir).length) await sleep(1);
  for (const pid of engineIn(dir)) process.kill(pid, "SIGSTOP");
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + 86_400_000);
  await (await started).stop();
  const all = said.mock.calls.map(({ arguments: [...all] }) => all.join(" ")).join("\n");
  assert.match(all, /made again.*did not read its blocks back in 24 hours/s);
  assert.doesNotMatch(all, /trying once more/);
});

test("an engine that hangs as soon as its port is open is ended within minutes", { timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-mute-"));
  const operator = toBase58(Ed25519Signer.fromSeed(randomBytes(32)).publicKey.ed25519);
  t.after(() => {
    for (const pid of engineIn(dir)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const start = () => startNode({ dir, operator, port: 9658, blockMs: 2000, stuckMs: 3000 });
  await (await start()).stop();
  const said = t.mock.method(console, "warn", () => {});
  const plain = globalThis.fetch;
  let isPaused = false;
  t.mock.method(globalThis, "fetch", async (...ask: Parameters<typeof plain>) => {
    const answer = await plain(...ask);
    if (isPaused) return answer;
    // The very first question that it hears gets no answer.
    isPaused = true;
    for (const pid of engineIn(dir)) process.kill(pid, "SIGSTOP");
    return new Promise<Response>(() => {});
  });
  await (await start()).stop();
  assert(isPaused);
  assert.match(said.mock.calls.map(({ arguments: [...all] }) => all.join(" ")).join("\n"), /trying once more:.*indexed no new block for 30 s/s);
});

test("an engine that began at a state runs from that block, and from no other", { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-begun-"));
  const [dir, tools, tip] = [join(root, "session"), join(root, "tools"), join(root, "tip")];
  const named = process.env.FLYBY_ENGINE;
  t.after(() => {
    if (named === undefined) delete process.env.FLYBY_ENGINE;
    else process.env.FLYBY_ENGINE = named;
    for (const pid of engineIn(dir)) process.kill(pid, "SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(tools);
  mkdirSync(join(dir, "chain/events/indexer-outbox"), { recursive: true });
  writeFileSync(join(dir, "chain/begin-at-state"), `1200 ${"ab".repeat(32)}\n`);
  writeFileSync(join(dir, "chain/groundhog-faucet.key"), "");
  // Like ours before its first own block: it knows its newest block, and refuses to say anything about events.
  writeFileSync(join(tools, "thruput"), `#!${process.execPath}
const { createServer } = require("node:http"), { readFileSync } = require("node:fs"), args = process.argv;
if (args.includes("--version")) return console.log("thruput ${THRUPUT} (x) flyby.3");
createServer(async (request, response) => {
  const { id, method } = JSON.parse((await request.toArray()).join(""));
  const result = {
    getVersionInfo: { wireFormat: "14.8.0", implementation: "${THRUPUT}", commitHash: "0".repeat(40), supportedMethods: ["faucet_requestAirdrop", "getChainTip", "getEvents", "getNetworkInfo", "getVersionInfo"] },
    getNetworkInfo: { networkHash: "1".repeat(32) },
    getChainTip: { blockHeight: readFileSync(${JSON.stringify(tip)}, "utf8"), blockHash: "1".repeat(32) },
  }[method];
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32054, message: "history page has invalid bounds or cardinality" } }) }));
}).listen(args[args.indexOf("--port") + 1], "127.0.0.1");
`, { mode: 0o755 });
  writeFileSync(join(tools, "hog-devnode"), `#!/bin/sh\necho 'hog-devnode ${CORE}'\n`, { mode: 0o755 });
  process.env.FLYBY_ENGINE = tools;
  t.mock.method(console, "warn", () => {});
  const start = () => startNode({ dir, operator: "1".repeat(32), port: 9651, stuckMs: 100 });

  writeFileSync(tip, "1200");
  await (await start()).stop();
  for (const other of ["1199", "1207"]) {
    writeFileSync(tip, other);
    await assert.rejects(start(), new RegExp(`It stands at block ${other}, and its folder began at the state of block 1200`));
    assert.deepEqual(engineIn(dir), []);
  }
  // It had made blocks of its own, and lost them.
  writeFileSync(tip, "1200");
  writeFileSync(join(dir, "chain/events/indexer-outbox", `committed-${"1207".padStart(20, "0")}.outbox`), "");
  await assert.rejects(start(), /It answered, and then indexed no new block/);
  assert.deepEqual(engineIn(dir), []);
});
