// The public gateway in front of a real node. Needs no Stellar network.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { type ClientRequest, createServer, type IncomingMessage, request } from "node:http";
import { connect as connectSocket } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  connect,
  deploy,
  engineAddress,
  FaucetEmpty,
  type Flyby,
  fund,
  gas,
  nameMessage,
  NETWORKS,
  NoAnswer,
  NotTaken,
  openFlyby,
  openWallet,
  playerOf,
  run,
  type StreamEvent,
  toEngine,
  TOKEN,
  type Wallet,
} from "@flyby/sdk";
import { decodeEvent, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, type ContractCall, deserializeSignedTransaction, Ed25519Signer, fromHex0x, toBase58 } from "@thruputchain/client";
import { ContractType } from "@thruputchain/protocol";
import { Callers } from "../src/callers.ts";
import { catchUp, lastTime } from "../src/catch-up.ts";
import { engineCode } from "../src/artifacts.ts";
import { askedBy, MEMBER, sessionId } from "../src/council.ts";
import { openLine } from "../src/line.ts";
import { type Block, Journal, waysOut } from "../src/journal.ts";
import { startNames } from "../src/names.ts";
import { ENGINE_MEMORY, startNode } from "../src/node.ts";
import { shareIsBack } from "../../apps/patient.ts";
import { topUp } from "../../apps/saved.ts";
import { STORAGE } from "../../apps/storage.ts";
import { Practice } from "../../site/src/practice.ts";
import { startPace } from "../src/pace.ts";
import { canMark } from "../src/prices.ts";
import { post } from "../src/post.ts";
import { Shooter, SHOT_MS } from "../../apps/holdfast/src/game.ts";
import { BYTES_A_CALL, KEPT_BYTES, LIMITS, MAX_HELD_ASKING, MAX_HELD_EACH, newAccount, type ServerOptions, startServer } from "../src/server.ts";
import { bytesOf, giftsFor, storable } from "../src/space.ts";
import { NothingGiven, Unsure } from "../src/stock.ts";
import { shows } from "./shows.ts";

const url = "http://127.0.0.1:9621";
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
const errors: unknown[] = [];
const stop: (() => Promise<void>)[] = [];
let operator: Wallet;
let flyby: Flyby;
let options: ServerOptions;

before(async () => {
  const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9622, blockMs: 10 });
  stop.push(node.stop);
  const journal = new Journal(join(dir, "journal.db"), node.url);
  stop.push(async () => journal.close());
  const client = await connect(node.url, { fetch: journal.fetch });
  operator = openWallet(client, key);
  const pace = startPace(node.url, 10, (e) => errors.push(e), 3000);
  stop.unshift(pace.stop);
  options = {
    host: "127.0.0.1",
    port: 9621,
    node: node.url,
    journal,
    oldest: () => 1,
    packs: { blocks: async () => [], oldest: async () => undefined }, state: async () => undefined,
    client,
    pace,
    behindProxy: true,
    limits: { callsPerSecond: 200, faucet: 6 },
    onError: (e) => errors.push(e),
    status: {
      network: NETWORKS.local,
      hub: "",
      operator: 0,
      account: "",
      port: "",
      tokens: [],
      feeds: [],
      tasks: "",
      random: "",
      keys: "",
      blockMs: 10,
    },
    room: () => ({ freeGb: 42, memory: 0.1 }),
    cashOuts: () => ({ waiting: 1, seconds: 5, failed: 2 }),
    link: () => ({ waiting: 0, seconds: 0, refused: 0, heard: 1 }),
    isLow: () => false,
    isFull: () => false,
    waits: () => 0,
    waysOut: () => new Map(),
    names: startNames(join(dir, "names.json"), (e) => errors.push(e)),
    callers: new Callers(),
    xlmLeft: async () => 1e6,
    faucet: async (to, _, own, _tokens, xlm) => (askers.push(own ? "own" : "stranger"), await fund(operator, to, 20n * TOKEN), !!xlm && xlm < 1000),
  };
  journal.heard = (call, own) => options.callers.heard(call, own);
  stop.unshift(await startServer(options));
  flyby = await openFlyby(url);
});

/** Who the faucet took each request to be from. */
const askers: string[] = [];

after(async () => {
  for (const s of stop) await s();
  rmSync(dir, { recursive: true, force: true });
});

function call(path: string, body: unknown, from = "1.1.1.1") {
  return fetch(url + path, {
    method: "POST",
    headers: { "x-forwarded-for": from },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function feedOf(wallet: Wallet) {
  return deploy(wallet, engineCode("flyby_feed"), 10n * TOKEN, (at) =>
    FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }),
  );
}

const push = (feed: ContractAddress, price: bigint) =>
  FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: 0n, until: 2n ** 64n - 1n });

/** A small call that ran, as it was signed. The journal has it only once there is a newer block. */
async function signedCall() {
  const feed = await feedOf(operator), { receipt } = await run(operator, push(feed, 7n));
  for (const end = Date.now() + 30_000; ; await sleep(5)) {
    const call = (await options.journal.blocks(Number(receipt.blockHeight), 1))[0]?.calls.at(-1);
    if (call) return call;
    assert(Date.now() < end, "the journal has no call");
  }
}

test("an app that runs low on storage is given more, and only then", async () => {
  const app = await deploy(operator, engineCode("flyby_feed"), 99n * TOKEN, (at) =>
    FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: operator.account.address }),
  );
  const held = async () => (await options.client.getBalance({ address: app })).rawBalance;
  const gateway = { client: options.client, faucet: (to: ContractAddress) => fund(operator, to, 200n * TOKEN).then(() => false) };
  await topUp(gateway, app);
  const filled = await held();
  assert(filled > 200n * TOKEN);
  await topUp(gateway, app);
  assert.equal(await held(), filled);
});

test("the status says where the session is and what room it has left", async () => {
  const { block, freeGb, cashOuts } = (await (await fetch(url + "/status")).json()) as { block: number; freeGb: number; cashOuts: object };
  assert(block > 0);
  assert.equal(freeGb, 42);
  assert.deepEqual(cashOuts, { waiting: 1, seconds: 5, failed: 2 });
});

test("each signed call counts for its account: the operator's programs, a listed bot, and everybody else", async () => {
  const [own, bot, other] = Array.from({ length: 3 }, () => Ed25519Signer.fromSeed(randomBytes(32)));
  const nameOf = (signer: Ed25519Signer) => toBase58(openWallet(flyby.client, signer).account.address);
  options.callers.list({ ours: [], bots: [nameOf(bot!)] });
  for (const [signer, from] of [[own!], [bot!], [other!, "7.7.1.1"]] as [Ed25519Signer, string?][]) {
    const wallet = openWallet(await connect(`${url}/rpc`, from ? { headers: { "x-forwarded-for": from } } : {}), signer);
    await fund(operator, wallet.account.address, 20n * TOKEN);
    await feedOf(wallet);
  }
  let told: any;
  const callersIn = (group: "ours" | "bots" | "others") => told[group].newest.map((c: { account: string }) => c.account);
  // Our engine tells of a call's block just after its receipt, and the call counts from then on. The last one was other's.
  await shows(async () => {
    told = await (await fetch(`${url}/calls`)).json();
    return callersIn("others").includes(nameOf(other!));
  }, true, "the last call counts");
  assert(callersIn("ours").includes(nameOf(own!)));
  assert.deepEqual([...new Set(callersIn("bots"))], [nameOf(bot!)]);
  assert(!callersIn("others").includes(nameOf(own!)) && !callersIn("others").includes(nameOf(bot!)));
  const { accounts } = await (await fetch(`${url}/status?accounts`)).json();
  assert(accounts.ours.includes(nameOf(own!)) && accounts.ours.includes(nameOf(key)));
  assert.deepEqual(accounts.bots, [nameOf(bot!)]);
  assert(!JSON.stringify(accounts).includes(nameOf(other!)));
  assert.equal((await (await fetch(`${url}/status`)).json()).accounts, undefined);
});

test("a call that clashed is sent again as its sender's, whoever asks what became of it", async (t) => {
  const sent: boolean[] = [];
  let asks = 0;
  const transactionHash = toBase58(randomBytes(32));
  t.mock.method(options.journal, "askChecked", async (_: string, body: string, _signal: unknown, _heard: unknown, own: boolean) => {
    const { method } = JSON.parse(body);
    if (method === "sendTransaction") sent.push(own);
    return { status: 200, text: JSON.stringify({ result: method === "sendTransaction" ? { transactionHash } : { status: asks++ ? "finalized" : "retry" } }) };
  });
  const ask = (method: string, params: object, headers: Record<string, string>) =>
    fetch(`${url}/rpc`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
  const [visitor, program] = [{ "x-forwarded-for": "7.7.2.2" }, {}];
  for (const [sender, other] of [[visitor, program], [program, visitor]]) {
    [sent.length, asks] = [0, 0];
    await ask("sendTransaction", {}, sender!);
    await sleep(50);
    await ask("getTransactionStatus", { transactionHash }, other!);
    assert.deepEqual(sent, Array(2).fill(sender === program));
  }
});

test("the node's developer calls cannot be reached", async () => {
  const names = ["dev_fundAccount", "dev_increaseTime", "dev_setBlockDriver", "faucet_requestAirdrop"];
  for (const method of names) {
    const answer = await call("/rpc", { jsonrpc: "2.0", id: 1, method, params: {} });
    assert.equal((await answer.json()).error.code, -32601, method);
  }
  const batch = await call("/rpc", [{ jsonrpc: "2.0", id: 1, method: "dev_produceBlock" }]);
  assert.equal(batch.status, 400);
  // The last of two names wins when parsed, and only that one is passed on.
  const twice = `{"jsonrpc":"2.0","id":1,"method":"dev_produceBlock","method":"getChainTip","params":{}}`;
  assert((await (await call("/rpc", twice)).json()).result);
});

test("anyone can deploy, call and follow a contract with only the faucet's tokens", async () => {
  const wallet = flyby.wallet(randomBytes(32));
  await flyby.faucet(wallet.account.address);
  const feed = await feedOf(wallet);
  const other = await feedOf(operator);
  const seen: StreamEvent[] = [];
  let connected = false;
  const unfollow = flyby.follow({
    contracts: [feed],
    take: (events) => seen.push(...events),
    connected: () => {
      connected = true;
    },
  });
  while (!connected) await sleep(5);
  await sleep(50);
  await run(operator, push(other, 5n));
  for (const price of [1n, 2n, 3n]) await run(wallet, push(feed, price));
  for (const end = Date.now() + 10_000; seen.length < 3 && Date.now() < end; ) await sleep(5);
  unfollow();
  assert.deepEqual(
    seen.map((e) => decodeEvent(e)?.fields.price),
    [1n, 2n, 3n],
  );
  assert(seen.every((e) => e.contract === toBase58(feed)));
});

test("a read is never older than an event or a call the program has seen", async (t) => {
  const feed = await feedOf(operator);
  // The next few reads get an answer from before, as a busy engine gives them.
  const real = globalThis.fetch;
  let old: { result: unknown } | undefined;
  let behind = 0;
  t.mock.method(globalThis, "fetch", async (at: string | URL, init?: RequestInit) => {
    const asked = String(at).startsWith(`${url}/rpc`) ? JSON.parse(String(init?.body)) : undefined;
    const answer = await real(at, init);
    if (asked?.method !== "simulateInvocation") return answer;
    if (behind-- > 0) return Response.json({ ...old, id: asked.id });
    old = (await answer.clone().json()) as typeof old;
    return answer;
  });
  const mine = await openFlyby(url);
  const wallet = mine.wallet(randomBytes(32));
  await mine.faucet(wallet.account.address);
  const own = await feedOf(wallet);
  const read = async (address: ContractAddress) =>
    (await FlybyFeed.v0_1.quote.view({ client: mine.client, address, args: undefined })).value?.price;
  assert.equal(await read(own), undefined);
  behind = 3;
  await run(wallet, push(own, 7n));
  assert.equal(await read(own), 7n);
  assert.equal(await read(feed), undefined);
  let connected = () => {};
  const open = new Promise<void>((done) => (connected = done));
  const got = new Promise<bigint | undefined>((done, fail) => {
    t.after(mine.follow({ contracts: [feed], connected, take: () => {
      behind = 3;
      read(feed).then(done, fail);
    } }));
  });
  await open;
  await run(operator, push(feed, 8n));
  assert.equal(await got, 8n);
  // An engine that lost its last blocks must not hold reads up for ever.
  behind = 1e9;
  assert.equal(await read(feed), 8n);
});

test("what is watched is read again after events, one read at a time, until it is shown", async () => {
  const feed = await feedOf(operator);
  const shown: (bigint | undefined)[] = [];
  let [reads, most, asked] = [0, 0, 0];
  let fail = false;
  const { again, stop } = flyby.watch({
    contracts: [feed],
    async read() {
      most = Math.max(most, ++reads);
      const { value } = await FlybyFeed.v0_1.quote.view({ client: flyby.client, address: feed, args: undefined });
      // The earlier a read starts, the longer it takes.
      await sleep(Math.max(0, 150 - 50 * asked++));
      reads--;
      if (fail) {
        fail = false;
        throw new Error("Not now");
      }
      return value?.price;
    },
    show: (price) => shown.push(price),
    take: (events) => events.some((e) => decodeEvent(e)?.fields.price !== 4n),
  });
  const showing = async (price: bigint) => {
    for (let i = 0; i < 400 && shown.at(-1) !== price; i++) await sleep(10);
    assert.equal(shown.at(-1), price);
  };
  await again();
  assert.deepEqual([...new Set(shown)], [undefined]);
  for (const price of [1n, 2n, 3n]) await run(operator, push(feed, price));
  await showing(3n);
  const order = shown.map((price) => Number(price ?? 0n));
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.equal(most, 1);
  // One that `take` has no use for, then one whose read fails.
  await sleep(500);
  const before = shown.length;
  await run(operator, push(feed, 4n));
  await sleep(200);
  assert.equal(shown.length, before);
  fail = true;
  await run(operator, push(feed, 5n));
  await showing(5n);
  // A read that fails is not the failure of what was done before it.
  fail = true;
  await again();
  assert.equal(fail, false);
  // Several who ask at once share one read, begun after they asked.
  const count = asked;
  await Promise.all([again(), again(), again()]);
  assert.equal(asked, count + 2);
  stop();
  const last = shown.length;
  await run(operator, push(feed, 6n));
  await sleep(200);
  assert.equal(shown.length, last);
});

test("more contracts than the engine follows at once are all followed, in order", async () => {
  const feeds = await Promise.all([0, 1, 2].map(() => feedOf(operator)));
  const contracts = Array.from({ length: 32 }, () => flyby.wallet(randomBytes(32)).account.address);
  // One in each of the engine's queries, and one that two streams share.
  [contracts[2], contracts[13], contracts[31]] = [feeds[0]!, feeds[1]!, feeds[2]!];
  contracts[20] = feeds[0]!;
  const seen: StreamEvent[][] = [[], [], [], []];
  let connected = 0;
  const unfollow = seen.map((into, i) =>
    flyby.follow({
      contracts: contracts.slice(i * 8, (i + 1) * 8),
      take: (events) => into.push(...events),
      connected: () => connected++,
    }),
  );
  while (connected < 4) await sleep(5);
  await sleep(50);
  for (const price of [1n, 2n, 3n]) for (const feed of feeds) await run(operator, push(feed, price));
  await sleep(300);
  for (const stop of unfollow) stop();
  const prices = seen.map((events) => events.map((e) => decodeEvent(e)?.fields.price));
  assert.deepEqual(prices, Array(4).fill([1n, 2n, 3n]));
});

test("a stream that dies without a word is opened again", async (t) => {
  const { fetch: real, setTimeout: timer } = globalThis;
  let opened = 0;
  t.mock.method(globalThis, "fetch", (at: string, init?: RequestInit) => {
    if (!String(at).includes("/events") || opened++ > 0) return real(at, init);
    const body = new ReadableStream({
      start: (dead) => init!.signal!.addEventListener("abort", () => dead.error(new Error("aborted"))),
    });
    return Promise.resolve(new Response(body));
  });
  t.mock.method(globalThis, "setTimeout", (f: () => void, ms: number, ...rest: []) =>
    timer(f, ms === 60_000 ? 300 : ms, ...rest));
  let connected = () => {};
  const back = new Promise<void>((done) => (connected = done));
  t.after(flyby.follow({ contracts: [operator.account.address], take: () => {}, connected }));
  await Promise.race([back, sleep(10_000).then(() => assert.fail("never opened again"))]);
  assert.ok(opened >= 2);
});

test("one caller cannot take every stream", async () => {
  const name = toBase58(operator.account.address);
  const stop = new AbortController();
  const open = (from: string) =>
    fetch(`${url}/events?contract=${name}&background`, {
      headers: { "x-forwarded-for": from },
      signal: stop.signal,
    });
  const mine = await Promise.all(Array.from({ length: 251 }, () => open("4.4.4.4")));
  assert.equal(mine.filter((r) => r.status === 200).length, 250);
  assert.equal(mine.filter((r) => r.status === 429).length, 1);
  assert.equal((await open("5.5.5.5")).status, 200);
  // One home has all the addresses that share the first half.
  const home = await Promise.all(Array.from({ length: 251 }, (_, i) => open(`2001:db8:0:1::${i + 1}`)));
  assert.equal(home.filter((r) => r.status === 429).length, 1);
  assert.equal((await open("2001:db8::1:0:0:0:1")).status, 429);
  assert.equal((await open("2001:db8:0:2::1")).status, 200);
  for (const from of ["::ffff:6.6.6.6", "::ffff:7.7.7.7"]) {
    const mapped = await Promise.all(Array.from({ length: 30 }, () => open(from)));
    assert(mapped.every((r) => r.status === 200));
  }
  stop.abort();
});

test("an engine that slowed down without saying so is sped up by the next call", async (t) => {
  let ms = 10;
  const engine = createServer(async (req, res) => {
    const body = JSON.parse(Buffer.concat(await req.toArray()).toString());
    ms = Number(body.params.intervalMilliseconds);
    if (ms !== 10) return res.destroy();
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  }).listen(9624, "127.0.0.1");
  const pace = startPace("http://127.0.0.1:9624", 10, () => {}, 50);
  t.after(async () => {
    await pace.stop();
    engine.close();
  });
  for (let i = 0; i < 100 && ms === 10; i++) await sleep(50);
  assert.equal(ms, 500);
  await pace.called();
  assert.equal(ms, 10);
});

test("a session waits for a council that cannot keep up, and hurries again once it has", async (t) => {
  let ms = 10;
  const engine = createServer(async (req, res) => {
    const { params } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    ms = Number(params.intervalMilliseconds);
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  }).listen(9740, "127.0.0.1");
  let behind: number | undefined = 5000;
  const pace = startPace("http://127.0.0.1:9740", 10, () => {}, 60_000, async () => behind);
  t.after(async () => {
    await pace.stop();
    engine.close();
  });
  const becomes = async (wanted: number) => {
    for (let i = 0; i < 300 && ms !== wanted; i++) await sleep(50);
    assert.equal(ms, wanted);
  };
  await becomes(100);
  await pace.called();
  await sleep(2500);
  assert.equal(ms, 100, "a call, or more time, changed the speed");
  behind = 20;
  await becomes(10);
  behind = 5000;
  await becomes(100);
  // Without enough of them there, waiting would help nobody.
  behind = undefined;
  await becomes(10);
  // Little room is left on the disk, whoever is there.
  pace.spare(true);
  await becomes(500);
  await pace.called();
  assert.equal(ms, 500);
  pace.spare(false);
  await becomes(10);
});

test("an engine that fails or hangs gives callers an error, and soon", async (t) => {
  let hangs = false;
  const engine = createServer(async (_, res) => {
    if (!hangs) res.writeHead(503).end("busy");
  }).listen(9741, "127.0.0.1");
  const node = "http://127.0.0.1:9741";
  let shown = 0;
  const calm = { called: async () => {}, shown: () => shown++, alone: () => false } as unknown as ServerOptions["pace"];
  const limits = { callsPerSecond: 2000, faucet: 1 };
  const own = { port: 9623, node, pace: calm, limits, onError: () => {} };
  const close = await startServer({ ...options, ...own });
  const hanging = { getChainTip: (_: unknown, { signal }: { signal: AbortSignal }) => new Promise((_, failed) => signal.addEventListener("abort", () => failed(signal.reason))) };
  const closeOther = await startServer({ ...options, ...own, port: 9625, client: hanging as unknown as ServerOptions["client"] });
  const pace = startPace(node, 10, () => {}, 0);
  t.after(async () => {
    engine.closeAllConnections();
    engine.close();
    await Promise.all([close(), closeOther()]);
    await pace.stop();
  });
  await fetch("http://127.0.0.1:9623/status");
  assert.equal(shown, 0, "a program that asks is nobody looking");
  assert.equal((await fetch("http://127.0.0.1:9623/status?shown")).status, 200);
  assert.equal(shown, 1);
  const body = JSON.stringify({ id: 1, method: "getChainTip", params: {} });
  assert.equal((await fetch("http://127.0.0.1:9623/rpc", { method: "POST", body })).status, 502);
  hangs = true;
  await sleep(1500);
  const begun = Date.now();
  const signal = AbortSignal.timeout(14_000);
  const unanswered = [fetch("http://127.0.0.1:9623/rpc", { method: "POST", body, signal }), fetch("http://127.0.0.1:9625/status", { signal })];
  await Promise.all(Array.from({ length: 50 }, () => pace.called()));
  assert(Date.now() - begun < 9000, "callers waited one after another");
  for (const { status } of await Promise.all(unanswered)) assert.equal(status, 502);
});

test("streams are bounded in contracts, in number, and in what a slow reader leaves unread", async (t) => {
  const names = Array.from({ length: 9 }, () => toBase58(randomBytes(32) as Uint8Array as ContractAddress));
  let sent = 0;
  let sending = false;
  let height = 1n;
  const events = () => {
    if (!sending) return [];
    sent += 200_000;
    const event = { address: engineAddress(names[0]!), topics: [], data: new Uint8Array(100_000) };
    return [{ event, blockHeight: height, transactionHash: new Uint8Array(32) }];
  };
  const client = {
    getChainTip: async () => ({ blockHeight: height }),
    getEvents: async () => ({ latestIndexedBlockHeight: ++height, events: events(), nextCursor: null }),
  } as unknown as ServerOptions["client"];
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const at = "http://127.0.0.1:9742/events?";
  const close = await startServer({ ...options, port: 9742, client, pace, limits: { callsPerSecond: 2000, faucet: 1 } });
  t.after(close);
  const stop = new AbortController();
  const open = (from: number, contracts: string[]) =>
    fetch(at + new URLSearchParams(contracts.map((c) => ["contract", c])), {
      headers: { "x-forwarded-for": `9.9.9.${from}` },
      signal: stop.signal,
    });
  assert.equal((await open(0, names)).status, 400);
  // Kept, since a response nobody holds is closed.
  const kept = [await open(0, names.slice(1))];
  assert.equal(kept[0]!.status, 200);
  for (let from = 1; from <= 20; from++) {
    const got = await Promise.all(Array.from({ length: from < 20 ? 50 : 49 }, () => open(from, [names[1]!])));
    assert(got.every((r) => r.status === 200));
    kept.push(...got);
  }
  assert.equal(kept.length, 1000);
  // A newcomer gets a place from whoever has the most, and nobody gets more than the others.
  const cut = kept[1]!.text().then(() => "ended", () => "cut");
  const late = await open(21, [names[1]!]);
  assert.equal(late.status, 200);
  assert.equal(await Promise.race([cut, sleep(3000).then(() => "still open")]), "cut");
  // Forty-nine different contracts more than its own one, and then one too many.
  const some = () => Array.from({ length: 7 }, () => toBase58(randomBytes(32) as Uint8Array as ContractAddress));
  for (let i = 0; i < 7; i++) assert.equal((await open(21, some())).status, 200);
  assert.equal((await open(21, [names[2]!])).status, 429);
  stop.abort();

  const slow = connectSocket(9742, "127.0.0.1");
  slow.on("error", () => {});
  slow.write(`GET /events?contract=${names[0]} HTTP/1.1\r\nhost: x\r\n\r\n`);
  slow.pause();
  await sleep(500);
  sending = true;
  // Once it is cut off, nobody is left to read events for.
  for (let before = -1; before !== sent && sent < 40_000_000; await sleep(500)) before = sent;
  sending = false;
  assert(sent < 40_000_000, "never cut off");
  slow.destroy();
});

test("one place cannot have the engine or the gateway to itself", async (t) => {
  let asked = 0;
  let waiting = 0;
  let [low, full] = [false, false];
  const engine = createServer(async (req, res) => {
    const { method } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    asked++;
    const result = method === "getStorage" ? "x".repeat(8_000_000) : { status: "unknown" };
    if (method === "getChainConfig") waiting++;
    else res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  }).listen(9744, "127.0.0.1");
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const errors: unknown[] = [];
  const close = await startServer({
    ...options, port: 9743, node: "http://127.0.0.1:9744", pace, isLow: () => low, isFull: () => full,
    limits: { callsPerSecond: 2000, faucet: 1 }, onError: (e) => errors.push(e),
  });
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    engine.closeAllConnections();
    engine.close();
    await close();
  });
  const ask = (from: number, method: string, params: object = {}, signal = stop.signal) =>
    fetch("http://127.0.0.1:9743/rpc", {
      method: "POST", signal, headers: { "x-forwarded-for": `9.9.9.${from}` }, body: JSON.stringify({ id: 1, method, params }),
    });

  // Held while there is nothing to say, but only so many, and asked about ever less often.
  // Fewer than the 128 that macOS lets wait to connect.
  assert((await Promise.all(Array.from({ length: 120 }, () => ask(1, "getTransactionStatus")))).every((r) => r.status === 200));
  assert(asked < 32 * 60 + 120, `${asked} questions to the engine`);

  // These get no answer. Whoever leaves makes room at once.
  const leave = new AbortController();
  const hung = Array.from({ length: 100 }, () => ask(2, "getChainConfig", {}, leave.signal).catch(() => {}));
  for (let i = 0; waiting < 100; i++) {
    assert(i < 200, "they were not all asked");
    await sleep(100);
  }
  assert.equal((await ask(2, "getChainConfig")).status, 429);
  assert.equal((await ask(3, "getStorage")).status, 200);
  leave.abort();
  await Promise.all(hung);
  for (let i = 0; (await ask(2, "getBalance")).status !== 200; i++) {
    assert(i < 200, "whoever left still counts");
    await sleep(100);
  }
  assert.deepEqual(errors, []);

  // Large answers that nobody reads.
  const body = JSON.stringify({ id: 1, method: "getStorage", params: {} });
  const lazy: ReturnType<typeof connectSocket>[] = [];
  const leaveUnread = () => {
    const socket = connectSocket(9743, "127.0.0.1");
    socket.on("error", () => {});
    socket.write(`POST /rpc HTTP/1.1\r\nhost: x\r\nx-forwarded-for: 9.9.9.4\r\ncontent-length: ${body.length}\r\n\r\n${body}`);
    lazy.push(socket.pause());
  };
  const answers = async (from: number, status: number, meanwhile = () => {}) => {
    for (let i = 0, got; (got = (await ask(from, "getStorage")).status) !== status; i++) {
      assert(i < 200, `never ${status}, but ${got}, with ${lazy.filter((s) => !s.destroyed).length} left unread`);
      meanwhile();
      await sleep(100);
    }
  };
  // One asked for here may be read before those are in, and then they are one too few.
  for (let i = 0; i < 9; i++) leaveUnread();
  await answers(4, 503, leaveUnread);
  assert.equal((await ask(5, "getStorage")).status, 200);
  for (const socket of lazy) socket.destroy();
  await answers(4, 200);

  // Every call stays on the disk.
  const long = { signedTransaction: "0".repeat(900_000) };
  const sent = async (from: number, count: number) => {
    const all = [];
    for (let i = 0; i < count; i++) all.push((await ask(from, "sendTransaction", long)).status);
    return all;
  };
  const statuses = await sent(6, 14);
  assert.equal(statuses[0], 200);
  assert.equal(statuses.at(-1), 429);
  low = true;
  assert.deepEqual(await sent(7, 1), [429]);
  assert.equal((await ask(7, "sendTransaction", { signedTransaction: "00" })).status, 200);
  full = true;
  const { error } = await (await ask(7, "sendTransaction", { signedTransaction: "00" })).json() as { error: { code: number } };
  assert.equal(error.code, -32602);
  assert.equal((await ask(7, "getBalance")).status, 200);
});

test("whoever rents a range of addresses gets what four places do, and an ordinary crowd its own share", async (t) => {
  let waiting = 0;
  const engine = createServer(async (req, res) => {
    const { method } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    if (method === "getChainConfig") waiting++;
    else res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
  }).listen(9767, "127.0.0.1");
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const close = await startServer({ ...options, port: 9766, node: "http://127.0.0.1:9767", pace, limits: { callsPerSecond: 0.001, faucet: 1 } });
  const roomy = await startServer({ ...options, port: 9768, node: "http://127.0.0.1:9767", pace, limits: { callsPerSecond: 5000, faucet: 1 } });
  const leave = new AbortController();
  t.after(async () => {
    leave.abort();
    engine.closeAllConnections();
    engine.close();
    await Promise.all([close(), roomy()]);
  });
  const ask = (port: number, from: string, method = "getBalance") => fetch(`http://127.0.0.1:${port}/rpc`, {
    method: "POST", signal: leave.signal, headers: { "x-forwarded-for": from }, body: JSON.stringify({ id: 1, method, params: {} }),
  }).then(({ status }) => status, () => 0);
  // At a rate this low a call is refused, and at this many at once none waits for its turn.
  assert.equal(await ask(9766, "7.7.7.7"), 429);
  const homes = Array.from({ length: 5 }, (_, i) => `2001:db8:9:${i + 1}::1`);
  const hung = homes.slice(0, 4).flatMap((home) => Array.from({ length: 100 }, () => [home] as const));
  for (let from = 0; from < hung.length; from += 100) {
    for (const [home] of hung.slice(from, from + 100)) void ask(9768, home, "getChainConfig");
    for (let i = 0; waiting < from + 100; i++) {
      assert(i < 200, "they were not all asked");
      await sleep(50);
    }
  }
  assert.equal(await ask(9768, homes[4]!), 429);
  assert.equal(await ask(9768, "2001:db8:a:1::1"), 200);
  assert.deepEqual(new Set(await Promise.all(Array.from({ length: 60 }, () => ask(9768, "7.7.7.7")))), new Set([200]));
});

test("a session that shows all the pages it can makes room from whoever rents a range, and for its own programs", async (t) => {
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9769, pace, limits: { callsPerSecond: 2000, faucet: 1, streams: 40 } }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const name = toBase58(operator.account.address);
  const open = async (from?: string) => {
    const answer = await fetch(`http://127.0.0.1:9769/events?contract=${name}&background`, { headers: from ? { "x-forwarded-for": from } : {}, signal: stop.signal });
    kept.push(answer);
    return answer.status;
  };
  // Held, as a response nobody holds is closed.
  const kept: Response[] = [];
  for (let i = 1; i <= 40; i++) assert.equal(await open(`2001:db8:b:${i}::1`), 200);
  // An office, and then one visitor each from many places.
  for (let i = 0; i < 8; i++) assert.equal(await open("8.1.1.1"), 200);
  for (let i = 1; i <= 25; i++) assert.equal(await open(`8.2.1.${i}`), 200);
  for (let i = 1; i <= 10; i++) assert.equal(await open(`8.3.1.${i}`), 200);
  // Now everyone has one, and the range its four.
  const { status } = await fetch(`http://127.0.0.1:9769/events?contract=${name}&background`, { headers: { "x-forwarded-for": "8.4.1.1" } });
  assert.equal(status, 503);
  assert.equal(await open(), 200);
});

test("a full session keeps a phone network's pages, and takes from the few addresses that hold the most", async (t) => {
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9776, pace, limits: { callsPerSecond: 2000, faucet: 1, streams: 40 } }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const live = new Map<string, number>();
  const open = async (from: string) => {
    const { status, body } = await fetch(`http://127.0.0.1:9776/events?contract=${toBase58(operator.account.address)}&background`, { headers: { "x-forwarded-for": from }, signal: stop.signal });
    if (status !== 200) return status;
    live.set(from, (live.get(from) ?? 0) + 1);
    void body!.pipeTo(new WritableStream()).catch(() => {}).then(() => live.set(from, live.get(from)! - 1));
    return status;
  };
  for (let i = 0; i < 40; i++) assert.equal(await open(`8.5.2.${i % 4}`), 200);
  const phones = Array.from({ length: 18 }, (_, i) => `2001:db8:c:${i}::1`);
  for (const phone of phones) assert.equal(await open(phone), 200);
  await sleep(200);
  assert.deepEqual(phones.map((phone) => live.get(phone)), Array(18).fill(1));
  for (let i = 0; i < 4; i++) assert([5, 6].includes(live.get(`8.5.2.${i}`)!), `${live.get(`8.5.2.${i}`)} left`);
});

test("a practice counter counts every tap, also many at once, with the few tokens a visitor gets, and moves no money", async () => {
  const token = await deploy(operator, engineCode("flyby_token"), 10n * TOKEN, (at) =>
    ERC20.v0_1.initialize.invocation(at, gas(), { administrator: operator.account.address }));
  const wallet = flyby.wallet(randomBytes(32));
  await fund(operator, wallet.account.address, BigInt(STORAGE) * TOKEN);
  const practice = new Practice(wallet, token);
  await practice.read(flyby.client);
  assert.equal(practice.count, 0n);
  await practice.add();
  await Promise.all(Array.from({ length: 30 }, () => practice.add()));
  await practice.read(flyby.client);
  assert.equal(practice.count, 31n);
  assert.equal((await ERC20.v0_1.getBalanceOf.view({ client: flyby.client, address: token, args: { addr: wallet.account.address } })).value, 0n);
});

test("a session that is full still lets players cash out, and do nothing else", async (t) => {
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  const stranger = Ed25519Signer.fromSeed(randomBytes(32));
  const player = openWallet(flyby.client, signer);
  await fund(operator, player.account.address, 300n * TOKEN);
  const token = await deploy(operator, engineCode("flyby_token"), 10n * TOKEN, (at) =>
    ERC20.v0_1.initialize.invocation(at, gas(), { administrator: operator.account.address }));
  await run(operator, ERC20.v0_1.mint.invocation(token, gas(), { receiver: player.account.address, amount: 100n }));
  const feed = await feedOf(player);
  const status = { ...options.status, tokens: [{ stellar: "", engine: toBase58(token), symbol: "XLM", decimals: 7 }] };
  let isFull = false;
  t.after(await startServer({ ...options, port: 9625, status, isFull: () => isFull, waysOut: () => waysOut([toBase58(token)], listed) }));
  const listed: Record<string, string[]> = {};
  const client = await connect("http://127.0.0.1:9625/rpc", { headers: { "x-forwarded-for": "8.8.4.4" } });
  const wallet = openWallet(client, signer);
  const exit = (amount: bigint) =>
    FlybyToken.v0_1.exit.call({ address: token, gasLimit: gas(), args: { to: toEngine(Keypair.random().publicKey()), amount } });
  const pass = ERC20.v0_1.transfer.call({ address: token, gasLimit: gas(), args: { receiver: operator.account.address, amount: 1n } });
  const left = (amount: bigint) =>
    shows(async () => (await ERC20.v0_1.getBalanceOf.view({ client, address: token, args: { addr: player.account.address } })).value, amount);
  const send = (...calls: ContractCall[]) => wallet.executeCallsAndWait({ calls, gasLimit: gas(100_000_000n) });

  let body = "";
  const heard = await connect("http://127.0.0.1:9625/rpc", {
    headers: { "x-forwarded-for": "9.9.8.4" },
    fetch: (to, init) => (String(init?.body).includes("sendTransaction") && (body = String(init!.body)), fetch(to, init)),
  });
  const headers = { "x-forwarded-for": "9.9.8.4", "content-type": "application/json" };
  const again = async () => (await fetch("http://127.0.0.1:9625/rpc", { method: "POST", headers, body })).text();
  // The engine refuses a call of an account without tokens.
  const late = Ed25519Signer.fromSeed(randomBytes(32));
  await assert.rejects(openWallet(heard, late).executeCallsAndWait({ calls: [pass], gasLimit: gas(), expiryBlocks: 1_000_000n }));
  const refusedOnce = body;
  await fund(operator, openWallet(heard, late).account.address, 10n * TOKEN);
  // What ran while there was room is not said to have been turned away.
  await openWallet(heard, signer).executeCallsAndWait({ calls: [pass], gasLimit: gas() });
  isFull = true;
  assert.doesNotMatch(await again(), /cash-outs/);
  await left(99n);

  // A question that carries a call is no call, however it is written, so the call is as new as before.
  await assert.rejects(openWallet(heard, signer).executeCallsAndWait({ calls: [pass], gasLimit: gas() }), /run out of room/);
  const { params } = JSON.parse(body);
  await fetch("http://127.0.0.1:9625/rpc", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getChainTip", params: { ...params, as: "sendTransaction" } }) });
  assert.match(await again(), /run out of room/);
  // Nor does it take one now that never ran, though it was sent before, once the engine has forgotten it. That is after 50 blocks,
  // which take a second or ten.
  body = refusedOnce;
  const { before: transactionHash } = options.journal.exits(JSON.parse(body).params, waysOut([], listed));
  assert(transactionHash);
  let known = "retry";
  for (const end = Date.now() + 60_000; known === "retry" && Date.now() < end; await sleep(50)) {
    const asked = await fetch(options.node, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransactionStatus", params: { transactionHash } }) });
    known = (await asked.json()).result.status;
  }
  assert.equal(known, "unknown");
  assert.match(await again(), /run out of room/);
  await left(99n);

  await send(exit(39n));
  await left(60n);
  const because = (why: RegExp) => (e: Error) => e instanceof NotTaken && why.test(e.message);
  await assert.rejects(send(pass), because(/run out of room/));
  const from = Date.now();
  await assert.rejects(run(wallet, push(feed, 1n)), (e: Error) => e instanceof NotTaken && /run out of room/.test(e.message));
  assert(Date.now() - from < 10_000, "a refusal is no reason to wait for the call");
  await assert.rejects(send(exit(1n), pass), because(/run out of room/));
  // Code that comes along with one would be kept.
  const contractsToDeploy = [{ contract_type: ContractType.kRv32, rv32_contract: { data: engineCode("flyby_token") } }] as const;
  await assert.rejects(wallet.executeCallsAndWait({ calls: [exit(1n)], contractsToDeploy, gasLimit: gas() }), because(/run out of room/));
  await send(exit(1n), exit(1n));
  await left(58n);
  // Each of them counts, however they are sent.
  const ten = Array.from({ length: 10 }, () => exit(1n));
  await send(...ten);
  await assert.rejects(send(...ten), because(/Too many cash-outs/));
  await left(48n);

  const at9 = (address: string, by = signer) =>
    connect("http://127.0.0.1:9625/rpc", { headers: { "x-forwarded-for": address } }).then((c) => openWallet(c, by));
  // A range of addresses has four callers' share, for the phones of one network, however many it has.
  await (await at9("2a01:4f9:1:1::1")).executeCallsAndWait({ calls: ten, gasLimit: gas(100_000_000n) });
  const isHeld = (one: typeof wallet) =>
    one.executeCallsAndWait({ calls: Array.from({ length: 16 }, () => exit(1000n)), gasLimit: gas() }).then(() => false, (e: Error) => /Too many cash-outs/.test(e.message));
  const phones = await Promise.all(Array.from({ length: 12 }, (_, i) => at9(`2a01:4f9:1:${i + 2}::1`)));
  const through = (await Promise.all(phones.map(isHeld))).filter((held) => !held).length;
  assert(through >= 3 && through < 8, `${through} of 12`);
  // Those that the player never signed take nothing from the allowance of all.
  const liar = { publicKey: signer.publicKey, sign: (message: Uint8Array) => stranger.sign(message) } as unknown as Ed25519Signer;
  const most = Array.from({ length: 16 }, () => exit(1n));
  for (let i = 0; i < 24; i++) {
    const forged = (await at9(`9.9.9.${i}`, liar)).executeCallsAndWait({ calls: most, gasLimit: gas() });
    await assert.rejects(forged, because(/not signed/));
  }
  await (await at9("9.9.8.8")).executeCallsAndWait({ calls: ten, gasLimit: gas(100_000_000n) });
  await left(28n);
  // All of them together can fill it as well, each from an address that asked for nothing yet.
  const crowd = await Promise.all(Array.from({ length: 40 }, (_, i) => at9(`9.9.10.${i}`)));
  const turnedAway = await Promise.all(crowd.map(isHeld));
  const refusals = turnedAway.filter(Boolean).length;
  assert(refusals > 0 && refusals < 30, `${refusals} of 40`);
  // It fills again.
  await sleep(2000);
  const askFor = (headers: Record<string, string>) =>
    fetch("http://127.0.0.1:9625/faucet", { method: "POST", headers, body: JSON.stringify({ engine: toBase58(player.account.address) }) });
  const none = await askFor({ "x-forwarded-for": "9.9.8.7" });
  assert.deepEqual([none.status, /gives nothing away/.test(await none.text())], [507, true]);
  // Our own apps top up when they start again.
  assert.equal((await askFor({})).status, 200);
  const there = await openFlyby("http://127.0.0.1:9625");
  await assert.rejects(there.hasRoom(), NotTaken);
  // One sent again and again until it is heard of is one.
  await openWallet(heard, signer).executeCallsAndWait({ calls: [exit(1n)], gasLimit: gas() });
  for (let i = 0; i < 20; i++) assert.doesNotMatch(await again(), /Too many cash-outs/);
  for (const wrong of [null, { a: 5 }, { a: "call" }, { a: ["cancel"] }]) assert.throws(() => waysOut([], wrong as never), /list of calls/);
  // One that the engine no longer has would run now, and one that it still has may have run.
  let has = "recentFailure";
  const engine = createServer((req, res) => void req.resume().on("end", () => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: has } })))).listen(9778, "127.0.0.1");
  t.after(() => (engine.closeAllConnections(), engine.close()));
  t.after(await startServer({ ...options, port: 9777, node: "http://127.0.0.1:9778", isFull: () => true, waysOut: () => waysOut([], {}) }));
  const said = async () => (await fetch("http://127.0.0.1:9777/rpc", { method: "POST", headers, body })).text();
  assert.match(await said(), /run out of room/);
  has = "pending";
  assert.doesNotMatch(await said(), /run out of room/);
  // What an app lists goes on: a feed's price stands in for it here.
  listed[toBase58(feed)] = [toBase58(push(feed, 1n).entrypoint)];
  await run(await at9("9.9.8.5"), push(feed, 7n));
});

/** An engine whose contracts log this many events a block each. It makes a block every 10 ms, or for each time it is read. */
function logging(count: (name: string) => number, isByRead = false) {
  const began = Date.now();
  let reads = 1;
  const tip = () => (isByRead ? reads : Math.floor((Date.now() - began) / 10) + 1);
  type Ask = { filters: { addresses: ContractAddress[] }[]; limit: number; cursor?: string; start?: { anchor: { blockHeight: bigint } } };
  const client = {
    getChainTip: async () => ({ blockHeight: BigInt(tip()) }),
    getEvents: async ({ filters, limit, cursor, start }: Ask) => {
      await sleep(2);
      reads++;
      const heard = filters.flatMap((f) => f.addresses.map((a) => toBase58(a)));
      let [block, skip] = cursor ? cursor.split(":").map(Number) as [number, number] : [Number(start!.anchor.blockHeight), 0];
      const events: object[] = [];
      for (; block <= tip() && events.length < limit; [block, skip] = [block + 1, 0]) {
        const all = heard.flatMap((name) => Array<string>(count(name)).fill(name));
        const some = all.slice(skip, skip + limit - events.length);
        events.push(...some.map((name) => ({
          event: { address: engineAddress(name), topics: [], data: new Uint8Array(8) }, blockHeight: BigInt(block), transactionHash: new Uint8Array(32),
        })));
        if (skip + some.length < all.length) return { latestIndexedBlockHeight: BigInt(tip()), events, nextCursor: `${block}:${skip + some.length}` };
      }
      return { latestIndexedBlockHeight: BigInt(tip()), events, nextCursor: block <= tip() ? `${block}:0` : null };
    },
  } as unknown as ServerOptions["client"];
  return { client, tip };
}

test("contracts that log without end hold up nobody else's events", { timeout: 120_000 }, async (t) => {
  const [quiet, ...loud] = [1, 2, 3, 4].map((n) => toBase58(new Uint8Array(32).fill(n) as ContractAddress)) as [string, ...string[]];
  let shouting = false;
  const { client, tip } = logging((name) => (name === quiet ? 1 : shouting ? 800 : 0), true);
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9628, client, pace, limits: { callsPerSecond: 2000, faucet: 1 } }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const open = (names: string[]) => fetch(`http://127.0.0.1:9628/events?${names.map((n) => `contract=${n}`).join("&")}`, { signal: stop.signal });
  const [near, far] = [await open([quiet]), await open(loud)];
  shouting = true;
  const cut = far.text().then(() => "ended", () => "cut");
  const reader = near.body!.pipeThrough(new TextDecoderStream()).getReader();
  let told = 0;
  void (async () => {
    for (let text = ""; ; ) {
      const { value, done } = await reader.read();
      if (done) return;
      text = (text + value).slice(-200);
      told = Number(text.match(/"block":(\d+)(?!.*"block")/s)?.[1] ?? told);
    }
  })().catch(() => {});
  // Counted in blocks, as a slow machine makes fewer in the same time.
  while (tip() < 750) await sleep(5);
  assert(told > 0 && tip() - told < 150, `at block ${told} of ${tip()}`);
  // Those who follow a loud one read its state afresh now and then, and may always come back.
  assert.equal(await cut, "cut");
  assert.equal((await open(loud)).status, 200);
});

test("each follower hears of its own contracts, from the block it was told on", async (t) => {
  const [loud, shared, other] = [1, 2, 3].map((n) => toBase58(new Uint8Array(32).fill(n) as ContractAddress)) as [string, string, string];
  // How far the line of `loud` has read, and the one of all the rest.
  let [ahead, behind, apartFrom] = [100, 5, 0];
  const logged: [name: string, block: number][] = [];
  const event = ([name, block]: [string, number]) => ({ event: { address: engineAddress(name), topics: [], data: new Uint8Array() }, blockHeight: BigInt(block), transactionHash: new Uint8Array(32) });
  const client = {
    getChainTip: async () => ({ blockHeight: 1n }),
    getEvents: async ({ filters, start }: { filters: { addresses: ContractAddress[] }[]; start: { anchor: { blockHeight: bigint } } }) => {
      await sleep(2);
      const names = filters.flatMap(({ addresses }) => addresses.map((a) => toBase58(a)));
      const from = Number(start.anchor.blockHeight);
      // More than one read takes, so it gets a line of its own.
      if (names.includes(loud) && names.length > 1) return { latestIndexedBlockHeight: 5n, nextCursor: "more", events: [...Array(5000).fill([loud, 2]), [loud, 3]].map(event) };
      const isApart = names[0] === loud;
      if (isApart) apartFrom = from;
      const tip = isApart ? ahead : behind;
      return { latestIndexedBlockHeight: BigInt(tip), nextCursor: null, events: logged.filter(([name, block]) => names.includes(name) && block >= from && block <= tip).map(event) };
    },
  } as unknown as ServerOptions["client"];
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9783, client, pace, limits: { callsPerSecond: 2000, faucet: 1 } }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const until = async (what: string, is: () => boolean) => {
    for (let i = 0; !is(); i++) {
      assert(i < 1000, what);
      await sleep(10);
    }
  };
  const follow = async (...names: string[]) => {
    const { body } = await fetch(`http://127.0.0.1:9783/events?${names.map((n) => `contract=${n}`).join("&")}`, { signal: stop.signal });
    const one = { ready: 0, heard: [] as [string, number][] };
    void (async () => {
      let rest = "";
      for await (const text of body!.pipeThrough(new TextDecoderStream())) {
        const lines = (rest + text).split("\n");
        rest = lines.pop()!;
        for (const line of lines) {
          if (line.startsWith(": ready ")) one.ready = Number(line.slice(8));
          if (line.startsWith("data: ")) one.heard.push(...JSON.parse(line.slice(6)).filter((e: any) => e.contract !== loud).map((e: any) => [e.contract, e.block]));
        }
      }
    })().catch(() => {});
    await until("ready", () => one.ready > 0);
    return one;
  };
  const wide = await follow(shared, other);
  const early = await follow(loud, shared);
  await until("a line of its own", () => apartFrom > ahead);
  const late = await follow(loud, shared);
  assert(early.ready < 60 && late.ready === 100, `${early.ready} and ${late.ready}`);
  logged.push([shared, 60], [other, 110], [shared, 120]);
  behind = 130;
  await until("the events", () => [wide, early, late].every(({ heard }) => heard.some(([, block]) => block === 120)));
  assert.deepEqual(wide.heard, logged);
  assert.deepEqual(early.heard, [[shared, 60], [shared, 120]]);
  assert.deepEqual(late.heard, [[shared, 120]]);
});

test("contracts that logged a lot once and only a little now leave their lines to others", async (t) => {
  const names = Array.from({ length: 21 }, (_, i) => toBase58(new Uint8Array(32).fill(i + 1) as ContractAddress));
  const popular = names.pop()!;
  let loud: string | undefined;
  let trickles = false;
  const { client } = logging((name) => (name === loud ? 800 : Number(trickles && name !== popular && Math.random() < 0.01)));
  const alone = new Set<string>();
  const { getEvents } = client;
  client.getEvents = ((asked: Parameters<typeof getEvents>[0]) => {
    const [one, ...others] = asked.filters.flatMap(({ addresses }) => addresses ?? []);
    if (one && !others.length) alone.add(toBase58(one));
    return getEvents(asked);
  }) as typeof getEvents;
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9770, client, pace, limits: { callsPerSecond: 2000, faucet: 1 } }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const open = (of: string[], from: string) => fetch(`http://127.0.0.1:9770/events?${of.map((n) => `contract=${n}`).join("&")}`, { headers: { "x-forwarded-for": from }, signal: stop.signal });
  const watched = await Promise.all([0, 7, 14].map((at) => open(names.slice(at, at + 7), "8.5.1.1")));
  assert(watched.every(({ status }) => status === 200));
  // One that stays on the shared line, so whichever is asked for alone has a line of its own.
  watched.push(await open([toBase58(new Uint8Array(32).fill(99) as ContractAddress)], "8.5.1.4"));
  // Read, or it would be cut off for what it leaves unread.
  for (const { body } of watched) void body!.pipeTo(new WritableStream()).catch(() => {});
  // Each falls behind once and gets a line.
  for (const name of names) {
    loud = name;
    for (const end = Date.now() + 20_000; !alone.has(name) && Date.now() < end; ) await sleep(20);
    assert(alone.has(name), "no line of its own");
  }
  loud = undefined;
  trickles = true;
  await sleep(11_000);
  const crowd = await Promise.all(Array.from({ length: 5 }, () => open([popular], "8.5.1.2")));
  const cut = Promise.race(crowd.map(({ body }) => body!.pipeTo(new WritableStream()).then(() => "ended", () => "cut")));
  loud = popular;
  await sleep(1500);
  loud = undefined;
  assert.equal(await Promise.race([cut, sleep(3000).then(() => "still open")]), "still open");
  assert.equal((await open([popular], "8.5.1.3")).status, 200);
});

test("long answers, requests that are no good and reads that nobody waits for count for what they take", async (t) => {
  let isHalf = false;
  const engine = createServer(async (req, res) => {
    const { method } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    if (method === "getEvents") return void res.write("x".repeat(3_000_000), () => { isHalf = true; });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "x".repeat(method === "getStorage" ? 3_000_000 : 500) }));
  }).listen(9772, "127.0.0.1");
  t.after(() => (engine.closeAllConnections(), engine.close()));
  let reading = 0;
  const blocks = async (from: number, _count: number, _call: number, signal: AbortSignal) => {
    if (from > 1) return [{ height: from, calls: ["x".repeat(from === 2 ? 3_000_000 : 3000)] }];
    reading++;
    return new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)));
  };
  const askChecked = options.journal.askChecked.bind(options.journal);
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const journal = { newest: 9, blocks, askChecked } as unknown as Journal;
  t.after(await startServer({ ...options, port: 9771, node: "http://127.0.0.1:9772", pace, journal, limits: { callsPerSecond: 0.5, faucet: 1 } }));
  t.after(await startServer({ ...options, port: 9773, node: "http://127.0.0.1:9772", pace, journal, limits: { callsPerSecond: 10, faucet: 1 } }));
  const post = (port: number, from: string, body: string) => fetch(`http://127.0.0.1:${port}/rpc`, { method: "POST", headers: { "x-forwarded-for": from }, body }).then(({ status }) => status);
  const ask = (port: number, from: string, method: string) => post(port, from, JSON.stringify({ id: 1, method, params: {} }));
  // Twenty at once, and ordinary answers cost next to nothing.
  assert.deepEqual(await Promise.all(Array.from({ length: 18 }, () => ask(9773, "8.6.1.1", "getBalance"))), Array(18).fill(200));
  assert.deepEqual([await ask(9773, "8.6.1.2", "getStorage"), await ask(9773, "8.6.1.2", "getBalance")], [200, 429]);
  assert.deepEqual([await post(9773, "8.6.1.3", "x".repeat(900_000)), await ask(9773, "8.6.1.3", "getBalance")], [400, 429]);
  const blocksFrom = (from: number, who: string) => fetch(`http://127.0.0.1:9773/blocks?from=${from}`, { headers: { "x-forwarded-for": who } }).then(async (r) => (await r.text(), r.status));
  assert.deepEqual([await blocksFrom(2, "8.6.1.5"), await ask(9773, "8.6.1.5", "getBalance")], [200, 429]);
  for (let i = 0; i < 10; i++) assert.equal(await blocksFrom(3, "8.6.1.6"), 200);
  // One that leaves before the end has had most of it.
  const gone = new AbortController();
  const half = fetch("http://127.0.0.1:9773/rpc", { method: "POST", headers: { "x-forwarded-for": "8.6.1.7" }, body: JSON.stringify({ id: 1, method: "getEvents", params: {} }), signal: gone.signal }).catch(() => {});
  while (!isHalf) await sleep(10);
  await sleep(200);
  gone.abort();
  await half;
  await sleep(100);
  assert.equal(await ask(9773, "8.6.1.7", "getBalance"), 429);
  const leave = new AbortController();
  const read = fetch("http://127.0.0.1:9771/blocks?from=1", { headers: { "x-forwarded-for": "8.6.1.4" }, signal: leave.signal }).catch(() => {});
  while (!reading) await sleep(10);
  leave.abort();
  await read;
  await sleep(2500);
  assert.equal(await ask(9771, "8.6.1.4", "getBalance"), 429);
});

test("a stream tells twice a second that the session goes on, and no more once it makes no blocks", async (t) => {
  let [height, stands, hangs, refusals] = [5n, false, false, 3];
  const made = new Map<bigint, number>();
  const makes = () => void made.set(++height, performance.now());
  const client = {
    getChainTip: async () => ({ blockHeight: height }),
    getEvents: async () => {
      await sleep(2);
      if (refusals-- > 0) throw new Error("It has only just begun");
      if (hangs) {
        hangs = false;
        makes();
        await sleep(2500);
        throw new Error("It hung, and made blocks meanwhile");
      }
      if (!stands) makes();
      return { latestIndexedBlockHeight: height, events: [], nextCursor: null };
    },
  } as unknown as ServerOptions["client"];
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const failed: string[] = [];
  // The real engine would set the pace as soon as these made-up blocks are past its own.
  const engine = createServer((_, response) => void response.end(JSON.stringify({ error: { code: -32601, message: "Method not found" } }))).listen(9761);
  t.after(() => engine.close());
  t.after(await startServer({ ...options, port: 9635, node: "http://127.0.0.1:9761", client, pace, limits: { callsPerSecond: 2000, faucet: 1 }, onError: (e) => failed.push((e as Error).message) }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const opened = performance.now();
  const near = await fetch(`http://127.0.0.1:9635/events?contract=${toBase58(randomBytes(32) as Uint8Array as ContractAddress)}`, { signal: stop.signal });
  let text = "";
  void near.body!.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({ write: (part) => void (text += part) })).catch(() => {});
  const beats = () => text.match(/^: at \d+ -?\d+$/gm)?.length ?? 0;
  // Counted in rounds, as a busy machine slows these down too.
  for (let round = 0; beats() < 5; round++) {
    assert(round < 70, `too seldom: ${text}`);
    await sleep(50);
  }
  assert.match(text, /^: ready \d+\n\n/);
  assert.doesNotMatch(text, /Infinity|NaN/, "nothing was read yet, so nobody knew how old the block was");
  const most = Math.floor((performance.now() - opened) / 500) + 1;
  assert(beats() <= most, `more than ${most}: ${text}`);
  hangs = true;
  for (const [count, end] = [beats(), performance.now() + 10_000]; beats() < count + 3; await sleep(50)) assert(performance.now() < end, text);
  for (const [beat, block, after] of text.matchAll(/^: at (\d+) (-?\d+)$/gm)) {
    const next = made.get(BigInt(block!) + 1n);
    if (next === undefined) continue;
    assert(opened + Number(after) <= next, `${beat}: by then there was a newer one`);
    assert(opened + Number(after) > next - 1000, `${beat}: that long ago is no help`);
  }
  assert.deepEqual(failed, [...Array(3).fill("It has only just begun"), "It hung, and made blocks meanwhile"]);
  stands = true;
  // One may still come for the blocks before.
  const stood = performance.now();
  for (let [count, since] = [beats(), stood]; performance.now() < since + 1500; await sleep(50)) {
    assert(performance.now() < stood + 6000, `it goes on: ${text}`);
    if (beats() !== count) [count, since] = [beats(), performance.now()];
  }
});

test("blocks that the engine let go come from where they were put, and one that isn't there either is said to be gone", async (t) => {
  const [journal, packs] = ["engine", "packs"].map((from) => ({ newest: 200, oldest: async () => 100, blocks: async (height: number) => (height < 100 ? [] : [{ height, from, calls: [] }]) }));
  t.after(await startServer({ ...options, journal: journal as unknown as Journal, packs: packs as unknown as ServerOptions["packs"], oldest: () => 500, port: 9634 }));
  const ask = async (path: string) => {
    const answer = await fetch(`http://127.0.0.1:9634/${path}`);
    return [answer.status, await answer.text()] as const;
  };
  for (const [height, from] of [[499, "packs"], [500, "engine"]]) assert.equal(JSON.parse((await ask(`blocks?from=${height}`))[1])[0].from, from);
  assert.deepEqual(await ask("blocks?from=99"), [410, "Block 99 is older than this session keeps. The oldest that it has is 100"]);
  assert.equal(JSON.parse((await ask("status"))[1]).oldestBlock, 500);
});

test("blocks that go while they are read come from where they were put", async (t) => {
  let oldest = 500, isLost = false;
  const errors: unknown[] = [];
  const journal = { newest: 700, blocks: async (height: number) => {
    if (height === 500) oldest = 600;
    if (isLost) throw new Error("The signature of a call is lost");
    return [{ height, from: "engine", calls: [] }];
  } };
  const packs = { blocks: async (height: number) => [{ height, from: "packs", calls: ["0x00"] }] };
  t.after(await startServer({ ...options, journal: journal as unknown as Journal, packs: packs as unknown as ServerOptions["packs"], oldest: () => oldest, port: 9652, onError: (e) => errors.push(e) }));
  const ask = async (height: number) => {
    const answer = await fetch(`http://127.0.0.1:9652/blocks?from=${height}`);
    return [answer.status, answer.ok && (await answer.json())[0].from, answer.headers.get("newest-block")];
  };
  assert.deepEqual(await ask(500), [200, "packs", null]);
  assert.deepEqual(await ask(600), [200, "engine", "700"]);
  [oldest, isLost] = [500, true];
  assert.deepEqual(await ask(500), [200, "packs", null]);
  assert.equal((await ask(600))[0], 502, "that one is still there, so it's a fault");
  assert.match(String(errors), /^Error: The signature of a call is lost$/);
});

test("the council reads blocks however busy the visitors are", async (t) => {
  const [one, stranger] = [Keypair.random(), Keypair.random()];
  let letGo = () => {};
  const free = new Promise<void>((done) => (letGo = done));
  const journal = { newest: 9, blocks: async (from: number) => (from === 1 ? free.then(() => []) : []) } as unknown as Journal;
  const council = { threshold: 2, members: [{ url: "", key: one.publicKey() }] };
  t.after(await startServer({ ...options, journal, port: 9629, status: { ...options.status, council }, limits: { callsPerSecond: 40, faucet: 1 } }));
  const ask = async (query: string, from: string, by?: Keypair, signed = query) => {
    const headers = { "x-forwarded-for": from, ...(by ? { [MEMBER]: askedBy(by, signed) } : {}) };
    return (await fetch(`http://127.0.0.1:9629/blocks${query}`, { headers })).status;
  };
  // Every place to read from is taken.
  const taken = Array.from({ length: 40 }, (_, i) => ask("?from=1", `7.7.7.${i}`));
  await sleep(300);
  assert.equal(await ask("?from=2", "8.8.8.8"), 429);
  assert.equal(await ask("?from=2", "8.8.8.8", stranger), 429);
  assert.equal(await ask("?from=2", "8.8.8.8", one, "?from=3"), 429);
  for (let i = 0; i < 100; i++) await ask("?from=2", "9.9.9.9");
  assert.equal(await ask("?from=2", "9.9.9.9", one), 200);
  letGo();
  await Promise.all(taken);
});

test("a member's call to the session doesn't count with those of its address", async (t) => {
  const [one, stranger] = [Keypair.random(), Keypair.random()];
  const council = { threshold: 2, members: [{ key: one.publicKey() }] };
  t.after(await startServer({ ...options, line: openLine(), port: 9647, status: { ...options.status, council }, limits: { callsPerSecond: 1, faucet: 1 } }));
  const call = async (from: string, by?: Keypair) => {
    const said = JSON.stringify({ state: "watching", block: 7, signs: true, time: 1, start: "", n: 1 });
    const headers = { "x-forwarded-for": from, ...(by && { [MEMBER]: askedBy(by, "?n=1") }) };
    return (await fetch("http://127.0.0.1:9647/council?n=1", { method: "POST", headers, body: JSON.stringify({ said, by: askedBy(one, said), have: [], answers: [] }) })).status;
  };
  assert.deepEqual([await call("8.8.8.8"), await call("8.8.8.8", stranger), await call("8.8.8.8", one)], [403, 403, 200]);
  // Among them, as an address may soon call again.
  assert((await Promise.all(Array.from({ length: 20 }, () => call("9.9.9.9")))).includes(429));
  assert.equal(await call("9.9.9.9", one), 200);
});

test("the session tells how many of its council are at work, without those who join", async (t) => {
  const [one, two, three, late, joins] = Array.from({ length: 5 }, () => Keypair.random());
  const members = [one, two, three, late].map((key) => ({ key: key!.publicKey() }));
  const line = openLine();
  const status = { ...options.status, council: { threshold: 4, members } };
  t.after(await startServer({ ...options, line, port: 9648, status, joining: () => [joins!.publicKey()] }));
  const say = async (by: Keypair, more = {}) => {
    const said = JSON.stringify({ state: "watching", block: 5000, signs: true, hub: status.hub, operator: status.operator, time: Date.now(), start: "", n: 1, ...more });
    const headers = { [MEMBER]: askedBy(by, "?n=1") };
    return (await fetch("http://127.0.0.1:9648/council?n=1", { method: "POST", headers, body: JSON.stringify({ said, by: askedBy(by, said), have: [], answers: [] }) })).json();
  };
  for (const [by, more] of [[one!, {}], [two!, { state: "stopped", why: "Block 7" }], [late!, { signs: false }], [joins!, {}]] as const) {
    const { start } = await say(by);
    // This one is held, as nobody asks anything.
    say(by, { start, n: 2, ...more }).catch(() => {});
  }
  await sleep(500);
  const now = await (await fetch("http://127.0.0.1:9648/status")).json();
  assert.deepEqual([now.council.on, now.council.refusing], [1, 1]);
  const council = await (await fetch("http://127.0.0.1:9648/council")).json();
  assert.equal(council.threshold, 4);
  assert.deepEqual(council.members.map((m: any) => [m.key, !!m.said]), [[one!, true], [two!, true], [three!, false], [late!, true]].map(([key, is]) => [(key as Keypair).publicKey(), is]));
  assert.deepEqual(council.joining.map((m: any) => m.key), [joins!.publicKey()]);
});

test("without a proxy, whoever is on this machine gets what an app needs to start, and nobody else does", async (t) => {
  const alone = await startServer({ ...options, port: 9633, behindProxy: false, here: 3, limits: { callsPerSecond: 200, faucet: 1 } });
  t.after(alone);
  askers.length = 0;
  const engine = toBase58(flyby.wallet(randomBytes(32)).account.address);
  const ask = async (headers = {}) => {
    const body = JSON.stringify({ engine });
    return (await fetch("http://127.0.0.1:9633/faucet", { method: "POST", headers, body })).status;
  };
  // This came through a proxy that the gateway was not told of.
  assert.deepEqual([await ask({ "x-forwarded-for": "1.1.1.1" }), await ask({ "x-forwarded-for": "2.2.2.2" })], [200, 429]);
  // A browser here says which site a page is from, or the page's own name leads here.
  assert.equal(await ask({ origin: "https://elsewhere.example" }), 429, "it's the same stranger");
  const named = await new Promise<number>((done, fail) => {
    const asked = request("http://127.0.0.1:9633/faucet", { method: "POST", headers: { host: "elsewhere.example:9633" } }, (answer) => (answer.resume(), done(answer.statusCode!)));
    asked.on("error", fail).end(JSON.stringify({ engine }));
  });
  assert.equal(named, 429, "it's the same stranger");
  // For what needs no answer, such as a picture, a browser names no site.
  assert.equal(await ask({ "sec-fetch-site": "cross-site" }), 429, "it's the same stranger");
  assert.equal(await ask({ origin: "http://localhost:5173" }), 200);
  for (let i = 0; i < 2; i++) assert.equal(await ask(), 200);
  assert.equal(await ask(), 429);
  assert.deepEqual(askers, ["stranger", "own", "own", "own"]);
});

test("with little disk left the apps of a first start still fit, and whoever sends too much hears that it's the disk", async (t) => {
  const engine = createServer((req, res) => void req.resume().on("end", () => res.end('{"jsonrpc":"2.0","id":1,"result":{}}'))).listen(9775, "127.0.0.1");
  t.after(() => (engine.closeAllConnections(), engine.close()));
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9774, node: "http://127.0.0.1:9775", pace, behindProxy: false, here: 10, isLow: () => true, room: () => ({ freeGb: 4 }), limits: { callsPerSecond: 400, faucet: 1 } }));
  const send = (size: number, headers = {}) => fetch("http://127.0.0.1:9774/rpc", { method: "POST", headers, body: JSON.stringify({ id: 1, method: "sendTransaction", params: { signedTransaction: "0".repeat(size) } }) });
  // About what the eleven apps deploy.
  for (let i = 0; i < 17; i++) assert.equal((await send(100_000)).status, 200);
  const refused = await send(600_000, { "x-forwarded-for": "8.7.1.1" });
  assert.deepEqual([refused.status, await refused.text()], [429, "Too many bytes of calls. Only 4 GB of disk are left, so each counts 20 times until there is more room"]);
  // Hundreds of ordinary calls from one address fit all the same.
  for (let i = 0; i < 300; i++) assert.equal((await send(1200, { "x-forwarded-for": "8.7.1.2" })).status, 200);
});

test("one address that runs into debt does not shut out the others of its range", async (t) => {
  // They begin before the first one is charged.
  let begun = 0;
  const blocks = async () => {
    begun++;
    while (begun < 8) await sleep(10);
    return Array.from({ length: 100 }, (_, i) => ({ height: i + 1, calls: Array(40).fill("x".repeat(1000)) }));
  };
  const askChecked = options.journal.askChecked.bind(options.journal);
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const limits = { callsPerSecond: 400, faucet: 1 };
  t.after(await startServer({ ...options, port: 9782, pace, limits, journal: { newest: 9, blocks, askChecked } as unknown as Journal }));
  const ask = async (from: string, path: string, body?: string) => {
    const answer = await fetch(`http://127.0.0.1:9782${path}`, { method: body ? "POST" : "GET", headers: { "x-forwarded-for": from }, body });
    await answer.text();
    return answer.status;
  };
  const tip = JSON.stringify({ id: 1, method: "getChainTip", params: {} });
  await Promise.all(Array.from({ length: 8 }, () => ask("2001:db8:f:1::1", "/blocks?from=1")));
  for (let i = 0; i < 20; i++, await sleep(100)) assert.equal(await ask("2001:db8:f:2::1", "/rpc", tip), 200);
  assert.equal(await ask("2001:db8:f:1::1", "/rpc", tip), 429);
});

test("whoever rents a range of addresses leaves the gateway's memory and queries to others", async (t) => {
  const engine = createServer((req, res) => void req.resume().on("end", () => res.end(`{"jsonrpc":"2.0","id":1,"result":"${"x".repeat(11_500_000)}"}`))).listen(9781, "127.0.0.1");
  t.after(() => (engine.closeAllConnections(), engine.close()));
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, port: 9780, node: "http://127.0.0.1:9781", client: logging(() => 0).client, pace, limits: { callsPerSecond: 100_000, faucet: 1 } }));
  const open: ClientRequest[] = [];
  t.after(() => open.forEach((one) => one.destroy()));
  /** Sends all but the last byte of a body. Nothing more than its status is read of an answer. */
  const begin = (from: string, path: string, body = "") => {
    const one = request({ port: 9780, host: "127.0.0.1", path, method: body ? "POST" : "GET", agent: false, headers: { "x-forwarded-for": from, ...(body && { "content-length": body.length }) } });
    open.push(one);
    const status = new Promise<number | undefined>((done) => {
      one.on("response", (answer: IncomingMessage) => done(answer.statusCode));
      one.on("error", () => done(undefined));
    });
    const isSent = new Promise<void>((done) => (body ? one.write(body.slice(0, -1), () => done()) : done()));
    return { status, isSent, end: () => (one.end(body.slice(-1)), status) };
  };
  const ask = (from: string, path: string, body?: string) => begin(from, path, body).end();
  const phone = (n: number) => `2001:db8:e:${n}::1`;
  const name = () => toBase58(randomBytes(32) as Uint8Array as ContractAddress);
  const watch = (from: string, many: number) => ask(from, `/events?${Array.from({ length: many }, () => `contract=${name()}`).join("&")}`);

  // 40 different contracts for each of five addresses is all that four places may watch.
  for (let i = 0; i < 25; i++) assert.equal(await watch(phone(i % 5), 8), 200);
  assert.deepEqual([await watch(phone(6), 1), await watch("8.8.2.1", 8)], [429, 200]);

  // Fourteen requests of a megabyte that do not end, from each of five. One that was not refused is found to be no JSON once it ends.
  const half = "x".repeat(980_001);
  const begun = Array.from({ length: 70 }, (_, i) => begin(phone(i % 5), "/rpc", half));
  const refused = Promise.any(begun.map(async ({ status }) => assert.equal(await status, 429)));
  await Promise.all([refused, ...begun.map(({ isSent, status }) => Promise.race([isSent, status]))]);
  assert.equal(await ask("8.8.2.2", "/rpc", half), 400);
  const ends = await Promise.all(begun.map(({ end }) => end()));
  assert(ends.includes(429) && ends.filter((status) => status === 400).length >= 60, ends.join());

  // Four long answers that nobody reads, for each of five.
  const long = JSON.stringify({ id: 1, method: "getStorage", params: {} });
  const answers: (number | undefined)[] = [];
  for (let i = 0; i < 18; i++) answers.push(await ask(phone(10 + (i % 5)), "/rpc", long));
  assert.deepEqual([...new Set(answers.slice(0, 16)), ...answers.slice(16)], [200, 503, 503]);
  assert.equal(await ask("8.8.2.3", "/rpc", long), 200);

  // When all together leave too much, whoever leaves the most makes room for the next.
  for (let i = 0; i < 24; i++) assert.equal(await ask(`8.8.3.${i % 12}`, "/rpc", long), 200);
  assert.equal(await ask("8.8.2.4", "/rpc", long), 200);
  // Also when their addresses come in the longer form.
  for (const one of open.splice(0)) one.destroy();
  await sleep(500);
  for (let i = 0; i < 34; i++) assert.equal(await ask(`::ffff:8.8.4.${i % 12}`, "/rpc", long), 200);
  assert.equal(await ask("::ffff:8.8.2.5", "/rpc", long), 200);
});

/** Lets time pass, by the clock that nobody sets. */
function passer(t: TestContext) {
  const now = performance.now.bind(performance);
  let passed = 0;
  t.mock.method(performance, "now", () => now() + passed);
  return (ms: number) => void (passed += ms);
}

const LOGS = {
  nothing: [],
  megabyte: Array(1000).fill({ address: "x", topics: [], data: `0x${"00".repeat(1024)}` }),
  /** As a contract that sets a thousand timers. Each takes 105 bytes of the engine's memory. */
  timers: Array(1000).fill({ address: "", topics: [`0x${"00".repeat(32)}`, `0x${"00".repeat(32)}`], data: `0x${"00".repeat(17)}` }),
};

/** The hash of a call, by its name here. */
const hashOf = (name: string) => toBase58(new Uint8Array(createHash("sha256").update(name).digest()));

/** An engine that tells of its blocks and makes one for each call it is sent, unless it `waits`. */
/** As the released engine, it tells of no blocks. */
async function loud(t: TestContext, port: number, given: Partial<ServerOptions> = {}, isReleased = false) {
  const said = new Map<string, keyof typeof LOGS>();
  const blocks: { hash: string; events: object[] }[][] = [];
  const it = { waits: false, waiting: [] as string[], sent: 0, computed: 0, asked: 0 };
  let wake = () => {}, isAsked = false;
  const run = (hashes: string[]) => {
    blocks.push(hashes.map((hash) => ({ hash, events: LOGS[said.get(hash)!] })));
    wake();
  };
  const engine = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const { id, method, params } = JSON.parse(text);
    const answer = (result: unknown) => response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (method === "sendTransaction") {
      it.asked++;
      if (params.isLost) return void (await sleep(params.ms), answer({}));
      const hash = hashOf(params.hash ?? `call${++it.sent}`);
      if (said.has(hash) || params.isDropped) return answer({ transactionHash: hash });
      said.set(hash, params.logs ?? "nothing");
      if (it.waits) it.waiting.push(hash);
      else run([hash]);
      await sleep(params.ms ?? 0);
      return params.isCut ? void response.destroy() : answer({ transactionHash: hash });
    }
    if (method.startsWith("simulate")) {
      it.computed++;
      await sleep(params.ms ?? 0);
      if (params.isFailed) return response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32050, message: "simulation batch failed" } }));
      if (params.isTorn) return response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "retry the view" } }));
      return answer({ gasUsed: String(params.gas), events: [] });
    }
    if (method === "getTransactionReceipt") return answer({ events: LOGS[said.get(params.transactionHash)!] });
    if (method !== "flyby_next") return answer({ status: !said.has(params.transactionHash) ? "unknown" : it.waits ? "pending" : "committed" });
    if (isReleased) return (isAsked = true, response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } })));
    if (params.after === undefined) return answer({ blockHeight: String(blocks.length), transactions: [], receipts: [] });
    // The gateway knows by now that this engine tells of its blocks.
    isAsked = true;
    const after = Number(params.after);
    if (after >= blocks.length) await new Promise<void>((done) => { const old = wake; wake = () => (old(), done()); });
    const block = blocks[after]!;
    answer({ blockHeight: String(after + 1), transactions: block.map((one) => one.hash), receipts: block.map(({ events }) => ({ events })) });
  }).listen(port + 1, "127.0.0.1");
  t.after(() => (engine.closeAllConnections(), engine.close()));
  const client = {
    getChainTip: async () => ({ blockHeight: BigInt(blocks.length) }),
    getEvents: async () => (await sleep(5), { events: [], latestIndexedBlockHeight: BigInt(blocks.length), nextCursor: null }),
  } as unknown as ServerOptions["client"];
  const pace = { called: async () => {} } as unknown as ServerOptions["pace"];
  const journal = {
    askChecked: (at: string, body: string, signal?: AbortSignal) => post(at, body, signal),
    exits: (params: { isExit?: boolean; hash?: string }) => ({ count: Number(!!params.isExit), before: params.hash && hashOf(params.hash), isSigned: async () => true }),
  } as unknown as Journal;
  t.after(await startServer({ ...options, port, node: `http://127.0.0.1:${port + 1}`, client, pace, journal, limits: { callsPerSecond: 1e6, faucet: 1 }, ...given }));
  await shows(async () => isAsked, true);
  const ask = async (from: string, method: string, params: object, signal?: AbortSignal) =>
    (await fetch(`http://127.0.0.1:${port}/rpc`, { method: "POST", signal: signal ?? null, headers: { "x-forwarded-for": from }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).status;
  return Object.assign(it, { ask, send: (from: string, params: { logs?: keyof typeof LOGS; isExit?: boolean; hash?: string; code?: string; ms?: number; isLost?: boolean; isDropped?: boolean; isCut?: boolean } = {}) => ask(from, "sendTransaction", params), run: () => run(it.waiting.splice(0)) });
}

test("what a call logs counts for whoever sent it, but keeps nobody from their money", async (t) => {
  const engine = await loud(t, 9786);
  let sent = 0;
  while (sent < 200 && (await engine.send("8.9.1.1", { logs: "megabyte" })) === 200) sent++;
  assert(sent >= 9 && sent < 30, `${sent} megabytes`);
  assert.deepEqual([await engine.send("8.9.1.1"), await engine.send("8.9.1.1", { isExit: true }), await engine.send("8.9.1.2")], [429, 200, 200]);
  // Its debt is paid by time alone.
  const pass = passer(t);
  pass(200_000);
  assert.equal(await engine.send("8.9.1.1"), 200);
});

test("nobody can send thousands of calls before it shows what they log, and quiet ones cost no more than their size", async (t) => {
  const engine = await loud(t, 9788);
  engine.waits = true;
  const all = () => Promise.all(Array.from({ length: 200 }, () => engine.send("8.9.2.1")));
  const came = (await all()).filter((status) => status === 200).length;
  assert(came >= 90 && came < 120, `${came} at once`);
  assert.equal(await engine.send("8.9.2.2"), 200);
  engine.run();
  await shows(async () => await engine.send("8.9.2.1"), 200);
  engine.waits = false;
  for (let i = 0; i < 300; i++) assert.equal(await engine.send("8.9.2.1"), 200);
});

test("one address needs days to fill the engine's memory with entries that it does not pay for", async (t) => {
  let isLow = false;
  const engine = await loud(t, 9790, { isLow: () => isLow });
  const GB2 = 2 * 1024 ** 3;
  const pass = passer(t);
  const spend = async () => {
    for (let calls = 0; ; calls++) {
      if (calls === 100 || (await engine.send("8.9.3.1", { logs: "timers" })) !== 200) return calls * 1000;
      await sleep(5);
    }
  };
  const perHour = async () => {
    await spend();
    let entries = 0;
    for (let i = 0; i < 20; i++) {
      pass(30_000);
      entries += await spend();
    }
    return entries * 6;
  };
  const first = (0.35 * GB2) / 105 / (await perHour());
  isLow = true;
  const rest = (0.2 * GB2) / 105 / Math.max(1, await perHour());
  assert(first + rest > 72, `${first + rest} hours`);
});

test("a call that is turned away for its address's open questions costs nothing", async (t) => {
  const engine = await loud(t, 9794);
  const open = Array.from({ length: 100 }, () => engine.ask("8.9.5.1", "simulateInvocation", { gas: 1, ms: 3000 }));
  await shows(async () => engine.computed, 100);
  for (let i = 0; i < 130; i++) assert.equal(await engine.send("8.9.5.1"), 429);
  assert.equal(engine.sent, 0);
  await Promise.all(open);
  engine.waits = true;
  const sent = await Promise.all(Array.from({ length: 60 }, () => engine.send("8.9.5.1")));
  engine.run();
  assert.deepEqual([...new Set(sent)], [200]);
});

test("a call that is sent again pays once for what it logs", async (t) => {
  const engine = await loud(t, 9796);
  for (const code of ["", "x".repeat(20_000)]) {
    for (let i = 0; i < 15; i++) assert.equal(await engine.send("8.9.6.1", { logs: "megabyte", hash: `one${code.length}`, code }), 200);
  }
  assert.equal(await engine.send("8.9.6.1"), 200);
});

test("a call that the engine answers too late pays for what it logs", async (t) => {
  const late: unknown[] = [];
  const engine = await loud(t, 9720, { onError: (e) => late.push(e) });
  await Promise.all(Array.from({ length: 12 }, (_, i) => engine.send("8.9.8.1", { logs: "megabyte", hash: `late${i}`, ms: 11_000 })));
  assert.equal(late.length, 12);
  await shows(() => engine.send("8.9.8.1"), 429);
});

test("a call whose connection to the engine broke pays for what it logs", async (t) => {
  const engine = await loud(t, 9730, { onError: () => {} });
  let sent = 0, status = 502;
  for (; sent < 100 && status === 502; sent++) status = await engine.send("8.9.8.6", { logs: "megabyte", hash: `cut${sent}`, isCut: true });
  assert.equal(status, 429);
});

test("a call that the engine never took is no better off once the session is full", async (t) => {
  let isFull = false;
  const engine = await loud(t, 9726, { isFull: () => isFull, onError: () => {} });
  await engine.send("8.9.8.2", { hash: "lost", ms: 11_000, isLost: true });
  assert.equal(await engine.send("8.9.8.2", { hash: "taken" }), 200);
  assert.equal(engine.asked, 2);
  isFull = true;
  await engine.send("8.9.8.2", { hash: "lost" });
  assert.equal(engine.asked, 2);
  await engine.send("8.9.8.2", { hash: "taken" });
  assert.equal(engine.asked, 3);
});

test("while the blocks wait for the computer's clock, only what brings money out goes on, and what ran before", async (t) => {
  let waits = 0;
  t.after(() => (waits = 0));
  const engine = await loud(t, 9738, { waits: () => waits });
  const from = "8.9.8.3";
  assert.equal(await engine.send(from, { hash: "before" }), 200);
  const told = async (params: object, headers: Record<string, string> = { "x-forwarded-for": from }) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params });
    const answer = await fetch("http://127.0.0.1:9738/rpc", { method: "POST", headers, body });
    return (await answer.json()).error?.message;
  };
  waits = 40_000;
  const { asked } = engine;
  assert.match(await told({ hash: "tap" }), /clock .* set back.* 40 seconds/);
  assert.equal(engine.asked, asked, "the engine never got it");
  assert.equal(await told({ hash: "out", isExit: true }), undefined);
  assert.equal(await told({ hash: "before" }), undefined);
  // The operator's own programs come from this computer.
  assert.equal(await told({ hash: "keeper" }, {}), undefined);
  assert.equal(engine.asked, asked + 3);
  // One that has to wait only a little does so itself, also if that takes longer than was said, and is one of its sender's at once.
  waits = 100;
  let turnedAway = 0;
  const over = Promise.all(Array.from({ length: 150 }, (_, i) => told({ hash: `soon${i}` }).catch(() => void turnedAway++)));
  await shows(async () => turnedAway, 50);
  await sleep(300);
  assert.equal(engine.asked, asked + 3);
  assert.equal(await told({ hash: "out soon", isExit: true }), undefined);
  waits = 0;
  await over;
  assert.deepEqual([turnedAway, engine.asked], [50, asked + 104]);
  const from3 = performance.now();
  for (let i = 0; i < 50; i++) assert.equal(await told({ hash: `usual${i}` }), undefined);
  assert(performance.now() - from3 < 2500, `${performance.now() - from3} ms for 50 calls`);
});

test("whoever rents a range of addresses may log four callers' worth, whatever each of them logs", async (t) => {
  const engine = await loud(t, 9728);
  // No time passes, as room comes back with it, and more of it on a slow computer.
  const at = performance.now();
  t.mock.method(performance, "now", () => at);
  let sent = 0;
  for (let i = 0; i < 150; i++) if ((await engine.send(`2001:db8:5:${i}::1`, { logs: "megabyte" })) === 200) sent++;
  assert(sent >= 35 && sent <= 70, `${sent} megabytes`);
  // Money comes out all the same, and makes no room for more.
  for (let i = 0; i < 30; i++) assert.equal(await engine.send(`2001:db8:5:${i}::1`, { isExit: true }), 200);
  assert.deepEqual([await engine.send("2001:db8:5:999::1", { logs: "megabyte" }), await engine.send("8.9.8.3")], [429, 200]);
});

test("a call that is sent again after a while has paid for what it logged", async (t) => {
  const engine = await loud(t, 9730);
  const pass = passer(t);
  const all = async () => { for (let i = 0; i < 6; i++) assert.equal(await engine.send("8.9.8.4", { logs: "megabyte", hash: `again${i}` }), 200); };
  await all();
  await sleep(200);
  pass(15_000);
  await all();
  await sleep(200);
  let sent = 0;
  while (sent < 30 && (await engine.send("8.9.8.4", { logs: "megabyte" })) === 200) sent++;
  assert(sent >= 7, `${sent} megabytes`);
});

test("calls that never run pay for the questions about them", async (t) => {
  const engine = await loud(t, 9732, { limits: { callsPerSecond: 20, faucet: 1 } }, true);
  for (let i = 0; i < 20; i++) assert.equal(await engine.send("8.9.8.5", { hash: `dropped${i}`, isDropped: true }), 200);
  assert.equal(await engine.send("8.9.8.6"), 200);
  await sleep(9000);
  assert.equal(await engine.ask("8.9.8.5", "getChainTip", {}), 200);
  await sleep(3500);
  assert.deepEqual([await engine.ask("8.9.8.5", "getChainTip", {}), await engine.ask("8.9.8.6", "getChainTip", {})], [429, 200]);
});

test("a batch that blocks keep breaking off, or at which the engine keeps failing, counts for all that is in it", async (t) => {
  const engine = await loud(t, 9722, { limits: { callsPerSecond: 40, faucet: 1 }, onError: () => {} });
  assert.equal(await engine.ask("8.9.9.1", "simulateInvocations", { invocations: Array(16).fill({}), isTorn: true }), 200);
  assert.equal(await engine.ask("8.9.9.1", "getChainTip", {}), 429);
  assert.equal(await engine.ask("8.9.9.3", "simulateInvocations", { invocations: Array(16).fill({}), isFailed: true }), 200);
  assert.equal(await engine.ask("8.9.9.3", "getChainTip", {}), 429);
  assert.equal(await engine.ask("8.9.9.2", "simulateInvocation", { isTorn: true }), 200);
  assert.equal(await engine.ask("8.9.9.2", "getChainTip", {}), 200);
});

test("a read at which the engine fails slowly is asked again for five seconds at most, and its caller hears what the engine says", { timeout: 30_000 }, async (t) => {
  const node = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    if (text.includes('"method":"simulate')) await sleep(1200);
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32050, message: "simulation batch failed" } }));
  }).listen(9753);
  t.after(() => node.close());
  const told: string[] = [];
  t.after(await startServer({ ...options, port: 9752, node: "http://127.0.0.1:9753", onError: (e) => void (/at a read/.test(String(e)) && told.push(String(e))) }));
  const answer = await fetch("http://127.0.0.1:9752/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateInvocations", params: { invocations: [{}] } }) });
  assert.match((await answer.json()).error.message, /simulation batch failed/);
  assert.match(told.join(), /failed at a read [2-5] times in [56]\.\d seconds/);
});

test("setting a clock right that ran ahead keeps nobody waiting", async (t) => {
  let ahead = 3_600_000;
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + ahead);
  const engine = await loud(t, 9724, { limits: { callsPerSecond: 10, faucet: 1 } });
  for (let i = 0; i < 5; i++) assert.equal(await engine.send("8.9.10.1"), 200);
  ahead = 0;
  assert.equal(await engine.send("8.9.10.1"), 200);
  assert.equal(await engine.send("8.9.10.1", { isExit: true }), 200);
});

test("whoever leaves before the engine has computed the answer pays for it all the same", async (t) => {
  const late: unknown[] = [];
  const engine = await loud(t, 9798, { limits: { callsPerSecond: 400, faucet: 1 }, onError: (e) => late.push(e) });
  const long = { gas: 160_000_000, ms: 60 };
  for (let i = 0; i < 60; i++) {
    await engine.ask("8.9.7.1", "simulateInvocations", long, AbortSignal.timeout(30)).catch(() => {});
    await sleep(40);
  }
  assert(engine.computed >= 5 && engine.computed < 20, `${engine.computed} computed`);
  // So does one whose answer takes too long.
  await Promise.all(Array.from({ length: 60 }, () => engine.ask("8.9.7.2", "simulateInvocations", { ...long, ms: 20_000 })));
  assert.equal(await engine.ask("8.9.7.2", "simulateInvocation", { gas: 1 }), 429);
  assert.equal(late.length, 60);
});

test("a question that the engine computes for long counts as many calls", async (t) => {
  const engine = await loud(t, 9792, { limits: { callsPerSecond: 40, faucet: 1 } });
  for (let i = 0; i < 40; i++) assert.equal(await engine.ask("8.9.4.1", "simulateInvocation", { gas: 41_000 }), 200);
  assert.equal(await engine.ask("8.9.4.2", "simulateInvocations", { gas: 160_000_000 }), 200);
  assert.equal(await engine.ask("8.9.4.2", "simulateInvocation", { gas: 41_000 }), 429);
});

test("whoever rents a range of addresses leaves reads of blocks for others", async (t) => {
  let reading = 0;
  const blocks = (_from: number, _count: number, _call: number, signal: AbortSignal) => {
    reading++;
    return new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)));
  };
  t.after(await startServer({ ...options, journal: { newest: 9, blocks } as unknown as Journal, port: 9779 }));
  const stop = new AbortController();
  t.after(() => stop.abort());
  const read = (from: string) => fetch("http://127.0.0.1:9779/blocks?from=1", { headers: { "x-forwarded-for": from }, signal: stop.signal });
  const held = async (from: string, all: number) => {
    read(from).catch(() => {});
    for (let i = 0; reading < all; i++) {
      assert(i < 300, `${reading} of ${all}`);
      await sleep(10);
    }
  };
  for (let i = 1; i <= 8; i++) await held(`2001:db8:d:${i % 2}::1`, i);
  for (const one of [0, 1, 2]) assert.equal(await Promise.race([read(`2001:db8:d:${one}::1`).then(({ status }) => status), sleep(3000).then(() => "held")]), 429);
  // Three witnesses elsewhere.
  for (let i = 1; i <= 3; i++) await held(`8.8.1.${i}`, 8 + i);
});

test("blocks are read no further once whoever asked has left", async (t) => {
  let [reading, isOver] = [false, false];
  const blocks = (_from: number, _count: number, _call: number, signal: AbortSignal) => {
    reading = true;
    return new Promise((_, fail) => signal.addEventListener("abort", () => (isOver = true, fail(signal.reason))));
  };
  t.after(await startServer({ ...options, journal: { newest: 9, blocks } as unknown as Journal, port: 9632 }));
  const stop = new AbortController();
  const asked = fetch("http://127.0.0.1:9632/blocks?from=1", { signal: stop.signal });
  asked.catch(() => {});
  while (!reading) await sleep(10);
  stop.abort();
  for (let i = 0; !isOver; i++) {
    assert(i < 300);
    await sleep(10);
  }
});

test("calls that come together are kept together, and none goes on before that", async (t) => {
  const file = join(dir, "together.db");
  const sent: string[] = [];
  const engine = createServer(async (_request, response) => {
    const rows = new DatabaseSync(file, { readOnly: true });
    sent.push(String((rows.prepare("SELECT count(*) AS n FROM signature").get() as { n: number }).n));
    rows.close();
    response.end("{}");
  }).listen(9630, "127.0.0.1");
  t.after(() => void engine.close());
  const journal = new Journal(file, "http://127.0.0.1:9630");
  await run(operator, push(await feedOf(operator), 1n));
  await sleep(300);
  const tip = Number((await options.client.getChainTip()).blockHeight);
  const [call] = (await options.journal.blocks(Math.max(2, tip - 90), 100)).flatMap((b) => b.calls);
  // Each with another signature, which this does not look into. It comes before the key and its kind.
  const calls = Array.from({ length: 200 }, (_, i) => {
    const signedTransaction = call!.slice(0, -208) + String(i).padStart(128, "0") + call!.slice(-80);
    return JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: { signedTransaction } });
  });
  await Promise.all(calls.map((body) => journal.fetch("http://127.0.0.1:9630", { method: "POST", body })));
  assert.equal(sent.length, 200);
  // The first may be written alone, and the rest go in one or a few writes.
  assert(new Set(sent).size <= 20, `${new Set(sent).size} writes`);
  assert(!sent.includes("0"));
  const unreadable = calls[0]!.replace(/.{8}"\}\}$/, '"}}');
  await assert.rejects(journal.fetch("http://127.0.0.1:9630", { method: "POST", body: unreadable }), /cannot be read/);
  assert.equal(sent.length, 200);
  await journal.close();
  await assert.rejects(journal.fetch("http://127.0.0.1:9630", { method: "POST", body: calls[0]! }), /is closed/);
});

test("answers behind another on their connection are counted out when the caller leaves", async (t) => {
  const journal = {
    askChecked: async (_: string, body: string) => {
      if (body.includes("getTransactionStatus")) await sleep(1500);
      return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: "x".repeat(body.includes("getStorage") ? 9_000_000 : 1) }) };
    },
  } as unknown as Journal;
  t.after(await startServer({ ...options, journal, port: 9631 }));
  const ask = (method: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} });
  const socket = connectSocket(9631, "127.0.0.1");
  const visitor = { "x-forwarded-for": "6.6.6.6" };
  for (const method of ["getTransactionStatus", ...Array(5).fill("getStorage")]) {
    socket.write(`POST /rpc HTTP/1.1\r\nhost: a\r\nx-forwarded-for: 6.6.6.6\r\ncontent-length: ${ask(method).length}\r\n\r\n${ask(method)}`);
  }
  await sleep(1000);
  const large = () => fetch("http://127.0.0.1:9631/rpc", { method: "POST", headers: visitor, body: ask("getStorage") }).then(async (r) => (await r.text(), r.status));
  assert.equal(await large(), 503);
  socket.destroy();
  await sleep(200);
  assert.equal(await large(), 200);
});

test("a name is set by its player, read with others in one request, and refused in a sentence", async () => {
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  const key = toBase58(signer.publicKey.ed25519), account = playerOf(signer.publicKey.ed25519);
  const ask = async () => (await fetch(`${url}/names?of=${account},${toBase58(randomBytes(32))}`)).json();
  const { names, at } = await ask();
  assert.deepEqual(names, {});
  assert(Math.abs(at - Date.now()) < 5000);
  const send = async (name: string, i: number, from?: string) => {
    const signed = await signer.sign(nameMessage(name, at + i)) as { ed25519: Uint8Array };
    const answer = await call("/names", { key, name, at: at + i, signature: toBase58(signed.ed25519) }, from);
    return [answer.status, answer.ok ? await answer.json() : await answer.text()];
  };
  assert.deepEqual(await send("Ash  B", 1), [200, { name: "Ash B" }]);
  assert.deepEqual((await ask()).names, { [account]: "Ash B" });
  assert.deepEqual(await send("Admin", 2), [422, "That name isn't possible here. Pick another one."]);
  // From wherever they come, a key gets five an hour.
  for (let i = 3; i < 7; i++) assert.equal((await send(`Ash ${i}`, i, `4.4.4.${i}`))[0], 200);
  assert.deepEqual(await send("Ash 7", 7, "4.4.4.7"), [429, "You've changed your name a few times already. Try again in an hour."]);
  assert.equal((await fetch(`${url}/names?of=${",".repeat(100)}`)).status, 400);
  // A name that is refused was looked at all the same.
  const again = await Promise.all(Array.from({ length: 40 }, () => call("/names", { key, name: "Admin", at, signature: toBase58(randomBytes(64)) }, "4.4.4.8")));
  assert(again.filter(({ status }) => status === 429).length > 10);
});

/** Room for more session tokens than a test asks for. */
const roomy = () => ({ freeGb: 42, memory: -50 });

test("one address cannot empty the faucet of XLM, and 200 players behind one get theirs", async (t) => {
  const gave = new Map<string, number>();
  let from = "";
  let gift = async () => true;
  let rest = async () => false;
  const failed: unknown[] = [];
  t.after(await startServer({
    ...options,
    port: 9759,
    onError: (e) => failed.push(e),
    limits: { callsPerSecond: 2000, faucet: giftsFor("4G") },
    room: roomy,
    faucet: async (_to, _stellar, _own, _tokens, xlm) => (gave.set(from, (gave.get(from) ?? 0) + (xlm ?? 0)), xlm ? gift() : rest()),
  }));
  const engine = toBase58(operator.account.address);
  const ask = async (who: string, times: number, xlm?: number) => {
    from = who;
    const came = [];
    for (let i = 0; i < times; i++) {
      const answer = await fetch("http://127.0.0.1:9759/faucet", { method: "POST", headers: { "x-forwarded-for": who }, body: JSON.stringify({ engine, tokens: 6, xlm }) });
      came.push(answer.ok ? (await answer.json()).xlm : answer.status);
    }
    return came;
  };
  // Those past it get the rest, and hear that no XLM came.
  assert.deepEqual(await ask("4.1.1.1", 32, 1000), [...Array(30).fill(true), false, false]);
  assert.deepEqual(await ask("4.1.1.2", 201, 100), [...Array(200).fill(true), 429]);
  // Anyone can rent a range that shares three parts.
  assert.deepEqual(await ask("2001:db8:7:1::1", 16, 1000), Array(16).fill(true));
  assert.deepEqual(await ask("2001:db8:7:2::1", 16, 1000), [...Array(14).fill(true), false, false]);
  assert.deepEqual(await ask("2001:db8:8:1::1", 1, 1000), [true]);
  // Its storage tokens are those of one address too, and it hears when there are more.
  for (let i = 1; i <= 4; i++) assert.deepEqual(await ask(`2001:db8:9:${i}::1`, 50), Array(50).fill(false));
  assert.deepEqual(await ask("2001:db8:9:5::1", 1), [429]);
  const refused = await fetch("http://127.0.0.1:9759/faucet", { method: "POST", headers: { "x-forwarded-for": "2001:db8:9:6::1" }, body: JSON.stringify({ engine }) });
  assert.match(await refused.text(), /^Too many faucet requests from your network, which has had its share for now\. Try again in 24 minutes$/);
  // What did not come is not counted, and what may have come is.
  gift = async () => false;
  assert.deepEqual(await ask("4.1.1.3", 12, 1000), Array(12).fill(false));
  gift = async () => { throw new Error("Friendbot refused"); };
  assert.deepEqual(await ask("4.1.1.3", 12, 1000), Array(12).fill(502));
  // The XLM goes last, so it was not sent. Only one of the two says so of the tokens too.
  for (const [why, status] of [[new NotTaken("Nothing was sent"), 424], [new NoAnswer("No answer to the call"), 502]] as const) {
    gift = async () => { throw why; };
    assert.deepEqual(await ask("4.1.1.3", 6, 1000), Array(6).fill(status));
  }
  gift = async () => { throw new Unsure("Nobody knows"); };
  assert.deepEqual(await ask("4.1.1.3", 5, 1000), Array(5).fill(502));
  gift = async () => true;
  assert.deepEqual(await ask("4.1.1.3", 26, 1000), [...Array(25).fill(true), false]);
  rest = async () => { throw new NoAnswer("No answer to the call"); };
  assert.deepEqual(await ask("4.1.1.4", 1), [502]);
  assert.equal(failed.length, 30);
});

test("one address gets a quarter of what it finds in the faucet, so that others come too, also while it is small", async (t) => {
  for (const [port, first, most] of [[9760, 18_000, 45], [9761, 80_000, 200], [9762, 180_000, 300]] as const) {
    let left: number = first;
    t.after(await startServer({
      ...options, port, limits: { callsPerSecond: 2000, faucet: 200 }, room: roomy,
      xlmLeft: async () => left, faucet: async (_to, _stellar, _own, _tokens, xlm) => ((left -= xlm ?? 0), !!xlm),
    }));
    const engine = toBase58(operator.account.address);
    const ask = async (who: string, xlm: number) => {
      const answer = await fetch(`http://127.0.0.1:${port}/faucet`, { method: "POST", headers: { "x-forwarded-for": who }, body: JSON.stringify({ engine, tokens: 6, xlm }) });
      return (await answer.json()).xlm;
    };
    const came = [];
    for (let i = 0; i < 300; i++) came.push(await ask("4.2.0.1", 100));
    assert.equal(came.filter(Boolean).length, most, `of ${first}`);
    for (let i = 2; i < 12; i++) assert.equal(await ask(`4.2.0.${i}`, 1000), true, `another, of ${first}`);
    // More came meanwhile.
    left += 72_000;
    if (most < 300) assert.equal(await ask("4.2.0.1", 1000), true);
  }
});

test("an hour brings an address its XLM again, also if it asked while the faucet was low", async (t) => {
  let left = 180_000;
  let gives = async () => left;
  const failed: unknown[] = [];
  t.after(await startServer({
    ...options, port: 9763, limits: { callsPerSecond: 2000, faucet: 2000 }, room: roomy, onError: (e) => failed.push(e),
    xlmLeft: () => gives(), faucet: async (_to, _stellar, _own, _tokens, xlm) => !!xlm,
  }));
  const engine = toBase58(operator.account.address);
  const ask = async (xlm = 1000) => {
    const answer = await fetch("http://127.0.0.1:9763/faucet", { method: "POST", headers: { "x-forwarded-for": "4.3.0.1" }, body: JSON.stringify({ engine, tokens: 6, xlm }) });
    return answer.ok ? (await answer.json()).xlm : answer.status;
  };
  const times = async () => {
    for (let i = 0; ; i++) if (!(await ask())) return i;
  };
  const pass = passer(t);
  assert.equal(await times(), 30);
  pass(1_800_000);
  left = 0;
  assert.equal(await ask(), false);
  left = 180_000;
  pass(1_800_000);
  assert.equal(await times(), 30);
  // Nothing was sent when the session cannot say what is left.
  gives = async () => { throw new Error("The engine did not answer"); };
  assert.deepEqual([await ask(), failed.length], [424, 1]);
});

test("a new player is told that Stellar's own faucet failed, and that nothing was given", async (t) => {
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (at: string, init?: RequestInit) => (String(at).startsWith(NETWORKS.local.friendbot) ? Promise.resolve(new Response("Bad gateway", { status: 502 })) : real(at, init)));
  let given = 0;
  const errors: unknown[] = [];
  t.after(await startServer({ ...options, port: 9791, onError: (e) => errors.push(e), faucet: async (_, account) => (await newAccount(NETWORKS.local, account!), given++, false) }));
  const session = await openFlyby("http://127.0.0.1:9791");
  await assert.rejects(session.faucet(operator.account.address, Keypair.random().publicKey()), (e: Error) => e instanceof NotTaken && e.message === "Stellar's Friendbot gave no account, so the session gave nothing. Ask again");
  assert.equal(given, 0);
  assert.match(String(errors), /Friendbot gave no account/);
});

test("one address gets tokens for a third of the memory that is free, and whoever asks for the first time always gets some", async (t) => {
  let memory = 0.1, isDown = false;
  const left = storable({ memory });
  t.after(await startServer({ ...options, port: 9764, limits: { callsPerSecond: 2000, faucet: giftsFor() }, room: () => ({ freeGb: 42, memory }), faucet: async () => { if (isDown) throw new NotTaken("It is down"); return false; }, onError: () => {} }));
  const engine = toBase58(operator.account.address);
  const ask = async (who: string, tokens?: number) =>
    (await fetch("http://127.0.0.1:9764/faucet", { method: "POST", headers: { "x-forwarded-for": who }, body: JSON.stringify({ engine, tokens }) })).status;
  /** How many tokens it gets until it is refused. */
  const all = async (who: string) => {
    for (let sum = 0; ; sum += 6) if ((await ask(who, 6)) === 429) return sum;
  };
  const pass = passer(t);
  const first = await all("4.3.0.2");
  assert(first > left / 4 && first < left / 2.5, `${first} of ${left}`);
  const refused = await fetch("http://127.0.0.1:9764/faucet", { method: "POST", headers: { "x-forwarded-for": "4.3.0.2" }, body: JSON.stringify({ engine }) });
  assert.match(await refused.text(), /Try again in \d+ minutes$/);
  // Others may have taken all they can, and hundreds come at once, also after a time when nothing came.
  for (let i = 0; i < 14; i++) assert.equal(await all(`4.3.1.${i}`), first);
  isDown = true;
  for (let i = 0; i < 450; i++) assert.equal(await ask(`4.4.${i >> 8}.${i & 255}`, 6), 424);
  isDown = false;
  for (let i = 0; i < 450; i++) assert.equal(await ask(`4.5.${i >> 8}.${i & 255}`, 6), 200);
  // It brings the first one no more within the hour, and as much again within a day.
  pass(3_600_000);
  assert(await all("4.3.0.2") <= first / 10);
  pass(86_400_000);
  assert.equal(await all("4.3.0.2"), first);
  // Nothing is given for memory that is in use by now.
  pass(86_400_000);
  memory = 0.5;
  assert(await all("4.3.0.3") <= storable({ memory }) / 2);
  memory = 0.549;
  assert.equal(await ask("4.3.0.4", 20), 200);
});

for (const [size, port] of [["2G", 9785], ["4G", 9789]] as const) {
  test(`with ${size} requests for more than 6 tokens get at most half of an address's share, at once and over a day`, async (t) => {
    let memory = 0, stores = false;
    const [most, left] = [giftsFor(size), () => storable({ memory }, size)];
    t.after(await startServer({
      ...options, port, limits: { callsPerSecond: 5000, faucet: most },
      // The gateway counts with ENGINE_MEMORY, which may be another size.
      room: () => ({ freeGb: 42, memory: 0.55 - (left() * 1e6) / bytesOf(ENGINE_MEMORY) }),
      faucet: async (_to, _stellar, _own, tokens = 20) => (stores && (memory += (tokens * 1e6) / bytesOf(size)), false),
    }));
    const engine = toBase58(operator.account.address);
    const ask = async (who: string, tokens?: number) =>
      (await fetch(`http://127.0.0.1:${port}/faucet`, { method: "POST", headers: { "x-forwarded-for": who }, body: JSON.stringify({ engine, tokens }) })).ok;
    const pass = passer(t);
    for (const used of [0.02, 0.3]) for (const isStored of [false, true]) for (const isLate of [false, true]) {
      [memory, stores] = [used, isStored];
      const who = `4.7.${used * 100}.${+isStored}${+isLate}`, state = `${used} in use, ${isStored ? "stored" : "held"}, ${isLate ? "after a day of players" : "at first"}`;
      const all = async (tokens?: number) => {
        for (let i = 0; ; i++) if (!(await ask(who, tokens))) return i;
      };
      for (let hour = 0; isLate && hour < 24; hour++) {
        await all(6);
        pass(3_600_000);
      }
      const half = Math.max(20, left() / 6);
      let large = 0;
      for (let hour = 0; hour < 24; hour++) {
        large += await all();
        const small = await all(6);
        if (!hour) assert(large * 20 <= half, `${large} at once, ${state}`);
        // The rest, less what doesn't make up one more request.
        if (!hour && !isLate && !isStored) assert(small * 6 > half - 6, `${small} for 6 beside them, ${state}`);
        pass(3_600_000);
      }
      assert(large * 20 <= half + most * 10, `${large} in a day, ${state}`);
    }
  });
}

test("one who is refused more than 6 tokens hears whether a request for 6 can still go through", async (t) => {
  t.after(await startServer({ ...options, port: 9799, limits: { callsPerSecond: 5000, faucet: 6 }, room: roomy, faucet: async () => false }));
  const ask = async (tokens?: number) => {
    const answer = await fetch("http://127.0.0.1:9799/faucet", { method: "POST", headers: { "x-forwarded-for": "4.8.0.1" }, body: JSON.stringify({ engine: toBase58(operator.account.address), tokens }) });
    return answer.ok ? "" : await answer.text();
  };
  for (let i = 0; i < 3; i++) assert.equal(await ask(), "");
  const only = await ask();
  assert.match(only, /^Too many faucet requests from your network, which has had its share for now\. A request for 6 tokens, enough for a player, can still go through\. Try again in \d+ minutes$/);
  assert.match(shareIsBack(new FaucetEmpty(only))!, /^\d+ minutes$/);
  for (let i = 0; i < 10; i++) assert.equal(await ask(6), "", `player ${i}`);
  for (const tokens of [undefined, 6]) assert.match(await ask(tokens), /^Too many faucet requests from your network, which has had its share for now\. Try again in \d+ minutes$/);
});

test("a request for 7 tokens counts as one for more than a player needs, and one for 6 doesn't", async (t) => {
  t.after(await startServer({ ...options, port: 9641, limits: { callsPerSecond: 5000, faucet: 6 }, room: roomy, faucet: async () => false }));
  const all = async (who: string, tokens: number) => {
    const body = JSON.stringify({ engine: toBase58(operator.account.address), tokens });
    for (let i = 0; ; i++) if (!(await fetch("http://127.0.0.1:9641/faucet", { method: "POST", headers: { "x-forwarded-for": who }, body })).ok) return i;
  };
  // Of 120 tokens, and of the half of them.
  assert.deepEqual([await all("4.8.1.1", 6), await all("4.8.1.2", 7)], [20, 8]);
});

test("a request for 20 tokens that the whole share has no room for takes nothing from the half for such requests", async (t) => {
  t.after(await startServer({ ...options, port: 9795, limits: { callsPerSecond: 5000, faucet: 6 }, room: roomy, faucet: async () => false }));
  const ask = async (tokens?: number) =>
    (await fetch("http://127.0.0.1:9795/faucet", { method: "POST", headers: { "x-forwarded-for": "4.8.2.1" }, body: JSON.stringify({ engine: toBase58(operator.account.address), tokens }) })).status;
  const pass = passer(t);
  for (let i = 0; i < 20; i++) assert.equal(await ask(6), 200);
  for (let i = 0; i < 10; i++) assert.equal(await ask(), 429);
  // Room for three in the whole share, which is all that the half has.
  pass(13 * 3_600_000);
  assert.deepEqual([await ask(), await ask(), await ask(), await ask()], [200, 200, 200, 429]);
});

test("programs beside the gateway start again however little can still be stored", async (t) => {
  const given: boolean[] = [];
  t.after(await startServer({
    ...options, port: 9797, behindProxy: false, here: 10, limits: { callsPerSecond: 5000, faucet: 6 }, room: () => ({ freeGb: 42, memory: 0.549 }),
    faucet: async (_to, _stellar, own) => (given.push(own), false),
  }));
  const engine = toBase58(operator.account.address);
  const ask = async () => (await fetch("http://127.0.0.1:9797/faucet", { method: "POST", body: JSON.stringify({ engine }) })).status;
  for (let i = 0; i < 60; i++) assert.equal(await ask(), 200, `request ${i}`);
  assert.equal(await ask(), 429);
  assert.deepEqual(given, Array(60).fill(true));
});

test("a request that the faucet gave nothing for takes nothing from an address, unless it asks thousands of times", async (t) => {
  let isDown = true;
  t.after(await startServer({
    ...options, port: 9734, limits: { callsPerSecond: 5000, faucet: 30 }, room: roomy, onError: () => {},
    faucet: async () => { if (isDown) throw new NothingGiven("The faucet gave nothing", { cause: new NotTaken("It is down") }); return false; },
  }));
  const engine = toBase58(operator.account.address);
  const ask = async (who: string, tokens = 6) => (await fetch("http://127.0.0.1:9734/faucet", { method: "POST", headers: { "x-forwarded-for": who }, body: JSON.stringify({ engine, tokens }) })).status;
  for (let i = 0; i < 300; i++) assert.equal(await ask("4.6.0.1"), 424);
  isDown = false;
  for (let i = 0; i < 80; i++) assert.equal(await ask("4.6.0.1"), 200);
  // More than 6 have a limit of their own.
  isDown = true;
  for (let i = 0; i < 100; i++) assert.equal(await ask("4.6.0.3", 20), 424);
  isDown = false;
  for (let i = 0; i < 14; i++) assert.equal(await ask("4.6.0.3", 20), 200);
  isDown = true;
  let asked = 0;
  while (asked < 5000 && (await ask("4.6.0.2")) === 424) asked++;
  assert(asked > 2000 && asked < 4000, `${asked} times`);
});

test("the faucet and the calls are limited per caller", async (t) => {
  const engine = toBase58(operator.account.address);
  const codes: number[] = [];
  askers.length = 0;
  for (let i = 0; i < 4; i++) codes.push((await call("/faucet", { engine }, "2.2.2.2")).status);
  assert.deepEqual(codes, [200, 200, 200, 429]);
  assert.equal((await call("/faucet", { engine }, "9.9.9.9, 2.2.2.2")).status, 429);
  assert.equal((await call("/faucet", { engine }, "3.3.3.3")).status, 200);
  // Who asks for less may ask more often, up to a point, with an account on Stellar or without.
  const small = await Promise.all(Array.from({ length: 21 }, () => call("/faucet", { engine, tokens: 1 }, "5.5.5.5")));
  assert.deepEqual([200, 429].map((code) => small.filter(({ status }) => status === code).length), [20, 1]);
  const stellar = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
  const accounts = [];
  for (let i = 0; i < 21; i++) accounts.push((await call("/faucet", { engine, stellar, tokens: 1 }, "6.6.6.6")).status);
  assert.deepEqual(accounts, [...Array(20).fill(200), 429]);
  const full = [];
  for (let i = 0; i < 4; i++) full.push((await call("/faucet", { engine, stellar }, "6.6.6.7")).status);
  assert.deepEqual(full, [200, 200, 200, 429]);
  for (const tokens of [0, 0.5, 21, -1, "1", null]) assert.equal((await call("/faucet", { engine, tokens }, "7.7.7.7")).status, 400);
  for (const xlm of [0, 0.5, 1001, -1, "1", null]) assert.equal((await call("/faucet", { engine, xlm }, "7.7.7.7")).status, 400);
  const gave = async (xlm?: number) => (await (await call("/faucet", { engine, tokens: 1, xlm }, "7.7.7.8")).json()).xlm;
  assert.deepEqual([await gave(100), await gave(1000), await gave()], [true, false, false], "it says whether the XLM came");
  t.after(await startServer({
    ...options,
    port: 9745,
    limits: { callsPerSecond: 0.01, faucet: 1 },
  }));
  // Allowed twice the rate at once, which is less than one whole call here.
  const visitor = { headers: { "x-forwarded-for": "4.4.4.4" } };
  assert.equal((await fetch("http://127.0.0.1:9745/status", visitor)).status, 429);
  // The operator's own programs do not come through the proxy, and share one address.
  for (let i = 0; i < 3; i++) {
    const asked = await fetch("http://127.0.0.1:9745/faucet", { method: "POST", body: JSON.stringify({ engine }) });
    assert.equal(asked.status, 200);
  }
  // Strangers get less, as what they store fills the engine's memory.
  assert.deepEqual(askers, [...Array(4 + 20 + 20 + 3 + 3).fill("stranger"), ...Array(3).fill("own")]);
  // A large body takes as long as many calls, and is charged like them.
  t.after(await startServer({ ...options, port: 9627, limits: { callsPerSecond: 0.5, faucet: 1 } }));
  const large = { ...visitor, method: "POST", body: JSON.stringify({ method: "nothing", params: "x".repeat(400_000) }) };
  assert.equal((await fetch("http://127.0.0.1:9627/rpc", large)).status, 200);
  await sleep(2500);
  assert.equal((await fetch("http://127.0.0.1:9627/status", visitor)).status, 429);
});

test("requests that never end hold only so much memory, and none once their caller is gone", async (t) => {
  const stopNext = await startServer({ ...options, port: 9746, limits: { callsPerSecond: 1000, faucet: 1 } });
  t.after(stopNext);
  const answers: string[] = [];
  const open = Array.from({ length: 20 }, () => {
    const socket = connectSocket(9746, "127.0.0.1");
    socket.on("error", () => {});
    socket.on("data", (data) => answers.push(data.toString().split("\r\n")[0]!));
    socket.write(`POST /rpc HTTP/1.1\r\nhost: x\r\ncontent-length: 900000\r\n\r\n${"x".repeat(850_000)}`);
    return socket;
  });
  t.after(() => open.forEach((socket) => socket.destroy()));
  for (const end = Date.now() + 10_000; !answers.length && Date.now() < end; ) await sleep(20);
  assert(answers.length > 0 && answers.every((a) => a === "HTTP/1.1 429 Too Many Requests"), String(answers));
  open.forEach((socket) => socket.destroy());
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(20)) {
    if ((await fetch("http://127.0.0.1:9746/rpc", { method: "POST", body: "{}" })).status === 200) return;
  }
  assert.fail("Callers who left still count");
});

test("bad requests are refused without upsetting the server", async () => {
  assert.equal((await call("/faucet", { engine: "nope" })).status, 400);
  assert.equal((await call("/faucet", "not json")).status, 400);
  assert.equal((await call("/rpc", "x".repeat(1_100_000))).status, 413);
  // They hear it while they are still sending, too.
  for (const size of [760_000, 1_500_000, 3_000_000]) {
    const start = performance.now();
    await assert.rejects(deploy(flyby.wallet(randomBytes(32)), new Uint8Array(size), 1n), (e: Error) => e instanceof NotTaken && /too large/.test(e.message));
    assert(performance.now() - start < 5000, `${size} bytes took ${performance.now() - start} ms`);
  }
  assert.equal((await fetch(`${url}//`)).status, 400);
  assert.equal((await fetch(`${url}/events`)).status, 400);
  assert.equal((await fetch(`${url}/events?contract=nope`)).status, 400);
  assert.equal((await fetch(`${url}/status`)).status, 200);
  assert.deepEqual(errors, []);
});

test("a refused call is named", async () => {
  const feed = await feedOf(operator);
  const stranger = flyby.wallet(randomBytes(32));
  await fund(operator, stranger.account.address, 10n * TOKEN);
  const sent = run(stranger, push(feed, 1n), FlybyFeed.v0_1.push);
  await assert.rejects(sent, { message: "NotKeeper" });
});

// Runs only with our engine build, where a read right after a call shows its result.
test("whoever has the answer to a call reads what it did", { skip: !process.env.FLYBY_ENGINE }, async () => {
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  const wallet = openWallet(flyby.client, signer);
  await fund(operator, wallet.account.address, 300n * TOKEN);
  const feed = await deploy(operator, engineCode("flyby_feed"), 10n * TOKEN, (at) =>
    FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }));
  const late: bigint[] = [];
  for (let price = 1n; price <= 300n; price++) {
    const call = FlybyFeed.v0_1.push.call({ address: feed, gasLimit: gas(), args: { price, seen: 0n, until: 2n ** 64n - 1n } });
    await wallet.executeCallsAndWait({ calls: [call], gasLimit: gas() });
    const { value } = await FlybyFeed.v0_1.quote.view({ client: flyby.client, address: feed, args: undefined });
    if (value?.price !== price) late.push(price);
  }
  assert.deepEqual(late, []);
});

test("the receipts an engine tells with its blocks are those it gives when asked", { skip: !process.env.FLYBY_ENGINE }, async () => {
  const ask = async (method: string, params: object) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    return (await (await fetch(options.node, { method: "POST", headers: { "content-type": "application/json" }, body })).json()).result;
  };
  const players = Array.from({ length: 6 }, () => openWallet(flyby.client, Ed25519Signer.fromSeed(randomBytes(32))));
  for (const { account } of players) await fund(operator, account.address, 300n * TOKEN);
  const feeds = await Promise.all(players.slice(0, 5).map((player) => feedOf(player)));
  let after = (await ask("getChainTip", {})).blockHeight, over = false;
  const told = new Map<string, unknown>(), sizes: number[] = [];
  const following = (async () => {
    while (!over) {
      const { blockHeight, transactions, receipts } = await ask("flyby_next", { after, waitMs: 200 });
      assert.equal(receipts.length, transactions.length);
      after = blockHeight;
      if (transactions.length) sizes.push(transactions.length);
      for (const [i, hash] of transactions.entries()) told.set(hash, receipts[i]);
    }
  })();
  let refused = 0;
  for (let round = 1n; round <= 60n; round++) {
    await Promise.all(players.map((player, i) =>
      // The last one keeps no feed, so each of its calls is refused.
      run(player, push(feeds[i] ?? feeds[0]!, round), FlybyFeed.v0_1.push).catch((e) => (assert.equal(e.message, "NotKeeper"), refused++))));
  }
  await sleep(500);
  over = true;
  await following;
  assert.equal(refused, 60);
  assert(told.size >= 360, `${told.size}`);
  assert(sizes.some((n) => n > 1), "never two in one answer");
  for (const [transactionHash, receipt] of told) assert.deepEqual(receipt, await ask("getTransactionReceipt", { transactionHash }));
});

test("a call and its answer take one trip to the gateway", async (t) => {
  const player = flyby.wallet(randomBytes(32));
  await fund(operator, player.account.address, 300n * TOKEN);
  const feed = await feedOf(player);
  const real = globalThis.fetch;
  let asked: string[] = [];
  t.mock.method(globalThis, "fetch", (at: string, init: RequestInit) => {
    // The gateway asks its engine from this same process.
    if (at.startsWith(url)) asked.push(JSON.parse(String(init.body)).method);
    return real(at, init);
  });
  // On a slow machine a block can take longer than the gateway holds a call for.
  for (let price = 1n; price <= 20n; price++) {
    asked = [];
    await run(player, push(feed, price));
    if (asked.length === 1) break;
  }
  assert.deepEqual(asked, ["sendTransaction"]);
  const stranger = flyby.wallet(randomBytes(32));
  await fund(operator, stranger.account.address, 10n * TOKEN);
  asked = [];
  for (let tries = 0; tries < 20 && asked.length !== 1; tries++) {
    asked = [];
    await assert.rejects(run(stranger, push(feed, 1n), FlybyFeed.v0_1.push), { message: "NotKeeper" });
  }
  assert.deepEqual(asked, ["sendTransaction"]);
});

test("a receipt that is a moment behind its call still comes in the same trip", async (t) => {
  const late = new Set<string>();
  // The engine says that a call is committed some milliseconds before it has the receipt.
  const engine = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const { id, method, params } = JSON.parse(text);
    const hash = params?.transactionHash;
    if (method === "flyby_next") return response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
    if (method === "getTransactionReceipt" && !late.has(hash)) {
      late.add(hash);
      return response.end(JSON.stringify({ jsonrpc: "2.0", id, result: null }));
    }
    const answer = await fetch(options.node, { method: "POST", headers: { "content-type": "application/json" }, body: text });
    response.end(await answer.text());
  }).listen(9747);
  t.after(() => engine.close());
  t.after(await startServer({ ...options, port: 9626, node: "http://127.0.0.1:9747" }));
  const feed = await feedOf(operator);
  const near = await openFlyby("http://127.0.0.1:9626");
  const stranger = near.wallet(randomBytes(32));
  await fund(operator, stranger.account.address, 10n * TOKEN);
  const receipts: string[] = [];
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (at: string, init: RequestInit) => {
    if (at.startsWith(near.url)) receipts.push(JSON.parse(String(init.body)).method);
    return real(at, init);
  });
  // The gateway waits for it by this clock, which goes slowly, so that a slow machine is as quick as any.
  t.mock.method(performance, "now", ((now, began) => () => began + (now() - began) / 50)(performance.now.bind(performance), performance.now()));
  for (let i = 0; i < 5; i++) await assert.rejects(run(stranger, push(feed, 1n), FlybyFeed.v0_1.push), { message: "NotKeeper" });
  assert.equal(late.size, 5);
  assert(!receipts.includes("getTransactionReceipt"), receipts.join());
});

test("an engine that tells of its blocks gives each call its own receipt and followers every event, in order", async (t) => {
  const ask = async (method: string, params: object) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    return (await (await fetch(options.node, { method: "POST", headers: { "content-type": "application/json" }, body })).json()).result;
  };
  const start = { order: "ascending", anchor: { kind: "atHeight", blockHeight: 0n } } as const;
  // A block is there a little before its calls are listed.
  const tip = async () => Number((await options.client.getEvents({ filters: [{ addresses: [operator.account.address] }], start, limit: 1 })).latestIndexedBlockHeight);
  let over = false;
  // Tells of a few blocks at a time, so that the gateway is several answers behind now and then.
  async function next(after: number | undefined) {
    if (after === undefined) return { blockHeight: String(await tip()), transactions: [], receipts: [] };
    for (let i = 0; i < 500 && !over && (await tip()) <= after; i++) await sleep(2);
    const upTo = Math.min(await tip(), after + 3);
    const transactions: string[] = [];
    for (let height = after + 1; height <= upTo; height++) {
      const found = await ask("getTransactionsByBlock", { blockHeight: String(height), start: { order: "ascending" } });
      transactions.push(...found.transactions.map((one: { transactionHash: string }) => one.transactionHash));
    }
    const receipts = await Promise.all(transactions.map((transactionHash) => ask("getTransactionReceipt", { transactionHash })));
    return { blockHeight: String(upTo), transactions, receipts };
  }
  const engine = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const { id, method, params } = JSON.parse(text);
    if (method === "flyby_next") {
      return response.end(JSON.stringify({ jsonrpc: "2.0", id, result: await next(params.after === undefined ? undefined : Number(params.after)) }));
    }
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result: await ask(method, params) }));
  }).listen(9749);
  t.after(() => {
    over = true;
    engine.close();
  });
  const callers = new Callers(), { heard } = options.journal;
  options.journal.heard = (call, own) => callers.heard(call, own);
  t.after(() => (options.journal.heard = heard));
  t.after(await startServer({ ...options, port: 9748, node: "http://127.0.0.1:9749", callers }));
  const near = await openFlyby("http://127.0.0.1:9748");
  const player = near.wallet(randomBytes(32));
  await fund(operator, player.account.address, 300n * TOKEN);
  const feed = await feedOf(player);
  const seen: { tx: string; block: number }[] = [];
  await new Promise<void>((connected) => {
    t.after(near.follow({ contracts: [feed], connected, take: (events) => seen.push(...events.map(({ tx, block }) => ({ tx: String(tx), block: Number(block) }))) }));
  });
  seen.length = 0;
  const made: { hash: string; block: number }[] = [];
  for (let round = 0; round < 10; round++) {
    const receipts = await Promise.all([1, 2, 3, 4].map((i) => run(player, push(feed, BigInt(round * 4 + i)))));
    made.push(...receipts.map(({ transactionHash, receipt }) => ({ hash: toBase58(transactionHash), block: Number(receipt.blockHeight) })));
  }
  // One without tokens, whose call the engine never puts in a block, has not called anybody.
  const poor = near.wallet(randomBytes(32));
  await assert.rejects(run(poor, push(feed, 1n)));
  const nameOf = (one: Wallet) => toBase58(one.account.address);
  assert(callers.accounts().ours.includes(nameOf(poor)), "it was sent");
  // The blocks are told of a little later than each call's own answer, and the figures are a second old at most.
  let { ours } = callers.told();
  for (let i = 0; i < 100 && ours.calls < made.length; i++) await sleep(100), ({ ours } = callers.told());
  assert(ours.calls >= made.length, `${ours.calls} of ${made.length}`);
  assert(ours.accounts <= 2, "the player, and the operator who gave it tokens");
  assert(!ours.newest.some((one) => one.account === nameOf(poor)));
  for (let i = 0; i < 100 && seen.length < made.length; i++) await sleep(20);
  assert.equal(new Set(made.map(({ hash }) => hash)).size, 40);
  assert.deepEqual(seen.map(({ block }) => block), seen.map(({ block }) => block).sort((a, b) => a - b));
  assert.deepEqual(seen.map(({ tx, block }) => `${block} ${tx}`).sort(), made.map(({ hash, block }) => `${block} ${hash}`).sort());
});

test("a call counts as one where the engine tells of its blocks, else as three, and more are held at once there", async (t) => {
  const until = async (is: () => boolean, why: () => string) => {
    for (const end = Date.now() + 30_000; !is(); await sleep(2)) assert(Date.now() < end, why());
  };
  const signedTransaction = await signedCall();
  for (const [tells, port, next, most] of [[true, 9755, 200, MAX_HELD_EACH], [false, 9757, 429, MAX_HELD_ASKING]] as const) {
    let [sends, height, isKnown] = [0, 0, !tells];
    const asked = new Set<string>();
    const node = createServer(async (request, response) => {
      let text = "";
      for await (const part of request) text += part;
      const { id, method, params } = JSON.parse(text);
      const say = (more: object) => response.end(JSON.stringify({ jsonrpc: "2.0", id, ...more }));
      if (method === "sendTransaction") {
        const transactionHash = `call ${++sends}`;
        // None is answered, and so charged for its receipt, before all are there.
        while (sends < 70 && node.listening) await sleep(5);
        return say({ result: { transactionHash } });
      }
      if (method === "getTransactionStatus") {
        asked.add(params.transactionHash);
        return say({ result: { status: "pending" } });
      }
      if (!tells) return say({ error: { code: -32601, message: "Method not found" } });
      if (params.after !== undefined) {
        isKnown = true;
        await sleep(5);
      }
      say({ result: { blockHeight: String(++height), transactions: [], receipts: [] } });
    }).listen(port);
    t.after(() => node.close());
    // An address may do 80 things at once.
    t.after(await startServer({ ...options, port: port + 1, node: `http://127.0.0.1:${port}`, limits: { callsPerSecond: 40, faucet: 1 } }));
    // Until it asks for the next block it takes the engine for one that doesn't tell, and would hold only half as many.
    await until(() => isKnown, () => "it never asks for the next block");
    const send = () => fetch(`http://127.0.0.1:${port + 1}/rpc?receipt`, {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: { signedTransaction } }),
      headers: { "x-forwarded-for": "8.8.8.8" },
    });
    // The time stands still, so that the address gets nothing back meanwhile, however slow the machine.
    const now = performance.now();
    const still = t.mock.method(performance, "now", () => now);
    const answers = Array.from({ length: 70 }, send);
    await until(() => asked.size >= most, () => `${sends} were sent and ${asked.size} of ${most} are held`);
    let isOver = false;
    const last = send().finally(() => (isOver = true));
    await until(() => sends > 70 || isOver, () => "the last has no answer");
    still.mock.restore();
    assert.equal((await last).status, next);
    assert((await Promise.all(answers)).every(({ status }) => status === 200));
    assert.equal(asked.size, most);
  }
});

test("behind one address fit eight players of Holdfast with our engine, and three with Thruput's release", async (t) => {
  const page = readFileSync(new URL("../../apps/holdfast/page/src/link/link.ts", import.meta.url), "utf8");
  const [steps, shots] = [1000 / Number(page.match(/STEP_MS = (\d+)/)![1]), 1000 / SHOT_MS];
  const sizes: number[] = [];
  const real = globalThis.fetch;
  // The contract is another, and refuses them: only their size counts here.
  const app = toBase58(await feedOf(operator));
  t.mock.method(globalThis, "fetch", (at: string, init?: RequestInit) => {
    if (String(init?.body).includes('"sendTransaction"')) sizes.push(String(init!.body).length);
    return real(at, init);
  });
  const player = new Shooter(flyby, app, randomBytes(32));
  const at = { x: -2750, y: 1220, z: 180 };
  // As many corners as half a second without an answer leaves to tell.
  await player.step(7, 1000, Array(8).fill(at), 3, 1, 1, Date.now()).catch(() => {});
  await player.fire(7, [at], { x: 15_000, y: -3, z: 20 }, Date.now(), 1).catch(() => {});
  const [step, shot] = sizes as [number, number];
  assert(step > 500 && shot > 500);
  const [calls, bytes] = [steps + shots, steps * step + shots * shot];
  // Each is held until its receipt is there, for which a busy session may take 200 ms.
  // What each logs: a name of 32 bytes and up to 16 numbers of at most five.
  const logged = calls * 112;
  const fits = (players: number, counts: number, held: number) =>
    players * (calls * counts + bytes / BYTES_A_CALL) < LIMITS.callsPerSecond && players * (bytes + logged) < KEPT_BYTES && players * calls * 0.2 < held;
  assert(fits(8, 1, MAX_HELD_EACH), `${8 * calls} calls and ${8 * (bytes + logged)} bytes`);
  // As evidence/README.md says of an engine that does not tell of its blocks.
  assert.deepEqual([3, 4].map((players) => fits(players, 3, MAX_HELD_ASKING)), [true, false]);
});

test("the gateway waits out unfinished answers and never sends twice", async () => {
  let asked = 0;
  const node = createServer(async (request, response) => {
    asked++;
    let text = "";
    for await (const part of request) text += part;
    const { id } = JSON.parse(text);
    const status = text.includes("getTransactionStatus");
    const result = { result: status ? { status: "committed" } : "read" };
    const torn = status
      ? { result: { status: "pending" } }
      : { error: { code: -32050, message: "blocks committed; retry the view" } };
    response.end(JSON.stringify({ jsonrpc: "2.0", id, ...(asked % 3 ? torn : result) }));
  }).listen(9751);
  const stopIt = await startServer({ ...options, port: 9750, node: "http://127.0.0.1:9751" });
  const signedTransaction = await signedCall();
  const ask = async (method: string, params = {}) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    return (await fetch("http://127.0.0.1:9750/rpc", { method: "POST", body })).json();
  };
  assert.equal((await ask("simulateInvocation")).result, "read");
  assert.equal(asked, 3);
  // The words count only where the engine says them.
  const named = JSON.stringify({ jsonrpc: "2.0", id: "retry the view", method: "simulateInvocation", params: {} });
  asked = 2;
  assert.equal((await (await fetch("http://127.0.0.1:9750/rpc", { method: "POST", body: named })).json()).result, "read");
  assert.equal(asked, 3);
  assert.equal((await ask("sendTransaction", { signedTransaction })).error.code, -32050);
  assert.equal(asked, 4);
  asked = 0;
  assert.equal((await ask("getTransactionStatus")).result.status, "committed");
  assert.equal(asked, 3);
  await stopIt();
  node.close();
});

test("a read that blocks keep breaking off goes on for seconds, but leaves half of its address's places to others", { timeout: 60_000 }, async (t) => {
  let [isTorn, asked, now] = [true, 0, performance.now()];
  // The five seconds pass only when this says so, and the ten that any answer has never do, or a slow machine would end the reads.
  t.mock.method(performance, "now", () => now);
  const later = setTimeout;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms?: number, ...its: []) => later(run, ms === 10_000 ? 60_000 : ms, ...its));
  const node = createServer((_, response) => {
    asked++;
    const torn = { error: { code: -32050, message: "blocks committed; retry the view" } };
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(isTorn ? torn : { result: "read" }) }));
  }).listen(9753);
  t.after(() => node.close());
  t.after(await startServer({ ...options, port: 9752, node: "http://127.0.0.1:9753", behindProxy: true }));
  const answers: string[] = [];
  const read = async (from: string) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateInvocation", params: {} });
    try {
      const answer = await fetch("http://127.0.0.1:9752/rpc", { method: "POST", body, headers: { "x-forwarded-for": from } });
      const text = await answer.text();
      answers.push(`${from} ${answer.ok ? JSON.parse(text).result ?? "torn" : `${answer.status} ${text}`}`);
    } catch (e) {
      answers.push(`${from} ${e}`);
    }
  };
  const kinds = ["7.7.7.7 torn", "7.7.7.7 read", "8.8.8.8 torn", "8.8.8.8 read"];
  /** How many of each kind, and whatever else was answered. */
  const count = () => [...kinds.map((one) => answers.filter((is) => is === one).length), ...answers.filter((is) => !kinds.includes(is))];
  const until = async (what: string, isSo: () => boolean) => {
    for (const end = Date.now() + 40_000; !isSo(); await sleep(5)) {
      assert(Date.now() < end, `Not in 40 s: ${what}. The engine was asked ${asked} times, and the answers are ${JSON.stringify(count())}`);
    }
  };
  for (let i = 0; i < 80; i++) void read("7.7.7.7");
  void read("8.8.8.8");
  await until("each could have asked as often as any read may, twice over", () => asked >= 40 * 81);
  assert.deepEqual(count(), [30, 0, 0, 0]);
  isTorn = false;
  await until("all are answered", () => answers.length === 81);
  assert.deepEqual(count(), [30, 50, 0, 1]);
  isTorn = true;
  const before = asked;
  void read("8.8.8.8");
  await until("one alone asks 40 times", () => asked >= before + 40);
  assert.deepEqual(count(), [30, 50, 0, 1]);
  // Each time that the engine was asked counts, so whoever had many such reads waits before the next question.
  assert.equal((await fetch("http://127.0.0.1:9752/status", { headers: { "x-forwarded-for": "7.7.7.7" } })).status, 429);
  now += 5000;
  await until("the last is answered", () => answers.length === 82);
  assert.deepEqual(count(), [30, 50, 1, 1]);
});

test("reads at which the engine fails are asked again, a call is not, and it's told once a minute if they fail to the end", { timeout: 60_000 }, async (t) => {
  const signedTransaction = await signedCall();
  let [fails, asked] = [3, 0];
  const node = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    // The gateway has questions of its own.
    if (!/"method":"(simulate|send)/.test(text)) return response.writeHead(404).end();
    asked++;
    const failed = { error: { code: -32050, message: "backend unavailable: simulation batch failed" } };
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(asked <= fails ? failed : { result: "read" }) }));
  }).listen(9753);
  t.after(() => node.close());
  const told: string[] = [];
  // The others' would take the clock of this test for theirs, and the engine would stay awake.
  const pace = { called: async () => {}, shown: () => {}, alone: () => false } as unknown as ServerOptions["pace"];
  t.after(await startServer({ ...options, pace, port: 9752, node: "http://127.0.0.1:9753", onError: (e) => void (/at a read/.test(String(e)) && told.push(String(e))) }));
  const ask = async (method: string, params: object) => {
    asked = 0;
    const answer = await fetch("http://127.0.0.1:9752/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    return { said: await answer.json(), asked };
  };
  const batch = { invocations: [{}] };
  assert.deepEqual([await ask("simulateInvocations", batch), told], [{ said: { jsonrpc: "2.0", id: 1, result: "read" }, asked: 4 }, []]);
  fails = Infinity;
  assert.equal((await ask("sendTransaction", { signedTransaction })).asked, 1);
  assert.deepEqual(told, []);
  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  /** One that fails for as long as it is asked. */
  const lasts = async () => {
    const read = ask("simulateInvocations", batch);
    while (asked < 25) await sleep(5);
    now += 5000;
    assert.match((await read).said.error.message, /simulation batch failed/);
  };
  await lasts();
  assert.equal(told.length, 1, told.join());
  assert.match(told[0]!, /The engine failed at a read \d+ times in 5\.0 seconds/);
  await lasts();
  assert.equal(told.length, 1, "within the minute");
  now += 60_000;
  await lasts();
  assert.equal(told.length, 2);
});

test("calls that clash in one block all land, each of them once", async (t) => {
  // By way of the gateway, and straight to the engine as the operator's own calls go.
  for (const [client, sent] of [[flyby.client, 0], [options.client, 100]] as const) {
    const feed = await feedOf(operator);
    const seen: bigint[] = [];
    const take = (events: StreamEvent[]) => {
      for (const e of events) seen.push(decodeEvent(e)!.fields.price);
    };
    t.after(flyby.follow({ contracts: [feed], take }));
    await sleep(300);
    const prices = Array.from({ length: 24 }, (_, i) => BigInt(1000 + sent + i));
    // They take up to 100 blocks, of which a busy machine makes 10 a second.
    const timeoutMs = 30_000;
    const keeper = openWallet(client, key);
    // The gateway serves callers that send for themselves, so nothing here resends.
    const tell = (p: bigint) =>
      sent
        ? run(keeper, push(feed, p), undefined, timeoutMs)
        : keeper.executeAndWait({ invocation: push(feed, p), gasLimit: gas() }, { timeoutMs, pollingIntervalMs: 5 });
    const lost = (await Promise.allSettled(prices.map(tell))).filter((r) => r.status === "rejected");
    assert.equal(lost.length, 0, `${lost.length} were lost: ${lost[0]?.reason}`);
    for (let i = 0; i < 40 && seen.length < prices.length; i++) await sleep(50);
    assert.deepEqual(seen.sort(), prices);
  }
});

test("the engine slows down for background programs and speeds up for people", async (t) => {
  const quiet = await openFlyby(url, { background: true });
  const perSecond = async () => {
    const from = (await quiet.client.getChainTip()).blockHeight;
    await sleep(2000);
    return Number((await quiet.client.getChainTip()).blockHeight - from) / 2;
  };
  const contracts = [flyby.wallet(randomBytes(32)).account.address];
  t.after(quiet.follow({ contracts, take: () => {} }));
  let idle = Infinity;
  for (let i = 0; i < 10 && idle > 3; i++) idle = await perSecond();
  assert.ok(idle >= 0.5 && idle <= 3, `${idle} blocks a second while idle`);

  t.after(flyby.follow({ contracts, take: () => {} }));
  for (let i = 0; i < 20 && options.pace.blockMs() !== 10; i++) await sleep(50);
  assert.equal(options.pace.blockMs(), 10);
  const busy = await perSecond();
  // How far above depends on how busy the machine is.
  assert.ok(busy > 3 * idle, `${busy} blocks a second while used`);
  // The stream is still open, but a page left open must not fill the disk.
  for (let i = 0; i < 100 && options.pace.blockMs() === 10; i++) await sleep(100);
  assert.equal(options.pace.blockMs(), 500);

  // Nor must the reads of a page that nobody looks at, or that nobody has touched for long.
  const page = Object.assign(new EventTarget(), { hidden: true });
  Object.assign(globalThis, { document: page });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const watched = await openFlyby(url);
  const { client } = watched;
  await client.getChainTip();
  assert.equal(options.pace.blockMs(), 500);
  page.hidden = false;
  await client.getChainTip();
  assert.equal(options.pace.blockMs(), 10);
  const { now } = Date;
  t.after(() => (Date.now = now));
  Date.now = () => now() + 901_000;
  for (let i = 0; i < 100 && options.pace.blockMs() === 10; i++) await sleep(100), await client.getChainTip();
  assert.equal(options.pace.blockMs(), 500);
  let connected = 0;
  t.after(watched.follow({ contracts, take: () => {}, connected: () => connected++ }));
  for (let i = 0; i < 40 && !connected; i++) await sleep(50);
  assert.equal(connected, 1);
  await sleep(200);
  assert.equal(options.pace.blockMs(), 500);
  page.dispatchEvent(new Event("pointermove"));
  for (let i = 0; i < 20 && options.pace.blockMs() !== 10; i++) await sleep(50);
  assert.equal(options.pace.blockMs(), 10);
});

test("a page keeps the session awake only while someone is at it", async (t) => {
  const asked: string[] = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  const [{ fetch }, { now }] = [globalThis, Date];
  let later = 0;
  Object.assign(globalThis, {
    document: page,
    fetch: (to: string, init?: RequestInit) => {
      if (to.includes("/rpc")) asked.push(to.includes("&background") ? "background" : "awake");
      return fetch(to, init);
    },
  });
  Date.now = () => now() + later;
  t.after(() => {
    Object.assign(globalThis, { fetch });
    Date.now = now;
    Reflect.deleteProperty(globalThis, "document");
  });
  // A page that could not start opens it again and again.
  for (let i = 0; i < 5; i++) await openFlyby(url);
  const { client } = await openFlyby(url);
  const since = async (work: () => unknown) => {
    asked.length = 0;
    await work();
    return [...asked];
  };
  const touch = (kind: string) => since(() => page.dispatchEvent(new Event(kind)));
  const call = () => since(() => client.getChainTip());
  assert.deepEqual(await call(), ["awake"]);
  assert.deepEqual(await touch("pointermove"), [], "it is awake already");
  later += 600_000;
  assert.deepEqual(await touch("pointermove"), ["awake"], "it rests by now, and nothing else calls");
  later += 901_000;
  assert.deepEqual(await call(), ["background"]);
  page.hidden = true;
  assert.deepEqual(await touch("visibilitychange"), []);
  later += 901_000;
  page.hidden = false;
  assert.deepEqual(await touch("visibilitychange"), ["awake"], "someone came back");
  // One opened in the background has woken nothing yet.
  page.hidden = true;
  await openFlyby(url);
  page.hidden = false;
  assert.deepEqual(await touch("visibilitychange"), ["awake"], "someone came for the first time");
});

test("blocks are told with every call signed, except the newest", async () => {
  const wallet = openWallet(options.client, Ed25519Signer.fromSeed(randomBytes(32)));
  await fund(operator, wallet.account.address, 10n * TOKEN);
  const from = Number((await options.client.getChainTip()).blockHeight);
  await fund(wallet, operator.account.address, 1n);
  const ask = async (at: number | string) => {
    const answer = await fetch(`${url}/blocks?from=${at}`);
    return { status: answer.status, blocks: answer.ok ? await answer.json() as Block[] : [], newest: Number(answer.headers.get("newest-block")) };
  };
  let blocks: Block[] = [];
  for (const end = Date.now() + 10_000; !blocks.some((b) => b.calls.length) && Date.now() < end; await sleep(50)) ({ blocks } = await ask(from));
  assert.deepEqual(blocks.map((b) => b.height), blocks.map((_, i) => from + i));
  const calls = blocks.flatMap((b) => b.calls);
  assert(calls.length > 0);
  for (const call of calls) {
    assert(deserializeSignedTransaction(fromHex0x(call as `0x${string}`)).signatures.length);
  }
  // A copy with another signature must not take the place of the one that was run.
  const call = calls[0]!;
  const signedTransaction = call.slice(0, -2) + (call.endsWith("00") ? "01" : "00");
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: { signedTransaction } });
  await (await fetch(`${url}/rpc`, { method: "POST", body })).text();
  assert.deepEqual((await ask(from)).blocks.slice(0, blocks.length), blocks);
  // Nor one that the engine turns away before it looks at the signature.
  const forged = signedTransaction.slice(0, -140) + "0".repeat(136) + signedTransaction.slice(-4);
  for (const signedTransaction of [forged, call.slice(0, -2), `${call}00`]) {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "sendTransaction", params: { signedTransaction, more: 1 } });
    const { id, error } = await (await fetch(`${url}/rpc`, { method: "POST", body })).json() as { id: number; error: { message: string } };
    assert.equal(id, 7);
    assert.match(error.message, /not signed by the key/);
  }
  const kept = new DatabaseSync(join(dir, "journal.db"), { readOnly: true });
  const { n } = kept.prepare("SELECT count(*) - count(DISTINCT call) AS n FROM signature").get() as { n: number };
  kept.close();
  assert.equal(n, 0);
  assert((await ask(1)).blocks.length <= 100);
  assert.deepEqual((await ask(from + 1_000_000)).blocks, []);
  // Each says how far it can give them now. Without that a member calls nothing refused.
  for (const at of [1, from, from + 1_000_000]) {
    const least = Number((await options.client.getChainTip()).blockHeight) - 1;
    const { newest } = await ask(at);
    assert(newest >= least && newest < Number((await options.client.getChainTip()).blockHeight), `${newest} at ${at}, and it had ${least}`);
  }
  for (const bad of ["0", "-1", "x", "1.5", ""]) assert.equal((await ask(bad)).status, 400);
  // A member names its session, so that it never runs another one's blocks.
  const its = options.status;
  assert.equal((await ask(`2&of=${sessionId(its)}`)).status, 200);
  assert.equal((await ask(`2&of=${sessionId({ ...its, operator: its.operator + 1 })}`)).status, 409);
});

test("blocks that are gone and a state that isn't there are said to be, and a state is given whole", async (t) => {
  const before = { ...options };
  t.after(() => Object.assign(options, before));
  // Each from another place, as one is only free again once its last answer is closed, a moment after it was read.
  const get = (path: string, from: string) => fetch(`${url}${path}`, { headers: { "x-forwarded-for": from } });
  options.oldest = () => 5;
  const gone = await get("/blocks?from=4", "9.9.1.1");
  assert.deepEqual([gone.status, (await gone.text()).includes("Block 4 is older than this session keeps")], [410, true]);
  assert.equal((await get("/state", "9.9.1.2")).status, 404);
  const path = join(dir, "0-7.snap");
  options.state = async () => ({ name: "0-7.snap", path });
  assert.equal((await get("/state", "9.9.1.3")).status, 502);
  const content = randomBytes(300_000);
  writeFileSync(path, content);
  const given = await get("/state", "9.9.1.4");
  assert.deepEqual([given.status, given.headers.get("content-disposition")], [200, 'attachment; filename="0-7.snap"']);
  assert(content.equals(Buffer.from(await given.arrayBuffer())));
  // One at a time.
  let go = () => {}, asked = () => {};
  const isAsked = new Promise<void>((done) => { asked = done; });
  options.state = () => (asked(), new Promise((done) => { go = () => done(undefined); }));
  const first = get("/state", "9.9.1.5");
  await Promise.race([isAsked, first.then(({ status }) => assert.fail(`${status}, and the state wasn't asked for`))]);
  assert.equal((await get("/state", "9.9.1.5")).status, 429);
  go();
  assert.equal((await first).status, 404);
  errors.length = 0;
});

test("the status says that the session rests, without waking it, and hears that something is open", async (t) => {
  let [rests, held, called] = [true, 0, 0];
  const pace = { ...options.pace, alone: () => rests, held: () => void held++, called: async () => void called++ };
  t.after(await startServer({ ...options, port: 9719, pace }));
  const ask = async (more = "") => (await fetch(`http://127.0.0.1:9719/status${more}`)).json();
  assert.equal((await ask()).resting, true);
  assert.deepEqual([held, called], [0, 0]);
  rests = false;
  assert(!("resting" in (await ask("?open"))));
  assert.deepEqual([held, called], [1, 0]);
});

test("the last block has this computer's time, so nobody waits for it", async (t) => {
  await fund(operator, operator.account.address, 1n);
  const catching = await catchUp(async () => {
    const last = await lastTime(options.client);
    // An engine can name its last block a moment before it gives it: then it is asked again.
    if (last !== undefined) assert(Math.abs(Date.now() - last) < 5000, `${last}`);
    return last;
  }, async () => true, assert.ifError);
  t.after(catching.stop);
  await shows(async () => catching.ms(), 0);
});

test("a feed from before the mark says at once that it has none, and one of today that it has", async () => {
  const older = readFileSync(new URL("older-feed.rv32a", import.meta.url));
  const [old, now] = await Promise.all([older, engineCode("flyby_feed")].map((code) =>
    deploy(operator, code, 20n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: operator.account.address }))));
  const from = performance.now();
  assert.deepEqual([await canMark(options.client, old!), await canMark(options.client, now!)], [false, true]);
  assert(performance.now() - from < 3000);
});

test("the status says for how many seconds the session takes no calls, if a call can't wait for that itself", async (t) => {
  let waits = 0;
  t.after(await startServer({ ...options, port: 9736, waits: () => waits }));
  const said = async () => (await (await fetch("http://127.0.0.1:9736/status")).json()).waits;
  assert.equal(await said(), undefined);
  waits = 900;
  assert.equal(await said(), undefined);
  waits = 39_100;
  assert.equal(await said(), 40);
});
