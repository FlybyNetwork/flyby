// The SDK against a gateway that misbehaves, or a browser that lacks something.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account, Address, Keypair, nativeToScVal, rpc as stellar, SorobanDataBuilder, StrKey, xdr } from "@stellar/stellar-sdk";
import { NETWORKS, NoAnswer, openFlyby, run, until, type Wallet } from "@flyby/sdk";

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

async function gateway(t: TestContext, events: (response: ServerResponse) => void, says: { operator: number; closing?: boolean; hub?: string; cashOuts?: object } = { operator: 3 }) {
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

test("a deposit is not signed if the Stellar server asks for more than it", async (t) => {
  const [hub, token, thief] = [1, 2, 3].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string, string];
  const { url } = await gateway(t, () => {}, { operator: 3, hub, cashOuts: {} });
  const flyby = await openFlyby(url);
  const key = Keypair.random();
  const stolen = new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(token).toScAddress(),
    functionName: "transfer",
    args: [Address.fromString(key.publicKey()).toScVal(), Address.fromString(thief).toScVal(), nativeToScVal(100n, { type: "i128" })],
  });
  const auth = [new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(stolen), subInvocations: [],
    }),
  })];
  const { prototype } = stellar.Server;
  t.mock.method(prototype, "getAccount", async (id: string) => new Account(id, "1"));
  t.mock.method(prototype, "getLatestLedger", async () => ({ closeTime: "0" }));
  t.mock.method(prototype, "simulateTransaction", async () => ({
    _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "1",
    transactionData: new SorobanDataBuilder(), result: { auth, retval: nativeToScVal(1n, { type: "u64" }) },
  }));
  const { mock: sent } = t.mock.method(prototype, "sendTransaction", async () => ({ status: "PENDING" }));
  let kept: string | undefined;
  const deposit = flyby.deposit(key, token, contract, 100n, { get: () => kept, set: (tx) => { kept = tx; } });
  await assert.rejects(deposit, /asks for more than this deposit/);
  assert.deepEqual([kept, sent.callCount()], [undefined, 0]);
});
