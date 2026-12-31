// What our build of the engine does at two limits: far more calls waiting than one round of its scheduler takes, and a disk that takes no
// more of its database. Runs where FLYBY_ENGINE names our own. WAITING sets how many calls wait.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statfsSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type ContractAddress, createPubkeyAccount, createWalletClient, Ed25519Signer, type Invocation, toBase58 } from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";
import { connect, deploy, gas, openWallet, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { engineCode } from "../src/artifacts.ts";
import { askAll } from "../src/journal.ts";
import { type NodeOptions, startNode } from "../src/node.ts";

const OURS = process.env.FLYBY_ENGINE;
/** One round of the scheduler takes 40,000. The engine takes calls until 5,000,000 wait, which need more memory than most computers have:
 * its own tests fill a small pool instead (`mempool_test.cc`). */
const WAITING = Number(process.env.WAITING ?? 120_000);
/** They send as many each. The engine takes at most 8,000 calls of one account that expire at the same block. */
const PAYERS = 1000;
/** Set where this file runs again with a small file system of its own. */
const SMALL = process.env.SMALL_DISK;
const skip = !OURS && "FLYBY_ENGINE is not set";
const seed = randomBytes(32), signer = Ed25519Signer.fromSeed(seed), operator = toBase58(signer.publicKey.ed25519);
type Client = Awaited<ReturnType<typeof connect>>;

const address = () => new Uint8Array(randomBytes(32)) as ContractAddress;
const pay = (receiver: ContractAddress, amount: bigint) => ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount });
const holds = async (client: Client, address: ContractAddress) => (await client.getBalance({ address })).rawBalance;
const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`;

/** What the engine answers, in the same order. */
async function ask(url: string, method: string, all: object[]) {
  const answers = await askAll(url, all.map((params) => [method, params] as [string, object]));
  return answers.map(({ result, error }) => {
    assert(!error, `${method}: ${JSON.stringify(error)}`);
    return result;
  });
}

/** Signs these calls of an account and sends none. The client library's own signer takes some 2 ms for each. */
async function signAll(client: Client, seed: Buffer, calls: Invocation[], expiryBlocks: bigint) {
  const signer = Ed25519Signer.fromSeed(seed);
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  const form = await signer.sign(new Uint8Array(1));
  const quick = { publicKey: signer.publicKey, sign: async (message: Uint8Array) => ({ ...form, ed25519: new Uint8Array(sign(null, message, key)) }) };
  const tip = await client.getChainTip(), signed: { hash: string; call: string }[] = [], enough = new Error("signed");
  const wallet = createWalletClient({
    client: { ...client, getChainTip: async () => tip },
    account: createPubkeyAccount({ signer: quick as unknown as Ed25519Signer, nonce: 0n }),
    onSigned: ({ signedTransaction, transactionHash }) => {
      signed.push({ hash: toBase58(transactionHash), call: `0x${Buffer.from(signedTransaction).toString("hex")}` });
      throw enough;
    },
  });
  for (const invocation of calls) await wallet.execute({ invocation, gasLimit: gas(50_000_000n), expiryBlocks }).catch((e) => {
    if (e !== enough && (e as Error).cause !== enough) throw e;
  });
  return signed;
}

/** How often each call is in the blocks from `from` to `to`, and how many calls the largest block has. */
async function counted(url: string, from: number, to: number) {
  const times = new Map<string, number>();
  let largest = 0;
  for (let height = from; height <= to; height++) {
    let calls = 0;
    for (let page: object | undefined = { blockHeight: String(height), start: { order: "ascending" } }; page; ) {
      const [{ transactions, nextCursor: cursor }] = await ask(url, "getTransactionsByBlock", [page]) as [{ transactions: { transactionHash: string }[]; nextCursor?: string }];
      for (const { transactionHash } of transactions) times.set(transactionHash, (times.get(transactionHash) ?? 0) + 1);
      calls += transactions.length;
      page = cursor ? { blockHeight: String(height), cursor } : undefined;
    }
    largest = Math.max(largest, calls);
  }
  return { times, largest };
}

test(`${WAITING} calls that wait at once all run once, and the session goes on`, { skip: skip || (SMALL && "not on the small disk"), timeout: 1_200_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-waiting-"));
  const node = await startNode({ dir, operator, port: 9701, blockMs: 10, stuckMs: 900_000, onExit: (log) => t.diagnostic(`the engine ended: ${log}`) });
  t.after(async () => {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = await connect(node.url), wallet = openWallet(client, signer);
  const height = async () => Number((await client.getChainTip()).blockHeight);
  const drive = (driver: object) => ask(node.url, "dev_setBlockDriver", [driver]);
  const run = (receiver: ContractAddress, amount: bigint) => wallet.executeAndWait({ invocation: pay(receiver, amount), gasLimit: gas(50_000_000n) }, { timeoutMs: 300_000, pollingIntervalMs: 5 });
  const payers = Array.from({ length: PAYERS }, () => randomBytes(32)), receivers = payers.map(address);
  const accounts = payers.map((seed) => openWallet(client, Ed25519Signer.fromSeed(seed)).account.address);
  const first = [...accounts.map((to) => [to, 10_000n * TOKEN] as const), ...receivers.map((to) => [to, 10n * TOKEN] as const)];
  for (let i = 0; i < first.length; i += 200) await Promise.all(first.slice(i, i + 200).map(([to, sum]) => run(to, sum)));
  const before = await Promise.all(receivers.map((receiver) => holds(client, receiver)));

  let since = performance.now();
  const each = WAITING / PAYERS, signed: { hash: string; call: string }[] = [];
  for (const [i, seed] of payers.entries()) signed.push(...await signAll(client, seed, Array.from({ length: each }, () => pay(receivers[i]!, 1n)), 50_000n));
  assert.equal(new Set(signed.map(({ hash }) => hash)).size, WAITING);
  t.diagnostic(`signed ${WAITING} calls of ${PAYERS} accounts in ${seconds(since)}`);

  await drive({ mode: "manual" });
  const from = await height() + 1;
  since = performance.now();
  // Every tenth is sent twice.
  const sent = [...signed, ...signed.filter((_, i) => i % 10 === 0)], refused = new Map<string, number>();
  const lanes = Array.from({ length: 8 }, (_, lane) => sent.filter((_, i) => i % 8 === lane));
  await Promise.all(lanes.map(async (lane) => {
    for (const { error } of await askAll(node.url, lane.map(({ call }) => ["sendTransaction", { signedTransaction: call }]))) {
      const why = error && JSON.stringify(error);
      if (why) refused.set(why, (refused.get(why) ?? 0) + 1);
    }
  }));
  t.diagnostic(`sent them in ${seconds(since)}`);
  assert.deepEqual([...refused], [], "the engine refused some");
  assert.equal(await height(), from - 1, "a block was made meanwhile");
  since = performance.now();
  assert.equal(await holds(client, receivers[0]!), before[0]);
  t.diagnostic(`a read while they wait took ${seconds(since)}`);

  since = performance.now();
  await drive({ mode: "instant", minGapMilliseconds: 9, heartbeatMilliseconds: 1000 });
  await run(address(), TOKEN);
  t.diagnostic(`a call sent behind them had its receipt after ${seconds(since)}`);
  let left = signed;
  for (const end = performance.now() + 300_000; left.length && performance.now() < end; await sleep(200)) {
    const found = await ask(node.url, "getTransactionStatus", left.map(({ hash }) => ({ transactionHash: hash }))) as { status: string }[];
    left = left.filter((_, i) => found[i]!.status !== "committed");
  }
  t.diagnostic(`all had run after ${seconds(since)}`);
  assert.equal(left.length, 0, "calls that were taken did not run");

  const to = await height(), { times, largest } = await counted(node.url, from, to);
  t.diagnostic(`blocks ${from} to ${to}, the largest with ${largest} calls`);
  assert.deepEqual([...times.values()].filter((n) => n !== 1), [], "a call is in two blocks");
  assert.equal(signed.filter(({ hash }) => !times.has(hash)).length, 0, "calls that were taken are in no block");
  const after = await Promise.all(receivers.map((receiver) => holds(client, receiver)));
  for (const [i, sum] of after.entries()) assert.equal(sum - before[i]!, BigInt(each));

  const took: number[] = [];
  for (let i = 0; i < 100; i++) {
    const began = performance.now();
    await run(address(), TOKEN);
    took.push(performance.now() - began);
  }
  took.sort((a, b) => a - b);
  t.diagnostic(`then a call took ${took[50]!.toFixed(0)} ms at the median, and ${took[98]!.toFixed(0)} ms at most for 99 of 100`);
  assert(took[50]! < 500);
});

test("calls that write the same record of a contract all run, one after the other", { skip: skip || (SMALL && "not on the small disk"), timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-same-"));
  const node = await startNode({ dir, operator, port: 9707, blockMs: 10 });
  t.after(async () => {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = await connect(node.url), wallet = openWallet(client, signer), CALLS = 500;
  const feed = await deploy(wallet, engineCode("flyby_feed"), 10n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }));
  const push = (price: bigint) => FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: 0n, until: 2n ** 64n - 1n });
  // Without a longer time than the SDK gives a call, the last of them would expire in the line.
  const expiryBlocks = 2000n;
  for (const [what, make] of [["write one record", (i: number) => push(BigInt(i + 1))], ["pay another account each", () => pay(address(), TOKEN)]] as const) {
    const from = Number((await client.getChainTip()).blockHeight) + 1, began = performance.now();
    const receipts = await Promise.all(Array.from({ length: CALLS }, (_, i) => wallet.executeAndWait({ invocation: make(i), gasLimit: gas(50_000_000n), expiryBlocks }, { timeoutMs: 100_000, pollingIntervalMs: 20 })));
    const took = performance.now() - began, { times, largest } = await counted(node.url, from, Number((await client.getChainTip()).blockHeight));
    for (const { receipt } of receipts) assert.equal(times.get(toBase58(receipt.transactionHash)), 1);
    t.diagnostic(`${CALLS} calls at once that ${what}: ${(CALLS * 1000 / took).toFixed(0)} a second, at most ${largest} in a block, in ${new Set(receipts.map(({ receipt }) => receipt.blockHeight)).size} blocks`);
  }
  // As a page sends them: whoever gets no turn before the call expires is told so, and the call never runs.
  const from = Number((await client.getChainTip()).blockHeight) + 1, hashes: string[] = [];
  const sent = Array.from({ length: CALLS }, (_, i) => wallet.executeAndWait({ invocation: push(BigInt(CALLS + i + 1)), gasLimit: gas(50_000_000n) }, {
    timeoutMs: 20_000, pollingIntervalMs: 20, onSigned: (hash) => { hashes[i] = toBase58(hash); },
  }));
  const ends = await Promise.allSettled(sent), ran = ends.filter((end) => end.status === "fulfilled").length;
  // The engine says validationFailure of one that expires with the block in which it would have run.
  for (const end of ends) if (end.status === "rejected") assert.match(String(end.reason), /expired|Timed out|validationFailure/);
  const { times } = await counted(node.url, from, Number((await client.getChainTip()).blockHeight));
  assert.deepEqual(hashes.map((hash) => times.get(hash) ?? 0), ends.map((end) => (end.status === "fulfilled" ? 1 : 0)));
  t.diagnostic(`of ${CALLS} at once with the time that the SDK gives them, ${ran} ran and ${CALLS - ran} got no turn`);
});

/** What the engine said last, without the lines of a stack. */
const words = (log: string) => log.split("\n").filter((line) => line.trim() && !line.includes("invalid hogd-dev stderr log line")).slice(-4).join(" | ");

/** Sends payments until the engine ends, then starts it `again`, and compares it with all that was heard before. */
async function fails(t: TestContext, _dir: string, begin: (more: Partial<NodeOptions>) => ReturnType<typeof startNode>, breakIt: () => void, mend: () => void) {
  let ended!: (log: string) => void;
  const end = new Promise<string>((done) => (ended = done));
  let node: Awaited<ReturnType<typeof startNode>> | undefined = await begin({ onExit: ended });
  t.after(() => node?.stop());
  const { url } = node, client = await connect(url), wallet = openWallet(client, signer);
  /** Receipts and blocks that anyone could have read. */
  const receipts = new Map<string, unknown>(), blocks = new Map<string, unknown>();
  let isOver = false;
  const follow = (async () => {
    for (let after: string | undefined; !isOver; ) {
      const [answer] = await askAll(url, [["flyby_next", after === undefined ? {} : { after, waitMs: 1000 }]], 5000).catch(() => []);
      const next = answer?.result as { blockHeight: string; transactions: string[]; receipts: unknown[] } | undefined;
      if (!next) { await sleep(5); continue; }
      after = next.blockHeight;
      for (const [i, hash] of next.transactions.entries()) if (next.receipts[i]) receipts.set(hash, next.receipts[i]);
      const [block] = await askAll(url, [["getBlockByHeight", { blockHeight: after }]], 5000).catch(() => []);
      if (block?.result) blocks.set(after, block.result);
    }
  })();
  const paid: { receiver: ContractAddress; amount: bigint; hash?: string; receipt?: { blockHeight: bigint } }[] = [];
  let broken = false;
  const payers = Array.from({ length: 40 }, async () => {
    while (!isOver) {
      const one: (typeof paid)[number] = { receiver: address(), amount: TOKEN + BigInt(paid.length) };
      paid.push(one);
      if (paid.length > 2000 && !broken) { broken = true; breakIt(); }
      await wallet.executeAndWait({ invocation: pay(one.receiver, one.amount), gasLimit: gas(50_000_000n) }, {
        timeoutMs: 20_000, pollingIntervalMs: 2, onSigned: (hash) => { one.hash = toBase58(hash); },
      }).then(({ receipt }) => (one.receipt = receipt), () => sleep(20));
    }
  });
  const log = await Promise.race([end, sleep(180_000, undefined, { ref: false })]);
  isOver = true;
  const heard = paid.filter(({ receipt }) => receipt);
  t.diagnostic(`${heard.length} payments had their receipt, ${paid.length - heard.length} had no answer; ${receipts.size} receipts and ${blocks.size} blocks were told`);
  assert(log !== undefined, "the engine went on for three minutes with a disk that takes nothing");
  t.diagnostic(`the engine ended: ${words(log)}`);
  node = undefined;
  await Promise.all([follow, ...payers]);
  assert(heard.length > 1000 && receipts.size > 1000 && blocks.size > 10);

  // Before there is room it can't go on, and must not harm what is there.
  const early = await begin({}).then(async (node) => (await node.stop(), "it started"), (e: Error) => e.message);
  t.diagnostic(`a start before there is room: ${words(early)}`);

  mend();
  const since = performance.now();
  node = await begin({});
  t.diagnostic(`with room again it started in ${seconds(since)}`);
  const again = await connect(node.url), tip = (await again.getChainTip()).blockHeight, last = [...blocks.keys()].reduce((a, b) => (BigInt(b) > a ? BigInt(b) : a), 0n);
  t.diagnostic(`the last block that was told is ${last}, and it goes on at ${tip}`);
  const known = <T>(all: T[]) => all.length;
  const kept = await askAll(node.url, [...receipts.keys()].map((transactionHash) => ["getTransactionReceipt", { transactionHash }]));
  const gone = [...receipts.keys()].filter((_, i) => !kept[i]!.result);
  assert.equal(known(gone), 0, `${gone.length} receipts that were told are gone`);
  for (const [i, receipt] of [...receipts.values()].entries()) assert.deepEqual(kept[i]!.result, receipt);
  for (const [i, block] of (await askAll(node.url, [...blocks.keys()].map((blockHeight) => ["getBlockByHeight", { blockHeight }]))).entries())
    assert.deepEqual(block.result, [...blocks.values()][i], "a block that was told is another one now");

  // Whoever had no answer finds out what became of the call.
  let late = 0;
  const all = await askAll(node.url, paid.map(({ hash }) => ["getTransactionReceipt", { transactionHash: hash ?? toBase58(randomBytes(32)) }]));
  const example = await holds(again, heard[0]!.receiver) - heard[0]!.amount;
  for (const [i, { receiver, amount, receipt }] of paid.entries()) {
    const found = !!all[i]!.result;
    assert(found || !receipt, "a payment that had its receipt is gone");
    if (found && !receipt) late++;
    assert.equal(await holds(again, receiver), found ? amount + example : 0n, "a payment and its receipt disagree");
  }
  t.diagnostic(`of the payments without an answer ${late} ran, as their receipts say`);
  const receiver = address();
  await openWallet(again, signer).executeAndWait({ invocation: pay(receiver, TOKEN), gasLimit: gas(50_000_000n) }, { timeoutMs: 20_000 });
  assert(await holds(again, receiver));
}

test("an engine whose database takes no more ends, and starts again with all that it told", { skip: skip || (SMALL && "not on the small disk"), timeout: 900_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-unwritten-")), dir = join(root, "session"), limited = join(root, "engine");
  t.after(() => {
    process.env.FLYBY_ENGINE = OURS;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(dir);
  mkdirSync(limited);
  symlinkSync(realpathSync(join(OURS!, "hog-devnode")), join(limited, "hog-devnode"));
  // No file of it grows past 6 MiB, or 12 where the shell counts in larger blocks. The database's log is the largest, so its write is the one that fails.
  writeFileSync(join(limited, "thruput"), `#!/bin/sh\ntrap '' XFSZ\nulimit -f 12288\nexec '${realpathSync(join(OURS!, "thruput"))}' "$@"\n`);
  chmodSync(join(limited, "thruput"), 0o755);
  process.env.FLYBY_ENGINE = limited;
  await fails(t, dir, (more) => startNode({ dir, operator, port: 9703, blockMs: 10, ...more }), () => {}, () => (process.env.FLYBY_ENGINE = OURS));
});

const SPACE = ["--user", "--map-root-user", "--mount", "sh", "-c", 'mount -t tmpfs -o size=400m none "$0" && exec "$@"'];
const makesOne = () => process.platform === "linux" && spawnSync("unshare", [...SPACE, "/mnt", "true"]).status === 0;
test("an engine whose disk is full ends, and starts again with all that it told", { skip: skip || (!SMALL && !makesOne() && "no small file system can be made here"), timeout: 1_000_000 }, async (t) => {
  if (!SMALL) {
    // Only what runs in there sees this file system. It is in memory, and gone with the last of them.
    const root = mkdtempSync(join(tmpdir(), "flyby-full-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const out = execFileSync("unshare", [...SPACE, root, process.execPath, "--test", "--test-reporter", "tap", fileURLToPath(import.meta.url)], { env: { ...env, SMALL_DISK: root }, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1e8 });
    t.diagnostic(out);
    return assert.match(out, /^# pass 1$/m);
  }
  const dir = join(SMALL, "session"), filler = join(SMALL, "filler");
  mkdirSync(dir);
  const fill = () => {
    const { bavail, bsize } = statfsSync(SMALL);
    writeFileSync(filler, Buffer.alloc(Math.max(0, bavail * bsize - 4_000_000), 1));
  };
  await fails(t, dir, (more) => startNode({ dir, operator, port: 9705, blockMs: 10, ...more }), fill, () => existsSync(filler) && rmSync(filler));
});
