// Budget on real chains: apps/budget/agent.ts, run as its page says, finds the budget it was given, spends it within the limits, and
// the rest is with the owner on Stellar. Needs a local Stellar network; see NETWORKS.local in the SDK. It takes a minute.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { clientOptions, deploy, engineAddress, friendbot, fund, gas, NETWORKS, openFlyby, openHub, run, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import "../../apps/pretend.ts";
import { Budgets, budget as events } from "../../apps/budget/src/budget.ts";
import { Owner } from "../../apps/budget/src/owner.ts";
import { PRICE } from "../../apps/budget/src/shop.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "./whole.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const [AMOUNT, LIMIT] = [TOKEN, TOKEN / 10n];
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9687, blockMs: 10, report: () => {}, onError: console.error });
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

test("a program outside the page spends the budget it was given, and Stellar pays the owner the rest", async (t) => {
  const { client, wallet } = session;
  const token = session.tokens.find(({ symbol }) => symbol === "XLM")!;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_budget") });
  const home = (await made.signAndSend()).result;
  const { initialize, budget: read, fund: put } = Budgets.v0_1;
  const app = await deploy(wallet, engineCode("budget"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: token.engine } }));
  await (await home.set_session({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();

  const agent = spawn(process.execPath, ["apps/budget/agent.ts", "http://127.0.0.1:9687", toBase58(app)], { cwd: new URL("../..", import.meta.url).pathname });
  t.after(() => agent.kill());
  let said = "";
  for (const from of [agent.stdout, agent.stderr]) from.on("data", (text) => { said += text; });
  const [, its] = await until("the program's address", async () => /address: (\w+)/.exec(said)).catch((e) => { throw new Error(`${e.message}: ${said}`); });

  // Two owners open one at the same time, and neither is in the other's way.
  const another = Keypair.random();
  await friendbot(net, another.publicKey());
  const shop = new Uint8Array(32).fill(7) as ContractAddress, from = wallet.account.address;
  const open = async (who: Keypair) => {
    const as = new Home({ ...clientOptions(net, who), contractId: home.options.contractId });
    const terms = { owner: who.publicKey(), agent: Buffer.from(engineAddress(its!)), to: Buffer.from(shop), per_minute: LIMIT, time: 20n, from: Buffer.from(from) };
    return as.open(terms);
  };
  const [mine, theirs] = await Promise.all([open(owner), open(another)]);
  const ids = await Promise.all([mine, theirs].map(async (tx) => (await tx.signAndSend()).result.unwrap()));
  assert.deepEqual(ids, [0n, 0n]);
  const { session: id } = (await home.budget({ owner: owner.publicKey(), id: 0n })).result.unwrap();

  // Another browser of the owner's finds it on Stellar.
  const me = new Owner(await openFlyby("http://127.0.0.1:9687", { background: true }), { home: home.options.contractId, app: toBase58(app) });
  await me.find(owner.publicKey());
  assert.deepEqual([me.place?.id, me.place?.session, me.program], [0n, id, undefined]);

  const at = { client, address: app, args: { id } };
  await until("the budget", async () => (await whole(() => read.view(at))).value);
  await fund(wallet, wallet.account.address, 20n * TOKEN).catch(() => {});
  await until("XLM", async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: token.engine, args: { addr: from } }))).value >= AMOUNT || (await session.giveXlm(from, AMOUNT).catch(() => {}), false));
  await run(wallet, ERC20.v0_1.adjustAllowance.invocation(token.engine, gas(), { spender: app, difference: AMOUNT }));
  const spent: Record<string, bigint> = {};
  spent.fund = (await run(wallet, put.invocation(app, gas(), { id, amount: AMOUNT }), put)).receipt.gasUsed;

  const over = await until("the end", async () => {
    const now = (await whole(() => read.view(at))).value;
    return now?.over && now;
  });
  // The most at once, and what came back in 20 seconds.
  assert.ok(over.spent >= LIMIT && over.spent <= LIMIT + (LIMIT * 20n) / 60n, `spent ${over.spent}; ${said}`);
  const paid = (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: token.engine, args: { addr: shop } }))).value;
  assert.deepEqual([paid, over.spent % PRICE, over.left], [over.spent, 0n, 0n]);
  const { events: [pay] } = await client.getEvents({ filters: [events.v0_1.PayEvent.filter({ addresses: [app] })], limit: 1, start: { order: "ascending", anchor: { kind: "atBeginning" } } });
  spent.pay = (await client.waitForTransactionReceipt(pay!.transactionHash)).gasUsed;
  const { events: [end] } = await client.getEvents({ filters: [events.v0_1.OverEvent.filter({ addresses: [app], topics: { budget: id } })], limit: 1, start: { order: "ascending", anchor: { kind: "atBeginning" } } });
  spent.end = (await client.waitForTransactionReceipt(end!.transactionHash)).gasUsed;

  await me.returned(id);
  const hub = openHub(net, session.hub.options.contractId);
  assert.equal((await hub.paid({ operator: session.operator, token: token.stellar, player: Buffer.from(app), to: owner.publicKey() })).result, AMOUNT - over.spent);
  await until("the record", async () => (await home.budget({ owner: owner.publicKey(), id: 0n })).result.unwrap().spent === over.spent);
  t.diagnostic(`gas: ${Object.entries(spent).map(([call, used]) => `${call} ${used}`).join(", ")}; ${over.spent / PRICE} payments`);
});
