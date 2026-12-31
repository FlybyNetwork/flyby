// The SDK against a gateway that misbehaves, or a browser that lacks something.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, deserializeSignedTransaction, Ed25519Signer, fromHex0x, hashTransaction, toBase58 } from "@thruputchain/client";
import { Account, Address, Asset, contract as contracts, Keypair, MuxedAccount, nativeToScVal, Operation, rpc as stellar, SorobanDataBuilder, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { asOf, blockTime, connect, deploy, gas, isLocked, leave, NETWORKS, NoAnswer, NotTaken, openFlyby, openHub, openWallet, run, until, type Wallet } from "@flyby/sdk";
import { ERC20, flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyKeys } from "@flyby/sdk/bindings/flyby_keys.ts";
import { bringMore } from "../../apps/deposit.ts";
import { Reach } from "../../sdk/src/reach.ts";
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

async function gateway(t: TestContext, events: (response: ServerResponse) => void, says: { operator: number; closing?: boolean; hub?: string; networkHash?: string; cashOuts?: object; tokens?: object[]; feeds?: object[] } = { operator: 3 }) {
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

test("a page can ask for the feeds as they are now", async (t) => {
  const says: { operator: number; feeds: object[] } = { operator: 3, feeds: [{ name: "XLM/USD", engine: "a" }] };
  const { url } = await gateway(t, () => {}, says);
  const flyby = await openFlyby(url);
  says.feeds = [{ name: "XLM/USD", engine: "a", unsettled: true }];
  assert.deepEqual(await flyby.feeds(), says.feeds);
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

test("a page whose stream is refused hears so until it has one, also when a line is lost in between, and reads nothing meanwhile", async (t) => {
  let isFull = true, asked = 0;
  const { url } = await gateway(t, (response) => {
    asked++;
    if (!isFull) return void response.write(`: ready 6\n\n${event}`);
    // Every third is lost, or stands before a gateway that is down.
    if (asked % 6 === 5) response.destroy();
    else if (asked % 6 === 2) response.writeHead(502).end("Bad gateway");
    else response.writeHead(429).end("Too many streams from one place");
  });
  const flyby = await openFlyby(url);
  const [told, late]: boolean[][] = [[], []];
  flyby.onCrowded((is) => told!.push(is));
  let [events, connected, shown] = [0, 0, 0];
  t.after(flyby.follow({ contracts: [contract], connected: () => connected++, take: () => events++ }));
  await sleep(3800);
  assert(asked >= 6, `${asked}`);
  assert.deepEqual([told, events, connected], [[true], 0, 0]);
  const { stop } = flyby.watch({ contracts: [contract], read: async () => {}, show: () => shown++ });
  flyby.onCrowded((is) => late!.push(is));
  let gone = 0;
  flyby.onCrowded(() => gone++)();
  // Two parts of a page may give the same function.
  const both: boolean[] = [], same = (is: boolean) => void both.push(is);
  const [end] = [flyby.onCrowded(same), flyby.onCrowded(same)];
  end();
  await sleep(1800);
  assert.deepEqual([told, late, shown], [[true], [true], 1]);
  stop();
  assert.deepEqual(told, [true], "the other one still waits");
  isFull = false;
  await sleep(1000);
  assert.deepEqual([told, late, events, connected], [[true, false], [true, false], 1, 1]);
  assert.equal(gone, 1, "it was told once, and then taken away");
  assert.deepEqual(both, [true, true, false], "the end of one leaves the other");
});

for (const [status, why] of [[429, "Too many streams from one place"], [503, "This session is full: it shows no more pages live right now"]] as const)
test(`a stream refused with ${status} is asked for twice a second for ten seconds, and then ever more seldom, until somebody comes back`, async (t) => {
  const page = Object.assign(new EventTarget(), { hidden: false }), window = new EventTarget();
  const { url } = await gateway(t, () => {});
  Object.assign(globalThis, { document: page, addEventListener: window.addEventListener.bind(window) });
  t.after(() => { for (const name of ["document", "addEventListener"]) Reflect.deleteProperty(globalThis, name); });
  const flyby = await openFlyby(url);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0, tries: number[] = [];
  t.mock.method(performance, "now", () => now * 1000);
  t.mock.method(globalThis, "fetch", async (at: string) => {
    if (!String(at).includes("/events")) return new Response("{}", { status: 400 });
    tries.push(now);
    // It doesn't take that for another beginning.
    return now === 17 ? new Response("Service unavailable", { status: 503 }) : new Response(why, { status });
  });
  const told: [boolean, string?][] = [];
  flyby.onCrowded((is, full) => told.push([is, full]));
  const stop = flyby.follow({ contracts: [contract], take: () => {} });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
  const until = async (end: number) => {
    for (; now < end; now += 0.5) {
      await settle();
      t.mock.timers.tick(500);
    }
    await settle();
  };
  await until(100);
  assert.deepEqual(tries, [...Array.from({ length: 20 }, (_, i) => i / 2), 10, 11, 13, 17, ...(status === 429 ? [21, 29, 45, 75] : Array.from({ length: 16 }, (_, i) => 21 + 5 * i))]);
  tries = [];
  page.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.deepEqual(tries, [100]);
  await until(110);
  const then = status === 429 ? [100] : [100, 105, 110];
  assert.deepEqual(tries, then);
  window.dispatchEvent(new Event("online"));
  await until(112);
  assert.deepEqual(tries, [...then, 110, 110.5, 111, 111.5, 112], "another network has refused nothing");
  const crowd = [true, status === 429 ? "network" : "session"];
  assert.deepEqual(told, [crowd], "but there is no stream yet");
  stop();
  await until(200);
  assert.equal(tries.length, then.length + 5);
  assert.deepEqual(told, [crowd, [false, undefined]]);
});

test("one refusal alone is not told", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => {
    if (asked++) response.write(": ready 6\n\n");
    else response.writeHead(429).end("Too many streams from one place");
  });
  const flyby = await openFlyby(url);
  let told = 0;
  flyby.onCrowded(() => told++);
  await new Promise<void>((connected) => t.after(flyby.follow({ contracts: [contract], connected, take: () => {} })));
  assert.equal(asked, 2);
  assert.equal(told, 0);
});

test("a listener of onCrowded that throws neither ends a stream nor keeps the others from hearing it", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => {
    if (++asked > 2) response.write(": ready 6\n\n");
    else response.writeHead(429).end("Too many streams from one place");
  });
  const flyby = await openFlyby(url);
  const [first, other]: boolean[][] = [[], []];
  flyby.onCrowded((is) => { first!.push(is); throw new Error("a mistake"); });
  flyby.onCrowded((is) => other!.push(is));
  let connected = 0;
  t.after(flyby.follow({ contracts: [contract], connected: () => connected++, take: () => {} }));
  await sleep(2500);
  assert.deepEqual([first, other], [[true, false], [true, false]]);
  assert.deepEqual([asked, connected], [3, 1]);
});

test("a stream stops also if a listener of onCrowded throws at that", async (t) => {
  let asked = 0, isOpen = false;
  const { url } = await gateway(t, (response) => {
    if (++asked < 3) return void response.writeHead(429).end("Too many streams from one place");
    isOpen = true;
    response.on("close", () => { isOpen = false; });
  });
  const flyby = await openFlyby(url);
  flyby.onCrowded((is) => { if (!is) throw new Error("a mistake"); });
  const stop = flyby.follow({ contracts: [contract], take: () => {} });
  await sleep(1500);
  assert.deepEqual([asked, isOpen], [3, true]);
  stop();
  await sleep(1200);
  assert.deepEqual([asked, isOpen], [3, false]);
});

test("a listener of onCrowded that stops its streams leaves no other with what was before", async (t) => {
  const { url } = await gateway(t, () => {});
  const flyby = await openFlyby(url);
  t.mock.method(globalThis, "fetch", async () => new Response("Too many streams from one place", { status: 429 }));
  const stops: (() => void)[] = [], [first, other]: boolean[][] = [[], []];
  flyby.onCrowded((is) => {
    first!.push(is);
    if (is) for (const stop of stops) stop();
  });
  flyby.onCrowded((is) => other!.push(is));
  for (let i = 0; i < 2; i++) stops.push(flyby.follow({ contracts: [contract], take: () => {} }));
  await sleep(1500);
  assert.deepEqual([first, other], [[true, false], []]);
  let last: boolean | undefined;
  flyby.onCrowded((is) => { last = is; });
  assert.equal(last, undefined);
});

test("a contract that logs too much to follow is not put down to the visitor's network", async (t) => {
  let asked = 0;
  const { url } = await gateway(t, (response) => (asked++, void response.writeHead(429).end("That contract logs too much to follow")));
  const flyby = await openFlyby(url);
  let told = 0;
  flyby.onCrowded(() => told++);
  t.after(flyby.follow({ contracts: [contract], take: () => {} }));
  await sleep(1800);
  assert(asked >= 3, `${asked}`);
  assert.equal(told, 0);
});

test("a call that is never answered ends, and another session than the one expected is not used", async (t) => {
  const { url } = await gateway(t, () => {});
  await assert.rejects(openFlyby(url, { expect: { hub: "ANOTHER", operator: 3 } }), /not the session that was expected/);
  await assert.rejects(openFlyby(url, { expect: { hub: "HUB", operator: 4 } }), /not the session that was expected/);
  // As from a file that a page fetched. A stranger can be an operator of the same hub.
  await assert.rejects(openFlyby(url, { expect: JSON.parse('{ "hub": "HUB" }') }), /not the session that was expected/);
  await openFlyby((await gateway(t, () => {}, { operator: 3, networkHash: "1".repeat(32) })).url);
  await assert.rejects(openFlyby((await gateway(t, () => {}, { operator: 3, networkHash: toBase58(contract) })).url), /Another session has just started/);
  const { client } = await openFlyby(url, { expect: { hub: "HUB", operator: 3 } });
  const ended = client.getChainTip().then(() => "answered", () => "ended");
  assert.equal(await Promise.race([ended, sleep(20_000, "still waiting", { ref: false })]), "ended");
});

test("a session on another network, or with other addresses for its tokens, is not used", async (t) => {
  const [xlm, dollar, more] = ["XLM", "TESTUSD", "MORE"].map((symbol) => ({ symbol, stellar: `C${symbol}`, engine: symbol }));
  const says = { operator: 3, tokens: [xlm!, dollar!, more!] };
  const { url } = await gateway(t, () => {}, says);
  const expect = { hub: "HUB", operator: 3, network: NETWORKS.local, tokens: [xlm!, dollar!] };
  await openFlyby(url, { expect });
  await assert.rejects(openFlyby(url, { expect: { ...expect, network: NETWORKS.testnet } }), /not the session that was expected/);
  for (const swapped of [{ stellar: dollar!.stellar }, { engine: dollar!.engine }]) {
    says.tokens = [{ ...xlm!, ...swapped }, dollar!];
    await assert.rejects(openFlyby(url, { expect }), /not the session that was expected, or has other tokens/);
  }
  says.tokens = [xlm!];
  await assert.rejects(openFlyby(url, { expect }), /has other tokens/);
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

test("a deposit of a token that the session doesn't know is never signed, as nobody could take it out again while the session runs", async (t) => {
  const [xlm, dollar] = ["XLM", "TESTUSD"].map((symbol) => ({ symbol, stellar: `C${symbol}`, engine: symbol }));
  const says = { operator: 3, tokens: [xlm!], cashOuts: {} };
  const { url } = await gateway(t, () => {}, says);
  const flyby = await openFlyby(url);
  let signed = 0;
  const from = { address: Keypair.random().publicKey(), signTransaction: async () => { throw (signed++, new Error("signed")); } };
  // Another's, a mistaken symbol, and the token's address on the session.
  for (const wrong of [dollar!.stellar, "XLM", xlm!.engine]) await assert.rejects(flyby.deposit(from, wrong, contract, 1n), (e: Error) => e instanceof NotTaken && /knows no token/.test(e.message), wrong);
  assert.equal(signed, 0);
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

test("a read that the gateway gave up after its five seconds is not asked again", async (t) => {
  const { url } = await gateway(t, () => {});
  const { client } = await openFlyby(url);
  overtaken = 2;
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + (overtaken < 2 ? 5000 : 0));
  await assert.rejects(client.getBalance({ address: contract }), /blocks committed during the view/);
  assert.equal(overtaken, 1);
  overtaken = 0;
});

/** A page as ours are, on a session that can go away: it watches balances and a view, waits for a record, and has loops of its own on a second client. */
async function leftOpen(t: TestContext, at: string, tripMs = 0) {
  const asked: { at: number; to: string; method: string }[] = [];
  const seen = { shown: 0, looked: 0, arrived: false, streams: 0 };
  let isAway = false;
  /** A session with no room for streams, which answers all else. */
  let isFull = false;
  let another = (_method: string, _id: number, _params: Record<string, string>): Response | undefined => undefined;
  t.mock.method(globalThis, "fetch", async (to: string, request?: RequestInit) => {
    asked.push({ at: performance.now(), to: String(to), method: /"method":"(\w+)/.exec(String(request?.body))?.[1] ?? "" });
    await sleep(tripMs);
    if (isAway) throw new TypeError("fetch failed");
    if (String(to).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1, blockMs: 10, port: toBase58(contract), keys: toBase58(contract) });
    if (String(to).includes("/events")) {
      if (isFull) return new Response("This session is full", { status: 503 });
      seen.streams++;
      return new Response(new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode(": ready 1\n")) }));
    }
    const { id, method, params } = JSON.parse(String(request!.body));
    const other = another(method, id, params);
    if (other) return other;
    if (method === "sendTransaction") {
      const transactionHash = toBase58(hashTransaction(deserializeSignedTransaction(fromHex0x(params.signedTransaction)).tx));
      const receipt = { transactionHash, blockHeight: "5", execution: { result: "return", returnData: "0x0100" }, events: [], gasUsed: "1" };
      return Response.json({ jsonrpc: "2.0", id, result: { transactionHash, receipt } });
    }
    const says: Record<string, object | null> = {
      getTransactionStatus: { status: "unknown" },
      getTransactionReceipt: null,
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "getChainTip", "getBalance", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "getBlockByHeight", "simulateInvocation", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1, maxTransactionsPerPage: 1, maxCursorBytes: "1" },
      getChainTip: { blockHeight: "5", blockHash: "1".repeat(32) },
      getBalance: { address: toBase58(contract), rawBalance: "7", stateBlockHeight: "5" },
    };
    return Response.json({ jsonrpc: "2.0", id, result: says[method] });
  });
  t.mock.method(console, "warn", () => {});
  const [flyby, quiet] = await Promise.all([openFlyby(at), openFlyby(at, { background: true })]);
  const held = (client = flyby.client) => client.getBalance({ address: contract }).then(({ rawBalance }) => ({ value: rawBalance, stateBlockHeight: 5n }));
  const go = () => {
    let isOver = false;
    const { stop } = flyby.watch({ contracts: [contract], read: () => Promise.all([held(), asOf(0n, held, flyby.turn), asOf(0n, held, flyby.turn)]), show: () => seen.shown++ });
    const loop = async (ms: number, look: () => Promise<unknown>) => {
      while (!isOver) await quiet.turn().then(look).then(() => seen.looked++, () => {}), await sleep(ms);
    };
    void loop(60, () => held(quiet.client));
    void loop(400, () => held(quiet.client));
    void until(100, async () => isOver || (await flyby.turn(), !!(await held()).value)).then(() => (seen.arrived = true));
    t.after(() => (isOver = true, stop()));
  };
  return { asked, seen, go, flyby, away: (is: boolean) => (isAway = is), full: (is: boolean) => (isFull = is), instead: (says: typeof another) => (another = says) };
}

test("a page that is left open asks a session that is away ever more seldom, down to about once a second in all", async (t) => {
  const { asked, go, away } = await leftOpen(t, "http://left.test");
  away(true);
  asked.length = 0;
  const from = performance.now();
  go();
  await sleep(11_000);
  const between = (a: number, b: number) => asked.filter(({ at }) => at >= from + 1000 * a && at < from + 1000 * b).length;
  const [first, then, last] = [between(0, 1), between(1, 6), between(6, 11)];
  assert.ok(first > 5 && first < 25, `${first} in the first second`);
  // Between 0.5 and 1.5 seconds lie between two.
  assert.ok(then <= 11 && last >= 3 && last <= 10, `${first}, then ${then} and ${last} in five seconds each`);
});

test("one answer after a while lets all of a page's questions go at once", async (t) => {
  const { seen, go, away } = await leftOpen(t, "http://back.test");
  away(true);
  go();
  await sleep(4000);
  assert.deepEqual(seen, { shown: 0, looked: 0, arrived: false, streams: 0 });
  away(false);
  await sleep(1700);
  assert.ok(seen.shown && seen.looked > 3 && seen.arrived && seen.streams, JSON.stringify(seen));
});

test("a stream that hangs is reported, and opened again as soon as the session is back", async (t) => {
  let isAway = false;
  const opened: number[] = [];
  const { url } = await gateway(t, (response) => {
    if (isAway) return;
    opened.push(performance.now());
    response.write(": ready 6\n\n: at 6\n\n");
  });
  const flyby = await openFlyby(url);
  const { fetch } = globalThis;
  t.mock.method(console, "warn", () => {});
  // Nothing says that the host is gone.
  t.mock.method(globalThis, "fetch", (at: string, request: RequestInit) => !isAway ? fetch(at, request)
    : new Promise((_, fail) => request.signal!.addEventListener("abort", () => fail(request.signal!.reason))));
  const { stop } = flyby.watch({ contracts: [contract], read: async () => {}, show: () => {} });
  t.after(stop);
  await sleep(300);
  isAway = true;
  await sleep(14_000);
  const back = performance.now();
  isAway = false;
  await sleep(2500);
  assert.equal(opened.length, 2);
  assert.ok(opened[1]! - back < 2000, `${opened[1]! - back} ms`);
});

test("whoever waits for a record hears after a minute and a half that it takes too long, also while the session is away", async (t) => {
  const { away, flyby } = await leftOpen(t, "http://waited.test");
  away(true);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let ended = "";
  flyby.arrived(1n).catch((e) => { ended = e.message; });
  for (let s = 0; s < 95; s += 0.5) {
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    t.mock.timers.tick(500);
  }
  await new Promise(setImmediate);
  assert.match(ended, /taking longer than it should/);
});

test("a page that stopped watching asks a session that is away no more", async (t) => {
  const { asked, away, flyby } = await leftOpen(t, "http://stopped.test");
  away(true);
  const { stop } = flyby.watch({ contracts: [contract], read: () => flyby.client.getBalance({ address: contract }), show: () => {} });
  await sleep(1500);
  stop();
  await sleep(1500);
  asked.length = 0;
  await sleep(3000);
  assert.deepEqual(asked, []);
});

test("a session key is signed for also if the session's list of blocks is behind its newest", async (t) => {
  const { flyby, instead } = await leftOpen(t, "http://behind.test");
  t.mock.method(FlybyKeys.v0_1.place, "view", async () => ({ value: new TextEncoder().encode("here") }));
  const one = "1".repeat(32), heights: string[] = [];
  instead((method, id, params) => {
    if (method !== "getBlockByHeight") return;
    heights.push(params.blockHeight!);
    const block = { blockHash: one, protocol: 0, networkHash: one, proposer: one, blockTimepoint: "1800000000000000000", blockHeight: params.blockHeight, txsHash: one, storageHash: one, eventsHash: one, configHash: one, prevBlockHash: one, proposalTxsHash: one, upgrades: [] };
    return Response.json({ jsonrpc: "2.0", id, result: heights.length > 2 ? block : null });
  });
  const texts: string[] = [];
  const signMessage = async (text: string) => {
    texts.push(text);
    throw new Error("Not today");
  };
  await assert.rejects(flyby.allowKey(flyby.wallet(Keypair.random().rawSecretKey()), contract, { address: Keypair.random().publicKey(), signMessage }), /Not today/);
  assert.match(texts.join(), /Signed: 2027-01-15 08:00:00 UTC/);
  assert.deepEqual(heights, ["4", "4", "4"]);
});

test("a block that never comes ends in words for a person, after two seconds and few questions", async () => {
  const from = performance.now();
  let asked = 0;
  await assert.rejects(blockTime(7n, async () => (asked++, null)), { message: "The session does not show block 7 yet" });
  const took = performance.now() - from;
  assert.ok(took >= 2000 && took < 4000, `${took} ms`);
  assert.ok(asked > 2 && asked <= 42, `${asked} questions`);
});

const pay = ERC20.v0_1.transfer.invocation(contract, gas(), { receiver: contract, amount: 1n });

test("whatever a person starts asks at once, whatever the page asks by itself", async (t) => {
  const { asked, go, away, full, flyby } = await leftOpen(t, "http://pressed.test");
  const wallet = flyby.wallet(Keypair.random().rawSecretKey());
  const presses: [first: string, press: () => Promise<unknown>][] = [
    ["getChainTip", () => wallet.executeAndWait({ invocation: pay, gasLimit: gas(), expiryBlocks: 100n })],
    ["getChainTip", () => wallet.execute({ invocation: pay, gasLimit: gas(), expiryBlocks: 100n })],
    ["getChainTip", () => wallet.executeCallsAndWait({ calls: [ERC20.v0_1.transfer.call({ address: contract, gasLimit: gas(), args: { receiver: contract, amount: 1n } })], gasLimit: gas() })],
    ["simulateInvocation", () => flyby.allowKey(wallet, contract, Keypair.random())],
    ["simulateInvocation", () => flyby.balance(contract, contract)],
    ["simulateInvocation", () => flyby.accountOf(contract, contract)],
    ["getBalance", () => flyby.client.getBalance({ address: contract })],
  ];
  full(true);
  go();
  for (const [first, press] of presses) {
    away(true);
    await sleep(3000);
    away(false);
    asked.length = 0;
    void press().catch(() => {});
    await sleep(30);
    assert.ok(asked.some(({ method }) => method === first), `${first}: ${JSON.stringify(asked)}`);
  }
});

test("a session with no room for another stream still takes every call and shows every read", async (t) => {
  const { full } = await leftOpen(t, "http://full.test", 50);
  full(true);
  const pages = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const flyby = await openFlyby(`http://full-${i}.test`);
    const read = () => flyby.client.getBalance({ address: contract });
    t.after(flyby.watch({ contracts: [contract], read, show: () => {} }).stop);
    // Past the time that the newest block is known for, and at any moment of the stream's pauses.
    await sleep(4000 + 90 * i);
    const from = performance.now();
    await read();
    const took = performance.now() - from;
    await sleep(300);
    const sent = await flyby.wallet(Keypair.random().rawSecretKey()).executeAndWait({ invocation: pay, gasLimit: gas(), expiryBlocks: 100n }).then(({ receipt }) => receipt.execution, String);
    return [sent, took] as const;
  }));
  for (const [sent, took] of pages) {
    assert.equal((sent as { result?: string }).result, "return", String(sent));
    assert.ok(took < 300, `${took} ms`);
  }
});

test("a call that was on its way when the session went keeps its own pace, and is done once it's back", async (t) => {
  const { asked, go, away, flyby } = await leftOpen(t, "http://sent.test");
  const wallet = flyby.wallet(Keypair.random().rawSecretKey());
  go();
  await sleep(100);
  const looks = () => asked.filter(({ method }) => method.startsWith("getTransaction") || method === "sendTransaction").length;
  let hash = "";
  const done = wallet.executeAndWait({ invocation: pay, gasLimit: gas(), expiryBlocks: 100n }, { pollingIntervalMs: 5, onSigned: (own) => { hash = toBase58(own); away(true); } });
  while (!hash) await sleep(1);
  const before = looks();
  await sleep(1500);
  assert.ok(looks() - before > 12, `${looks() - before} looks`);
  away(false);
  await done;
});

test("a call whose answer was lost as another session came may have run, and only one that this refused did not", async (t) => {
  const { flyby, instead } = await leftOpen(t, "http://replaced.test");
  const wallet = flyby.wallet(Keypair.random().rawSecretKey());
  let answer: (id: number) => Response;
  instead((method, id) => {
    if (method === "sendTransaction") return answer(id);
    if (method === "getNetworkInfo") return Response.json({ jsonrpc: "2.0", id, result: { networkHash: "2".repeat(32) } });
  });
  const send = () => wallet.executeAndWait({ invocation: pay, gasLimit: gas(), expiryBlocks: 100n }, { timeoutMs: 3000 });
  for (const lost of [() => { throw new TypeError("Failed to fetch"); }, () => new Response("", { status: 502 })]) {
    answer = lost;
    await assert.rejects(send(), (e) => e instanceof NoAnswer);
  }
  answer = (id) => Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "No", data: { kind: "invalidParams" } } });
  await assert.rejects(send(), (e) => e instanceof NotTaken && /Another session runs here now/.test(e.message));
});

test("a client goes on as before once its own session is back in the place of another", async () => {
  let [hash, isLost, ran] = ["1".repeat(32), false, 0];
  const answers: Record<string, unknown> = {
    getTransactionStatus: { status: "unknown" }, getTransactionReceipt: null, getChainTip: { blockHeight: "5", blockHash: hash },
    getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] },
    getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1, maxTransactionsPerPage: 1, maxCursorBytes: "1" },
  };
  const client = await connect("http://replaced.test", { fetch: async (_, init) => {
    const { id, method, params } = JSON.parse(String(init!.body));
    const says = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "getNetworkInfo") return says({ networkHash: hash });
    if (method !== "sendTransaction") return says(answers[method]);
    if (isLost) throw new TypeError("Failed to fetch");
    if (hash !== "1".repeat(32)) return Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "No", data: { kind: "invalidParams" } } });
    ran++;
    const transactionHash = toBase58(hashTransaction(deserializeSignedTransaction(fromHex0x(params.signedTransaction)).tx));
    return says({ transactionHash, admission: "accepted", receipt: { transactionHash, blockHeight: "5", execution: { result: "return", returnData: "0x0100" }, events: [], gasUsed: "1" } });
  } });
  const wallet = openWallet(client, Ed25519Signer.fromSeed(new Uint8Array(32).fill(3)));
  const send = () => run(wallet, pay);
  await send();
  isLost = true;
  setTimeout(() => ([hash, isLost] = [toBase58(contract), false]), 500);
  await assert.rejects(send(), (e) => e instanceof NoAnswer && /Another session runs here now/.test(e.message));
  await assert.rejects(send(), NotTaken);
  hash = "1".repeat(32);
  await send();
  assert.equal(ran, 2);
});

test("a call that waits as another session comes isn't put down to its account, which that one never saw", async () => {
  const [own, other] = ["1".repeat(32), toBase58(contract)];
  const send = async (gapMs: number, i: number) => {
    let from = Infinity;
    const client = await connect("http://replaced.test", { fetch: async (_, init) => {
      const { id, method, params } = JSON.parse(String(init!.body));
      const isOther = performance.now() > from + gapMs;
      if (performance.now() > from && !isOther) throw new TypeError("Failed to fetch");
      const answers: Record<string, unknown> = {
        getTransactionStatus: { status: "unknown" }, getTransactionReceipt: null, getChainTip: { blockHeight: "5", blockHash: own }, getNetworkInfo: { networkHash: isOther ? other : own },
        getBalance: { address: params?.address, rawBalance: isOther ? "0" : "7", stateBlockHeight: "5" },
        getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "getChainTip", "getBalance", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] },
        getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1, maxTransactionsPerPage: 1, maxCursorBytes: "1" },
      };
      if (method === "sendTransaction") {
        if (isOther) return Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "No", data: { kind: "invalidParams" } } });
        // The first session has taken it by then.
        if (from === Infinity) from = performance.now() + 900 + i * 50;
        answers[method] = { transactionHash: toBase58(hashTransaction(deserializeSignedTransaction(fromHex0x(params.signedTransaction)).tx)), admission: "accepted" };
      }
      await sleep(5);
      return Response.json({ jsonrpc: "2.0", id, result: answers[method] });
    } });
    return await run(openWallet(client, Ed25519Signer.fromSeed(new Uint8Array(32).fill(3))), pay, undefined, 8000).then(() => "ran", (e) => (e instanceof NoAnswer && /Another session runs here now/.test(e.message) ? "replaced" : String(e)));
  };
  const said = await Promise.all([0, 300].flatMap((gapMs) => Array.from({ length: 24 }, (_, i) => send(gapMs, i))));
  assert.deepEqual([...new Set(said)], ["replaced"], said.join("\n"));
});

test("a page that was refused a stream gets one soon after the session was away", async (t) => {
  const { url } = await gateway(t, () => {});
  const flyby = await openFlyby(url);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0, streams = 0;
  t.mock.method(performance, "now", () => now * 1000);
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (at: string) => {
    const isAway = now >= 50 && now < 53;
    if (isAway) throw new TypeError("Failed to fetch");
    if (!String(at).includes("/events")) return new Response("{}", { status: 400 });
    if (now < 50) return new Response("This session is full: it shows no more pages live right now", { status: 503 });
    streams++;
    return new Response(new ReadableStream());
  });
  // Nothing else of the page asks.
  t.after(flyby.follow({ contracts: [contract], take: () => {} }));
  for (; now < 55; now += 0.1) {
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    t.mock.timers.tick(100);
  }
  assert.equal(streams, 1);
});

test("a stream asked for while the session was gone, and that hangs, is asked for again once it's back", async (t) => {
  const { url } = await gateway(t, () => {});
  const flyby = await openFlyby(url);
  let streams = 0, isAway = true;
  t.mock.method(globalThis, "fetch", async (at: string, { signal }: RequestInit) => {
    if (!String(at).includes("/events")) {
      if (isAway) throw new TypeError("fetch failed");
      return new Response("{}", { status: 400 });
    }
    streams++;
    return new Promise((_, fail) => signal!.addEventListener("abort", () => fail(signal!.reason)));
  });
  t.after(flyby.follow({ contracts: [contract], take: () => {} }));
  await sleep(50);
  await flyby.client.getChainTip().catch(() => {});
  void flyby.turn().catch(() => {});
  await sleep(900);
  assert.equal(streams, 1);
  isAway = false;
  await flyby.client.getChainTip().catch(() => {});
  await sleep(100);
  assert.equal(streams, 2);
});

test("while a session takes questions and never answers, few of them are open at once", async (t) => {
  let [open, most, asked] = [0, 0, 0];
  t.mock.method(globalThis, "fetch", (_: string, { signal }: RequestInit) => new Promise((_, no) => {
    [open, most, asked] = [open + 1, Math.max(most, open + 1), asked + 1];
    signal!.addEventListener("abort", () => (open--, no(signal!.reason)));
  }));
  const reach = new Reach("http://hangs.test");
  reach.lost();
  for (let i = 0; i < 6; i++) await reach.turn().catch(() => {});
  assert.ok(asked > 1 && most <= 3, `${most} of ${asked}`);
});

test("a session that takes five seconds to answer is found again", async (t) => {
  t.mock.method(globalThis, "fetch", async (_: string, { signal }: RequestInit) => (await sleep(5000, undefined, { signal: signal! }), new Response("{}")));
  const reach = new Reach("http://slow.test");
  reach.lost();
  const from = performance.now();
  while (reach.isGone && performance.now() - from < 12_000) await reach.turn().catch(() => {});
  assert.ok(!reach.isGone && performance.now() - from < 6500, `${performance.now() - from} ms`);
});

test("one kind of question that always fails holds up no others", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  const reach = new Reach("http://some.test");
  const answer = (status: number) => reach.ask(async () => new Response(null, { status }));
  let [isOver, failed, answered] = [false, 0, 0];
  t.after(() => { isOver = true; });
  void (async () => {
    while (!isOver) {
      await reach.turn();
      await answer(502);
      failed++;
      await reach.rest(50);
    }
  })();
  const from = performance.now();
  for (; answered < 20; answered++) {
    await reach.turn();
    await answer(200);
    await sleep(20);
  }
  assert.ok(failed > 3 && performance.now() - from < 2000, `${failed} failed in ${performance.now() - from} ms`);
});

test("a session that fails at one thing only is not taken for gone", async () => {
  const reach = new Reach("http://127.0.0.1:1");
  const answer = (status: number) => reach.ask(async () => new Response(null, { status }));
  await reach.ask(async () => { throw new TypeError("fetch failed"); }).catch(() => {});
  let rested = false;
  void reach.rest(300).then(() => { rested = true; });
  for (let i = 0; i < 5; i++) await answer(502), await answer(200);
  await sleep(20);
  // Or a page would read again at once each time, without end.
  assert.equal(rested, false);
  const from = performance.now();
  await answer(429);
  await reach.turn();
  assert.ok(performance.now() - from < 5);
  // A question that its asker called off says nothing about the session.
  const stop = new AbortController();
  stop.abort();
  await reach.ask(async () => { throw stop.signal.reason; }, stop.signal).catch(() => {});
  await reach.turn();
  assert.ok(performance.now() - from < 5);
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
async function deposit(t: TestContext, asks: { theft?: boolean; fee?: string; approve?: (says: Parameters<typeof gateway>[2] & {}) => void }) {
  const [hub, token, thief] = [1, 2, 3].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string, string];
  const says = { operator: 3, hub, cashOuts: {}, closing: false, tokens: [{ symbol: "XLM", stellar: token, engine: "" }] };
  const { url } = await gateway(t, () => {}, says);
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
  const { signTransaction } = contracts.basicNodeSigner(key, NETWORKS.local.passphrase);
  const from = { address: key.publicKey(), signTransaction: (async (...of) => (asks.approve?.(says), signTransaction(...of))) as typeof signTransaction };
  const again = () => flyby.deposit(from, token, contract, 100n, { get: () => kept, set: (tx) => { kept = tx; } });
  return { done: again(), again, says, sent, kept: () => kept, keep: (tx: string) => { kept = tx; } };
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

/** Cashes test dollars out while the trustline lookup gives `says`: the error's number, 0, or `FROZEN`. The memo lookup always answers.
 * `ended` is "sent", or why not. */
async function cashOut(t: TestContext, says: () => Promise<number>, { to = Keypair.random().publicKey(), token = StrKey.encodeContract(new Uint8Array(32).fill(2)), memo = 0, ledger = async () => ({ entries: Array(memo) }), options = {} as { check?: boolean } } = {}) {
  t.mock.restoreAll();
  t.mock.timers.reset();
  const { url } = await gateway(t, () => {}, { operator: 3, tokens: [{ symbol: "TESTUSD", stellar: token, engine: toBase58(contract) }] });
  const flyby = await openFlyby(url);
  const seen = { asked: 0, ended: "" };
  t.mock.method(stellar.Server.prototype, "getLedgerEntries", ledger);
  t.mock.method(stellar.Server.prototype, "simulateTransaction", async () => {
    seen.asked++;
    const code = await says();
    const all = { _parsed: true, id: "1", latestLedger: 1, events: [] };
    return code > 0 ? { ...all, error: `HostError: Error(Contract, #${code})` } : {
      ...all, minResourceFee: "1", transactionData: new SorobanDataBuilder(), result: { auth: [], retval: nativeToScVal(code !== FROZEN) },
    };
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Nothing after this matters here.
  const wallet = { executeAndWait: () => new Promise(() => { seen.ended = "sent"; }) } as unknown as Wallet;
  flyby.withdraw(wallet, contract, to, 6_000_000n, options).catch((e) => { seen.ended = e instanceof NotTaken ? `not taken: ${e.message}` : e.message; });
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 50; i++) await new Promise((done) => setImmediate(done));
  };
  await pass(0);
  return { seen, pass };
}
test("a cash-out is not sent while Stellar doesn't say whether the address needs a memo, and it says so", async (t) => {
  let isOff = true;
  const ledger = async () => {
    if (isOff) throw new Error("offline");
    return { entries: [] };
  };
  const { seen, pass } = await cashOut(t, async () => 0, { ledger });
  await pass(1000);
  assert.equal(seen.ended, "", "it asks again first");
  isOff = false;
  await pass(1000);
  assert.equal(seen.ended, "sent");
  isOff = true;
  const other = await cashOut(t, async () => 0, { ledger });
  for (let i = 0; i < 3; i++) await other.pass(1000);
  assert.match(other.seen.ended, /^not taken: Stellar doesn't say whether this address can be paid, so nothing was sent/);
});

const NO_TRUSTLINE = 13, FROZEN = -1;
const silent = () => new Promise<never>(() => {});
const offline = async () => { throw new Error("offline"); };

test("a cash-out to an account without a trustline is not sent, and says what to do", async (t) => {
  const { seen, pass } = await cashOut(t, async () => NO_TRUSTLINE);
  assert.equal(seen.ended, "", "it looks again first");
  await pass(5000);
  assert.match(seen.ended, /^not taken: G\w+ has no trustline for TESTUSD, so nothing was sent. Its owner has to add one .* `check: false`/);
});

test("a cash-out to an account whose trustline is frozen is not sent, and says who can change that, unless it isn't by the second look", async (t) => {
  const { seen, pass } = await cashOut(t, async () => FROZEN);
  assert.equal(seen.ended, "");
  await pass(5000);
  assert.match(seen.ended, /^not taken: G\w+ has a frozen trustline for TESTUSD, so nothing was sent. .* only the issuer can change that. With `check: false`/);
  let code = FROZEN;
  const freed = await cashOut(t, async () => code);
  code = 0;
  await freed.pass(5000);
  assert.equal(freed.seen.ended, "sent");
});

test("a trustline that one server of Stellar's shows late does not stop a cash-out", async (t) => {
  let code = NO_TRUSTLINE;
  const { seen, pass } = await cashOut(t, async () => code);
  code = 0;
  await pass(5000);
  assert.deepEqual(seen, { asked: 2, ended: "sent" });
});

test("a missing trustline still counts if Stellar then fails, or takes its time for both answers", async (t) => {
  for (const later of [silent, offline]) {
    let says: () => Promise<number> = async () => NO_TRUSTLINE;
    const { seen, pass } = await cashOut(t, () => says());
    says = later;
    await pass(5000);
    await pass(10_000);
    assert.match(seen.ended, /no trustline/);
  }
  const slow = await cashOut(t, () => new Promise((done) => setTimeout(done, 9000, NO_TRUSTLINE)));
  for (const ms of [9000, 5000, 9000]) await slow.pass(ms);
  assert.match(slow.seen.ended, /no trustline/);
});

test("a cash-out goes on at once if the account can be paid or the trustline lookup fails, and after ten seconds if only the memo lookup answers", async (t) => {
  // 6 stands for any error but the one for a missing trustline.
  for (const says of [async () => 0, async () => 6, offline]) assert.equal((await cashOut(t, says)).seen.ended, "sent");
  const { seen, pass } = await cashOut(t, silent);
  await pass(9999);
  assert.equal(seen.ended, "");
  await pass(1);
  assert.equal(seen.ended, "sent");
});

test("nothing is sent to a token's own contract, with a session or without its operator", async (t) => {
  const to = StrKey.encodeContract(new Uint8Array(32).fill(2)), hub = StrKey.encodeContract(new Uint8Array(32).fill(3));
  const { seen } = await cashOut(t, async () => 0, { to });
  assert.match(seen.ended, /token's own contract cannot give back/);
  await assert.rejects(leave({ network: NETWORKS.local, hub, operator: 1, tokens: [to] }, { to, payer: Keypair.random() }), /token's own contract cannot give back/);
});

test("only an account's or a contract's address is taken, with a session or without its operator, and a key typed by mistake isn't repeated", async (t) => {
  const hub = StrKey.encodeContract(new Uint8Array(32).fill(3)), secret = Keypair.random().secret();
  const asks = t.mock.method(globalThis, "fetch", async () => { throw new Error("Stellar was asked"); });
  for (const [to, why] of [[new MuxedAccount(new Account(Keypair.random().publicKey(), "1"), "7").accountId(), /start with M .* needs a memo/], [secret, /not the address of an account/], ["GABC", /not the address of an account/], ["", /not the address of an account/]] as const) {
    await assert.rejects(leave({ network: NETWORKS.local, hub, operator: 1, tokens: [] }, { to, payer: Keypair.random() }), (e: Error) => why.test(e.message) && !e.message.includes(secret));
    assert.equal(asks.mock.callCount(), 0);
  }
  asks.mock.restore();
  for (const to of [new MuxedAccount(new Account(Keypair.random().publicKey(), "1"), "7").accountId(), secret]) {
    const { seen } = await cashOut(t, async () => 0, { to });
    assert.match(seen.ended, to === secret ? /not the address of an account/ : /start with M/);
    assert.equal(seen.asked, 0);
  }
  assert.equal((await cashOut(t, async () => 0, { to: StrKey.encodeContract(new Uint8Array(32).fill(4)) })).seen.ended, "sent");
});

test("nothing is sent to an account that no key can move money out of, with a session or without its operator", async (t) => {
  const to = Keypair.random().publicKey(), hub = StrKey.encodeContract(new Uint8Array(32).fill(3)), network = NETWORKS.local;
  for (const [weights, signers, isStuck] of [[[0, 0, 0, 0], [], true], [[1, 0, 2, 0], [], true], [[1, 0, 2, 0], [{ weight: 1 }], false], [[1, 0, 0, 0], [], false]] as const) {
    const account = () => t.mock.method(stellar.Server.prototype, "getLedgerEntries", async (key: xdr.LedgerKey) => (
      { entries: key.type === "account" ? [{ val: { type: "account", account: { thresholds: { toBytes: () => weights }, signers } } }] : [] }));
    account();
    assert.equal(await isLocked(network, to), isStuck);
    if (!isStuck) continue;
    await assert.rejects(leave({ network, hub, operator: 1, tokens: [] }, { to, payer: Keypair.random() }), /account is locked/);
    const { url } = await gateway(t, () => {}, { operator: 3, tokens: [] });
    await assert.rejects((await openFlyby(url)).withdraw({} as Wallet, contract, to, 1n), /account is locked/);
  }
  assert.equal(await isLocked(network, hub), false, "a contract has no keys");
});

test("no trustline is looked for if none is needed or `check` is false, and an account that needs a memo is refused at once", async (t) => {
  const cases: [Parameters<typeof cashOut>[2], RegExp, number][] = [
    [{ to: StrKey.encodeContract(new Uint8Array(32).fill(4)) }, /^sent$/, 0],
    [{ token: Asset.native().contractId(NETWORKS.local.passphrase) }, /^sent$/, 0],
    [{ options: { check: false } }, /^sent$/, 0],
    [{ options: { check: false }, memo: 1 }, /needs a memo/, 0],
    [{ memo: 1 }, /needs a memo/, 1],
  ];
  for (const [given, ended, asked] of cases) {
    const { seen } = await cashOut(t, async () => NO_TRUSTLINE, given);
    assert.match(seen.ended, ended);
    assert.equal(seen.asked, asked);
  }
});

test("who waits for a payout that a call did not make is told so", async (t) => {
  const { url } = await gateway(t, () => {}, { operator: 3, hub: StrKey.encodeContract(new Uint8Array(32).fill(1)), tokens: [{ stellar: "XLM", engine: toBase58(contract) }] });
  const flyby = await openFlyby(url);
  await assert.rejects(flyby.paidOut(contract, { events: [] }, "GNOBODY"), /This call paid GNOBODY nothing/);
});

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

test("a deposit that was approved and ran out is told as that, and nobody is asked for another", async (t) => {
  const [hub, token, from] = [1, 2, 4].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string, string];
  const { url } = await gateway(t, () => {}, { operator: 3, hub, cashOuts: {} });
  const flyby = await openFlyby(url);
  const args = openHub(NETWORKS.local, hub).spec.funcArgsToScVals("deposit", { from, operator: 3, token, player: contract, amount: 100n });
  const payer = Keypair.random();
  const old = new TransactionBuilder(new Account(payer.publicKey(), "1"), { fee: "100", networkPassphrase: NETWORKS.local.passphrase, timebounds: { minTime: 0, maxTime: 1000 } })
    .addOperation(Operation.invokeContractFunction({ contract: hub, function: "deposit", args })).build();
  old.sign(payer);
  const { prototype } = stellar.Server;
  t.mock.method(prototype, "getAccount", async (id: string) => {
    if (id !== payer.publicKey()) throw new Error(`Account not found: ${id}`);
    return new Account(id, "1");
  });
  t.mock.method(prototype, "getLatestLedger", async () => ({ closeTime: "2000" }));
  t.mock.method(prototype, "getTransaction", async () => ({ status: "NOT_FOUND", latestLedgerCloseTime: 2000 }));
  let kept: string | undefined = old.toXdr();
  const who = { address: from, how: "passkey" as const, signer: () => assert.fail("nobody pressed anything") };
  await assert.rejects(bringMore({
    flyby, who, token, me: { address: contract, changed: () => {} }, again: "You can add it again.", sum: async () => 100n, seen: async () => {},
    deposit: { place: "coming", get: () => kept, set: (now) => { kept = now; } },
  }), { message: "The deposit you approved wasn't sent in time, so nothing was taken. You can add it again." });
  assert.equal(kept, undefined);
});

test("a deposit that pays for months of storage is signed and sent once", async (t) => {
  const { done, sent } = await deposit(t, { fee: "65500000" });
  await done;
  assert.deepEqual(sent.map((tx) => tx.fee), ["66500000"]);
});

test("a deposit is not sent if another session runs there once it is approved, or this one is closing", async (t) => {
  for (const [now, why] of [[{ operator: 4 }, /Another session runs here now/], [{ closing: true }, /takes no more deposits/]] as const) {
    t.mock.restoreAll();
    const { done, sent, kept } = await deposit(t, { approve: (says) => Object.assign(says, now) });
    await assert.rejects(done, (e) => e instanceof NotTaken && why.test(e.message));
    assert.deepEqual([kept(), sent], [undefined, []]);
  }
});

test("a deposit from an earlier visit is not sent while the session takes none, and still waited for, as it may be on its way", async (t) => {
  const { done, again, says, sent, keep } = await deposit(t, {});
  await done;
  const [signed] = sent.splice(0);
  keep(signed!.toXdr());
  says.closing = true;
  let ended = false;
  const resumed = again().finally(() => { ended = true; });
  await sleep(2500);
  assert.deepEqual([sent.length, ended], [0, false]);
  says.closing = false;
  await resumed;
  assert.deepEqual(sent.map((tx) => tx.toXdr()), [signed!.toXdr()]);
});

test("two calls that both take long wait on, each for its own receipt", async (t) => {
  const late: (() => void)[] = [];
  let isOld = false;
  t.mock.method(globalThis, "fetch", async (_: string, request?: RequestInit) => {
    const { id, method } = JSON.parse(String(request!.body));
    // Both answers come together, after the time in which a session is taken for the same one.
    if (method === "getTransactionReceipt") await new Promise<void>((done) => late.push(done) === 2 && (isOld = true, late.forEach((go) => go())));
    const says: Record<string, object | null> = {
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getTransactionReceipt", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getTransactionReceipt: null,
    };
    return Response.json({ jsonrpc: "2.0", id, ...(method in says ? { result: says[method] } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  const client = await connect("http://127.0.0.1:1");
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + (isOld ? 5000 : 0));
  const looks = [1, 2].map((byte) => client.getTransactionReceipt({ transactionHash: new Uint8Array(32).fill(byte) as never }));
  assert.deepEqual(await Promise.all(looks), [null, null]);
});

test("a call long after the last one is still one request", async (t) => {
  const asked: string[] = [];
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs: 10 });
    if (String(at).includes("/events")) return new Response(new ReadableStream({ start: (its) => void (stream = its) }));
    const { id, method, params } = JSON.parse(String(request!.body));
    asked.push(method);
    const says: Record<string, () => object> = {
      getVersionInfo: () => ({ implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] }),
      getNetworkInfo: () => ({ networkHash: "1".repeat(32) }),
      getChainTip: () => ({ blockHeight: "1000", blockHash: "1".repeat(32) }),
      sendTransaction: () => {
        const transactionHash = toBase58(hashTransaction(deserializeSignedTransaction(fromHex0x(params.signedTransaction)).tx));
        return { transactionHash, receipt: { transactionHash, blockHeight: "1001", execution: { result: "return", returnData: "0x0100" }, events: [], gasUsed: "1" } };
      },
    };
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method]() } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  const flyby = await openFlyby("http://127.0.0.1:1");
  let heard = () => {};
  const opened = performance.now();
  t.after(flyby.follow({ contracts: [contract], take: () => {}, heard: () => heard() }));
  const wallet = flyby.wallet(new Uint8Array(32).fill(7));
  const send = () => run(wallet, FlybyFeed.v0_1.push.invocation(contract, gas(), { price: 1n, seen: 0n, until: 1n }));
  await send();
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + 11_000);
  // As a page does, it goes on hearing of new blocks meanwhile.
  const block = new Promise<void>((done) => (heard = done));
  stream.enqueue(new TextEncoder().encode(`: at 2000 ${Math.floor(performance.now() - opened)}\n\n`));
  await block;
  asked.length = 0;
  await send();
  assert.deepEqual(asked, ["sendTransaction"]);
});

test("the hash of a call is told before the call is sent, and one whose hash can't be kept is not sent", async (t) => {
  const asked: string[] = [];
  let sent = "";
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs: 10 });
    const { id, method, params } = JSON.parse(String(request!.body));
    asked.push(method);
    const says: Record<string, () => object> = {
      getVersionInfo: () => ({ implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] }),
      getNetworkInfo: () => ({ networkHash: "1".repeat(32) }),
      getChainTip: () => ({ blockHeight: "1000", blockHash: "1".repeat(32) }),
      sendTransaction: () => {
        const transactionHash = sent = toBase58(hashTransaction(deserializeSignedTransaction(fromHex0x(params.signedTransaction)).tx));
        return { transactionHash, receipt: { transactionHash, blockHeight: "1001", execution: { result: "return", returnData: "0x0100" }, events: [], gasUsed: "1" } };
      },
    };
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method]() } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  const wallet = (await openFlyby("http://127.0.0.1:1")).wallet(new Uint8Array(32).fill(7));
  const send = (onSigned: (hash: Uint8Array) => Promise<void>) =>
    wallet.executeAndWait({ invocation: FlybyFeed.v0_1.push.invocation(contract, gas(), { price: 1n, seen: 0n, until: 1n }), gasLimit: gas() }, { onSigned });
  let kept = "";
  const { receipt } = await send(async (hash) => {
    await sleep(20);
    assert.ok(!asked.includes("sendTransaction"));
    kept = toBase58(hash);
  });
  assert.deepEqual([kept, toBase58(receipt.transactionHash)], [sent, sent]);
  asked.length = 0;
  await assert.rejects(send(async () => { throw new Error("no room"); }), (e) => e instanceof NotTaken && /^Nothing was sent: .*no room/.test(e.message));
  assert.ok(!asked.includes("sendTransaction"));
});

test("calls and deployments have as long to arrive however fast a session makes its blocks", async (t) => {
  const until: Record<string, number[]> = {};
  const real = globalThis.fetch;
  let blockMs = 10;
  // The client counts the blocks made since it last heard of one, which on a slow machine are any number.
  for (const clock of [Date, performance]) t.mock.method(clock, "now", ((at) => () => at)(clock.now()));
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
    const call = FlybyFeed.v0_1.push.invocation(contract, gas(), { price: 1n, seen: 0n, until: 1n });
    await run(wallet, call).catch(() => {});
    await run(wallet, call, undefined, 8000).catch(() => {});
    await deploy(wallet, engineCode("flyby_feed"), 0n).catch(() => {});
    const calls = [FlybyFeed.v0_1.push.call({ address: contract, gasLimit: gas(), args: { price: 1n, seen: 0n, until: 1n } })];
    await wallet.executeCallsAndWait({ calls, gasLimit: gas() }).catch(() => {});
  }
  // Three seconds, eight for who waits that long, and one twice, as blocks of 10 ms and of 2.
  assert.deepEqual(until, { 10: [300, 800, 100, 100], 2: [1500, 4000, 500, 500] });
});

test("a call after a rest takes no trip to ask for the newest block, if the page has just heard of one", async (t) => {
  let asked: string[] = [];
  let expiry = 0;
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs: 10 });
    const { id, method, params } = JSON.parse(String(request!.body));
    asked.push(method);
    const says: Record<string, () => object> = {
      getVersionInfo: () => ({ implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] }),
      getNetworkInfo: () => ({ networkHash: "1".repeat(32) }),
      getChainTip: () => ({ blockHeight: "3000", blockHash: "1".repeat(32) }),
      sendTransaction: () => {
        const { tx } = deserializeSignedTransaction(fromHex0x(params.signedTransaction));
        expiry = Number(tx.uniquifier.block_expiry_height);
        const transactionHash = toBase58(hashTransaction(tx) as never);
        return { transactionHash, admission: "accepted", receipt: { transactionHash, blockHeight: "2001", events: [], execution: { result: "return", returnData: "0x" }, gasUsed: "1" } };
      },
    };
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method]!() } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  const flyby = await openFlyby("http://127.0.0.1:1");
  const wallet = flyby.wallet(new Uint8Array(32).fill(7));
  let rested = 0;
  // As after a sleep, which some browsers' `performance.now()` leaves out.
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + rested);
  /** The trips of a call after ten seconds without one, if a block was heard of then, so long after it was asked for. */
  const trips = async (heard?: bigint | number, late = 0, before = () => {}) => {
    rested += 11_000;
    asked = [];
    before();
    if (heard) flyby.saw(heard, Date.now() - late);
    await run(wallet, push);
    return asked;
  };
  assert.deepEqual(await trips(2000n), ["sendTransaction"]);
  assert(expiry >= 2300 && expiry < 2400, `three seconds from the block it heard of, not ${expiry}`);
  assert.deepEqual(await trips(), ["getChainTip", "sendTransaction"]);
  assert.deepEqual(await trips(2500n, 1500), ["sendTransaction"]);
  assert(expiry >= 2950 && expiry < 3050, `and the blocks since it was asked for, not ${expiry}`);
  assert.deepEqual(await trips(2600n, 3200), ["getChainTip", "sendTransaction"], "a call signed for that one would be too late");
  assert(expiry >= 3300, String(expiry));
  assert.deepEqual(await trips(3100), ["sendTransaction"], "a status has it as a number");
  const heard = (block: number, ago: number) => () => flyby.saw(block, Date.now() - ago);
  assert.deepEqual(await trips(3200, 100, heard(3200, 5000)), ["sendTransaction"], "it was still the newest");
  assert.deepEqual(await trips(3301, 3000, heard(3300, 100)), ["sendTransaction"], "a late answer makes it no older");
  assert(expiry >= 3601 && expiry < 3700, String(expiry));
  rested -= 3_600_000;
  assert.deepEqual(await trips(3400), ["sendTransaction"], "the clock was set back");
});

test("a page with a quiet stream takes no trip to ask for the newest block either, unless what it heard was held up", async (t) => {
  let line!: ServerResponse;
  const { url } = await gateway(t, (response) => {
    line = response;
    response.writeHead(200);
    response.write(": ready 1000\n\n");
  });
  const real = globalThis.fetch;
  let [asked, tip, expiry, slow]: [string[], number, number, number] = [[], 0, 0, 0];
  let rested = 0;
  t.mock.method(globalThis, "fetch", (at: string, request?: RequestInit) => {
    if (!String(at).includes("/rpc")) return real(at, request);
    const { id, method, params } = JSON.parse(String(request!.body));
    asked.push(method);
    const says: Record<string, () => object> = {
      getVersionInfo: () => ({ implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] }),
      getNetworkInfo: () => ({ networkHash: "1".repeat(32) }),
      getChainTip: () => ({ blockHeight: String(tip), blockHash: "1".repeat(32) }),
      sendTransaction: () => {
        const { tx } = deserializeSignedTransaction(fromHex0x(params.signedTransaction));
        expiry = Number(tx.uniquifier.block_expiry_height);
        const transactionHash = toBase58(hashTransaction(tx) as never);
        const receipt = { transactionHash, blockHeight: String(tip), events: [], execution: { result: "return", returnData: "0x" }, gasUsed: "1" };
        rested += slow;
        return { transactionHash, admission: "accepted", receipt };
      },
    };
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method]!() } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { document: page });
  t.after(() => void Reflect.deleteProperty(globalThis, "document"));
  const flyby = await openFlyby(url);
  const [now, runs] = [Date.now.bind(Date), performance.now.bind(performance)];
  let setBack = 0;
  t.mock.method(Date, "now", () => now() + rested - setBack);
  t.mock.method(performance, "now", () => runs() + rested);
  let hears = () => {};
  const opened = performance.now();
  const ready = new Promise<void>((done) => (hears = done));
  t.after(flyby.follow({ contracts: [contract], take() {}, heard: () => hears() }));
  await ready;
  const wallet = flyby.wallet(new Uint8Array(32).fill(7));
  /** Whether a call asks for the newest block, eleven seconds and 1100 blocks after the last one and right after the page heard `says`. */
  const asks = async (says: (block: number, after: number) => string) => {
    rested += 11_000;
    tip += 1100;
    const heard = new Promise<void>((done) => (hears = done));
    line.write(`${says(tip, Math.floor(performance.now() - opened))}\n\n`);
    await heard;
    asked = [];
    await run(wallet, push);
    // An engine makes a block each 10 ms, and refuses a call whose last one is past.
    assert(expiry >= tip + 250 && expiry < tip + 400, `${expiry} at block ${tip}`);
    const isTip = asked.includes("getChainTip");
    assert.deepEqual(asked, isTip ? ["getChainTip", "sendTransaction"] : ["sendTransaction"]);
    return isTip;
  };
  tip = 1000;
  assert.equal(await asks((block, after) => `: at ${block} ${after}`), false);
  assert.equal(await asks((block, after) => `: at ${block - 100} ${after - 1000}`), false, "a second late");
  assert.equal(await asks((block, after) => `: at ${block - 500} ${after - 5000}`), true, "five seconds late");
  assert.equal(await asks((block) => `: at ${block - 500}`), true, "a gateway that doesn't say when");
  assert.equal(await asks((block) => event.replace('"block":7', `"block":${block - 500}`).trim()), true, "an event doesn't say either");
  setBack = 5000;
  assert.equal(await asks((block, after) => `: at ${block} ${after}`), false, "a clock that was set back since the stream began");
  setBack = 10_000;
  assert.equal(await asks((block, after) => `: at ${block - 500} ${after - 5000}`), true, "and a line held up for as long");
  assert.equal(await asks((block, after) => `: at ${block} ${after + 700}`), false, "a gateway's clock that runs faster");
  assert.equal(await asks((block, after) => `: at ${block - 500} ${after - 5000 + 700}`), true, "and a line held up");
  slow = 5000;
  assert.equal(await asks((block, after) => `: at ${block} ${after}`), false);
  slow = 0;
  tip += 500;
  asked = [];
  await run(wallet, push);
  assert(asked.includes("getChainTip"), "the receipt was held up");
  assert(expiry >= tip + 250, `${expiry} at block ${tip}`);
  const comesBack = async () => {
    for (page.hidden of [true, false]) page.dispatchEvent(new Event("visibilitychange"));
    await sleep(100);
  };
  asked = [];
  await comesBack();
  assert.deepEqual(asked, [], "gone for a moment");
  rested += 60_000;
  tip += 6000;
  await comesBack();
  assert.deepEqual(asked, ["getChainTip"], "a minute later it asks before there is a tap");
  asked = [];
  await run(wallet, push);
  assert.deepEqual(asked, ["sendTransaction"]);
  assert(expiry >= tip + 250 && expiry < tip + 400, `${expiry} at block ${tip}`);
});

test("a session that took long to open has its newest block asked for before the first call", async (t) => {
  const asked: string[] = [];
  let late = 0;
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + late);
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/status")) {
      late = 3200;
      return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1000, blockMs: 10 });
    }
    const { id, method } = JSON.parse(String(request!.body));
    asked.push(method);
    const says: Record<string, object> = {
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "getTransactionReceipt", "getTransactionStatus", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getChainTip: { blockHeight: "1320", blockHash: "1".repeat(32) },
    };
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method] } : { error: { code: -32602, message: "No", data: { kind: "invalidParams" } } }) });
  });
  await run((await openFlyby("http://127.0.0.1:1")).wallet(new Uint8Array(32).fill(7)), push).catch(() => {});
  assert(asked.includes("getChainTip"), asked.join());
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
