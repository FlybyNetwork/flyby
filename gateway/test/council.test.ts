// A council that runs the session's blocks again and signs only what comes out of them.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ChildProcess, execFileSync } from "node:child_process";
import { once } from "node:events";
import { connect as connectSocket } from "node:net";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { Address, contract, Keypair, rpc } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import {
  clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN, type Wallet,
} from "@flyby/sdk";
import { whyLate } from "../../apps/payouts.ts";
import { engineCode } from "../src/artifacts.ts";
import { ASKED_BY, askedBy, type Claim, askCouncil, hashOf, isCouncil, meetCouncil, reachedBy, whatIsAsked } from "../src/council.ts";
import { type Block, Journal, MOST_BLOCKS } from "../src/journal.ts";
import { type MemberOptions, Seen, startMember, unsignedIn } from "../src/member.ts";
import { asOwner } from "../src/operator.ts";
import { Posting } from "../src/posting.ts";
import { startSession } from "../src/session.ts";
import { openBooks, stateAfter } from "../src/results.ts";
import { bundleMessage, cashOutMessage, Refused, resultsMessage, uploadCode } from "../src/stellar.ts";
import { allOf, readEvents } from "../src/tail.ts";
import { fromText, toText } from "../src/text.ts";
import { THRUPUT } from "../src/version.ts";
import { type Compared, ENDS, verdict } from "../src/verdict.ts";
import { witness } from "../src/witness.ts";
import { whole } from "../src/whole.ts";
import { watchLog } from "./disk.ts";
import { underWay } from "./under-way.ts";

const net = NETWORKS.local;
const root = mkdtempSync(join(tmpdir(), "flyby-"));
const alice = Keypair.random();
const user = alice.publicKey();
const log: object[] = [];
type Member = Awaited<ReturnType<typeof startMember>>;
let session: Awaited<ReturnType<typeof startSession>>;
let members: Member[] = [];
let wallet: Wallet;
/** What the session's gateway shows, and what this one makes of it. */
let shown = "";
let tamper = (blocks: Block[]) => blocks;
/** What its status says is its newest block, unless it is the true one. */
let newest: number | undefined;
/** Whether it says which block is its newest, or a false one. */
let tells: boolean | number = true;
/** What its status says instead. */
let altered: object = {};
/** Another session answers at `moved/`, or this one, which gives its blocks only up to here. */
let isMoved = false;
let shownTo = Infinity;
/** The block there that says it was made a moment later. */
let bent: number | undefined;
/** The block up to which a witness found it right. */
let rightTo: number;
let counter: Counter;
let game: Awaited<ReturnType<typeof deploy>>;
const server = createServer(async (request, response) => {
  const url = new URL(request.url!, "http://session");
  if (!session || request.method === "POST") return void response.writeHead(503).end();
  if (url.pathname.endsWith("/status")) {
    const status = {
      network: net,
      hub: session.hub.options.contractId,
      operator: session.operator,
      account: session.account, networkHash: session.networkHash,
      port: toBase58(session.port),
      tasks: toBase58(session.tasks),
      random: toBase58(url.pathname.startsWith("/swapped/") ? session.tasks : session.random),
      keys: toBase58(session.keys),
      tokens: session.tokens.map((t) => ({ ...t, engine: toBase58(t.engine) })),
      block: newest ?? Number((await session.client.getChainTip()).blockHeight),
      blockMs: 10,
      engine: THRUPUT,
    };
    return void response.end(JSON.stringify(url.pathname.startsWith("/altered/") || (isMoved && url.pathname.startsWith("/moved/")) ? { ...status, ...altered } : status));
  }
  const upTo = url.pathname === "/moved/blocks" ? shownTo : Infinity;
  if (url.pathname === "/moved/blocks" && isMoved) return void response.writeHead(409).end();
  const blocks = (await session.journal.blocks(Number(url.searchParams.get("from")), MOST_BLOCKS, Number(url.searchParams.get("call"))))
    .filter(({ height }) => height <= upTo).map((block) => (block.height === bent && url.pathname === "/moved/blocks" ? { ...block, time: String(BigInt(block.time) + 1n) } : block));
  if (tells) response.setHeader("newest-block", tells === true ? session.journal.newest : tells);
  response.end(JSON.stringify(["/lies/blocks", "/altered/blocks"].includes(url.pathname) ? tamper(blocks) : blocks));
});

const watch = (name: string, port: number, more: Partial<MemberOptions> = {}) =>
  startMember({
    session: shown,
    dir: join(root, name),
    host: "127.0.0.1",
    port,
    stellar: net,
    report: (event) => log.push({ name, ...event }),
    onExit: (why) => log.push({ name, why }),
    ...more,
  });

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  shown = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  members = await Promise.all([watch("one", 9660), watch("two", 9662)]);
  const council = { urls: members.map((m) => m.url), threshold: 3 };
  [session] = await Promise.all([
    startSession({
      dir: join(root, "session"), stellar: net, port: 9664, blockMs: 100, council, holdFirst: true,
      report: (event) => log.push(event), onError: (e) => log.push({ e: String(e) }),
    }),
    friendbot(net, user),
  ]);
  wallet = openWallet(session.client, Ed25519Signer.fromSeed(randomBytes(32)));
  await fund(session.wallet, wallet.account.address, 10n * TOKEN);
});

/** Stops all, and fails after a minute with what hangs. It did on GitHub, with every test passed, and nothing else ends that. */
async function stopAll() {
  const [open, over] = [new Set<string>(), new Array<string>()];
  const step = async <T>(name: string, stop: Promise<T>) => {
    open.add(name);
    const answer = await stop;
    open.delete(name);
    over.push(name);
    return answer;
  };
  let workers = 0;
  const [{ terminate }, { close }, { kill }] = [Worker.prototype, Journal.prototype, ChildProcess.prototype];
  Worker.prototype.terminate = function () { return step(`worker ${++workers}`, terminate.call(this)); };
  Journal.prototype.close = function () { return step("the session's journal", close.call(this)); };
  ChildProcess.prototype.kill = function (signal) { return over.push(`${signal} to ${this.spawnfile} ${this.pid}`), kill.call(this, signal); };
  // The session ends what it runs for apps and Stellar, then its workers, its journal, the copy of the engine's index and the engine.
  const stopped = Promise.all(members.map((m, i) => step(`member ${i + 1}`, m.stop()))).then(() => step("the session", session?.stop()));
  let limit: NodeJS.Timeout;
  const late = new Promise<string>((done) => (limit = setTimeout(() => done(
    `After a minute this still hangs: ${[...open].join(", ")}. Done before: ${over.join(", ") || "nothing"}. It waits for: ${process.getActiveResourcesInfo().join(", ")}`), 60_000)));
  const tooLate = await Promise.race([stopped.then(() => undefined), late]).finally(() => clearTimeout(limit));
  // Reading them takes a while, and a stop that ends meanwhile is too late all the same.
  if (tooLate) throw new Error(`${tooLate}. Under way:\n${await underWay().then((all) => all.join("\n"), (e) => `Not known: ${e}`)}`);
}
after(async () => {
  await stopAll();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

const { step } = Posting.prototype;
let posts: Promise<unknown> | undefined;
let isHeld = false;
Posting.prototype.step = function (signal) {
  return isHeld ? Promise.resolve(false) : (posts = step.call(this, signal)) as ReturnType<typeof step>;
};
/** The session's own results are due every five minutes, and would take the number that a test asks about. */
async function holdResults(t: TestContext) {
  isHeld = true;
  t.after(() => void (isHeld = false));
  await posts?.catch(() => {});
}

async function until<T>(what: string, read: () => T | Promise<T>, seconds = 500) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(100)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}; ${toText(log.slice(-6)).slice(0, 2500)}`);
  }
}

const xlm = () => session.tokens[0]!;
const operator = () =>
  Keypair.fromRawEd25519Seed(Buffer.from(JSON.parse(readFileSync(join(root, "session", "keys.json"), "utf8")).signer, "hex"));
const paid = async (to: string, player = wallet) =>
  (await session.hub.paid({ operator: session.operator, token: xlm().stellar, player: Buffer.from(player.account.address), to })).result;
const exit = (from: Wallet, to: string, amount: bigint) =>
  run(from, FlybyToken.v0_1.exit.invocation(xlm().engine, gas(), { to: toEngine(to), amount }));

test("Stellar takes nothing the operator signs alone", async () => {
  const { signers, threshold } = (await session.hub.operator({ operator: session.operator })).result.unwrap();
  assert.equal(threshold, 3);
  assert.deepEqual(
    signers.slice(1).map((key) => Buffer.from(key).toString("hex")),
    members.map((m) => Buffer.from(Keypair.fromPublicKey(m.key).rawPublicKey()).toString("hex")),
  );
});

test("a record and tokens come home with the council's signatures", async () => {
  const wasmHash = await uploadCode(net, alice, "flyby_counter");
  const hub = session.hub.options.contractId;
  const made = await Counter.deploy({ hub, owner: user }, { ...clientOptions(net, alice), wasmHash });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  counter = new Counter({ ...clientOptions(net, alice), contractId: (await made.signAndSend()).result.options.contractId });
  game = await deploy(session.wallet, engineCode("flyby_counter"), 100n * TOKEN, (at) =>
    EngineCounter.v0_1.initialize.invocation(at, gas(), {
      config: {
        port: session.port, home: toEngine(counter.options.contractId), tasks: session.tasks, random: session.random,
      },
    }),
  );
  await (await counter.set_session({ operator: session.operator, engine_app: Buffer.from(game) })).signAndSend();
  const delegation = (await (await counter.delegate({ user, player: Buffer.from(wallet.account.address) })).signAndSend()).result.unwrap();
  await until("the record", () => log.some((e: any) => e.kind === "arrived" && e.arrival === delegation));
  for (let i = 0; i < 3; i++) await run(wallet, EngineCounter.v0_1.increment.invocation(game, gas(), { delegation }));
  // With its action, the high score.
  await run(wallet, EngineCounter.v0_1.commit.invocation(game, gas(), { delegation }));
  await until("the commit", async () => (await counter.count({ user })).result.unwrap() === 3n);
  await until("the action", async () => (await counter.high_score()).result === 3n);

  const args = { from: user, operator: session.operator, token: xlm().stellar, player: Buffer.from(wallet.account.address), amount: 50n * TOKEN };
  (await (await session.hub.deposit(args, clientOptions(net, alice))).signAndSend()).result.unwrap();
  const balance = async () =>
    (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: xlm().engine, args: { addr: wallet.account.address } }))).value;
  await until("the credit", async () => (await balance()) === 50n * TOKEN);
  await exit(wallet, user, 20n * TOKEN);
  // Nobody has looked yet whether Stellar holds enough for everyone.
  await until("the wait", () => session.cashOuts().waiting === 1);
  await sleep(3000);
  assert.equal(await paid(user), 0n);
  assert.deepEqual([session.cashOuts().held, session.cashOuts().uncounted], [undefined, true]);
  session.hold(true);
  assert.match(whyLate({ cashOuts: session.cashOuts(), link: session.link() }, xlm().stellar)!.text, /^Payouts are on hold.*goes out by itself/);
  session.hold(false);
  assert.equal(session.cashOuts().uncounted, undefined);
  assert.equal(whyLate({ cashOuts: session.cashOuts(), link: session.link() }, xlm().stellar), undefined);
  await until("the cash-out", async () => (await paid(user)) === 20n * TOKEN);
});

// Early, as these run all blocks so far.
test("a member that is behind raises no alarm, and one whose session's address leads to another waits for its own", async (t) => {
  shownTo = 40;
  let slow = await watch("slow", 9668, { session: `${shown}moved/` });
  try {
    await until("its last block", () => slow.report().block === 40);
    const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: 20n * TOKEN, amount: 20n * TOKEN };
    await assert.rejects(askCouncil({ threshold: 2, members: [slow] }, operator(), { out }, Buffer.alloc(1)), /Not seen up to block 40/);
    assert.deepEqual([slow.report().open, slow.report().refused, unsignedIn(join(root, "slow"))[0]!.is], [1, undefined, "open"]);
    // Whatever its clock says meanwhile, and also if it starts again.
    const { now } = Date;
    for (const [i, wrong] of [-3_600_000, 3_600_000].entries()) {
      const clock = t.mock.method(Date, "now", () => now() + wrong);
      await assert.rejects(askCouncil({ threshold: 2, members: [slow] }, operator(), { out: { ...out, total: BigInt(19 - i) * TOKEN } }, Buffer.alloc(1)), /Not seen up to block 40/);
      clock.mock.restore();
    }
    await slow.stop();
    slow = await watch("slow", 9668, { session: `${shown}moved/` });
    await until("its last block again", () => slow.report().block === 40);
    await sleep(3000);
    assert.deepEqual([slow.report().open, slow.report().refused], [3, undefined]);
    // Whoever has the address now is longer than what it ran, so that its blocks would come next.
    [isMoved, altered, shownTo] = [true, { operator: 77 }, Infinity];
    await until("the other session", () => /another session now/.test(slow.report().why ?? ""));
    await sleep(3000);
    assert.deepEqual([slow.report().block, slow.state, slow.report().open], [40, "watching", 3]);
    [isMoved, altered] = [false, {}];
    await until("the cash-outs", () => !slow.report().open);
    assert.deepEqual([slow.report().refused, unsignedIn(join(root, "slow"))], [undefined, []]);
    assert.equal(slow.state, "watching");
  } finally {
    [isMoved, altered, shownTo] = [false, {}, Infinity];
    await slow.stop();
  }
});

test("a member that runs its blocks again signs no results before it has come past all that it ever ran", async (t) => {
  await holdResults(t);
  const dir = join(root, "slow");
  /** As if it had come to block 60 before its engine was lost. */
  const restart = async (sql = "") => {
    const db = new DatabaseSync(join(dir, "seen.db"));
    db.exec(`UPDATE note SET value = 'yes' WHERE name = 'spoiled'; UPDATE note SET value = '60' WHERE name = 'height'; DELETE FROM past WHERE height > 60; ${sql}`);
    db.close();
    shownTo = 40;
    const slow = await watch("slow", 9668, { session: `${shown}moved/` });
    await until("block 40 again", () => slow.report().block === 40);
    return slow;
  };
  const { number } = (await session.hub.standing({ operator: session.operator })).result;
  const ask = (member: typeof members[0], block: bigint, result?: bigint) => {
    const tokens = result === undefined ? [] : [{ token: xlm().stellar, players: [{ player: Buffer.from(wallet.account.address), result }] }];
    return askCouncil({ threshold: 2, members: [member!] }, operator(), { results: { number: number + 1n, tokens, block } }, Buffer.alloc(1));
  };
  let slow = await restart();
  try {
    await assert.rejects(ask(slow, 30n), /Not counted up to block 30/);
    await assert.rejects(ask(slow, 35n, 1_000_000n * TOKEN), /Not counted up to block 35/);
    assert.equal(slow.report().open, 2);
    shownTo = Infinity;
    await until("what it says of them", () => !slow.report().open);
    assert.deepEqual(unsignedIn(dir).map(({ is, why }) => [is, /says something else of what .* won/.test(why!)]), [["refused", true]]);
    // It would sign now, if the hub had its key.
    await assert.rejects(ask(slow, BigInt(slow.report().block)), /The hub does not have/);
    await slow.stop();
    // Another history from so far back that it remembers only the end of its own.
    bent = 20;
    slow = await restart("DELETE FROM past WHERE height < 60");
    await assert.rejects(ask(slow, 30n), /Not counted up to block 30/);
    shownTo = Infinity;
    await until("the end", () => slow.state === "stopped");
    assert.match(slow.why!, /was another one before/);
  } finally {
    [shownTo, bent] = [Infinity, undefined];
    await slow.stop();
  }
});

/** What a new witness ends with. */
async function witnessed(path: string, upTo: number) {
  let done: Compared | undefined;
  const dir = join(root, "witness");
  const lines: string[] = [];
  const why = await witness({ session: shown + path, dir, port: 9678, stellar: net, upTo, say: (text) => lines.push(text), onCompared: (now) => (done = now) }, new AbortController().signal)
    .then(() => undefined, (e) => e);
  rmSync(dir, { recursive: true, force: true });
  return { ...verdict(done, why), done, lines };
}

test("a member takes the builds of a feed that it knew, and no other contract or session in its place", async () => {
  const feed = await deploy(session.wallet, engineCode("flyby_feed"), 10n * TOKEN);
  const listed = (...engines: typeof feed[]) => ({ feeds: engines.map((engine) => ({ name: "ETH/USD", engine: toBase58(engine) })) });
  /** A version with another build of the feed than the session's. */
  const other = (name: string) => (asked: string) => engineCode(asked === "flyby_feed" ? name : asked);
  const file = join(root, "late", "session.json");
  let isElsewhere = false;
  const kept = () => JSON.parse(readFileSync(file, "utf8"));
  const run = async (status: object, code: MemberOptions["code"], done = (block: number): unknown => kept().feeds?.length && block > kept().listedAt + 5) => {
    altered = status;
    const member = await watch("late", 9668, { session: `${shown}altered/`, code });
    try {
      await until("the feed's block", () => (isElsewhere ||= /another session now/.test(member.report().why ?? "")) && false || member.state === "stopped" || (member.state === "watching" && done(member.report().block)));
      return member.why ?? member.state;
    } finally {
      await member.stop();
    }
  };
  assert.equal(await run({ feeds: [] }, other("flyby_token"), (block) => block > 5), "watching");
  // Found also if the first answer has no list.
  let asked = 0;
  assert.equal(await run({ get feeds() { return asked++ ? listed(feed).feeds : null; } }, engineCode), "watching");
  assert.equal(await run(listed(feed), other("flyby_tasks")), "watching");
  // Started once with the address of another session.
  const isTold = () => log.some((e: any) => e.name === "late" && /another session/.test(e.why ?? ""));
  const { height: ran } = new Seen(join(root, "late", "seen.db"));
  assert.equal(await run({ operator: 77, ...listed(feed, game) }, engineCode, () => isTold() || kept().feeds.length > 1), "watching");
  assert.equal(new Seen(join(root, "late", "seen.db")).height, ran, "it runs no block of another session");
  assert.deepEqual(kept().feeds, [toBase58(feed)]);
  assert(isElsewhere, "it says so to its session too");
  // Folders from before the builds were kept, and from before feeds were checked.
  const { passed, ...older } = kept();
  assert(passed[toBase58(feed)]);
  writeFileSync(file, JSON.stringify(older));
  assert.equal(await run(listed(feed), other("flyby_tasks")), "watching");
  const { feeds, listedAt, code: { flyby_feed, ...code }, ...oldest } = older;
  writeFileSync(file, JSON.stringify({ ...oldest, code }));
  const note = (value?: string) => {
    const seen = new DatabaseSync(join(root, "late", "seen.db"));
    if (value) seen.prepare("INSERT OR REPLACE INTO note VALUES ('spoiled', ?)").run(value);
    const is = seen.prepare("SELECT value FROM note WHERE name = 'spoiled'").get()!.value;
    seen.close();
    return is;
  };
  // Its engine may have to begin again just then.
  note("yes");
  assert.equal(await run(listed(feed), other("flyby_tasks")), "watching");
  // It says so again at each start, and has no reason to run all blocks again. By then its engine has made the step that this is found in.
  for (let i = 0; i < 4; i++) {
    const seen = new Seen(join(root, "late", "seen.db")), { height } = seen, from = log.length;
    seen.close();
    await until("a full step", async () => Number((await session.client.getChainTip()).blockHeight) > height + 25);
    // It has the first feed from before, so only its stop shows that it asked for the list again.
    assert.match(await run(listed(feed, game), engineCode, () => false), /is not our flyby_feed/);
    const told = log.slice(from).filter((e: any) => e.name === "late") as any[];
    assert.equal(told.find((e) => e.kind === "disagrees")?.doubt, "code", `start ${i + 1}`);
    assert(told.find((e) => e.kind === "watching").block >= height, `start ${i + 1} goes on from ${told.find((e) => e.kind === "watching").block}`);
    assert.equal(note(), "no");
  }
  altered = {};
});

test("a witness finds a session right", async () => {
  // Stellar's clock may be a little ahead of the block that is named.
  await sleep(3000);
  rightTo = Number((await session.client.getChainTip()).blockHeight) - 1;
  const { code, text, done, lines } = await witnessed("", rightTo);
  assert.equal(code, ENDS.right, `${text}\n${lines.join("\n")}`);
  assert(done!.commits >= 1 && done!.actions === 1 && done!.cashOuts === 1, text);
});

test("a witness names a commit that doesn't follow from the blocks that the session gives", async () => {
  const [carol, player] = [Keypair.random(), openWallet(session.client, Ed25519Signer.fromSeed(randomBytes(32)))];
  await Promise.all([friendbot(net, carol.publicKey()), fund(session.wallet, player.account.address, 10n * TOKEN)]);
  const app = counter.options.contractId;
  const hers = new Counter({ ...clientOptions(net, carol), contractId: app });
  const delegation = (await (await hers.delegate({ user: carol.publicKey(), player: Buffer.from(player.account.address) })).signAndSend()).result.unwrap();
  await until("the record", () => log.some((e: any) => e.kind === "arrived" && e.arrival === delegation));

  // The operator and all its members sign what nobody tapped.
  const { hub, operator: id } = session;
  const state = Buffer.alloc(8);
  state.writeBigUInt64BE(1_000_000n);
  const key = Buffer.from(new Address(carol.publicKey()).toScVal().toXdr());
  const bundle = { app, commits: [{ key, delegation, after: 0n, number: 1n, state, release: false }], actions: [] };
  const keyIn = (file: string, name: string) => Keypair.fromRawEd25519Seed(Buffer.from(JSON.parse(readFileSync(join(root, file), "utf8"))[name], "hex"));
  const signatures = [operator(), keyIn("one/key.json", "signer"), keyIn("two/key.json", "signer")]
    .map((who, signer) => ({ signer, signature: Buffer.from(who.sign(bundleMessage(hub, id, bundle))) }));
  // From another account, as the gateway takes a transaction of the owner's that it didn't make for another copy of the session.
  const owner = keyIn("session/keys.json", "owner");
  const ready = await (await asOwner(net, hub.options.contractId, owner)).hub.commit({ operator: id, ...bundle, signatures });
  await ready.signAuthEntries({ address: owner.publicKey(), signAuthEntry: contract.basicNodeSigner(owner, net.passphrase).signAuthEntry });
  const sent = await ready.signAndSend();
  sent.result.unwrap();
  assert.equal((await hers.count({ user: carol.publicKey() })).result.unwrap(), 1_000_000n);
  // And what its blocks say of the same commit.
  await run(player, EngineCounter.v0_1.increment.invocation(game, gas(), { delegation }));
  await run(player, EngineCounter.v0_1.commit.invocation(game, gas(), { delegation }));

  await sleep(3000);
  const upTo = Number((await session.client.getChainTip()).blockHeight) - 1;
  const { code, text } = await witnessed("", upTo);
  assert.equal(code, ENDS.differs, text);
  assert.match(text, new RegExp(`Transaction ${sent.sendTransactionResponse!.hash} took commit 1 of record ${delegation}, with the state 00000000000f4240 .*Our engine says something else of commit 1 of ${delegation}`));
});

test("a witness never finds a session right that alters an answer", async (t) => {
  const honest = tamper;
  t.after(() => ([altered, tamper] = [{}, honest]));
  const [token] = session.tokens;
  const other = toBase58(session.wallet.account.address);
  for (const lie of [
    { hub: token!.stellar }, { operator: session.operator + 1 }, { account: other }, { port: other }, { tasks: other }, { random: other }, { keys: other }, { networkHash: other }, { feeds: [{ name: "XLM/USD", engine: toBase58(session.tasks) }] },
    { tokens: [{ ...token, engine: other }] }, { tokens: [{ ...token, stellar: session.hub.options.contractId }] },
    { network: NETWORKS.testnet }, { block: rightTo }, { engine: "0.1.0" },
  ]) {
    altered = lie;
    const { code, text } = await witnessed("altered/", rightTo);
    assert.notEqual(code, ENDS.right, `${JSON.stringify(lie)}: ${text}`);
    t.diagnostic(`${Object.keys(lie)}: ${text.slice(0, 160)}`);
  }
  altered = {};
  let came = 0;
  const second = (change: (b: Block) => Partial<Block>) => (blocks: Block[]) => blocks.map((b) => (b.height === 2 ? { ...b, ...change(b) } : b));
  // What can't be run as it came may be the line's fault. What can, and makes something else, is not.
  for (const [lie, code, why] of [
    [second((b) => ({ time: String(BigInt(b.time) + 60_000_000_000n) })), ENDS.unchecked, /Block 3 can't be run: it says that it was made \d+ ms before the block it follows/],
    [(blocks: Block[]) => blocks.filter((b) => b.height !== 40), ENDS.unchecked, /Block 40 is missing/],
    [(blocks: Block[]) => blocks.map((b) => (b.calls.length ? { ...b, calls: [] } : b)), ENDS.unchecked, /Block \d+ comes out differently: the calls .* are not the ones in its own hash/],
    [second((b) => ({ eventsHash: b.storageHash })), ENDS.differs, /Block 2 comes out differently: its calls make something else/],
    [(blocks: Block[]) => (blocks[0]?.height === 2 && !came++ ? second((b) => ({ eventsHash: b.storageHash }))(blocks) : blocks), ENDS.unchecked, /Block 2 .* gave another one when it was asked again/],
  ] as const) {
    tamper = lie;
    const is = await witnessed("altered/", rightTo);
    assert.equal(is.code, code, is.text);
    assert.match(is.text, why);
  }
});

test("nothing is paid while a member is away, and it picks up where it stopped", async () => {
  await members[0]!.stop();
  await exit(wallet, user, TOKEN);
  await until("a refusal", () => log.some((e: any) => /Only 2 of 3 signatures/.test(e.why ?? "")));
  assert.equal(await paid(user), 20n * TOKEN);
  // As if it had been away for so long that Stellar's server no longer knows its place.
  const seen = new DatabaseSync(join(root, "one", "seen.db"));
  assert.equal(seen.prepare("UPDATE note SET value = ? WHERE name = 'cursor'").run(`${"0".repeat(19)}-0000000000`).changes, 1);
  seen.close();
  // Something else has its engine's port. It gives up, and keeps what its engine has.
  const kept = join(root, "one", "engine", "kept");
  writeFileSync(kept, "");
  const squatter = createServer((_, response) => response.end('{"jsonrpc":"2.0","id":1,"result":{}}')).listen(9661, "127.0.0.1");
  await once(squatter, "listening");
  const refused = await watch("one", 9660);
  await until("the refusal", () => log.some((e: any) => /Port 9661 is taken/.test(e.why ?? "")));
  await refused.stop();
  squatter.closeAllConnections();
  squatter.close();
  // Its own code has been built anew since, which the session's contracts have not.
  members[0] = await watch("one", 9660, { code: () => engineCode("flyby_feed") });
  await until("the cash-out", async () => (await paid(user)) === 21n * TOKEN);
  const args = { from: user, operator: session.operator, token: xlm().stellar, player: Buffer.from(wallet.account.address), amount: 3n * TOKEN };
  (await (await session.hub.deposit(args, clientOptions(net, alice))).signAndSend()).result.unwrap();
  await until("the credit", () => log.some((e: any) => e.kind === "credited" && e.amount === 3n * TOKEN));
  await exit(wallet, user, TOKEN);
  await until("the cash-out", async () => (await paid(user)) === 22n * TOKEN);
  assert(existsSync(kept));
});

test("what a player won from another is on the hub, with the council's signatures, before it is paid", async (t) => {
  await holdResults(t);
  const winner = openWallet(session.client, Ed25519Signer.fromSeed(randomBytes(32)));
  await fund(session.wallet, winner.account.address, 10n * TOKEN);
  await run(wallet, ERC20.v0_1.transfer.invocation(xlm().engine, gas(), { receiver: winner.account.address, amount: 3n * TOKEN }));
  await exit(winner, user, 2n * TOKEN);
  await until("the cash-out", async () => (await paid(user, winner)) === 2n * TOKEN);
  const account = async (of: Wallet) =>
    (await session.hub.account({ operator: session.operator, token: xlm().stellar, player: Buffer.from(of.account.address) })).result;
  assert.deepEqual(await account(winner), { deposited: 0n, paid: 2n * TOKEN, result: 3n * TOKEN });
  assert.equal((await account(wallet)).result, -3n * TOKEN);

  const council = { threshold: 3, members: members.map(({ url, key }) => ({ url, key })) };
  const { number } = (await session.hub.standing({ operator: session.operator })).result;
  const block = (await session.client.getChainTip()).blockHeight - 1n;
  const post = (result: bigint, state?: Uint8Array, ahead = 1n) => {
    const players = [{ player: Buffer.from(winner.account.address), result }];
    const results = { number: number + ahead, tokens: [{ token: xlm().stellar, players }], block, state };
    return askCouncil(council, operator(), { results }, resultsMessage(session.hub, session.operator, results));
  };
  await assert.rejects(post(3n * TOKEN + 1n), /says something else of what .* won/);
  await assert.rejects(post(3n * TOKEN, Buffer.alloc(32, 1)), /another state after block/);
  assert.equal((await post(3n * TOKEN)).length, 2);
  assert.equal((await post(3n * TOKEN, await stateAfter(session.client, block))).length, 2);
  // Its count can begin again and the hub takes older ones too, so it remembers what it signed last.
  const dbs = ["one", "two"].map((name) => new DatabaseSync(join(root, name, "seen.db"), { timeout: 5000 }));
  t.after(() => dbs.forEach((db) => db.close()));
  const last = "SELECT value FROM note WHERE name = 'resultsAt'";
  assert.deepEqual(dbs.map((db) => db.prepare(last).get()!.value), [String(block), String(block)]);
  dbs.forEach((db) => db.exec(`UPDATE note SET value = '${block + 1n}' WHERE name = 'resultsAt'`));
  await assert.rejects(post(3n * TOKEN), new RegExp(`signed results of block ${block + 1n} already`));
  dbs.forEach((db) => db.exec(`UPDATE note SET value = '${block}' WHERE name = 'resultsAt'`));
  // Signed ahead, they could answer for the operator when its members no longer do.
  const since = performance.now();
  await assert.rejects(post(3n * TOKEN, undefined, 2n), new RegExp(`The hub takes results ${number + 1n} next, not ${number + 2n}`));
  assert(performance.now() - since > 9000, "its server may only be a ledger behind, so it asks again for a while");
  await assert.rejects(post(3n * TOKEN, undefined, 0n), /are on Stellar already/);
  // The one from ahead is kept with the reason, though its engine says the same of the players. One that Stellar has already can do no harm.
  const keptOf = (number: bigint) => ["one", "two"].map((name) => unsignedIn(join(root, name)).filter(({ body }) => fromText(body).results?.number === number).map(({ is, why }) => `${is}: ${why}`));
  await sleep(3000);
  assert.deepEqual(keptOf(number + 2n), Array(2).fill([`unknown: The hub takes results ${number + 1n} next, not ${number + 2n}`]));
  await until("the other to go", () => keptOf(number).flat().length === 0);
  // While nobody can say which number is next, it stays open.
  const silent = t.mock.method(rpc.Server.prototype, "simulateTransaction", async () => { throw new Error("fetch failed"); });
  await assert.rejects(post(3n * TOKEN), /fetch failed/);
  await sleep(3000);
  assert.deepEqual(keptOf(number + 1n).map((all) => all.filter((one) => /^open/.test(one)).length), [1, 1]);
  silent.mock.restore();
  await until("it to be decided", () => keptOf(number + 1n).flat().every((one) => !/^open/.test(one)));
  // One about a block that is counted already can't be told any more, and is kept all the same.
  const past = { results: { number: number + 1n, tokens: [{ token: xlm().stellar, players: [{ player: Buffer.from(winner.account.address), result: 99n * TOKEN }] }], block: block - 1n } };
  await assert.rejects(askCouncil(council, operator(), past, Buffer.alloc(1)), /are counted up to block \d+ already/);
  await until("it is kept", () => ["one", "two"].every((name) => unsignedIn(join(root, name)).some(({ is, why, body }) => is === "unknown" && /counted up to/.test(why!) && body === toText(past))));
  // Two questions at once: the later one doesn't move the count on under the earlier.
  await run(wallet, ERC20.v0_1.transfer.invocation(xlm().engine, gas(), { receiver: winner.account.address, amount: TOKEN }));
  const books = openBooks("http://127.0.0.1:9664", join(root, "books.db"), session.tokens);
  t.after(books.stop);
  const won = (result: bigint) => [{ token: xlm().stellar, player: toBase58(winner.account.address), result }];
  // The transfer can be in the newest block, and that one doesn't count yet.
  const { blockHeight: now } = await session.client.getChainTip();
  await until("the block after it", async () => (await session.client.getChainTip()).blockHeight > now);
  const settled = async (at: bigint, result: bigint) => {
    for (;;) {
      const found = await books.check(at, won(result));
      if (found.at >= at) return found;
    }
  };
  await settled(block - 1n, 3n * TOKEN);
  assert.deepEqual(await Promise.all([books.check(block, won(3n * TOKEN)), books.check(now, won(4n * TOKEN))]), [{ at: block, wrong: undefined }, { at: now, wrong: undefined }]);
  assert.equal((await books.check(now, won(3n * TOKEN))).wrong?.player, toBase58(winner.account.address));
  // An hour later that block says nothing of whether the session goes on.
  const { now: time } = Date;
  const clock = t.mock.method(Date, "now", () => time() + 3_700_000);
  await assert.rejects(post(3n * TOKEN), /is from too long ago/);
  clock.mock.restore();
  // A sign of life needs nothing of the count. That is stuck here, with a question about players that waits for it.
  const counts = ["one", "two"].map((name) => new DatabaseSync(join(root, name, "results.db"), { timeout: 5000 }));
  counts.forEach((db) => db.exec("BEGIN EXCLUSIVE"));
  const later = (await session.client.getChainTip()).blockHeight - 1n;
  const ask = (block: bigint, players: object[], after = 1n) => {
    const results = { number: number + after, tokens: players.length ? [{ token: xlm().stellar, players }] : [], block } as never;
    return askCouncil(council, operator(), { results }, resultsMessage(session.hub, session.operator, results));
  };
  const won4 = (result = 4n * TOKEN) => [{ player: Buffer.from(winner.account.address), result }];
  await assert.rejects(ask(later, won4(99n * TOKEN)), /Only 1 of 3 signatures/);
  assert.deepEqual(members.map((m) => m.report().open), [1, 1]);
  const asked = performance.now();
  assert.equal((await ask((await session.client.getChainTip()).blockHeight - 1n, [])).length, 2);
  assert(performance.now() - asked < 5000, "it waited for the count");
  // The count doesn't go on to a later one before it has said what is wrong with the first.
  let newestAsked = 0n;
  /** Another one each time, as two questions about one block can be the same. */
  const tip = async () => {
    for (let at; ; await sleep(20)) if ((at = (await session.client.getChainTip()).blockHeight - 1n) > newestAsked) return (newestAsked = at);
  };
  await assert.rejects(ask(await tip(), won4()), /Only 1 of 3 signatures/);
  counts.forEach((db) => (db.exec("ROLLBACK"), db.close()));
  await until("the count to go on", () => members.every((m) => !m.report().open));
  assert(["one", "two"].every((name) => unsignedIn(join(root, name)).some(({ is, body }) => is === "refused" && fromText(body).results?.block === later)));
  // Nor past one that only Stellar's silence left open.
  const quiet = t.mock.method(rpc.Server.prototype, "simulateTransaction", async () => { throw new Error("fetch failed"); });
  const both = [await tip()];
  await assert.rejects(ask(both[0]!, won4()), /fetch failed/);
  both.push(await tip());
  await assert.rejects(ask(both[1]!, won4()), /Only 1 of 3 signatures/);
  assert.deepEqual(members.map((m) => m.report().open), [2, 2]);
  quiet.mock.restore();
  await until("both to be found right", () => members.every((m) => !m.report().open));
  assert(["one", "two"].every((name) => !unsignedIn(join(root, name)).some(({ body }) => both.includes(fromText(body).results?.block))));
  // While Stellar takes a question and never answers it, one that is right doesn't hide one that is wrong after it, and isn't lost by that.
  const silence = Promise.withResolvers<never>();
  const hanging = t.mock.method(rpc.Server.prototype, "simulateTransaction", () => silence.promise);
  // The session may ask meanwhile too, every five minutes, and its stop waits for that. The library gives such a question up after 30 seconds.
  t.after(() => silence.reject(new Error("fetch failed")));
  const first = await tip();
  await assert.rejects(ask(first, won4()), /Only 1 of 3 signatures/);
  const second = await tip(), then = performance.now();
  const wrong = assert.rejects(ask(second, won4(99n * TOKEN)), /Only 1 of 3 signatures/);
  await until("the wrong one", () => ["one", "two"].every((name) => unsignedIn(join(root, name)).some(({ is, body }) => is === "refused" && fromText(body).results?.block === second)));
  assert(performance.now() - then < 25_000, "it waited for Stellar");
  await wrong;
  // It may ask for the first again meanwhile.
  await assert.rejects(ask(first, won4()), /Only 1 of 3 signatures/);
  assert.deepEqual(members.map((m) => m.report().open), [1, 1]);
  hanging.mock.restore();
  await until("the right one", () => members.every((m) => !m.report().open));
  assert(["one", "two"].every((name) => !unsignedIn(join(root, name)).some(({ body }) => fromText(body).results?.block === first)));
  // With a clock that is ahead they still wait with the count, as a round can take several transactions at one block.
  const isAhead = t.mock.method(Date, "now", () => time() + 900_000);
  const round = await tip();
  assert.equal((await ask(round, won4())).length, 2);
  await sleep(5000);
  assert.equal((await ask(round, [{ player: Buffer.from(randomBytes(32)), result: 0n }])).length, 2);
  isAhead.mock.restore();
  // A number that is too high for a server of Stellar's that is behind may still be right.
  const { simulateTransaction } = rpc.Server.prototype;
  const behind = t.mock.method(rpc.Server.prototype, "simulateTransaction", async function (this: rpc.Server, ...of: Parameters<typeof simulateTransaction>) {
    return { ...(await simulateTransaction.apply(this, of)), latestLedger: 1 };
  });
  await assert.rejects(ask(await tip(), won4(), 2n), /Only 1 of 3 signatures/);
  await sleep(3000);
  assert.deepEqual(members.map((m) => m.report().open), [1, 1]);
  behind.mock.restore();
  await until("it to be too high", () => members.every((m) => !m.report().open));
  assert(["one", "two"].every((name) => unsignedIn(join(root, name)).some(({ is, why }) => is === "unknown" && /takes results/.test(why ?? ""))));
});

test("a member signs neither more than was cashed out nor another state", async (t) => {
  await holdResults(t);
  const council = { threshold: 3, members: members.map(({ url, key }) => ({ url, key })) };
  const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: 23n * TOKEN, amount: TOKEN };
  const keptBy = (name: string) => unsignedIn(join(root, name)).filter(({ is }) => is === "refused");
  const before = keptBy("one").length;
  const committed = log.find((e: any) => e.kind === "committed" && e.bundle.commits.length) as any;
  // Each signature comes after a write that waits for the disk, whichever way it was asked.
  const written = () => {
    const db = new DatabaseSync(join(root, "one", "seen.db"), { readOnly: true });
    const { value } = db.prepare("SELECT value FROM note WHERE name = 'signatures'").get() as { value: string };
    db.close();
    return Number(value);
  };
  const next = (await session.hub.standing({ operator: session.operator })).result.number + 1n, at = BigInt(members[0]!.report().block);
  const right = { number: next, tokens: [], block: at, state: Buffer.from(await stateAfter(session.client, at)) };
  for (const [claim, message] of [[{ results: right }, resultsMessage(session.hub, session.operator, right)], [{ bundle: committed.bundle }, bundleMessage(session.hub, session.operator, committed.bundle)]] as [Claim, Buffer][]) {
    const was = written();
    assert.equal((await askCouncil({ threshold: 2, members: [members[0]!] }, operator(), claim, message)).length, 1);
    assert(written() > was, Object.keys(claim)[0]);
  }
  // What the session says of its own blocks, or doesn't, hides nothing: only those that the member ran count.
  newest = 1e9;
  // It can be about a block that they haven't run yet, for all that they know.
  tells = false;
  await assert.rejects(askCouncil(council, operator(), { out }, Buffer.alloc(1)), /Only 1 of 3 signatures; .*Not seen up to block \d+/);
  await sleep(3000);
  assert.deepEqual([keptBy("one").length, members[0]!.report().open], [before, 1]);
  assert.match(members[0]!.report().why!, /doesn't say which block is its newest/);
  assert.equal(log.filter(({ name, why }: any) => name === "one" && /which block is its newest/.test(why)).length, 1);
  // One that is far too high doesn't put it off for good.
  tells = 9e15;
  await until("it to be heard", () => !members[0]!.report().why);
  await sleep(1000);
  tells = true;
  await until("the refusal", () => ["one", "two"].every((name) => keptBy(name).length === before + 1));
  newest = undefined;
  assert.match(keptBy("one").at(-1)!.why!, /Not seen up to block \d+: our engine made no such cash-out/);
  const [commit] = committed.bundle.commits;
  const bundle = { ...committed.bundle, actions: [], commits: [{ ...commit, state: Buffer.alloc(8, 9) }] };
  await assert.rejects(askCouncil(council, operator(), { bundle } as Claim, Buffer.alloc(1)), /says something else of commit/);
  const later = { ...bundle, commits: [{ ...commit, number: commit.number + 1000n }] };
  await assert.rejects(askCouncil(council, operator(), { bundle: later } as Claim, Buffer.alloc(1)), /Not seen up to block/);
  // Nor does a block that isn't there yet.
  const { number } = (await session.hub.standing({ operator: session.operator })).result;
  const block = (await session.client.getChainTip()).blockHeight + 1_000_000n;
  const results = { number: number + 1n, tokens: [{ token: xlm().stellar, players: [{ player: Buffer.from(wallet.account.address), result: TOKEN }] }], block };
  await assert.rejects(askCouncil(council, operator(), { results }, Buffer.alloc(1)), /Not counted up to block/);
  await until("the refusals", () => keptBy("one").length === before + 4);
  // Each keeps it once, under the operator's signature, and tells the session.
  const kept = keptBy("one");
  assert.deepEqual(kept.slice(before).map(({ body }) => body), [{ out }, { bundle }, { bundle: later }, { results }].map(toText));
  const { header, body } = kept.at(-1)!;
  assert.equal(await whatIsAsked(header, operator().rawPublicKey(), members[0]!.key), hashOf(body));
  assert.match(members[0]!.report().refused!.why, /which the session hadn't made/);
  assert.equal(members[0]!.report().open, undefined);
  // The hub's client takes a player as text too, so a signature for this would count.
  const asText = { number: number + 1n, tokens: [{ token: xlm().stellar, players: [{ player: Buffer.from(wallet.account.address).toString("base64"), result: 9n * TOKEN }] }], block: block - 1_000_000n };
  await assert.rejects(askCouncil(council, operator(), { results: asText } as never, Buffer.alloc(1)), /text where bytes belong/);
  await until("this one too", () => /text where bytes belong/.test(keptBy("one").at(-1)!.why!));
  // Others that keep coming don't put it off.
  const since = performance.now();
  const stream = Array.from({ length: 30 }, async (_, i) => {
    await sleep(500 * i);
    await assert.rejects(askCouncil(council, operator(), { out: { ...out, total: (24n + BigInt(i)) * TOKEN } }, Buffer.alloc(1)), /Not seen up to block/);
  });
  await until("the first of them", () => keptBy("one").some(({ body }) => body === toText({ out: { ...out, total: 24n * TOKEN } })));
  assert(performance.now() - since < 14_000, "it waits ten seconds for its engine, and then only for a block");
  await Promise.all(stream);
});

test("members sign nothing more of a contract that refused a secret, and go on with the others and with cash-outs", async (t) => {
  const council = { threshold: 3, members: members.map(({ url, key }) => ({ url, key })) };
  const { bundle } = log.find((e: any) => e.kind === "committed" && e.bundle.commits.length) as any;
  const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: 20n * TOKEN, amount: 20n * TOKEN };
  const signed = (claim: Claim) =>
    askCouncil(council, operator(), claim, "out" in claim ? cashOutMessage(session.hub, session.operator, claim.out) : bundleMessage(session.hub, session.operator, bundle)).then((all) => all.length);
  const dbs = ["one", "two"].map((name) => new DatabaseSync(join(root, name, "seen.db"), { timeout: 5000 }));
  const forget = () => dbs.forEach((db) => db.exec("DELETE FROM refused"));
  t.after(() => (forget(), dbs.forEach((db) => db.close())));
  const refuse = (contract: Uint8Array) => dbs.forEach((db) => db.prepare("INSERT INTO refused VALUES (?, ?)").run(toBase58(contract as typeof game), "It left a secret out"));
  refuse(session.tasks);
  assert.deepEqual([await signed({ bundle }), await signed({ out })], [2, 2]);
  refuse(game);
  await assert.rejects(signed({ bundle }), /Only 1 of 3 signatures; .*Signs nothing more of .*It left a secret out/);
  assert.equal(await signed({ out }), 2);
  await sleep(2000);
  assert(["one", "two"].every((name) => unsignedIn(join(root, name)).some(({ is, why }) => is === "unknown" && /It left a secret out/.test(why!))));
  const { state, why } = await (await fetch(members[0]!.url)).json() as { state: string; why: string };
  assert.deepEqual([state, /^Signs nothing more of 2/.test(why)], ["watching", true]);
});

test("it takes enough signatures, whoever is missing, and says what the others answered", async (t) => {
  const seed = Keypair.random();
  const message = Buffer.from("x");
  const signs = { signature: Buffer.from(seed.sign(message)).toString("base64") };
  const answers: object[] = [];
  const stub = createServer((request, response) => response.end(JSON.stringify(answers[Number(request.url!.split("/")[1])]))).listen(9669, "127.0.0.1");
  await once(stub, "listening");
  t.after(() => stub.close());
  const at = (i: number) => ({ url: `http://127.0.0.1:9669/${i}/`, key: seed.publicKey() });
  const nobody = { url: "http://127.0.0.1:9/", key: seed.publicKey() };
  const claim: Claim = { out: { token: "t", player: new Uint8Array(32) as any, to: user, total: 1n, amount: 1n } };
  const ask = (...members: { url: string; key: string }[]) => askCouncil({ threshold: 3, members }, seed, claim, message);
  answers.push(signs, signs, { error: "Not seen up to block 7" }, { state: "watching", block: 5 }, { state: "watching", block: 9 }, { state: "waiting", block: 99 });
  assert.deepEqual((await ask(at(0), nobody, at(1))).map((s) => s.signer), [1, 3]);
  await assert.rejects(ask(at(0), at(2)), /Only 2 of 3 signatures; .*Not seen up to block 7$/);
  await assert.rejects(ask(at(0), nobody), /Only 2 of 3 signatures/);
  // The second highest, of those at work.
  assert.equal(await reachedBy({ threshold: 3, members: [at(3), nobody, at(4), at(5)] }), 5);
  assert.equal(await reachedBy({ threshold: 3, members: [at(3), nobody, at(5)] }), undefined);
});

test("a member looks into nothing that its operator did not ask", async () => {
  const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: TOKEN, amount: TOKEN };
  const council = { threshold: 3, members: members.map(({ url, key }) => ({ url, key })) };
  await assert.rejects(askCouncil(council, Keypair.random(), { out }, Buffer.alloc(1)), /Only the operator may ask/);
  const { url } = members[0]!;
  assert.equal((await fetch(new URL("sign", url), { method: "POST", body: toText({ out }) })).status, 401);
  // The operator's word for one question is not good for another.
  const headers = { [ASKED_BY]: askedBy(operator(), toText({ out }), members[0]!.key) };
  const other = toText({ out: { ...out, total: 2n * TOKEN } });
  assert.equal((await fetch(new URL("sign", url), { method: "POST", headers, body: other })).status, 401);
  // Nor is what one member was asked, for another.
  const [own, others] = await Promise.all(members.slice(0, 2).map((m) => fetch(new URL("sign", m.url), { method: "POST", headers, body: toText({ out }) })));
  assert.deepEqual([own!.status, others!.status], [200, 401]);
  // Nobody else's question is even read.
  const stranger = connectSocket(Number(new URL(url).port), "127.0.0.1");
  const forged = askedBy(Keypair.random(), other);
  stranger.write(`POST /sign HTTP/1.1\r\nhost: x\r\n${ASKED_BY}: ${forged}\r\ncontent-length: 900000\r\n\r\n`);
  const [answer] = await once(stranger, "data", { signal: AbortSignal.timeout(4000) });
  assert.match(String(answer), /^HTTP\/1.1 401/);
  stranger.destroy();
});

test("a member that says far too much is not listened to", async (t) => {
  let sent = 0;
  const loud = createServer(async (_, response) => {
    response.on("error", () => {});
    for (; !response.destroyed && sent < 50_000_000; sent += 100_000) {
      if (!response.write(Buffer.alloc(100_000, " "))) await Promise.race([once(response, "drain"), once(response, "close")]);
    }
    response.end("{}");
  }).listen(9668, "127.0.0.1");
  await once(loud, "listening");
  t.after(() => loud.close());
  const council = { threshold: 2, members: [{ url: "http://127.0.0.1:9668/", key: Keypair.random().publicKey() }] };
  const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: TOKEN, amount: TOKEN };
  await assert.rejects(askCouncil(council, operator(), { out }, Buffer.alloc(1)), /says too much/);
  assert.equal(await reachedBy(council), undefined);
  assert(sent < 20_000_000, `it sent ${sent} bytes`);
});

test("a claim too long for the council is refused, so that it is made smaller", async () => {
  const council = { threshold: 3, members: members.map((m) => ({ url: m.url, key: m.key })) };
  const bundle = { app: "x".repeat(1_000_000), commits: [], actions: [] };
  await assert.rejects(askCouncil(council, operator(), { bundle } as Claim, Buffer.alloc(1)), Refused);
});

test("a member that watches one session does not join another", async () => {
  await assert.rejects(meetCouncil([members[0]!.url], 2), /watches another session/);
  const council = { threshold: 3, members: members.map((m) => ({ url: m.url, key: m.key })) };
  const urls = members.map((m) => m.url.slice(0, -1));
  assert(isCouncil(council, { urls, threshold: 3 }));
  assert(!isCouncil(council, { urls, threshold: 2 }) && !isCouncil(council, { urls: urls.slice(1), threshold: 3 }));
  // The operator could have each member sign another history.
  await assert.rejects(meetCouncil(urls, 2), /from 3 to 3, not 2/);
});

test("a member killed before it compared its blocks does so when it is back", async () => {
  const lying = { session: `${shown}lies/` };
  const first = await watch("hasty", 9666, lying);
  const height = async () => (await (await fetch(first.url)).json()).block as number;
  // Once it has seen the first cash-out it still signs nothing, as the hub doesn't have its key.
  const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: TOKEN, amount: TOKEN };
  const ask = () => askCouncil({ threshold: 2, members: [first] }, operator(), { out }, Buffer.alloc(1)).then(() => "it signed", (e: Error) => e.message);
  const said = await until("its answer", async () => {
    const why = await ask();
    return /Not (seen|watching)/.test(why) ? "" : why;
  });
  assert.match(String(said), /The hub does not have/);
  assert.equal((await (await fetch(first.url)).json()).signs, false);
  await until("some blocks", async () => (await height()) > 30);
  await first.stop();
  // As a kill leaves it: its engine has made blocks whose hashes were never looked at.
  const seen = new DatabaseSync(join(root, "hasty", "seen.db"));
  const known = Number(seen.prepare("SELECT value FROM note WHERE name = 'height'").get()!.value) - 10;
  seen.prepare("UPDATE note SET value = ? WHERE name IN ('height', 'compared')").run(String(known));
  seen.prepare("DELETE FROM past WHERE height > ?").run(known);
  seen.close();
  tamper = (blocks) => blocks.map((b) => (b.height === known + 3 ? { ...b, eventsHash: b.storageHash } : b));
  const again = await watch("hasty", 9666, lying);
  try {
    await until("the difference", () => log.some((e: any) => e.name === "hasty" && new RegExp(`Block ${known + 3} `).test(e.why ?? "")));
    assert.equal(again.state, "stopped");
  } finally {
    tamper = (blocks) => blocks;
    await again.stop();
  }
});

/** A member's folder of its own, and copies of it. */
function folderOf(name: string, port: number) {
  const dir = join(root, name), files = (from: string) => readdirSync(from).filter((file) => /^(seen|results)\.db|^(engine|differs\.json)$/.test(file));
  const read = () => {
    const seen = new Seen(join(dir, "seen.db")), { height } = seen;
    seen.close();
    return height;
  };
  /** Runs it until it is some blocks further, and says from where it went on. */
  const runs = async () => {
    const from = log.length, height = existsSync(join(dir, "seen.db")) ? read() : 1;
    const member = await watch(name, port);
    try {
      await until("more blocks", () => member.state === "stopped" || (member.state === "watching" && member.report().block > height + 40));
      assert.equal(member.why, undefined);
      return (log.slice(from).find((e: any) => e.name === name && e.kind === "watching") as unknown as { block: number }).block;
    } finally {
      await member.stop();
    }
  };
  // The engine wants its folders' modes as they were.
  const put = (from: string, to: string, all: string[]) => {
    mkdirSync(to, { recursive: true });
    execFileSync("cp", ["-Rp", ...all.map((file) => join(from, file)), to]);
  };
  const copy = (to: string) => put(dir, join(root, to), files(dir));
  const back = (from: string, which = /./) => {
    for (const file of files(dir)) if (which.test(file)) rmSync(join(dir, file), { recursive: true });
    put(join(root, from), dir, files(join(root, from)).filter((file) => which.test(file)));
  };
  return { dir, read, runs, copy, back };
}

test("a member goes on after a power cut that left some of its files older than others", async () => {
  const { read, runs, copy, back } = folderOf("cut", 9668);
  await runs();
  copy("cut-older");
  const older = read();
  await runs();
  copy("cut-newer");
  const newer = read();
  assert.ok(newer > older);
  for (const which of [/^seen/, /^engine/, /^results/, /^(seen|results)/, /^(engine|results)/]) {
    back("cut-newer");
    back("cut-older", which);
    const from = await runs();
    // It goes on from what it has, and not from the first block.
    if (which.test("engine")) assert.ok(from >= older - 1 && from < newer, `${which}: from ${from}, with ${older} and ${newer}`);
    else assert.ok(from >= newer - 1, `${which}: from ${from}, with ${older} and ${newer}`);
  }
});

test("a power cut leaves no winnings counted of blocks that a member doesn't remember", async (t) => {
  await holdResults(t);
  const { dir, runs, copy, back } = folderOf("count", 9668), moved = `${shown}moved/`;
  t.after(() => [shownTo, bent] = [Infinity, undefined]);
  await runs();
  copy("count-older");
  shownTo = session.journal.newest;
  const member = await watch("count", 9668, { session: moved });
  const heightIn = (name: string) => {
    const db = new DatabaseSync(join(root, name, readdirSync(join(root, name)).find((file) => /^results.*\.db$/.test(file))!));
    const height = Number(db.prepare("SELECT value FROM note WHERE name = 'height'").get()!.value);
    db.close();
    return height;
  };
  let counted = 0;
  try {
    await until("the last block shown", () => member.report().block === shownTo);
    const disk = watchLog(t, join(dir, "seen.db"));
    const block = shownTo + 20;
    // What comes from Stellar is written so too, so nothing does meanwhile.
    const { getEvents, simulateTransaction } = rpc.Server.prototype;
    t.mock.method(rpc.Server.prototype, "getEvents", function (this: rpc.Server, ...of: Parameters<typeof getEvents>) {
      return counted ? getEvents.apply(this, of) : Promise.reject(new Error("fetch failed"));
    });
    // It has counted by the time it asks the hub for its key.
    t.mock.method(rpc.Server.prototype, "simulateTransaction", function (this: rpc.Server, ...of: Parameters<typeof simulateTransaction>) {
      if (!counted && heightIn("count") >= block) {
        copy("count-cut");
        writeFileSync(join(root, "count-cut", "seen.db-wal"), disk.log().subarray(0, disk.onDisk));
        counted = heightIn("count-cut");
      }
      return simulateTransaction.apply(this, of);
    });
    const { number } = (await session.hub.standing({ operator: session.operator })).result;
    const tokens = [{ token: xlm().stellar, players: [{ player: Buffer.from(wallet.account.address), result: 0n }] }];
    const asked = askCouncil({ threshold: 2, members: [member] }, operator(), { results: { number: number + 1n, tokens, block: BigInt(block) } }, Buffer.alloc(1)).then(() => {}, () => {});
    // Writing down what it's asked waits for the disk, so the blocks come after that.
    await until("the question", () => unsignedIn(dir).length);
    shownTo = Infinity;
    await asked;
    await until("the count", () => counted);
  } finally {
    t.mock.restoreAll();
    await member.stop();
  }
  const cut = new Seen(join(root, "count-cut", "seen.db"));
  const remembered = cut.height;
  cut.close();
  assert.ok(counted <= remembered, `counted up to ${counted}, and remembers up to ${remembered}`);
  // Its engine wrote less, and the session gives another block from there on.
  back("count-cut");
  back("count-older", /^engine/);
  bent = counted;
  const again = await watch("count", 9668, { session: moved });
  await until("the end", () => again.state === "stopped").finally(() => again.stop());
  assert.match(again.why!, /was another one before/);
});

test("a member that finds something wrong while it waits for Stellar signs nothing more", async (t) => {
  const dir = join(root, "waits");
  mkdirSync(dir);
  new Seen(join(dir, "seen.db")).close();
  // The hub has this key, so it would sign.
  copyFileSync(join(root, "one", "key.json"), join(dir, "key.json"));
  const { bundle } = log.find((e: any) => e.kind === "committed" && e.bundle.commits.length) as any;
  const member = await watch("waits", 9668, { session: `${shown}altered/` });
  const ask = () => askCouncil({ threshold: 2, members: [{ url: member.url, key: members[0]!.key }] }, operator(), { bundle }, bundleMessage(session.hub, session.operator, bundle));
  const [isAsked, isOver] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  t.after(() => (isOver.resolve(), tamper = (blocks) => blocks));
  try {
    await until("its first signature", () => ask().then((all) => all.length === 1, () => false));
    const db = new DatabaseSync(join(dir, "seen.db"), { timeout: 5000 });
    db.exec("DELETE FROM note WHERE name = 'signer'");
    db.close();
    const { simulateTransaction } = rpc.Server.prototype;
    t.mock.method(rpc.Server.prototype, "simulateTransaction", async function (this: rpc.Server, ...of: Parameters<typeof simulateTransaction>) {
      isAsked.resolve();
      await isOver.promise;
      return simulateTransaction.apply(this, of);
    });
    const asked = assert.rejects(ask(), /Signs nothing more: Block/);
    await isAsked.promise;
    tamper = (blocks) => blocks.map((b) => ({ ...b, eventsHash: toBase58(randomBytes(32) as Uint8Array as Parameters<typeof toBase58>[0]) }));
    await until("the doubt", () => member.state === "stopped");
    isOver.resolve();
    await asked;
  } finally {
    await member.stop();
  }
});

test("whatever a member finds wrong is held against the session only if its own folder is new, or a state of it was the session's", async (t) => {
  await holdResults(t);
  const { dir, runs, copy, back } = folderOf("judge", 9668), LOST = /may have lost something/;
  // Its engine and its memory end at the same block.
  const top = shownTo = 100;
  const first = await watch("judge", 9668, { session: `${shown}moved/` });
  await until("its last block", () => first.report().block === top).finally(() => first.stop());
  copy("judge-good");
  const zeros = Buffer.alloc(32), other = toBase58(randomBytes(32) as Uint8Array as Parameters<typeof toBase58>[0]);
  const { number } = (await session.hub.standing({ operator: session.operator })).result;
  t.after(() => [tamper, shownTo] = [(blocks) => blocks, Infinity]);
  /** Alters what the session gives from this block on. */
  const lies = (what: object) => (from: number) => void (tamper = (blocks) => blocks.map((b) => (b.height >= from ? { ...b, ...what } : b)));
  const paths = {
    events: { says: /its calls make something else/, set: lies({ eventsHash: other }) },
    state: { says: /another state than it says/, set: lies({ storageHash: other }) },
    "signed on Stellar": { says: /than the one that was signed on Stellar/, set: (from: number, db: DatabaseSync) => void db.prepare("INSERT OR REPLACE INTO note VALUES ('states', ?)").run(JSON.stringify([[from, "00".repeat(32)]])) },
    "a wrong state": { says: /another state/, set: () => {}, asked: { tokens: [], state: zeros } },
    "a wrong count": { says: /says something else of what .* won/, set: () => {}, asked: { tokens: [{ token: xlm().stellar, players: [{ player: randomBytes(32), result: TOKEN }] }] } },
  } as Record<string, { says: RegExp; set: (from: number, db: DatabaseSync) => void; asked?: object }>;
  for (const [path, { says, set, asked }] of Object.entries(paths)) for (const folder of ["old", "new", "proven", "unlike"]) {
    const name = `${path}, ${folder} folder`, isAsked = !!asked, isOld = folder === "old" || folder === "unlike";
    // With another first block than the session's no state can be compared, so its folder is never proven.
    const isSeen = !isAsked && (folder !== "unlike" || path === "events"), isUnknown = folder === "unlike" && path === "a wrong state";
    const isTold = () => log.slice(before).some((e: any) => e.name === "judge" && (e.kind === "disagrees" || e.kind === "refused"));
    back("judge-good");
    rmSync(join(dir, "differs.json"), { force: true });
    const db = new DatabaseSync(join(dir, "seen.db"));
    // The memory is a step behind the engine, so nothing new is made before these are looked at.
    const isBehind = isOld && isAsked || folder === "old" && path === "signed on Stellar";
    if (isBehind) db.exec(`UPDATE note SET value = '${top - 20}' WHERE name = 'height'; DELETE FROM past WHERE height > ${top - 20}`);
    if (isBehind) db.exec(`INSERT OR REPLACE INTO note VALUES ('compared', '${top - 20}')`);
    if (folder === "new") db.exec("INSERT OR REPLACE INTO note VALUES ('spoiled', 'yes'), ('height', '1'); DELETE FROM past");
    if (folder === "unlike") db.exec("UPDATE note SET value = 'no' WHERE name = 'alike'");
    // In a new folder before any state was compared, and in a proven one well after.
    const from = isBehind ? top - 5 : folder === "new" ? 5 : folder === "proven" ? top + 45 : top + 1;
    set(from, db);
    db.close();
    const before = log.length, last = isBehind ? top : top + 60;
    if (isAsked) shownTo = last;
    const member = await watch("judge", 9668, { session: isAsked ? `${shown}moved/` : `${shown}lies/` });
    try {
      if (isAsked) {
        await until("its last block", () => member.report().block === last);
        await assert.rejects(askCouncil({ threshold: 2, members: [member] }, operator(), { results: { number: number + 1n, block: BigInt(last), ...asked } } as Claim, Buffer.alloc(1)), isUnknown ? /another first block/ : says, name);
        if (folder === "old") {
          assert.deepEqual([isTold(), unsignedIn(dir).map(({ is }) => is)], [false, ["open"]], name);
          shownTo = Infinity;
          await until(`${name}, once its folder is good`, isTold);
        }
      } else await until(name, () => member.why || (!isSeen && member.report().block > top + 45));
    } finally {
      await member.stop();
      [tamper, shownTo] = [(blocks) => blocks, Infinity];
    }
    assert.equal(isTold(), isAsked ? !isUnknown : !isOld, name);
    // It keeps what it was given in any case, and signs nothing until it's past that only if the folder can't be what is wrong.
    const differs = join(dir, "differs.json");
    assert.equal(existsSync(differs) && JSON.parse(readFileSync(differs, "utf8")).isPast, isSeen && isOld, name);
    assert.equal(existsSync(differs), isSeen, name);
    assert.deepEqual(unsignedIn(dir).map(({ is }) => is), isAsked ? [isUnknown ? "unknown" : "refused"] : [], name);
    assert.equal(!!member.why, isSeen, name);
    if (isSeen) assert.match(member.why!, says, name);
    assert.equal(LOST.test(member.why ?? ""), isSeen && isOld, name);
  }
  const behind = `INSERT OR REPLACE INTO note VALUES ('compared', '${top - 20}')`, late = "DELETE FROM past WHERE height > ", wrong = { eventsHash: other }, calls = /its calls make something else.*may have lost something/;
  const odd: [name: string, sql: string, lie: (block: number) => object, says?: RegExp][] = [
    // Ended before its engine's last blocks were compared, though the memory has signed long past them.
    ["never compared", `${behind}; ${late}${top - 20}`, (block) => (block > top - 5 && block <= top ? wrong : {}), /came out differently before we were stopped/],
    ["only old blocks had the right state", `${behind}; UPDATE note SET value = '${top - 20}' WHERE name = 'height'; ${late}${top - 20}`, (block) => (block > top ? wrong : {}), calls],
    ["no state can be compared", "UPDATE note SET value = 'no' WHERE name = 'alike'", (block) => ({ ...(block > top && { storageHash: other }), ...(block > top + 45 && wrong) }), calls],
    ["garbled before it ended", `INSERT INTO past VALUES (${top + 3}, 'garbled')`, () => ({})],
  ];
  for (const [name, sql, lie, says] of odd) {
    back("judge-good");
    rmSync(join(dir, "differs.json"), { force: true });
    const db = new DatabaseSync(join(dir, "seen.db")), before = log.length;
    db.exec(sql);
    db.close();
    if (!says) {
      await runs();
      const seen = new Seen(join(dir, "seen.db")), { compared } = seen;
      seen.close();
      assert(compared > top, `only ${compared} is written down`);
      continue;
    }
    tamper = (blocks) => blocks.map((b) => ({ ...b, ...lie(b.height) }));
    const member = await watch("judge", 9668, { session: `${shown}lies/` });
    try {
      await until(name, () => member.why);
    } finally {
      await member.stop();
      tamper = (blocks) => blocks;
    }
    assert.match(member.why!, says, name);
    assert(!log.slice(before).some((e: any) => e.name === "judge" && e.kind === "disagrees"), name);
  }
  // One block that is wrong each time it's given is found each time. An older folder is good from the first new block that is right in all.
  const lying: [field: string, lie: object, says: string][] = [
    ["time", { time: "1" }, "can't be run: it says that it was made"],
    ["form", { storageHash: "0OIl" }, "can't be run: one of its hashes is none"],
    ["calls", { txsHash: other }, "comes out differently: the calls that the session gives with it"],
    ["events", { eventsHash: other }, "comes out differently: its calls make something else"],
    ["state", { storageHash: other }, "comes out with another state than it says"],
  ];
  for (const [field, lie, says] of lying) for (const [where, block] of [["first of a new folder", 2], ["fifth of a new folder", 6], ["first new one of an old folder", top + 1], ["fifth new one of an old folder", top + 5], ["one that an old folder had", top - 5]] as const) {
    const name = `${field}, ${where}`, isHad = block === top - 5;
    // An engine's first block is of the year 1970, so no time is before it.
    if (field === "time" && block === 2) continue;
    // Whatever our engine isn't even given can't be its folder's fault.
    const isBlamed = field === "time" || field === "form" || !(isHad || block === top + 1);
    back("judge-good");
    rmSync(join(dir, "differs.json"), { force: true });
    const db = new DatabaseSync(join(dir, "seen.db"));
    if (block < 10) db.exec("INSERT OR REPLACE INTO note VALUES ('spoiled', 'yes'), ('height', '1'); DELETE FROM past");
    if (isHad) db.exec(`${behind}; UPDATE note SET value = '${top - 20}' WHERE name = 'height'; ${late}${top - 20}`);
    db.close();
    for (const isAgain of isBlamed ? [false] : [false, true]) {
      const before = log.length;
      tamper = (blocks) => blocks.map((b) => (b.height === block ? { ...b, ...lie } : b));
      const member = await watch("judge", 9668, { session: `${shown}lies/` });
      await until(`${name}, ${isAgain ? "again" : "at first"}`, () => member.why).finally(() => member.stop());
      tamper = (blocks) => blocks;
      const isTold = isAgain || isBlamed;
      assert(member.why!.includes(isHad && !isTold ? `Block ${block} came out differently before we were stopped` : `Block ${block} ${says}`), `${name}: ${member.why}`);
      assert.equal(LOST.test(member.why!), !isHad && !isTold, name);
      assert.equal(log.slice(before).some((e: any) => e.name === "judge" && e.kind === "disagrees"), isTold, name);
      if (isTold) assert.equal(JSON.parse(readFileSync(join(dir, "differs.json"), "utf8")).isPast, false, name);
    }
  }
  // The first block says whether states can be compared at all. Another state there is another engine's, and no hash is a wrong answer.
  for (const [hash, says] of [["0OIl", /Block 1 can't be run: one of its hashes is none/], [other, undefined]] as const) {
    back("judge-good");
    const db = new DatabaseSync(join(dir, "seen.db")), before = log.length;
    db.exec("INSERT OR REPLACE INTO note VALUES ('spoiled', 'yes')");
    db.close();
    tamper = (blocks) => blocks.map((b) => (b.height === 1 ? { ...b, storageHash: hash } : b));
    const member = await watch("judge", 9668, { session: `${shown}lies/` });
    let its = member.report();
    await until(`block 1 with ${hash}`, () => (its = member.report()).why || its.block > top).finally(() => member.stop());
    tamper = (blocks) => blocks;
    if (says) assert.match(its.why!, says);
    else assert.deepEqual([its.why, its.except], [undefined, undefined]);
    assert.equal(log.slice(before).some((e: any) => e.name === "judge" && e.kind === "disagrees"), !!says);
  }
  // Blocks in a wrong order or form have to come right too, but it goes by none of their numbers.
  const orders: [name: string, first: number, lie: (blocks: any[]) => any[], says: RegExp][] = [
    ["one missing in a new folder", 51, (blocks) => blocks.filter((b) => b.height !== 51), /Block 51 is missing/],
    ["numbers that nobody made", top + 1, (blocks) => blocks.map((b) => (b.height > top ? { ...b, height: b.height + 5_000_000 } : b)), /Block 101 is missing/],
    ["the same one again", top + 1, (blocks) => blocks.map((b) => (b.height > top ? { ...b, height: top } : b)), /Block 101 is missing/],
    ["back in time", top + 1, (blocks) => blocks.map((b) => (b.height === top + 1 ? { ...b, time: "0" } : b)), /Block 101 can't be run: it says that it was made/],
    ["a time with a zero before it", top + 1, (blocks) => blocks.map((b) => (b.height === top + 1 ? { ...b, time: `0${b.time}` } : b)), /Block 101 can't be run: no engine writes a time as 0/],
    ["a call that is none", top + 1, (blocks) => blocks.map((b) => (b.height === top + 1 ? { ...b, calls: ["zz"] } : b)), /Block 101 can't be run: no engine reads one of its calls/],
  ];
  for (const [name, first, lie, says] of orders) {
    back("judge-good");
    const file = join(dir, "differs.json");
    rmSync(file, { force: true });
    if (first < top) {
      const db = new DatabaseSync(join(dir, "seen.db"));
      db.exec("INSERT OR REPLACE INTO note VALUES ('spoiled', 'yes')");
      db.close();
    }
    tamper = lie;
    const before = log.length, member = await watch("judge", 9668, { session: `${shown}lies/` });
    await until(name, () => member.why).finally(() => member.stop());
    tamper = (blocks) => blocks;
    assert.match(member.why!, says, name);
    assert(log.slice(before).some((e: any) => e.name === "judge" && e.kind === "disagrees"), name);
    const { last } = JSON.parse(readFileSync(file, "utf8"));
    assert(last.block >= first && last.block <= first + 100, `${name}: until ${last.block}`);
    assert.equal(last.given?.height, name.startsWith("a ") || name === "back in time" ? first : undefined, `${name}: the block is kept`);
    shownTo = first - 1;
    const again = await watch("judge", 9668, { session: `${shown}moved/` });
    try {
      await until(`${name}, the block before`, () => again.report().block === shownTo);
      assert.match(again.report().why!, says, name);
      shownTo = Infinity;
      await until(`${name}, once it came right`, () => JSON.parse(readFileSync(file, "utf8")).isPast);
      assert(again.report().block >= last.block, name);
    } finally {
      await again.stop();
      shownTo = Infinity;
    }
  }
  // Nor does that end what it found wrong before. Something really wrong does that only in a later block.
  for (const [folder, block] of [["old", top + 60], ["new", top + 160]] as const) {
    back("judge-good");
    const file = join(dir, "differs.json"), found = { at: Date.now(), block, why: "What it found before" };
    writeFileSync(file, toText({ first: found, last: found }));
    if (folder === "new") {
      const db = new DatabaseSync(join(dir, "seen.db"));
      db.exec("INSERT OR REPLACE INTO note VALUES ('spoiled', 'yes')");
      db.close();
    }
    tamper = (blocks) => blocks.map((b) => (b.height > top ? { ...b, ...wrong } : b));
    const other = await watch("judge", 9668, { session: `${shown}lies/` });
    await until("the fault", () => other.why).finally(() => other.stop());
    tamper = (blocks) => blocks;
    assert.equal(LOST.test(other.why!), folder === "old");
    const { last, newest } = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual([last, newest.why, newest.given.height], [found, other.why, top + 1]);
    shownTo = block - 20;
    const again = await watch("judge", 9668, { session: `${shown}moved/` });
    try {
      await until("a block between the two", () => again.report().block === shownTo);
      assert.match(again.report().why!, /What it found before/);
      shownTo = Infinity;
      await until("the later one", () => JSON.parse(readFileSync(file, "utf8")).isPast);
      assert(again.report().block >= block);
    } finally {
      await again.stop();
    }
  }
});

test("a member that missed a deposit signs what came before it, whatever else it is asked while its engine's folder is old", async (t) => {
  await holdResults(t);
  const [gone, next] = [randomBytes(32), randomBytes(32)];
  // It has forgotten the first deposit, and the hub is from before hubs kept notes of them.
  const stellar = createServer(async (request, response) => {
    const body = await text(request), { id, method, params } = JSON.parse(body);
    if (method === "simulateTransaction" && Buffer.from(params.transaction, "base64").includes("newest")) {
      return void response.end(JSON.stringify({ jsonrpc: "2.0", id, result: { error: "HostError: Error(WasmVm, MissingValue)", events: [], latestLedger: 1 } }));
    }
    const answer = await (await fetch(net.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body })).json() as { result?: { events: { topic: string[]; value: string }[] } };
    if (method === "getEvents" && answer.result) {
      answer.result.events = answer.result.events.filter(({ topic, value }) => ![...topic, value].some((part) => Buffer.from(part, "base64").includes(gone)));
    }
    response.end(JSON.stringify(answer));
  }).listen(0, "127.0.0.1");
  await once(stellar, "listening");
  t.after(() => void stellar.close());
  const tip = async () => Number((await session.client.getChainTip()).blockHeight);
  for (const player of [gone, next]) {
    const args = { from: user, operator: session.operator, token: xlm().stellar, player, amount: TOKEN };
    (await (await session.hub.deposit(args, clientOptions(net, alice))).signAndSend()).result.unwrap();
  }
  const { view } = ERC20.v0_1.getBalanceOf, addr = next as Uint8Array as typeof session.port;
  await until("the credit", async () => (await whole(() => view({ client: session.client, address: xlm().engine, args: { addr } }))).value === TOKEN);
  const credited = await tip();
  await until("a full step after it", async () => await tip() > credited + 25);

  const dir = join(root, "missed");
  mkdirSync(dir);
  // The hub has this key, so its signature is good.
  copyFileSync(join(root, "one", "key.json"), join(dir, "key.json"));
  new Seen(join(dir, "seen.db")).close();
  const start = async () => {
    const member = await watch("missed", 9668, { stellar: { ...net, rpcUrl: `http://127.0.0.1:${(stellar.address() as AddressInfo).port}` } });
    await until("it to be stuck", () => member.state === "stuck" || member.why).catch((e) => member.stop().then(() => Promise.reject(e)));
    return member;
  };
  await (await start()).stop();
  // Its engine has the step that it's stuck in, so no new state shows that the folder is good.
  const member = await start();
  try {
    assert.equal(member.state, "stuck", member.why);
    const { block } = member.report(), { number } = (await session.hub.standing({ operator: session.operator })).result;
    const asked = (state: Buffer) => ({ number: number + 1n, tokens: [], block: BigInt(block), state });
    const ask = (results: object, message: Uint8Array = Buffer.alloc(1)) => askCouncil({ threshold: 2, members: [member] }, operator(), { results } as Claim, message);
    const right = asked(Buffer.from(await stateAfter(session.client, BigInt(block))));
    await assert.rejects(ask(asked(Buffer.alloc(32))), /another state after block/);
    await assert.rejects(ask({ ...right, state: right.state.toString("base64") }), /text where bytes belong/);
    assert.equal((await ask(right, resultsMessage(session.hub, session.operator, right))).length, 1);
    assert.deepEqual(unsignedIn(dir).map(({ is }) => is), ["refused", "refused"]);
    assert.equal(member.state, "stuck");
  } finally {
    await member.stop();
  }
  // It was asked before it was stuck, and its engine went down once.
  const db = new DatabaseSync(join(dir, "seen.db"));
  db.exec("UPDATE asked SET state = 'open' WHERE block IS NOT NULL");
  db.close();
  const seen = new Seen(join(dir, "seen.db"));
  seen.failed = { times: 1, height: Number.MAX_SAFE_INTEGER };
  seen.close();
  const again = await start();
  await until("its answer", () => unsignedIn(dir).every(({ is }) => is === "refused")).finally(() => again.stop());
  const after = new Seen(join(dir, "seen.db"));
  assert.equal(after.failed, undefined);
  // It had taken in some of the blocks that it runs at once, up to the one before the deposit.
  const { events } = await readEvents(session.client, allOf([session.port]), BigInt(after.compared + 1)), middle = Number(events[0]!.blockHeight) - 1;
  after.add(middle, { bundles: [], exits: [] });
  after.compared = middle - 5;
  after.close();
  const last = await start();
  try {
    const { number } = (await session.hub.standing({ operator: session.operator })).result;
    const right = { number: number + 1n, tokens: [], block: BigInt(middle), state: Buffer.from(await stateAfter(session.client, BigInt(middle))) };
    const ask = (results: object, message: Uint8Array = Buffer.alloc(1)) => askCouncil({ threshold: 2, members: [last] }, operator(), { results } as Claim, message);
    assert.equal((await ask(right, resultsMessage(session.hub, session.operator, right))).length, 1);
    await assert.rejects(ask({ ...right, state: Buffer.alloc(32, 1) }), /another state after block/);
    assert.equal(unsignedIn(dir).filter(({ is }) => is === "refused").length, 3);
  } finally {
    await last.stop();
  }
});

test("a member stops for good when a block is not what its calls make", async () => {
  // Not the hash of its calls: a block without any has the same one for both.
  const [real] = await session.journal.blocks(40, 1);
  assert.notEqual(real!.eventsHash, real!.storageHash);
  tamper = (blocks) => blocks.map((b) => (b.height === 40 ? { ...b, eventsHash: b.storageHash } : b));
  const start = () => watch("wary", 9666, { session: `${shown}lies/` });
  const kept = () => JSON.parse(readFileSync(join(root, "wary", "differs.json"), "utf8"));
  const wary = await start();
  await until("the doubt", () => wary.state === "stopped");
  assert.match(wary.why!, /Block 40 comes out differently/);
  await wary.stop();
  assert.deepEqual([kept().first.given.height, kept().first.given.eventsHash, kept().isPast], [40, real!.storageHash, false]);
  // Started again, it says what it found until it has run past that by itself, and the block stays in its folder.
  tamper = (blocks) => blocks;
  const again = await start();
  try {
    const found = /found something wrong at .* Block 40 comes out differently/;
    assert.match(again.report().why!, found);
    const out = { token: xlm().stellar, player: wallet.account.address, to: user, total: 20n * TOKEN, amount: 20n * TOKEN };
    await assert.rejects(askCouncil({ threshold: 2, members: [again] }, operator(), { out }, Buffer.alloc(1)), found);
    await until("that block", () => !again.report().why);
    assert(again.report().block > 40);
    assert.deepEqual([kept().first.given.height, kept().isPast], [40, true]);
  } finally {
    await again.stop();
  }
});

test("a member stops when the random contract is not ours", async () => {
  const wary = await watch("doubter", 9668, { session: `${shown}swapped/` });
  try {
    await until("the doubt", () => wary.state === "stopped");
    assert.match(wary.why!, /is not our flyby_random/);
  } finally {
    await wary.stop();
  }
});

test("a member does not follow a session into the future", async () => {
  const hour = 3_600_000_000_000n;
  tamper = (blocks) => blocks.map((b) => (b.height >= 40 ? { ...b, time: String(BigInt(b.time) + hour) } : b));
  const calm = await watch("calm", 9668, { session: `${shown}lies/` });
  members.push(calm);
  await until("the wait", () => log.some((e: any) => e.name === "calm" && /clock is \d+ ms ahead/.test(e.why ?? "")));
  assert.equal(calm.state, "watching");
  const { block, why } = await (await fetch(calm.url)).json();
  assert(block < 40);
  assert.match(why, /clock is \d+ seconds ahead of this member's\. One of the two is wrong/);
});

test("a deposit the operator makes up is never paid out", async () => {
  const mallory = openWallet(session.client, Ed25519Signer.fromSeed(randomBytes(32)));
  await fund(session.wallet, mallory.account.address, 10n * TOKEN);
  const { value: arrival } = await whole(() => FlybyPort.v0_1.nextArrival.view({ client: session.client, address: session.port }));
  await run(session.wallet, FlybyPort.v0_1.credit.invocation(session.port, gas(), {
    arrival, stellar: toEngine(xlm().stellar), player: mallory.account.address, amount: 5n * TOKEN,
  }));
  const friend = Keypair.random().publicKey();
  await friendbot(net, friend);
  await exit(mallory, friend, 5n * TOKEN);
  await until("a refusal", () => log.some((e: any) => /Only 1 of 3 signatures/.test(e.why ?? "")), 90);
  assert.equal(await paid(friend, mallory), 0n);

  // Once Stellar has another arrival under that number, the members know, and say so.
  const args = { from: user, operator: session.operator, token: xlm().stellar, player: Buffer.from(wallet.account.address), amount: TOKEN };
  (await (await session.hub.deposit(args, clientOptions(net, alice))).signAndSend()).result.unwrap();
  await until("the doubt", () => members.slice(0, 2).every((m) => m.state === "stopped"));
  assert.match(members[0]!.why!, /is not what Stellar says/);
  // Nor do they help it to stay open.
  const council = { threshold: 3, members: members.slice(0, 2).map(({ url, key }) => ({ url, key })) };
  const { number } = (await session.hub.standing({ operator: session.operator })).result;
  const results = { number: number + 1n, tokens: [], block: (await session.client.getChainTip()).blockHeight - 1n };
  await assert.rejects(askCouncil(council, operator(), { results }, resultsMessage(session.hub, session.operator, results)), /Only 1 of 3 signatures; .*Signs nothing more/);
  const kept = unsignedIn(join(root, "one")).at(-1)!;
  assert.deepEqual([kept.is, /^Signs nothing more/.test(kept.why!), kept.body], ["open", true, toText({ results })]);
  assert.equal(await paid(friend, mallory), 0n);
});
