// Stream on real chains: two payers open one at the same time, one is ended on Stellar and one by its timer, both while they are
// paused, and Stellar has what was earned. Needs a local Stellar network; see NETWORKS.local in the SDK. It takes a minute.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { clientOptions, deploy, friendbot, fund as gasFor, gas, NETWORKS, openFlyby, openHub, run, standIn, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import "../../apps/pretend.ts";
import { Payer } from "../../apps/stream/src/payer.ts";
import { Streams } from "../../apps/stream/src/stream.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { counted } from "./counted.ts";
import { shows } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const [RATE, SECONDS] = [TOKEN / 2n, 30n];
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9688, blockMs: 10, report: () => {}, onError: console.error });
});
after(async () => {
  await session?.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(100)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("two streams opened at once pay for the time they were not paused, and Stellar has the same sums", async (t) => {
  const { client, wallet, hub, operator } = session;
  const token = session.tokens.find(({ symbol }) => symbol === "XLM")!;
  const [one, two, worker] = [Keypair.random(), Keypair.random(), Keypair.random()];
  await Promise.all([one, two, worker].map((who) => friendbot(net, who.publicKey())));
  const made = await Home.deploy({ hub: hub.options.contractId, owner: one.publicKey() }, { ...clientOptions(net, one), wasmHash: await uploadCode(net, one, "flyby_stream") });
  const home = (await made.signAndSend()).result;
  const { initialize, stream: read, fund, pause, collect } = Streams.v0_1;
  const app = await deploy(wallet, engineCode("stream"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: token.engine } }));
  await (await home.set_session({ operator, engine_app: Buffer.from(app) })).signAndSend();

  // Both are ready before either is sent, as when two people press at the same moment.
  const from = wallet.account.address;
  const as = (who: Keypair) => new Home({ ...clientOptions(net, who), contractId: home.options.contractId });
  const ready = await Promise.all([one, two].map((who) =>
    as(who).open({ payer: who.publicKey(), to: worker.publicKey(), per_second: RATE, time: SECONDS, from: Buffer.from(from) })));
  assert.deepEqual(await Promise.all(ready.map(async (tx) => (await tx.signAndSend()).result.unwrap())), [0n, 0n]);

  // As much of a gateway as a page needs to read the session.
  const status = { block: 0, operator, hub: hub.options.contractId, network: net, tokens: [{ symbol: "XLM", stellar: token.stellar, engine: toBase58(token.engine) }], feeds: [] };
  const gateway = createServer(async (request, response) => {
    if (request.url === "/status") return void response.end(JSON.stringify(status));
    const body = await new Response(request as never).text();
    const answer = await fetch("http://127.0.0.1:9688/", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    response.end(await answer.text());
  }).listen(9689, "127.0.0.1");
  t.after(() => gateway.close());
  // Another browser of the first payer's finds theirs on Stellar.
  const me = new Payer(await openFlyby("http://127.0.0.1:9689", { background: true }), { home: home.options.contractId, app: toBase58(app) });
  await until("the session to have it", async () => !(await me.find(one.publicKey())));
  const first = me.place!.session;
  await until("the session to have it", async () => !(await me.find(two.publicKey())));
  const second = me.place!.session;
  assert.notEqual(first, second);

  const look = async (id: bigint) => (await whole(() => read.view({ client, address: app, args: { id } }))).value;
  await until("both streams", async () => (await look(first)) && (await look(second)));
  await gasFor(wallet, from, 20n * TOKEN).catch(() => {});
  const all = RATE * SECONDS;
  await until("XLM", async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: token.engine, args: { addr: from } }))).value >= 2n * all || (await session.giveXlm(from, 2n * all).catch(() => {}), false));
  await run(wallet, ERC20.v0_1.adjustAllowance.invocation(token.engine, gas(), { spender: app, difference: 2n * all }));
  const used: Record<string, bigint> = {};
  /** When it was sent and when it was done. Its block is from in between. */
  const call = async (name: string, invocation: Parameters<typeof run>[1], method: Parameters<typeof run>[2]) => {
    const sent = Date.now();
    used[name] = (await run(wallet, invocation, method)).receipt.gasUsed;
    return [sent, Date.now()] as const;
  };
  // On a slow machine the calls themselves take a while, so what is due goes by when they ran.
  const isFor = (paid: bigint, [sent, done]: readonly [number, number], [sentNext, doneNext]: readonly [number, number]) =>
    assert.ok(paid >= (RATE * BigInt(sentNext - done - 100)) / 1000n && paid <= (RATE * BigInt(doneNext - sent + 100)) / 1000n, `${paid} for ${sentNext - done} to ${doneNext - sent} ms`);
  const stop = (id: bigint, paused: boolean) => call(paused ? "pause" : "go on", pause.invocation(app, gas(), { id, paused }), pause);
  const [funded, fundedToo] = [await call("fund", fund.invocation(app, gas(), { id: first, amount: all }), fund), await call("fund", fund.invocation(app, gas(), { id: second, amount: all }), fund)];

  await sleep(2000);
  const [stopped, stoppedToo] = [await stop(first, true), await stop(second, true)];
  const paused = await until("the pause", async () => { const now = (await look(first))!; return now.owed > 0n && now; });
  isFor(paused.owed, funded, stopped);
  await sleep(1500);
  await stop(first, true);
  // What was earned before the pause can go out during it, and is all there is.
  await call("collect", collect.invocation(app, gas(), { id: first }), collect);
  await shows(async () => { const { paid, owed } = (await look(first))!; return [paid, owed]; }, [paused.owed, 0n]);
  // It is the worker's from then on, whether Stellar has paid it yet or not, and none of it the contract's.
  const [theirs, ofApp] = await counted(client, token, [standIn(worker.publicKey()), app]);
  assert.deepEqual([theirs! >= paused.owed, ofApp], [true, 0n]);
  await me.landed(first, worker.publicKey(), () => {});
  const sent = async (to: Keypair) => (await openHub(net, hub.options.contractId).paid({ operator, token: token.stellar, player: Buffer.from(standIn(to.publicKey())), to: to.publicKey() })).result;
  assert.equal(await sent(worker), paused.owed);
  const wentOn = await stop(first, false);
  await sleep(1000);
  const stoppedAgain = await stop(first, true);

  // The first is ended on Stellar, which takes seconds that nobody is paid for. The second runs out of time.
  (await (await as(one).end({ payer: one.publicKey(), id: 0n })).signAndSend()).result.unwrap();
  const [ended, ranOut] = await Promise.all([first, second].map((id) => until("the end", async () => {
    const now = await look(id);
    return now?.over && now;
  })));
  isFor(ended!.paid - paused.owed, wentOn, stoppedAgain);
  isFor(ranOut!.paid, fundedToo, stoppedToo);
  await Promise.all([first, second].map((id) => me.landed(id, worker.publicKey(), () => {})));
  assert.equal(await sent(worker), ended!.paid + ranOut!.paid);
  assert.deepEqual(await counted(client, token, [...[worker, one, two].map((who) => standIn(who.publicKey())), app]),
    [ended!.paid + ranOut!.paid, all - ended!.paid, all - ranOut!.paid, 0n]);
  // Stellar counts both together, and each still knows its own.
  const left: bigint[] = [];
  for (const id of [first, second]) await me.landed(id, worker.publicKey(), (amount) => void left.push(amount));
  assert.deepEqual(left, [0n, 0n]);
  for (const [who, { paid }] of [[one, ended!], [two, ranOut!]] as const) {
    await until("what was not earned", async () => (await sent(who)) === all - paid);
    await until("the record", async () => {
      const { over, earned } = (await home.stream({ payer: who.publicKey(), id: 0n })).result.unwrap();
      return over && earned === paid;
    });
  }
  t.diagnostic(`gas: ${Object.entries(used).map(([name, gas]) => `${name} ${gas}`).join(", ")}`);
});
