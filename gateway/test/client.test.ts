// The SDK against a gateway that misbehaves, or a browser that lacks something.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, deserializeSignedTransaction, fromHex0x, toBase58 } from "@thruputchain/client";
import { Account, Address, Keypair, nativeToScVal, type Operation, rpc as stellar, SorobanDataBuilder, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { deploy, gas, NETWORKS, NoAnswer, NotTaken, openFlyby, run, until, type Wallet } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Engulf } from "../../apps/engulf/src/engulf.ts";
import { Game } from "../../apps/engulf/src/game.ts";
import { Match } from "../../apps/holdfast/src/game.ts";
import { Holdfast } from "../../apps/holdfast/src/holdfast.ts";
import { engineCode } from "../src/artifacts.ts";

const contract = new Uint8Array(32).fill(1) as ContractAddress;

let overtaken = 2;
let crowded = 2;
/** Says what it is, and answers nothing else. */
async function rpc(request: IncomingMessage, response: ServerResponse) {
  let body = "";
  for await (const part of request) body += part;
  const { id, method } = JSON.parse(body);
  const says: Record<string, object> = {
    getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "getBalance", "faucet_requestAirdrop"] },
    getBalance: { address: toBase58(contract), rawBalance: "0", stateBlockHeight: "1" },
    getNetworkInfo: { networkHash: "1".repeat(32) },
  };
  if (method === "getBalance" && overtaken-- > 0) {
    return void response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32050, message: "backend unavailable: blocks committed during the view" } }));
  }
  if (method === "getBalance" && crowded-- > 0) return void response.writeHead(429).end("Too many calls");
  if (says[method]) response.end(JSON.stringify({ jsonrpc: "2.0", id, result: says[method] }));
}

async function gateway(t: TestContext, events: (response: ServerResponse) => void, says: { operator: number; closing?: boolean; hub?: string; cashOuts?: object; tokens?: object[] } = { operator: 3 }) {
  const open = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    if (request.url === "/status") return response.end(JSON.stringify({ network: NETWORKS.local, hub: "HUB", ...says, block: 1, blockMs: 10 }));
    if (request.url!.startsWith("/rpc")) return void rpc(request, response);
    open.add(response);
    response.once("close", () => open.delete(response));
    events(response);
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, open };
}

const event = `data: ${JSON.stringify([{ contract: "x", topics: [], data: "0a", block: 7, tx: "t" }])}\n\n`;

test("a session is opened in one trip there and back", async (t) => {
  const { url } = await gateway(t, () => {});
  const real = globalThis.fetch;
  const asked: string[] = [];
  const all = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (asked.push(at.endsWith("/status") ? "status" : JSON.parse(String(request!.body)).method) === 4) all.resolve();
    // Nothing is answered until everything was asked.
    await all.promise;
    return real(at, request);
  });
  const flyby = await Promise.race([openFlyby(url), sleep(2000)]);
  assert.deepEqual(asked.sort(), ["getNetworkInfo", "getServerLimits", "getVersionInfo", "status"]);
  assert.equal(flyby?.status.operator, 3);
});

test("a session that turns a page away is not asked on", async (t) => {
  let asked = 0;
  const server = createServer((_, response) => {
    asked++;
    response.writeHead(429).end();
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(() => server.close());
  await assert.rejects(openFlyby(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), NotTaken);
  await sleep(1000);
  assert.ok(asked <= 4, `asked ${asked} times`);
});

test("an address that is none fails once, for whoever asked", async (t) => {
  const lost: unknown[] = [];
  const hear = (e: unknown) => void lost.push(e);
  process.on("unhandledRejection", hear);
  t.after(() => process.off("unhandledRejection", hear));
  await assert.rejects(openFlyby("localhost:1"));
  await sleep(50);
  assert.deepEqual(lost, []);
});

test("events are followed in a browser whose streams cannot be looped over", async (t) => {
  // Safari before 27. Only for what is piped, as Node's own requests loop over theirs.
  const { pipeThrough } = ReadableStream.prototype;
  t.mock.method(ReadableStream.prototype, "pipeThrough", function (this: ReadableStream, ...to: Parameters<typeof pipeThrough>) {
    return Object.assign(pipeThrough.apply(this, to), { [Symbol.asyncIterator]: undefined });
  });
  const { url, open } = await gateway(t, (response) => void response.write(`: ready 6\n\n${event}`));
  const flyby = await openFlyby(url);
  let ready = 0;
  const blocks: number[] = [];
  const stop = flyby.follow({ contracts: [contract], connected: () => ready++, take: (events) => blocks.push(...events.map((e) => e.block)) });
  for (const end = Date.now() + 10_000; !blocks.length && Date.now() < end; ) await sleep(20);
  assert.deepEqual([ready, blocks, open.size], [1, [7], 1]);
  stop();
});

test("a stream that this side cannot read is closed before the next one is opened", async (t) => {
  let asked = 0;
  const { url, open } = await gateway(t, (response) => void response.write(asked++ < 3 ? "data: nonsense\n\n" : `: ready\n\n${event}`));
  const flyby = await openFlyby(url);
  let seen = 0;
  const stop = flyby.follow({ contracts: [contract], take: () => seen++ });
  for (const end = Date.now() + 20_000; !seen && Date.now() < end; ) await sleep(20);
  await sleep(200);
  assert.deepEqual([asked, seen, open.size], [4, 1, 1]);
  stop();
});

test("a page hears that the session goes on, and a line that went dead is opened again within seconds", async (t) => {
  let asked = 0;
  // Its gateway tells twice a second that it goes on, until the network is gone, which no end says.
  const { url } = await gateway(t, (response) => {
    response.write(": ready 6\n\n");
    if (asked++) return;
    let told = 0;
    const timer = setInterval(() => (++told > 3 ? clearInterval(timer) : response.write(`: at ${6 + told}\n\n`)), 100);
  });
  const flyby = await openFlyby(url);
  let heard = 0;
  let ready = 0;
  const stop = flyby.follow({ contracts: [contract], take: () => {}, connected: () => ready++, heard: () => heard++ });
  t.after(stop);
  await sleep(1000);
  assert.deepEqual([heard, asked], [4, 1]);
  for (const end = Date.now() + 15_000; ready < 2 && Date.now() < end; ) await sleep(20);
  assert.deepEqual([asked, ready], [2, 2]);
});

test("a gateway that went back to a version that seldom says anything keeps its streams", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => {
    response.write(": ready 6\n\n");
    if (asked++) return;
    response.write(": at 7\n\n");
    setTimeout(() => response.end(), 100);
  });
  const flyby = await openFlyby(url);
  t.after(flyby.follow({ contracts: [contract], take: () => {} }));
  await sleep(11_000);
  assert.equal(asked, 2);
});

test("a line that dies right after the first beat is opened again within seconds", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => {
    response.write(": ready 6\n\n");
    if (!asked++) setTimeout(() => response.write(": at 7\n\n"), 100);
  });
  const flyby = await openFlyby(url);
  t.after(flyby.follow({ contracts: [contract], take: () => {} }));
  await sleep(10_000);
  assert.equal(asked, 2);
});

test("a line that takes long to bring the first word is given more time", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => {
    if (asked++) return void setTimeout(() => response.write(": ready 6\n\n"), 9000);
    response.write(": ready 6\n\n: at 7\n\n");
    setTimeout(() => response.end(), 100);
  });
  const flyby = await openFlyby(url);
  let ready = 0;
  t.after(flyby.follow({ contracts: [contract], take: () => {}, connected: () => ready++ }));
  for (const end = Date.now() + 25_000; ready < 2 && Date.now() < end; ) await sleep(50);
  assert.deepEqual([ready, asked], [2, 3]);
});

test("a page whose stream is refused says so, reads now and then, asks ever more seldom, and goes on once it is let in", async (t) => {
  let isFull = true;
  const tries: number[] = [];
  const { url } = await gateway(t, (response) => {
    tries.push(performance.now());
    if (isFull) return void response.writeHead(429).end("Too many streams from one place");
    response.write(`: ready 6\n\n${event}`);
  });
  const flyby = await openFlyby(url);
  const told: boolean[] = [];
  flyby.onCrowded((isCrowded) => told.push(isCrowded));
  let [events, reads, shown, live, refused] = [0, 0, 0, 0, 0];
  t.after(flyby.follow({ contracts: [contract], connected: () => reads++, take: () => events++ }));
  t.after(flyby.watch({ contracts: [contract], read: async () => {}, show: () => shown++ }).stop);
  t.after(flyby.follow({ contracts: [contract], connected: () => live++, refused: () => refused++, take: () => {} }));
  await sleep(12_000);
  // Each asks at 0, 0.5, 1.5, 3.5 and 7.5 seconds.
  assert.equal(tries.length, 15);
  assert.deepEqual(told, [true]);
  // What is watched is also read at once.
  assert.deepEqual([shown, refused], [6, 5], "a read with each try, so ever more seldom");
  assert.deepEqual([events, reads, live], [0, 0, 0], "`connected` is for a stream that is there");
  isFull = false;
  for (const end = Date.now() + 10_000; told.length < 2 && Date.now() < end; ) await sleep(20);
  await sleep(100);
  assert.deepEqual(told, [true, false]);
  assert.deepEqual([events, reads, live], [1, 1, 1]);
  const before = [reads, refused];
  await sleep(5000);
  assert.deepEqual([reads, refused], before, "the stream tells what is new now");
});

test("a refused page asks at once when somebody comes back to it, and a read that fails waits for the next try", async (t) => {
  const page = Object.assign(new EventTarget(), { hidden: false }), window = new EventTarget();
  Object.assign(globalThis, { document: page, addEventListener: window.addEventListener.bind(window) });
  t.after(() => { for (const name of ["document", "addEventListener"]) Reflect.deleteProperty(globalThis, name); });
  let [tries, refused, isSlow] = [0, 0, false];
  const { url } = await gateway(t, (response) => (tries++, void (isSlow || response.writeHead(429).end("Too many streams from one place"))));
  const flyby = await openFlyby(url);
  const told: boolean[][] = [[], []];
  flyby.onCrowded((isCrowded) => told[0]!.push(isCrowded));
  const stop = flyby.follow({ contracts: [contract], take: () => {}, refused: () => { refused++; throw new Error("no answer"); } });
  t.after(stop);
  // The next try is at 7.5 seconds.
  await sleep(4500);
  assert.deepEqual([tries, refused], [4, 4]);
  const turn = async (hidden: boolean) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
    await sleep(200);
    return [tries, refused];
  };
  assert.deepEqual(await turn(true), [4, 4]);
  assert.deepEqual(await turn(false), [5, 5]);
  // Another network may have room.
  window.dispatchEvent(new Event("online"));
  await sleep(200);
  assert.deepEqual([tries, refused], [6, 6]);
  // Who asks late is told what is so already, and a try that the page itself gave up says nothing.
  flyby.onCrowded((isCrowded) => told[1]!.push(isCrowded));
  isSlow = true;
  assert.deepEqual(await turn(false), [7, 6]);
  assert.deepEqual(await turn(true), [8, 6]);
  assert.deepEqual(told, [[true], [true]]);
  stop();
  assert.deepEqual(await turn(false), [8, 6]);
  assert.deepEqual(told, [[true, false], [true, false]]);
});

test("a game whose stream is lost and then refused counts as silent, and is read again only once it is back", async (t) => {
  const { ground, sitters, round } = Engulf.v0_1;
  const views = [ground, sitters, round, Holdfast.v0_1.fighters, Holdfast.v0_1.round];
  const says = (value: unknown) => (async () => ({ value, stateBlockHeight: 9n })) as never;
  const reads = [new Uint8Array(), [], [1n, 0n, false], [], { number: 1n, starts: 0n, ends: 0n, winner: null }].map((value, i) => t.mock.method(views[i]!, "view", says(value)).mock);
  let isFull = false;
  const { url, open } = await gateway(t, (response) => void (isFull ? response.writeHead(429).end("Too many streams from one place") : response.write(": ready 6\n\n: at 7\n\n")));
  const flyby = await openFlyby(url);
  t.mock.method(flyby.client, "getBlockByHeight", async () => ({ blockTimepoint: 0n }));
  const games = [new Game(), new Match()];
  for (const game of games) t.after(game.follow(flyby, contract));
  for (const end = Date.now() + 5000; !games.every((game) => game.isRead) && Date.now() < end; ) await sleep(20);
  assert(games.every((game) => game.isRead && game.quiet() < 2500));
  const before = reads.map((read) => read.callCount());
  isFull = true;
  for (const response of open) response.end();
  await sleep(4000);
  assert(games.every((game) => game.quiet() > 3000), `${games.map((game) => game.quiet())}`);
  assert.deepEqual(reads.map((read) => read.callCount()), before);
  isFull = false;
  await sleep(4500);
  assert(games.every((game) => game.quiet() > 0));
  assert(reads.every((read, i) => read.callCount() > before[i]!));
});

test("a contract that logs too much to follow is not put down to the visitor's network", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => {
    asked++;
    response.writeHead(429).end("That contract logs too much to follow");
  });
  const flyby = await openFlyby(url);
  flyby.onCrowded(() => assert.fail("told"));
  let reads = 0;
  t.after(flyby.follow({ contracts: [contract], refused: () => reads++, take: () => {} }));
  await sleep(3300);
  // Every half second.
  assert(asked >= 5, `${asked}`);
  assert.equal(reads, 0);
});

test("an app that failed at an event reads its state again only while the stream is there", async (t) => {
  let isFull = false;
  const { url } = await gateway(t, (response) => {
    if (isFull) return void response.writeHead(429).end("Too many streams from one place");
    isFull = true;
    response.end(`: ready 6\n\n${event}`);
  });
  const flyby = await openFlyby(url);
  let [reads, refused] = [0, 0];
  t.after(flyby.follow({ contracts: [contract], connected: () => reads++, refused: () => refused++, take: () => { throw new Error("a mistake"); } }));
  // It would read again after a second.
  await sleep(2500);
  assert.equal(reads, 1);
  assert(refused > 0);
});

test("a stream refused for minutes is asked for every 30 seconds at most", async (t) => {
  const { url } = await gateway(t, () => {});
  const flyby = await openFlyby(url);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const [tries, reads]: number[][] = [[], []];
  t.mock.method(globalThis, "fetch", async () => (tries!.push(now), new Response("Too many streams from one place", { status: 429 })));
  t.after(flyby.follow({ contracts: [contract], take: () => {}, refused: () => reads!.push(now) }));
  for (; now <= 100; now += 0.5) {
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    t.mock.timers.tick(500);
  }
  assert.deepEqual(tries, [0, 0.5, 1.5, 3.5, 7.5, 15.5, 31.5, 61.5, 91.5]);
  assert.deepEqual(reads, tries);
});

test("a call that is never answered ends, and another session than the one expected is not used", async (t) => {
  const { url } = await gateway(t, () => {});
  await assert.rejects(openFlyby(url, { expect: { hub: "ANOTHER" } }), /not the session that was expected/);
  await assert.rejects(openFlyby(url, { expect: { hub: "HUB", operator: 4 } }), /not the session that was expected/);
  const { client } = await openFlyby(url, { expect: { hub: "HUB", operator: 3 } });
  const ended = client.getChainTip().then(() => "answered", () => "ended");
  assert.equal(await Promise.race([ended, sleep(20_000, "still waiting", { ref: false })]), "ended");
});

test("a page left open while the session was replaced signs no deposit to the old one", async (t) => {
  const says: { operator: number; closing?: boolean; cashOuts?: object } = { operator: 3 };
  const { url } = await gateway(t, () => {}, says);
  const flyby = await openFlyby(url);
  says.operator = 4;
  const from = { address: Keypair.random().publicKey(), signTransaction: () => assert.fail("It was asked to sign") };
  await assert.rejects(flyby.deposit(from, "TOKEN", contract, 1n), /Another session runs here now/);
  Object.assign(says, { operator: 3, closing: true });
  await assert.rejects(flyby.deposit(from, "TOKEN", contract, 1n), /takes no more deposits/);
  Object.assign(says, { closing: false, cashOuts: { waiting: 1, seconds: 1, failed: 0, held: true } });
  await assert.rejects(flyby.deposit(from, "TOKEN", contract, 1n), /pays nobody out for now/);
});

test("one answer that is lost does not end a wait", async () => {
  let asked = 0;
  await until(1, async () => {
    if (asked++ < 2) throw new Error("lost");
    return true;
  });
  assert.equal(asked, 3);
});

test("a read that new blocks overtook, or that came to a crowded gateway, is asked again", async (t) => {
  const { url } = await gateway(t, () => {});
  const { client } = await openFlyby(url);
  assert.equal(await client.getBalance({ address: contract }).then(() => "read", (e) => e.message), "read");
});

test("a call without an answer says why", async () => {
  const lost = async () => {
    throw new Error("Could not complete it", { cause: new Error("The engine dropped it") });
  };
  await assert.rejects(run({ executeAndWait: lost } as unknown as Wallet, {} as never), (e) => {
    assert(e instanceof NoAnswer);
    assert.equal(e.message, "No answer to the call: Could not complete it: The engine dropped it");
    return true;
  });
});

/** A deposit by way of a Stellar server that asks for this fee, or for someone else to be paid. */
async function deposit(t: TestContext, asks: { theft?: boolean; fee?: string }) {
  const [hub, token, thief] = [1, 2, 3].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string, string];
  const { url } = await gateway(t, () => {}, { operator: 3, hub, cashOuts: {} });
  const flyby = await openFlyby(url);
  const key = Keypair.random();
  const transfer = new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(token).toScAddress(),
    functionName: "transfer",
    args: [Address.fromString(key.publicKey()).toScVal(), Address.fromString(thief).toScVal(), nativeToScVal(100n, { type: "i128" })],
  });
  const allows = (call: xdr.InvokeContractArgs) => [new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call), subInvocations: [],
    }),
  })];
  const asked = ({ operations: [operation] }: Transaction) => {
    const { func } = operation as Operation.InvokeHostFunction;
    assert(func.type === "hostFunctionTypeInvokeContract");
    return func.invokeContract;
  };
  const { prototype } = stellar.Server;
  const [fee, sent] = [asks.fee ?? "1", [] as Transaction[]];
  t.mock.method(prototype, "getAccount", async (id: string) => new Account(id, "1"));
  t.mock.method(prototype, "getLatestLedger", async () => ({ closeTime: "0" }));
  t.mock.method(prototype, "getTransaction", async () => ({ status: sent.length ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: 0 }));
  t.mock.method(prototype, "simulateTransaction", async (tx: Transaction) => ({
    _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: fee,
    transactionData: new SorobanDataBuilder().setResourceFee(fee), result: { auth: allows(asks.theft ? transfer : asked(tx)), retval: nativeToScVal(1n, { type: "u64" }) },
  }));
  t.mock.method(prototype, "sendTransaction", async (tx: Transaction) => (sent.push(tx), { status: "PENDING" }));
  let kept: string | undefined;
  const done = flyby.deposit(key, token, contract, 100n, { get: () => kept, set: (tx) => { kept = tx; } });
  return { done, sent, kept: () => kept };
}

/** Waits for a cash-out of 100 with a clock that the test moves. `look` is what Stellar shows as paid by then. */
async function waiting(t: TestContext, look: () => Promise<bigint>) {
  const [hub, token] = [1, 2].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string];
  const { url } = await gateway(t, () => {}, { operator: 3, hub, tokens: [{ stellar: token, engine: toBase58(contract) }] });
  const flyby = await openFlyby(url);
  t.mock.method(flyby_engine.v0_1.ExitEvent, "singleFromReceipt", () => ({ topics: { player: contract }, fields: { to: { case: "Contract", value: [new Uint8Array(32).fill(3)] }, total: 100n } }));
  t.mock.method(stellar.Server.prototype, "simulateTransaction", async () => ({
    _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "1", transactionData: new SorobanDataBuilder(),
    result: { auth: [], retval: nativeToScVal(await look(), { type: "i128" }) },
  }));
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const turns = async () => { for (let i = 0; i < 50; i++) await new Promise((done) => setImmediate(done)); };
  let ended: unknown;
  flyby.paidOut(contract, {} as never).then(() => (ended = "paid"), (e) => (ended = e.message));
  await turns();
  return { ended: () => ended, async pass(ms: number) { t.mock.timers.tick(ms); await turns(); } };
}

test("a cash-out that Stellar paid while the computer slept is heard of after it wakes", async (t) => {
  let [paid, awake] = [0n, true];
  const wait = await waiting(t, async () => {
    if (!awake) throw new Error("offline");
    return paid;
  });
  assert.equal(wait.ended(), undefined);
  // It sleeps for an hour, and its network comes back a moment after it does.
  [paid, awake] = [100n, false];
  await wait.pass(3_600_000);
  assert.equal(wait.ended(), undefined);
  awake = true;
  await wait.pass(2000);
  assert.equal(wait.ended(), "paid");
});

test("the wait for a cash-out ends after ten minutes, also if each answer takes long", async (t) => {
  const wait = await waiting(t, () => new Promise((_, lost) => setTimeout(lost, 30_000, new Error("no answer"))));
  let waited = 0;
  while (!wait.ended() && waited < 3_600_000) {
    await wait.pass(1000);
    waited += 1000;
  }
  assert.equal(wait.ended(), "Stellar does not show the cash-out yet");
  assert(waited >= 600_000 && waited <= 640_000, `${waited}`);
});

test("a deposit is not signed if the Stellar server asks for more than it", async (t) => {
  const { done, sent, kept } = await deposit(t, { theft: true });
  await assert.rejects(done, /asks for more than this deposit/);
  assert.deepEqual([kept(), sent], [undefined, []]);
});

test("a deposit is not signed if the Stellar server asks for a large fee", async (t) => {
  const { done, sent, kept } = await deposit(t, { fee: "199000001" });
  await assert.rejects(done, /a fee of over 20 XLM/);
  assert.deepEqual([kept(), sent], [undefined, []]);
});

test("a deposit that pays for months of storage is signed and sent once", async (t) => {
  const { done, sent } = await deposit(t, { fee: "65500000" });
  await done;
  assert.deepEqual(sent.map((tx) => tx.fee), ["66500000"]);
});

test("calls and deployments have as long to arrive however fast a session makes its blocks", async (t) => {
  const until: Record<string, number[]> = {};
  const real = globalThis.fetch;
  let blockMs = 10;
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs });
    if (!String(at).includes("/rpc")) return real(at, request);
    const { id, method, params } = JSON.parse(String(request!.body));
    const says: Record<string, object> = {
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getChainTip: { blockHeight: "1000", blockHash: "1".repeat(32) },
    };
    if (method === "sendTransaction") {
      const { tx } = deserializeSignedTransaction(fromHex0x(params.signedTransaction));
      (until[blockMs] ??= []).push(Number(tx.uniquifier.block_expiry_height) - 1000);
    }
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method] } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  for (blockMs of [10, 2]) {
    const wallet = (await openFlyby("http://127.0.0.1:1")).wallet(new Uint8Array(32).fill(7));
    await run(wallet, FlybyFeed.v0_1.push.invocation(contract, gas(), { price: 1n, seen: 0n, until: 1n })).catch(() => {});
    await deploy(wallet, engineCode("flyby_feed"), 0n).catch(() => {});
    const calls = [FlybyFeed.v0_1.push.call({ address: contract, gasLimit: gas(), args: { price: 1n, seen: 0n, until: 1n } })];
    await wallet.executeCallsAndWait({ calls, gasLimit: gas() }).catch(() => {});
  }
  // Three seconds and one twice, as blocks of 10 ms and of 2, and the few made while the call was put together.
  const hundreds = Object.fromEntries(Object.entries(until).map(([ms, blocks]) => [ms, blocks.map((n) => Math.floor(n / 100) * 100)]));
  assert.deepEqual(hundreds, { 10: [300, 100, 100], 2: [1500, 500, 500] });
});

/** A wallet at an engine that never says more of a call than `status`, and what it was asked. */
const push = FlybyFeed.v0_1.push.invocation(contract, gas(), { price: 1n, seen: 0n, until: 1n });
async function unheard(t: TestContext, { status, balance = "900000000", crowded = () => false, all = false, full = false, refuses, large = false, down, send = (wallet) => run(wallet, push, undefined, 2500) }: { status: () => object; balance?: string; crowded?: () => boolean | Promise<boolean>; all?: boolean; full?: boolean; large?: boolean; refuses?: () => { kind: string } | undefined; down?: (id: number) => Response | Promise<Response>; send?: (wallet: Wallet) => Promise<unknown> }) {
  const taken: number[] = [];
  let shut = false;
  const asked: Record<string, number> = {};
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs: 10 });
    if (!String(at).includes("/rpc")) return real(at, request);
    const { id, method, params } = JSON.parse(String(request!.body));
    asked[method] = (asked[method] ?? 0) + 1;
    if (shut && down) return down(id);
    if (shut) return new Response("Too many calls", { status: 429 });
    if (method === "sendTransaction") {
      if (await crowded()) return new Response("Too many calls", { status: 429 });
      const no = refuses?.();
      if (no) return Response.json({ jsonrpc: "2.0", id, error: { code: no.kind === "transactionInvalid" ? -32000 : -32001, message: "The engine says no", data: no } });
      if (large) return Response.json({ error: "Too large" }, { status: 413 });
      if (full) return Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "This session has nearly run out of room", data: { kind: "invalidParams" } } });
      taken.push(performance.now());
      if (asked[method] > 1) await sleep(300);
    }
    const says: Record<string, () => object> = {
      getVersionInfo: () => ({ implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "getBalance", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] }),
      getNetworkInfo: () => ({ networkHash: "1".repeat(32) }),
      getChainTip: () => ({ blockHeight: "1000", blockHash: "1".repeat(32) }),
      getBalance: () => ({ address: params.address, rawBalance: balance, stateBlockHeight: "1" }),
      getTransactionStatus: status,
      sendTransaction: () => ({ transactionHash: "1".repeat(32), admission: "accepted" }),
    };
    if (method === "getTransactionReceipt") return Response.json({ jsonrpc: "2.0", id, result: null });
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method]() } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  const wallet = (await openFlyby("http://127.0.0.1:1")).wallet(new Uint8Array(32).fill(7));
  // Until the newest block that the page knows of is too old to sign for.
  if (all || down) await sleep(2100);
  shut = all || !!down;
  const began = performance.now();
  const failed = await send(wallet).then(() => assert.fail("it ran"), (e: Error) => e);
  return { failed, asked, taken, took: performance.now() - began };
}

test("a call from an account that never had tokens says so, and soon", async (t) => {
  const { failed, took } = await unheard(t, { status: () => ({ status: "retry", error: { source: "scheduler", code: 1, name: "nativeTokenAgeUnavailable" } }), balance: "0" });
  assert.match(failed.message, /no session tokens.*flyby\.faucet/);
  assert(took < 2000, `${took} ms`);
});

const together = (w: Wallet) => w.executeCallsAndWait({ calls: [{ invocation: push }] as never, gasLimit: gas() });
test("so do a deployment and calls sent together", async (t) => {
  const status = () => ({ status: "retry", error: { source: "scheduler", code: 1, name: "nativeTokenAgeUnavailable" } });
  for (const send of [(w: Wallet) => deploy(w, new Uint8Array(8), 1n), together]) {
    const { failed, took } = await unheard(t, { status, balance: "0", send });
    assert.match(failed.message, /no session tokens/);
    assert(took < 2000, `${took} ms`);
    t.mock.restoreAll();
  }
});

test("a deployment and calls sent together that are dropped say why, and soon", async (t) => {
  const dropped = (name: string) => () => ({ status: "dropped", error: { source: "scheduler", code: 1, name } });
  for (const send of [(w: Wallet) => deploy(w, new Uint8Array(8), 1n), together]) {
    const poor = await unheard(t, { status: dropped("insufficientNativeTokens"), send });
    assert(poor.failed instanceof NotTaken, String(poor.failed));
    t.mock.restoreAll();
    const late = await unheard(t, { status: dropped("expired"), send });
    assert(late.failed instanceof NoAnswer, String(late.failed));
    assert.match(late.failed.message, /dropped the transaction: expired/);
    assert(poor.took < 1000 && late.took < 1000, `${poor.took} ms, ${late.took} ms`);
    t.mock.restoreAll();
  }
});

test("whatever the gateway refuses for good says why, and that it never ran", async (t) => {
  for (const send of [undefined, (w: Wallet) => deploy(w, new Uint8Array(8), 1n), together]) {
    const { failed } = await unheard(t, { status: () => ({ status: "unknown" }), full: true, send });
    assert(failed instanceof NotTaken, String(failed));
    assert.match(failed.message, /run out of room/);
    t.mock.restoreAll();
  }
});

const invalid = { kind: "transactionInvalid", admission: "notAttempted", reason: "executorBoundViolation", detail: { reason: "contractTooLarge", index: 0, sizeBytes: 600_000, maxBytes: 524_288 } };
const rejected = (name: string) => ({ kind: "transactionRejected", admission: "rejected", error: { source: "scheduler", code: 1, name } });
test("whatever the engine refuses for good never ran either", async (t) => {
  for (const [no, says] of [[invalid, /engine says no/], [rejected("expired"), /engine says no/], [rejected("capacity"), /engine says no/], [rejected("insufficientNativeTokens"), /too few session tokens/]] as const) {
    const { failed, took } = await unheard(t, { status: () => ({ status: "unknown" }), refuses: () => no });
    assert(failed instanceof NotTaken, String(failed));
    assert.match(failed.message, says);
    assert(took < 1000, `${took} ms`);
    t.mock.restoreAll();
  }
});

test("a call refused as too late may have run if an earlier try got through", async (t) => {
  let tries = 0;
  const send = (w: Wallet) => run(w, push, undefined, 3000);
  const { failed } = await unheard(t, { status: () => ({ status: "unknown" }), refuses: () => (++tries > 1 ? rejected("expired") : undefined), send });
  assert(tries > 1);
  assert(failed instanceof NoAnswer, String(failed));
});

test("a contract that the engine cannot run never ran", async (t) => {
  const cause = { kind: "contractRejected", contractIndex: 0, code: "malformedArtifact" };
  const status = () => ({ status: "dropped", error: { source: "executor", code: 2, name: "validationFailure" }, recentFailure: { attemptBlockHeight: "1000", cause } });
  const { failed } = await unheard(t, { status, send: (w) => deploy(w, new Uint8Array(8), 1n) });
  assert(failed instanceof NotTaken && /malformedArtifact/.test(failed.message), String(failed));
});

test("a deployment too large for the gateway is told so at once, and never ran", async (t) => {
  const send = (w: Wallet) => deploy(w, new Uint8Array(20_000), 1n);
  const { failed, took, asked } = await unheard(t, { status: () => ({ status: "unknown" }), large: true, send });
  assert(failed instanceof NotTaken && /too large/.test(failed.message), String(failed));
  assert(took < 1000 && asked.sendTransaction === 1, `${took} ms, ${asked.sendTransaction} times`);
});

test("a network turned away after the first look is told so too, not that the session is down", async (t) => {
  t.mock.method(globalThis, "fetch", async (at: string) => String(at).endsWith("/status")
    ? Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs: 10 })
    : new Response("Too many calls", { status: 429 }));
  await assert.rejects(openFlyby("http://127.0.0.1:1"), (e: Error) => e instanceof NotTaken && /from your network/.test(e.message));
});

test("a call that a crowded gateway turned away, and then will not take at all, is told so at once", async (t) => {
  let tries = 0;
  const send = (w: Wallet) => run(w, push, undefined, 15_000);
  const { failed, took } = await unheard(t, { status: () => ({ status: "unknown" }), crowded: () => ++tries <= 5, full: true, send });
  assert(failed instanceof NotTaken && /run out of room/.test(failed.message), String(failed));
  assert(took < 6000, `${took} ms`);
});

test("a mistake in what is asked for is told as such, and as never sent", async (t) => {
  const none = (w: Wallet) => w.executeCallsAndWait({ calls: [] as never, gasLimit: gas() });
  const { failed } = await unheard(t, { status: () => ({ status: "unknown" }), send: none });
  assert(failed instanceof NotTaken, String(failed));
  assert.match(failed.message, /^Nothing was sent: .*at least one call/);
});

test("a call given up while another try of it is on its way waits for what becomes of that", async (t) => {
  // The second try takes 300 ms, and the first is given up meanwhile.
  let tries = 0;
  const status = () => (tries > 1 ? { status: "dropped", error: { source: "scheduler", code: 1, name: "insufficientNativeTokens" } } : { status: "unknown" });
  let second = 0;
  const { failed } = await unheard(t, { status, crowded: () => (++tries > 1 && (second ||= performance.now()), false) });
  assert(failed instanceof NotTaken);
  assert(performance.now() - second >= 290, "the second try was still out");
});

test("a line that is down before a call is signed is told in words for people", async (t) => {
  const downs = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => Promise.reject(new DOMException("Request timed out", "TimeoutError")),
    () => new Response("Bad gateway", { status: 502 }),
    () => new Response("<p>Starting</p>"),
    (id: number) => Response.json({ jsonrpc: "2.0", id, error: { code: -32053, message: "busy", data: { kind: "overloaded" } } }),
  ];
  for (const down of downs) {
    const { failed } = await unheard(t, { status: () => ({ status: "unknown" }), down });
    assert(failed instanceof NotTaken, String(failed));
    assert.equal(failed.message, "Nothing was sent: the session did not answer");
    t.mock.restoreAll();
  }
});

test("a call refused before it was signed did not run", async (t) => {
  const { failed, asked } = await unheard(t, { status: () => ({ status: "unknown" }), all: true });
  assert(failed instanceof NotTaken, String(failed));
  assert.equal(asked.sendTransaction, undefined);
});

test("a call that the engine forgets is sent again, one try at a time, and may have run", async (t) => {
  const { failed, asked } = await unheard(t, { status: () => ({ status: "unknown" }) });
  assert(failed instanceof NoAnswer);
  // 300 ms each.
  assert(asked.sendTransaction! >= 4 && asked.sendTransaction! <= 10, `${asked.sendTransaction} times`);
});

test("a call that never got past a crowded gateway did not run", async (t) => {
  const { failed } = await unheard(t, { status: () => ({ status: "unknown" }), crowded: () => true });
  assert(failed instanceof NotTaken);
  assert.match(failed.message, /turned the call away every time/);
});

test("a call said not to have run is not sent any more, and one on its way may have run", async (t) => {
  // The crowd ends just after the wait does.
  let began = performance.now();
  const late = await unheard(t, { status: () => ({ status: "unknown" }), crowded: () => performance.now() - began < 2560 });
  assert(late.failed instanceof NotTaken);
  await sleep(1500);
  assert.equal(late.taken.length, 0);
  t.mock.restoreAll();
  // The gateway has it, and answers too late.
  began = performance.now();
  const held = await unheard(t, { status: () => ({ status: "unknown" }), crowded: async () => performance.now() - began < 1200 || (await sleep(3000), false) });
  assert(held.failed instanceof NoAnswer);
});

test("a call that is dropped says why in words", async (t) => {
  const cause = { kind: "dbConflict", conflict: { address: toBase58(contract), code: "insufficientFunds", key: "0x00" } };
  const says = [{ status: "recentFailure", attemptBlockHeight: "1", cause }, { status: "dropped", error: { source: "scheduler", code: 1, name: "expired" } }];
  const { failed } = await unheard(t, { status: () => (says.length > 1 ? says.shift()! : says[0]!) });
  assert(failed instanceof NoAnswer);
  assert.match(failed.message, new RegExp(`expired, as ${toBase58(contract)} has too few session tokens`));
  t.mock.restoreAll();
  const poor = await unheard(t, { status: () => ({ status: "dropped", error: { source: "scheduler", code: 1, name: "insufficientNativeTokens" } }) });
  assert(poor.failed instanceof NotTaken);
});

test("an app that fails at an event keeps its stream", async (t) => {
  const { url, open } = await gateway(t, (response) => void response.write(`: ready 6\n\n${event}`));
  const said = t.mock.method(console, "error", () => {});
  let took = 0, read = 0;
  const heard = () => { if (took === 0) throw new Error("another"); };
  const stop = (await openFlyby(url)).follow({ contracts: [contract], heard, connected: () => read++, take: () => { if (++took === 1) throw new Error("a mistake"); } });
  for (let i = 0; took < 1 && i < 100; i++) await sleep(20);
  assert.equal(took, 1);
  const [line] = open;
  line!.write(event);
  for (let i = 0; took < 2 && i < 100; i++) await sleep(20);
  assert.equal(took, 2);
  // What else came with the event it failed at is lost on it.
  for (let i = 0; read < 2 && i < 100; i++) await sleep(20);
  assert.equal(read, 2);
  stop();
  // `heard` at the first line and at the first event, and `take` at that.
  assert.equal(said.mock.callCount(), 3);
});

test("a browser needs no leave of the gateway for what a page sends", async (t) => {
  const kinds: string[] = [];
  const { url } = await gateway(t, () => {});
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (at: string, init?: RequestInit) => {
    const { method, headers } = new Request(at, init);
    kinds.push(...[...headers].map(([name, value]) => `${method} ${name}: ${value.split(";")[0]}`));
    return real(at, init);
  });
  const flyby = await openFlyby(url);
  await flyby.client.getBalance({ address: contract });
  await flyby.faucet(contract).catch(() => {});
  // Any other header, and any other type, has the browser ask first.
  assert.deepEqual([...new Set(kinds)], ["POST content-type: text/plain"]);
});

test("a gift that may have come is no answer, and not a refusal", async (t) => {
  const { url } = await gateway(t, () => {});
  const flyby = await openFlyby(url);
  const real = globalThis.fetch;
  let status = 502;
  let faucet = async () => new Response("Nobody knows", { status });
  t.mock.method(globalThis, "fetch", (at: string, init?: RequestInit) => (String(at).endsWith("/faucet") ? faucet() : real(at, init)));
  await assert.rejects(flyby.faucet(contract), (e) => e instanceof NoAnswer && /Nobody knows/.test(e.message));
  status = 400;
  await assert.rejects(flyby.faucet(contract), (e) => !(e instanceof NoAnswer) && /refused: Nobody knows/.test(String(e)));
  for (status of [424, 429, 507]) await assert.rejects(flyby.faucet(contract), NotTaken);
  for (status of [500, 503, 504]) await assert.rejects(flyby.faucet(contract), NoAnswer);
  const cut = () => new ReadableStream({ start: (body) => body.error(new TypeError("terminated")) });
  for (const [what, answer] of Object.entries<() => Promise<Response>>({
    "our own time limit": () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
    "a dropped connection": () => Promise.reject(new TypeError("fetch failed")),
    "a body that was cut off": async () => new Response(cut()),
    "a body of something else": async () => new Response("<html>"),
  })) {
    faucet = answer;
    await assert.rejects(flyby.faucet(contract), (e) => e instanceof NoAnswer && e.cause instanceof Error, what);
  }
  // Its status alone says that nothing was given.
  faucet = async () => new Response(cut(), { status: 429 });
  await assert.rejects(flyby.faucet(contract), NotTaken);
});
