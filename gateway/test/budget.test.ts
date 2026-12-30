// Budget on real chains: apps/budget/agent.ts, run as its page says, finds the budget it was given, spends it within the limits, and
// the rest is with the owner on Stellar. Three programs that pay at once out of one budget spend all of it, and no more, and a fourth that its owner stopped spends none. Needs a local Stellar network; see NETWORKS.local in the SDK. It takes a minute and a half.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Keypair } from "@stellar/stellar-sdk";
import { engineAddress, type Flyby, friendbot, gas, NETWORKS, openFlyby, openHub, readOptions, standIn, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { localStorage } from "../../apps/pretend.ts";
import type { SignedIn } from "../../apps/signin.ts";
import { fund } from "../../apps/storage.ts";
import { Budgets, budget } from "../../apps/budget/src/budget.ts";
import { Owner } from "../../apps/budget/src/owner.ts";
import { PRICE, type Sold } from "../../apps/budget/src/shop.ts";
import { counted } from "./counted.ts";

const net = NETWORKS.local;
const root = join(import.meta.dirname, "../..");
const URL = "http://127.0.0.1:9690";
const [AMOUNT, LIMIT, TIME] = [TOKEN, TOKEN / 10n, 20];

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(100)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("a program outside the page spends the budget it was given, and Stellar pays the owner the rest", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const gateway = spawn("node", [join(root, "gateway/src/main.ts"), "--dir", dir, "--port", "9690"], { stdio: ["ignore", "ignore", "inherit"] });
  const gone = new Promise((done) => gateway.once("exit", done));
  t.after(async () => {
    gateway.kill();
    await gone;
    rmSync(dir, { recursive: true, force: true });
  });
  const flyby: Flyby = await until("the session", () => openFlyby(URL).catch(() => {
    assert.equal(gateway.exitCode, null, "the gateway stopped");
    return undefined;
  }), 180);
  const out = join(dir, "app.json");
  await promisify(execFile)("node", ["deploy.ts", "--gateway", URL, "--dir", join(dir, "app"), "--out", out], { cwd: join(root, "apps/budget") });
  const contracts: { home: string; app: string } = JSON.parse(readFileSync(out, "utf8"));
  const me = new Owner(flyby, contracts);
  await me.start(() => {}, () => {});

  // The shop, and the server of the page that has its answers.
  const page = join(dir, "page");
  const openShop = () => spawn("node", ["shop/main.ts", "--gateway", URL, "--dir", join(dir, "app"), "--page", page], { cwd: join(root, "apps/budget"), stdio: ["ignore", "ignore", "inherit"] });
  let shopkeeper = openShop();
  const file = (name: string) => JSON.parse(readFileSync(join(page, name), "utf8"));
  const server = createServer(({ url }, answer) => {
    const from = join(page, url!);
    if (existsSync(from)) return answer.end(readFileSync(from));
    answer.writeHead(404).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const agent = spawn("node", ["apps/budget/agent.ts", URL, contracts.app, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`], { cwd: root });
  t.after(() => {
    agent.kill();
    shopkeeper.kill();
    server.close();
    server.closeAllConnections();
    for (const kept of ["agent", "open"]) rmSync(join(root, `apps/budget/data/${kept}-${contracts.app}.json`), { force: true });
  });
  let said = "";
  for (const from of [agent.stdout, agent.stderr]) from.on("data", (text) => { said += text; });
  const [, its] = await until("the program's address", async () => /address: (\w+)/.exec(said)).catch((e) => { throw new Error(`${e.message}: ${said}`); });

  // Two owners open one at the same time, and neither is in the other's way.
  const [owner, another] = await Promise.all([0, 1].map(async () => {
    const key = Keypair.random();
    await friendbot(net, key.publicKey());
    return { address: key.publicKey(), how: "wallet", signer: async () => key } as unknown as SignedIn;
  })) as [SignedIn, SignedIn];
  await until("the shop", async () => existsSync(join(page, "shop.json")) && file("shop.json").at > 0);
  const shop = engineAddress(file("shop.json").address);
  const mine = { perMinute: LIMIT, to: shop, agent: engineAddress(its!) };
  const terms = { programs: [mine], time: TIME, total: AMOUNT };
  const program = flyby.wallet(randomBytes(32));
  const [{ session: id }, other] = await Promise.all([me.open(owner, terms), me.open(another, { ...terms, programs: [{ ...mine, agent: program.account.address }] })]);
  const home = new Home({ ...readOptions(net), contractId: contracts.home });
  for (const { address } of [owner, another]) assert.equal((await home.budgets({ owner: address })).result, 1n);

  // Another browser of the owner's finds it on Stellar.
  for (const key of Object.keys(localStorage)) if (key.startsWith("budget-open-")) localStorage.removeItem(key);
  await me.find(owner.address);
  assert.deepEqual([me.place?.id, me.place?.session, me.place?.keys], [0n, id, undefined]);

  await me.fund(id, AMOUNT);
  await assert.rejects(me.fund(id, 1n), /TooMuch/);
  const over = await until("the end", async () => {
    const now = await me.look(id);
    return now?.over && now;
  });
  // The most at once, and what came back in that time.
  assert.ok(over.spent > LIMIT && over.spent <= LIMIT + (LIMIT * BigInt(TIME)) / 60n, `spent ${over.spent}: ${said}`);
  const coin = flyby.status.tokens[0]!;
  assert.deepEqual([await flyby.balance(engineAddress(coin.engine), shop), over.spent % PRICE, over.left], [over.spent, 0n, 0n]);

  // Each payment bought another second, and the program read them all.
  const count = Number(over.spent / PRICE);
  await until("the last answer", async () => new RegExp(`Budget ${id}: all it bought is Bitcoin's price in ${count} seconds`).test(said)).catch((e) => { throw new Error(`${e.message}: ${said}`); });
  const sold: Sold = file(`shop/${contracts.app}/${id}.json`);
  assert.deepEqual([sold.count, sold.paid, new Set(sold.bought.map(({ second }) => second)).size], [count, String(over.spent), count]);

  assert.equal(over.returned, AMOUNT - over.spent);
  assert.equal(await me.returned(id, over), true);
  const hub = openHub(net, flyby.status.hub);
  const app = engineAddress(contracts.app);
  assert.deepEqual(await counted(flyby.client, { stellar: coin.stellar, engine: engineAddress(coin.engine) }, [standIn(owner.address), app]), [AMOUNT - over.spent, 0n]);
  assert.equal((await hub.paid({ operator: flyby.status.operator, token: coin.stellar, player: Buffer.from(standIn(owner.address)), to: owner.address })).result, AMOUNT - over.spent);
  await until("the record", async () => (await home.budget({ owner: owner.address, id: 0n })).result.unwrap().spent === over.spent);
  assert.equal((await home.budget({ owner: owner.address, id: 0n })).result.unwrap().total, AMOUNT);

  // The other's program sends two payments in one transaction, twice, and the shop answers each, also what came while it was away.
  await me.fund(other.session, AMOUNT);
  await fund(flyby, program.account.address);
  const { pay } = Budgets.v0_1;
  for (const order of [1n, 3n]) {
    const calls = [order, order + 1n].map((order) => pay.call({ address: app, gasLimit: gas(), args: { id: other.session, amount: PRICE, order } }));
    await program.executeCallsAndWait({ calls, gasLimit: gas() });
    if (order === 1n) shopkeeper.kill();
  }
  shopkeeper = openShop();
  const theirs = `shop/${contracts.app}/${other.session}.json`;
  // The shop may have stopped before it wrote the first of them.
  await until("their answers", async () => existsSync(join(page, theirs)) && file(theirs).count === 4);
  const has: Sold = file(theirs);
  assert.deepEqual([has.bought.map(({ order }) => order), has.paid, has.missed], [["1", "2", "3", "4"], String(4n * PRICE), undefined]);

  // The other owner ends theirs before its time.
  await me.end(another, other);
  await until("the early end", async () => (await me.look(other.session))?.over);
  await until("its record", async () => (await home.budget({ owner: another.address, id: 0n })).result.unwrap().over);

  // Four programs with one budget, which is less than what two of them may spend at once. Its owner stops one, and the
  // others all pay at the same time until it's gone.
  const total = 15n * PRICE, shared = await me.open(another, { programs: Array.from({ length: 4 }, () => ({ perMinute: LIMIT, to: shop })), time: 600, total });
  await me.fund(shared.session, total);
  const three = await me.programs(shared.session), fourth = three.pop()!;
  await Promise.all([fourth, ...three].map((one) => one.ready()));
  await fourth.pay(shared.session, PRICE, 1n);
  await me.stop(another, shared, fourth.address);
  await until("the stop", async () => (await me.look(shared.session))!.programs[3]!.per_minute === 0n);
  await assert.rejects(fourth.pay(shared.session, PRICE, 2n), /Stopped/);
  // The record that told of it is back on Stellar, or it couldn't be sent again.
  await until("that record", () => me.stop(another, shared, fourth.address).then(() => true, () => false));
  const paid = [0, 0, 0];
  const why = await Promise.all(three.map((one, i) => one.spend(shared.session, PRICE, { now: () => Date.now(), told: { sent: (_id, _order, isPaid) => { if (isPaid) paid[i]!++; } } }).then(() => "", (e: Error) => e.message)));
  assert.ok(why.every((text) => /NotEnough/.test(text)), why.join("; "));
  const spentUp = (await me.look(shared.session))!;
  assert.deepEqual([spentUp.left, spentUp.spent, spentUp.programs.map(({ spent }) => spent)], [0n, total, [...paid, 1].map((count) => BigInt(count) * PRICE)]);
  assert.ok(paid.every((count) => count > 0), String(paid));
  await me.end(another, shared);
  await until("the shared record", async () => (await home.budget({ owner: another.address, id: 1n })).result.unwrap().spent === total);
  assert.equal(await me.broke(shared), false);

  const { FundEvent, OverEvent, PayEvent } = budget.v0_1;
  const spent = await Promise.all(Object.entries({ fund: FundEvent, pay: PayEvent, end: OverEvent }).map(async ([call, event]) => {
    const { events } = await flyby.client.getEvents({ filters: [event.filter({ addresses: [app] })], limit: 1, start: { order: "ascending", anchor: { kind: "atBeginning" } } });
    return `${call} ${(await flyby.client.waitForTransactionReceipt(events[0]!.transactionHash)).gasUsed}`;
  }));
  t.diagnostic(`gas: ${spent.join(", ")}; ${over.spent / PRICE} payments`);
});
