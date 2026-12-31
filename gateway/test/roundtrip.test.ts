// The whole path on real chains: Stellar to the engine and back.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Address, Asset, contract, Keypair, Operation, rpc, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { ERC20, FlybyToken, flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { FlybyRandom, flyby_engine as random_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import type { BridgeEvent } from "../src/bridge.ts";
import {
  blocksIn,
  checkHub,
  checkRandom,
  clientOptions,
  deploy,
  findSession,
  friendbot,
  fund,
  gas,
  NETWORKS,
  openFlyby,
  openHub,
  openRpc,
  openWallet,
  randomSeed,
  readBacking,
  run,
  toEngine,
  TOKEN,
  type Wallet,
} from "@flyby/sdk";
import { claim } from "../../apps/account.ts";
import { localStorage } from "../../apps/pretend.ts";
import { Purse } from "../../apps/purse.ts";
import { Player } from "../../apps/roulette/src/player.ts";
import { engineCode } from "../src/artifacts.ts";
import { goBack, ledgerOf } from "../src/backup.ts";
import { lastIn } from "../src/numbers.ts";
import { accountsIn, channelsOf, startSession, XLM_LOW } from "../src/session.ts";
import { allOf, readEvents } from "../src/tail.ts";
import { uploadCode } from "../src/stellar.ts";
import { load, save } from "../src/text.ts";
import { keysIn, stocked } from "./stocked.ts";
import { whole } from "../src/whole.ts";
import { shows } from "./shows.ts";

const { RandomEvent, RandomRequestEvent } = random_engine.v0_1;
const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const events: BridgeEvent[] = [];
const errors: unknown[] = [];
/** What the sessions send to Stellar with commits and with the faucet's orders, in turn, and those that met another of their account. */
const sent: { hash: string; what: string; source: string }[] = [];
const met: string[] = [];
const failed = new Set<string>();
const under = new Map<string, { hash: string; what: string }>();
/** Friendbot makes no accounts to send commits from, so the owner's does. */
let isAlone = true;
/** How many of the next reads of an account Stellar answers with a 503. */
let refusals = 0;
/** Passes everything on to Stellar, and looks at each of an owner's transactions. */
const watch = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (request.method === "GET") {
    const account = new URL(request.url!, net.friendbot).searchParams.get("addr")!;
    if (isAlone && channelsOf(keysIn(dir).owner).some((key) => key.publicKey() === account)) return void response.writeHead(400).end();
    const { status } = await fetch(`${net.friendbot}?addr=${account}`);
    return void response.writeHead(status).end();
  }
  const body = Buffer.concat(chunks).toString();
  const { method, params } = JSON.parse(body);
  if (refusals && method === "getLedgerEntries" && params.keys.some((key: string) => xdr.LedgerKey.fromXdr(key, "base64").type === "account")) {
    refusals--;
    return void response.writeHead(503).end();
  }
  let tx: { hash: string; what: string; source: string } | undefined;
  const isUnder = () => [...under.values()].some(({ hash }) => hash === params.hash);
  if (method === "sendTransaction") {
    const call = TransactionBuilder.fromXdr(params.transaction, net.passphrase) as Transaction;
    const [op] = call.operations;
    const what = op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract" ? String(op.func.value.functionName) : "";
    if (what === "commit" || what === "deposit") tx = { hash: Buffer.from(call.hash()).toString("hex"), what, source: call.source };
  }
  // Stellar does not answer when it is first asked for one, which must not let the next one go.
  if (method === "getTransaction" && isUnder() && !failed.has(params.hash)) {
    failed.add(params.hash);
    return void response.destroy();
  }
  if (tx) {
    const other = under.get(tx.source);
    if (other && other.hash !== tx.hash) met.push(`${tx.what} while ${other.what} was under way`);
    sent.push(tx);
    under.set(tx.source, tx);
  }
  const answer = await fetch(net.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body }).then((r) => r.text(), () => undefined);
  if (answer === undefined) return void response.destroy();
  const { status } = JSON.parse(answer).result ?? {};
  if (method === "getTransaction" && status !== "NOT_FOUND") for (const [source, { hash }] of under) if (hash === params.hash) under.delete(source);
  if (tx && status !== "PENDING" && status !== "DUPLICATE") under.delete(tx.source);
  response.setHeader("content-type", "application/json").end(answer);
}).listen(9614, "127.0.0.1");
const watched = { ...net, rpcUrl: "http://127.0.0.1:9614", friendbot: "http://127.0.0.1:9614/friendbot" };
const open = (at = dir, more: Partial<Parameters<typeof startSession>[0]> = {}) =>
  (under.clear(), startSession)({ dir: at, stellar: watched, port: 9613, blockMs: 10, report: (e) => events.push(e), onError: (e) => (errors.push(e), console.error(e)), ...more });

const alice = Keypair.random();
const user = alice.publicKey();
const player = Ed25519Signer.fromSeed(randomBytes(32));
let session: Awaited<ReturnType<typeof open>>;
let counter: Counter;
let game: ContractAddress;
let wallet: Wallet;
let since: number;

before(async () => {
  since = (await openRpc(net).getLatestLedger()).sequence;
  [session] = await Promise.all([open(), friendbot(net, alice.publicKey())]);
  const wasmHash = await uploadCode(net, alice, "flyby_counter");
  const hub = session.hub.options.contractId;
  const made = await Counter.deploy({ hub, owner: user }, { ...clientOptions(net, alice), wasmHash });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  counter = new Counter({ ...clientOptions(net, alice), contractId: (await made.signAndSend()).result.options.contractId });
  game = await deploy(session.wallet, engineCode("flyby_counter"), 100n * TOKEN, (at) =>
    EngineCounter.v0_1.initialize.invocation(at, gas(), {
      config: {
        port: session.port,
        home: toEngine(counter.options.contractId),
        tasks: session.tasks,
        random: session.random,
      },
    }),
  );
  wallet = openWallet(session.client, player);
  await fund(session.wallet, wallet.account.address, 10n * TOKEN);
});

after(async () => {
  await session?.stop();
  watch.close();
  rmSync(dir, { recursive: true, force: true });
});

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, seconds = 90) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    let failed = "";
    const value = await (async () => read())().catch((e) => void (failed = `, last error: ${e}`));
    if (value) return value;
    if (Date.now() > end) {
      const seen = JSON.stringify(events.slice(-5), (_, v) => (typeof v === "bigint" ? `${v}` : v));
      throw new Error(`Timed out waiting for ${what}${failed}; last events: ${seen.slice(0, 2000)}`);
    }
    await sleep(100);
  }
}

const onStellar = async () => (await counter.count({ user })).result.unwrap();
const isAway = async () => {
  const key = new Address(user).toScVal().toXdr();
  return (await session.hub.record({ app: counter.options.contractId, key })).result;
};

async function delegate(engineApp: Uint8Array) {
  const chosen = await counter.set_session({ operator: session.operator, engine_app: engineApp });
  await chosen.signAndSend();
  const tx = await counter.delegate({
    user,
    player: wallet.account.address,
  });
  return (await tx.signAndSend()).result.unwrap();
}

async function tap(delegation: bigint, times: number) {
  for (let i = 0; i < times; i++) {
    await run(wallet, EngineCounter.v0_1.increment.invocation(game, gas(), { delegation }));
  }
}

async function arrived(arrival: bigint) {
  const event = await until(`arrival ${arrival}`, () =>
    events.find((e) => e.kind === "arrived" && e.arrival === arrival),
  );
  assert(event.kind === "arrived");
  return event;
}

/** Only what the SDK asks of a gateway here: its status, and the engine behind it. */
async function gateway(t: TestContext, operator = session.operator) {
  const server = createServer(async (req, res) => {
    if (req.url === "/status") {
      const tokens = session.tokens.map((t) => ({ ...t, engine: toBase58(t.engine) }));
      const block = Number((await session.client.getChainTip()).blockHeight);
      return res.end(JSON.stringify({ network: net, hub: session.hub.options.contractId, operator, port: toBase58(session.port), keys: toBase58(session.keys), tokens, block, blockMs: 10, cashOuts: session.cashOuts() }));
    }
    const body = await new Response(req as never).text();
    const answer = await fetch("http://127.0.0.1:9613", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    res.setHeader("content-type", "application/json").end(await answer.text());
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("a record goes in, is played, committed and handed back", async () => {
  const delegation = await delegate(game);
  assert.equal((await arrived(delegation)).refused, undefined);
  await tap(delegation, 5);
  await run(wallet, EngineCounter.v0_1.commit.invocation(game, gas(), { delegation }));
  await until("the commit", async () => (await onStellar()) === 5n);
  assert(await isAway(), "a commit keeps the record in the session");
  await until("the action", async () => (await counter.high_score()).result === 5n);

  await tap(delegation, 2);
  await (await counter.request_undelegation({ user })).signAndSend();
  await until("the hand-back", async () => !(await isAway()));
  assert.equal(await onStellar(), 7n);
});

test("a record no engine contract takes comes straight back", async () => {
  const delegation = await delegate(randomBytes(32));
  assert((await arrived(delegation)).refused);
  await until("the hand-back", async () => !(await isAway()));
  assert.equal(await onStellar(), 7n);
});

test("whoever knows the hub finds the session that holds a record", async (t) => {
  const { hub, operator } = session;
  const on = { network: net, hub: hub.options.contractId };
  const key = new Address(user).toScVal().toXdr();
  const find = () => findSession(on, counter.options.contractId, key);
  // Stellar takes one transaction at a time from an account, and the faucet's orders come from this one too.
  const say = (url: string) => until(`Stellar to take ${url}`, async () => ((await (await hub.set_url({ operator, url })).signAndSend()).result.unwrap(), true));
  assert.equal(await find(), undefined);
  await arrived(await delegate(game));
  await assert.rejects(find(), /has not said where/);
  const [mine, other] = await Promise.all([gateway(t), gateway(t, operator + 1)]);
  await say(`${mine}/`);
  assert.equal((await find())?.url, mine);
  await say(other);
  await assert.rejects(find(), /not the session that was expected/);

  await (await counter.request_undelegation({ user })).signAndSend();
  await until("the hand-back", async () => !(await isAway()));
  assert.equal(await find(), undefined);
});

test("a flood of records, some as large as allowed, all come home unchanged", async () => {
  const wasmHash = await uploadCode(net, alice, "flyby_probe");
  const made = await contract.Client.deploy(null, { ...clientOptions(net, alice), wasmHash });
  const { contractId } = (await made.signAndSend()).result.options;
  const probe: any = await contract.Client.from({ ...clientOptions(net, alice), contractId });
  const hub = session.hub.options.contractId;
  const nowhere = randomBytes(32);
  const hand = async (first: number, count: number, state: Buffer) => {
    const args = { hub, operator: session.operator, engine_app: nowhere, first, count, state };
    const sent = await (await probe.delegate(args)).signAndSend();
    assert.equal(sent.getTransactionResponse?.status, "SUCCESS");
  };
  const large = randomBytes(4096);
  const small = randomBytes(9);
  // Two are as many as one transaction's events have room for.
  for (let i = 0; i < 10; i += 2) await hand(i, 2, large);
  // More than one page of Stellar's events, in quick succession.
  for (let i = 1; i <= 6; i++) await hand(i * 20, 20, small);
  const home = async (number: number) => {
    const { result } = await probe.home({ number });
    return result && Buffer.from(result).toString("hex");
  };
  await until("the last one", () => home(139), 400);
  const numbers = [0, 9, 20, 77, 138];
  const wanted = numbers.map((n) => (n < 10 ? large : small).toString("hex"));
  await until("the rest", async () => (await Promise.all(numbers.map(home))).every(Boolean), 240);
  assert.deepEqual(await Promise.all(numbers.map(home)), wanted);
});

test("tokens go in, move at engine speed, and come out once", async () => {
  const token = session.tokens[0]!;
  const me = wallet.account.address;
  const deposit = await session.hub.deposit(
    { from: user, operator: session.operator, token: token.stellar, player: me, amount: 50n * TOKEN },
    clientOptions(net, alice),
  );
  (await deposit.signAndSend()).result.unwrap();
  const balance = async () => {
    const args = { addr: me };
    return (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: token.engine, args })))
      .value;
  };
  await until("the credit", async () => (await balance()) === 50n * TOKEN);

  const friend = Keypair.random().publicKey();
  await friendbot(net, friend);
  const exit = (amount: bigint) =>
    run(wallet, FlybyToken.v0_1.exit.invocation(token.engine, gas(), { to: toEngine(friend), amount }));
  await exit(20n * TOKEN);
  await exit(5n * TOKEN);
  const paid = async () =>
    (await session.hub.paid({ operator: session.operator, token: token.stellar, player: me, to: friend }))
      .result;
  await until("the cash-out", async () => (await paid()) === 25n * TOKEN);
  assert.equal(await balance(), 25n * TOKEN);
  // The faucet's own comes beside it, and nobody has asked for any.
  const inFaucet = async () =>
    (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: token.engine, args: { addr: session.wallet.account.address } }))).value;
  const stock = await until("the faucet's stock", async () => {
    const { amount } = await stocked({ hub: session.hub.options.contractId, tokens: session.tokens }, dir, since);
    return amount >= XLM_LOW && amount === (await inFaucet()) ? amount : undefined;
  }, 400);
  const pool = (await session.hub.pool({ operator: session.operator, token: token.stellar })).result;
  assert.deepEqual([pool.deposited, pool.paid], [50n * TOKEN + stock, 25n * TOKEN]);
  // With nothing on its way, what Stellar holds is what all accounts have, to the last unit.
  const where = {
    network: net,
    hub: session.hub.options.contractId,
    operator: session.operator,
    tokens: session.tokens.map((t) => ({ ...t, engine: toBase58(t.engine) })),
  };
  const behind = await readBacking(where, session.client);
  assert.deepEqual(behind[0], { symbol: "XLM", held: 25n * TOKEN + stock, owed: 25n * TOKEN + stock });
  assert(behind[1]!.owed > 0n && behind[1]!.held === behind[1]!.owed);

  const over = await session.hub.deposit(
    { from: user, operator: session.operator, token: token.stellar, player: me, amount: 200_000_000_000n * TOKEN },
    clientOptions(net, alice),
  );
  assert.throws(() => checkHub(over), /OverCap/);
  const poor = await session.hub.deposit(
    { from: user, operator: session.operator, token: token.stellar, player: me, amount: 500_000n * TOKEN },
    clientOptions(net, alice),
  );
  assert.throws(() => checkHub(poor), /The token refused: the balance is too low/);
});

test("the faucet's test dollars go back out to Stellar", async () => {
  const dollar = session.tokens.find((t) => t.symbol === "TESTUSD")!;
  await session.giveDollars(wallet.account.address);
  const args = { addr: wallet.account.address };
  await shows(async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: dollar.engine, args }))).value, 1000n * TOKEN);

  // Stellar accounts choose which assets they take.
  const issuer = session.hub.options.publicKey!;
  const asset = new Asset("TESTUSD", issuer);
  assert.equal(asset.contractId(net.passphrase), dollar.stellar);
  const server = new rpc.Server(net.rpcUrl, { allowHttp: true });
  const trust = new TransactionBuilder(await server.getAccount(user), { fee: "10000", networkPassphrase: net.passphrase })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(600)
    .build();
  trust.sign(alice);
  // Without a trustline, or with too little for a new account, it says why it waits, and pays once it can.
  const exit = (engine: ContractAddress, to: string, amount: bigint) => run(wallet, FlybyToken.v0_1.exit.invocation(engine, gas(), { to: toEngine(to), amount }));
  const [xlm, fresh] = [session.tokens[0]!, Keypair.random().publicKey()];
  await exit(dollar.engine, user, 1n);
  await exit(xlm.engine, fresh, TOKEN / 2n);
  await until("the reasons", async () => {
    const { noTrustline, tooLittle } = session.cashOuts();
    return noTrustline === 1 && tooLittle === 1;
  });
  // Under the same name as in the session's list of tokens, and to the last unit.
  assert.deepEqual(session.cashOuts().unpaid, Object.fromEntries(session.tokens.map(({ stellar }) => [stellar, { amount: stellar === dollar.stellar ? "1" : stellar === xlm.stellar ? `${TOKEN / 2n}` : "0" }])));
  await exit(xlm.engine, fresh, TOKEN / 2n);
  const { hash } = await server.sendTransaction(trust);
  assert.equal((await server.pollTransaction(hash)).status, "SUCCESS");

  const amount = 400n * TOKEN;
  await exit(dollar.engine, user, amount - 1n);
  const paid = { operator: session.operator, token: dollar.stellar, player: wallet.account.address, to: user };
  await until("the dollars", async () => (await session.hub.paid(paid)).result === amount);
  await until("the new account", async () => (await session.hub.paid({ ...paid, token: xlm.stellar, to: fresh })).result === TOKEN);
  await until("nobody to be left", async () => session.cashOuts().failed === 0);
});

test("those dollars come back to Roulette, all but what the account offers for sale on Stellar", async (t) => {
  const dollar = session.tokens.find((t) => t.symbol === "TESTUSD")!;
  localStorage.setItem(`roulette-keys-${user}`, JSON.stringify({ stellar: [...randomBytes(32)], engine: [...randomBytes(32)] }));
  assert(claim("roulette", user));
  const flyby = await openFlyby(await gateway(t)), me = new Player(flyby, { app: toBase58(game) });
  const purse = new Purse(flyby, "roulette", me, () => {}, ({ id, isBack }) => isBack && told.push(id)), told: string[] = [], coin = purse.coins.find(({ symbol }) => symbol === "TESTUSD")!;
  assert.equal((await purse.there(coin)).free, 400n * TOKEN);

  const server = new rpc.Server(net.rpcUrl, { allowHttp: true });
  const offer = new TransactionBuilder(await server.getAccount(user), { fee: "10000", networkPassphrase: net.passphrase })
    .addOperation(Operation.manageSellOffer({ selling: new Asset("TESTUSD", session.hub.options.publicKey!), buying: Asset.native(), amount: "100", price: "1000" }))
    .setTimeout(60)
    .build();
  offer.sign(alice);
  assert.equal((await server.pollTransaction((await server.sendTransaction(offer)).hash)).status, "SUCCESS");
  assert.equal((await purse.there(coin)).free, 300n * TOKEN);

  let asked = 0;
  const signer = { address: user, signTransaction: contract.basicNodeSigner(alice, net.passphrase).signTransaction };
  assert.equal(await purse.bring({ address: user, how: "wallet", signer: async () => signer } as never, coin, 300n * TOKEN, { asks: () => void asked++ }), 300n * TOKEN);
  assert.deepEqual([asked, (await me.funds()).held, (await purse.there(coin)).all, purse.coming(coin)], [1, 300n * TOKEN, 0n, 0n]);

  // And out again, by a call that is kept with the last block it can run in.
  await fund(session.wallet, me.address, 10n * TOKEN);
  const before = (await session.hub.paid({ operator: session.operator, token: dollar.stellar, player: me.address, to: user })).result;
  await purse.withdraw(coin, user, 20n * TOKEN);
  const [out] = purse.outs, [call] = out!.calls;
  assert.deepEqual([out!.calls.length, BigInt(call!.until) - BigInt(call!.from), BigInt(out!.total!) - before], [1, blocksIn(300n, flyby.status.blockMs), 20n * TOKEN]);
  await until("Stellar to pay it", async () => !!purse.outs[0]!.isPaid && !!purse.outs[0]!.tx);
  assert.deepEqual([(await me.funds()).held, (await purse.there(coin)).all], [280n * TOKEN, 20n * TOKEN]);
  // Without its answer it is found by its call's hash, and one whose call the session never had is over with the last block that it could run in.
  const lost = { ...out!, total: undefined, isPaid: undefined, tx: undefined };
  purse["keep"](lost);
  assert.equal(await purse["settle"](lost), true);
  assert.equal(purse.outs[0]!.total, out!.total);
  purse.saw(purse.untold);
  // Until then nobody can tell, nothing goes to another address, and the page goes on asking by itself.
  const { blockHeight: tip } = await flyby.client.getChainTip(), held = (await me.funds()).held;
  const never = { ...lost, id: "never", calls: [{ hash: toBase58(randomBytes(32)), from: String(tip), until: String(tip + 2000n) }] };
  purse["keep"](never);
  assert.equal(await purse["settle"](never, 1000), undefined);
  await assert.rejects(purse.withdraw(coin, Keypair.random().publicKey(), TOKEN), /We don't know yet what became of the \$20\.00/);
  assert.equal((await me.funds()).held, held);
  void purse.resume({ address: user, how: "wallet", signer: async () => signer } as never, () => {});
  await until("the call to be over", async () => told.length > 0, 300);
  assert.deepEqual([told, purse.outs.find(({ id }) => id === "never")!.isBack], [["never"], true]);
  // One that the session refused is over at once, long before that block.
  let refused = "";
  await assert.rejects(session.wallet.executeAndWait({ invocation: FlybyToken.v0_1.exit.invocation(coin.engine, gas(), { to: toEngine(user), amount: 10n ** 30n }), gasLimit: gas(200_000_000n) }, { onSigned: (hash) => void (refused = toBase58(hash)) }));
  const no = { ...lost, id: "no", calls: [{ hash: refused, from: call!.from, until: String(BigInt(call!.until) + 10n ** 9n) }] };
  purse["keep"](no);
  assert.deepEqual([await purse["settle"](no), purse.outs.find(({ id }) => id === "no")!.isBack], [false, true]);
});

test("what an approval or a cash-out changed can be read at once", async (t) => {
  const flyby = await openFlyby(await gateway(t));
  const token = session.tokens[0]!.engine;

  // A busy engine shows a block to readers some time after it confirmed it.
  const view = ERC20.v0_1.getBalanceOf.view;
  let behind = 0;
  mock.method(ERC20.v0_1.getBalanceOf, "view", async (call: Parameters<typeof view>[0]) => {
    const now = await view(call);
    return behind-- > 0 ? { ...now, stateBlockHeight: 0n } : now;
  });
  t.after(() => mock.restoreAll());
  const cash = (await flyby.withdraw(wallet, token, user, TOKEN)).receipt;
  await flyby.paidOut(token, cash);
  const paid = { operator: session.operator, token: session.tokens[0]!.stellar, player: wallet.account.address, to: user };
  const { total } = flyby_engine.v0_1.ExitEvent.singleFromReceipt(cash, { address: token }).fields;
  assert.equal((await session.hub.paid(paid)).result, total);
  for (const send of [
    () => flyby.approve(wallet, token, game, 5n),
    () => flyby.withdraw(wallet, token, user, TOKEN),
  ]) {
    behind = 3;
    await send();
    assert(behind < 0, "It came back while readers could not see it yet");
  }
  const { hub } = flyby.status;
  await assert.rejects(flyby.withdraw(wallet, token, hub, 1n), /cannot give back/);

  behind = 3;
  await flyby.balance(token, wallet.account.address, 1n);
  assert(behind < 0, "The balance is from before the block asked for");

  let xdr: string | undefined;
  const kept = { get: () => xdr, set: (now?: string) => void (xdr = now) };
  const to = wallet.account.address;
  const deposit = (amount: bigint) => flyby.deposit(alice, session.tokens[0]!.stellar, to, amount, kept);
  const hash = await deposit(3n);
  assert.equal(await deposit(3n), hash);
  await assert.rejects(deposit(4n), /a different deposit/);
  kept.set();
  assert.notEqual(await deposit(4n), hash);
  const { signTransaction } = contract.basicNodeSigner(alice, net.passphrase);
  const before = await flyby.balance(token, to);
  await flyby.deposit({ address: user, signTransaction }, session.tokens[0]!.stellar, to, 5n);
  await until("the wallet's deposit", async () => (await flyby.balance(token, to)) >= before + 5n);
});

test("a key acts for the account that signed for it, until it is dropped or replaced", async (t) => {
  const flyby = await openFlyby(await gateway(t));
  const [phone, laptop] = [1, 2].map(() => flyby.wallet(randomBytes(32))) as [Wallet, Wallet];
  for (const { account } of [phone, laptop]) await fund(session.wallet, account.address, 10n * TOKEN);
  const whose = (key: Wallet) => flyby.accountOf(game, key.account.address);

  assert.equal(await whose(phone), undefined);
  const now = Date.now;
  // The laptop can take over at once from a phone whose clock is fast.
  Date.now = () => now() + 480_000;
  try {
    await flyby.allowKey(phone, game, alice);
  } finally {
    Date.now = now;
  }
  assert.equal(await whose(phone), user);
  assert.equal(await flyby.accountOf(session.tasks, phone.account.address), undefined);

  await sleep(2000);
  await flyby.allowKey(laptop, game, alice);
  assert.deepEqual(await Promise.all([phone, laptop].map(whose)), [undefined, user]);
  await flyby.dropKey(laptop, game);
  assert.equal(await whose(laptop), undefined);

  const forged = { address: user, signMessage: async () => ({ signedMessage: Buffer.alloc(64, 1).toString("base64") }) };
  await assert.rejects(flyby.allowKey(phone, game, forged), /BadSignature/);
});

test("a restart loses nothing and repeats nothing", async () => {
  const delegation = await delegate(game);
  await arrived(delegation);
  await tap(delegation, 3);
  await run(wallet, EngineCounter.v0_1.commit.invocation(game, gas(), { delegation }));
  await session.stop();
  const seen = events.length;
  // Its files say which chain they are of. Another one's blocks are not theirs, though it is as long.
  const file = join(dir, "session.json");
  const saved = load(file);
  assert.equal(saved.last.hash.length, 32);
  save(file, { ...saved, last: { ...saved.last, hash: saved.last.hash.map((byte: number, i: number) => (i ? byte : byte ^ 1)) } });
  await assert.rejects(open(), /has another block \d+ .* older copy/);
  save(file, saved);
  // From one account until now, and from now on from some of their own.
  const { owner } = keysIn(dir);
  const from = (what: string) => new Set(sent.filter((tx) => tx.what === what).map((tx) => tx.source));
  const alone = Keypair.fromRawEd25519Seed(Buffer.from(owner, "hex")).publicKey();
  assert.deepEqual([from("commit"), from("deposit")], [new Set([alone]), new Set([alone])]);
  const copy = `${dir}-alone`;
  execFileSync("cp", ["-Rp", dir, copy]);
  sent.length = 0;
  isAlone = false;
  session = await open();
  wallet = openWallet(session.client, player);
  await until("the commit", async () => (await onStellar()) === 10n);
  await tap(delegation, 1);
  await run(wallet, EngineCounter.v0_1.commit.invocation(game, gas(), { delegation }));
  await until("the next commit", async () => (await onStellar()) === 11n);
  const channels = channelsOf(owner).map((key) => key.publicKey());
  assert(from("commit").size && [...from("commit")].every((source) => channels.includes(source)));
  const stuck = events.slice(seen).filter((e) => e.kind === "stuck");
  assert.deepEqual(stuck, []);
  await session.stop();
  try {
    // It knows nothing of the accounts that have sent commits since.
    await assert.rejects(open(copy), /for cash-outs or commits/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
  session = await open();
  wallet = openWallet(session.client, player);
});

test("after an earlier version the owner's account sends one commit first, so that version too sees that its copies are old", async () => {
  await (await counter.request_undelegation({ user })).signAndSend();
  await until("the hand-back", async () => !(await isAway()));
  const delegation = await delegate(game);
  await arrived(delegation);
  await session.stop();
  const ledger = ledgerOf(openRpc(net));
  await goBack(dir, ledger);
  const copy = `${dir}-earlier`;
  execFileSync("cp", ["-Rp", dir, copy]);
  sent.length = 0;
  try {
    session = await open();
    wallet = openWallet(session.client, player);
    const start = await onStellar();
    for (const n of [1n, 2n]) {
      await tap(delegation, 1);
      await run(wallet, EngineCounter.v0_1.commit.invocation(game, gas(), { delegation }));
      await until(`commit ${n}`, async () => (await onStellar()) === start + n);
    }
    const [owner] = accountsIn(dir) as [string];
    const from = [...new Map(sent.filter((tx) => tx.what === "commit").map((tx) => [tx.hash, tx.source])).values()];
    assert.equal(from[0], owner);
    assert(!from.slice(1).includes(owner) && from.length > 1);
    // This is all that the earlier version compares.
    assert((await ledger.used([owner])).get(owner)! > lastIn(copy).own[owner]!.number);
    await assert.rejects(goBack(copy, ledger), /the newest folder/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("timers run and dice are rolled, also across a restart", async () => {
  await (await counter.request_undelegation({ user })).signAndSend();
  await until("the hand-back", async () => !(await isAway()));
  const delegation = await delegate(game);
  await arrived(delegation);
  const { count, countEvery, roll } = EngineCounter.v0_1;
  const ask = { client: session.client, address: game, args: { delegation } };
  const read = () => whole(async () => (await count.view(ask)).value);
  const start = await onStellar();
  await shows(read, start);

  await run(wallet, countEvery.invocation(game, gas(), { delegation, ms: 50n, times: 25n }));
  await until("25 ticks", async () => (await read()) === start + 25n);
  await sleep(200);
  assert.equal(await read(), start + 25n);

  await run(wallet, roll.invocation(game, gas(), { delegation, seed: randomSeed() }));
  await until("the die", async () => (await read()) > start + 25n);
  const rolled = (await read()) - start - 25n;
  assert(rolled >= 1n && rolled <= 6n, `rolled ${rolled}`);

  await run(wallet, countEvery.invocation(game, gas(), { delegation, ms: 100n, times: 30n }));
  await session.stop();
  session = await open();
  wallet = openWallet(session.client, player);
  assert((await read()) < start + 25n + rolled + 30n, "the timer was still running");
  await until("30 ticks", async () => (await read()) === start + 25n + rolled + 30n);

  // The key is the same after a restart, and a player's own check agrees with the contract.
  await run(wallet, roll.invocation(game, gas(), { delegation, seed: randomSeed() }));
  await until("another die", async () => (await read()) > start + 25n + rolled + 30n);
  // The engine lists events a moment after their block.
  const { asked, answered } = await until("both answers' events", async () => {
    const { events: drawn } = await readEvents(session.client, allOf([session.random]), 1n);
    const asked = drawn.flatMap((e) => RandomRequestEvent.decode(e.event) ?? []);
    const answered = drawn.flatMap((e) => RandomEvent.decode(e.event) ?? []);
    return answered.length >= 2 ? { asked, answered } : undefined;
  });
  assert.deepEqual([asked.length, answered.length], [2, 2]);
  const { value: key } = await whole(() => FlybyRandom.v0_1.key.view({ client: session.client, address: session.random }));
  assert(await checkRandom(asked[0]!, answered[0]!, key));
  assert(await checkRandom(asked[1]!, answered[1]!, key));
  assert(!(await checkRandom(asked[0]!, answered[1]!, key)));
});

test("a session brought back from an old copy does not start, as it would pay twice", async () => {
  await session.stop();
  const copy = `${dir}-copy`;
  execFileSync("cp", ["-Rp", dir, copy]);
  try {
    session = await open();
    wallet = openWallet(session.client, player);
    const [token] = session.tokens;
    const paid = { operator: session.operator, token: token!.stellar, player: wallet.account.address, to: user };
    const before = (await session.hub.paid(paid)).result;
    await run(wallet, FlybyToken.v0_1.exit.invocation(token!.engine, gas(), { to: toEngine(user), amount: 1n }));
    await until("the cash-out", async () => (await session.hub.paid(paid)).result === before + 1n);
    await session.stop();
    // In the copy the token is still there, to be cashed out again to someone else.
    await assert.rejects(open(copy), /another copy/);
    session = await open();
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("a new session starts with the keys of an old one", async () => {
  await session.stop();
  const next = join(dir, "next");
  mkdirSync(next, { mode: 0o700 });
  for (const file of ["keys.json", "numbers.json"]) execFileSync("cp", ["-p", join(dir, file), next]);
  session = await open(next);
  await session.stop();
  session = await open(next);
});

/** Of XLM: what the hub holds and may hold. */
const xlmPool = async () => {
  const { cap, deposited, paid } = (await session.hub.pool({ operator: session.operator, token: session.tokens[0]!.stellar })).result;
  return { cap, held: deposited - paid };
};
const giveAway = async (amount: bigint) => assert.equal(await session.giveXlm(randomBytes(32) as Uint8Array as ContractAddress, amount * TOKEN), true);

test("a session from before may hold more XLM from its next start, and one with a limit of its own keeps it, with room for its users", async () => {
  const next = join(dir, "next");
  const token = session.tokens[0]!.stellar;
  const limit = async (cap: bigint, isOld = false) => {
    // The faucet orders from this account too, and `watch` drops the first question about an order, which can be this call's.
    await until("Stellar to take the limit", async () => ((await (await session.hub.set_cap({ operator: session.operator, token, cap })).signAndSend()).result.unwrap(), true));
    await session.stop();
    const file = join(next, "session.json");
    if (isOld) save(file, { ...load(file), raised: undefined });
    session = await open(next);
    return (await xlmPool()).cap;
  };
  await until("the faucet's stock", async () => (await xlmPool()).held >= XLM_LOW, 400);
  assert.equal(await limit(1_000_000n * TOKEN, true), 100_000_000_000n * TOKEN);
  // From then on it is one that the operator chose.
  assert.equal(await limit(1_000_000n * TOKEN), 1_000_000n * TOKEN);
  const own = 2n * (await xlmPool()).held;
  await assert.rejects(open(next, { caps: new Map([["EUR", own]]) }), /no EUR/);
  await session.stop();
  session = await open(next, { caps: new Map([["XLM", own]]) });
  assert.equal((await xlmPool()).cap, own);
  await session.stop();
  session = await open(next);
  assert.equal((await xlmPool()).cap, own);
  const { held } = await xlmPool();
  await giveAway(60_000n);
  // Long enough for an order, which would take from the half that is left for deposits.
  await sleep(20_000);
  assert.equal((await xlmPool()).held, held);
  const args = { from: user, operator: session.operator, token, player: wallet.account.address, amount: 5000n * TOKEN };
  (await (await session.hub.deposit(args, clientOptions(net, alice))).signAndSend()).result.unwrap();
});

/** A friendbot that never answers. */
async function silent(t: TestContext) {
  const server = createServer(() => {}).listen(0, "127.0.0.1");
  t.after(() => void (server.closeAllConnections(), server.close()));
  await once(server, "listening");
  return { ...watched, friendbot: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("a session that people use already does not wait for the faucet's stock", async (t) => {
  await session.stop();
  const start = Date.now();
  session = await open(join(dir, "next"), { stellar: await silent(t), caps: new Map([["XLM", 1_000_000n * TOKEN]]) });
  assert(Date.now() - start < 45_000, `${Date.now() - start} ms`);
});

test("a friendbot that made the account but did not say so has made it", async (t) => {
  const quiet = await silent(t);
  const real = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", () => real.call(AbortSignal, 50));
  await friendbot(quiet, user);
  await assert.rejects(friendbot(quiet, Keypair.random().publicKey()), /did not answer/);
});

test("after a transaction with the owner's key from outside, the session goes on once its operator says so", async () => {
  const next = join(dir, "next");
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(keysIn(next).owner, "hex"));
  const { operator } = session;
  const outside = openHub(net, session.hub.options.contractId, owner);
  const url = async (hub: typeof outside, url: string) => (await (await hub.set_url({ operator, url })).signAndSend()).result.unwrap();
  // Stellar takes one transaction at a time from an account, and one that the session sent just before it stopped may still wait there.
  const fromOutside = (to: string) => until(`Stellar to take ${to}`, async () => (await url(outside, to), true));
  const told = async (work: Promise<unknown>) => {
    const why = String(await work.then(() => "", (e) => e));
    return BigInt(/--take-over (\d+)/.exec(why)?.[1] ?? assert.fail(why));
  };
  // Nothing of the session's own may take the number meanwhile.
  await session.stop();
  await fromOutside("http://one");
  const takeOver = await told(open(next));
  session = await open(next, { takeOver });
  await until("Stellar to take http://two", async () => (await url(session.hub, "http://two"), true));
  await session.stop();
  await fromOutside("http://three");
  assert((await told(open(next, { takeOver }))) > takeOver, "it does not cover the next time");
  session = await open(next, { takeOver: await told(open(next)) });
  await until("Stellar to take http://four", async () => (await url(session.hub, "http://four"), true));
  assert.equal((await session.hub.url({ operator })).result, "http://four");
});

test("a session that closes takes no deposits, and still pays out", async () => {
  const [token] = session.tokens;
  const deposit = () => session.hub.deposit(
    { from: user, operator: session.operator, token: token!.stellar, player: wallet.account.address, amount: 2n * TOKEN },
    clientOptions(net, alice),
  );
  const balance = async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: token!.engine, args: { addr: wallet.account.address } }))).value;
  await until("the deposit before", async () => (await balance()) === 5000n * TOKEN);
  (await (await deposit()).signAndSend()).result.unwrap();
  // So that the faucet would order more.
  await giveAway(60_000n);
  await session.stop();
  errors.length = 0;
  session = await open(join(dir, "next"), { closing: true });
  const late = await deposit();
  assert.throws(() => checkHub(late), /OverCap/);
  wallet = openWallet(session.client, player);
  await until("the deposit", async () => (await balance()) === 5002n * TOKEN);
  // The faucet has run low, and knows that no more may come.
  assert((await xlmPool()).cap === 0n && !errors.some((e) => String(e).includes("Error(Contract, #4)")), String(errors));
  await fund(session.wallet, wallet.account.address, 10n * TOKEN);
  await run(wallet, FlybyToken.v0_1.exit.invocation(token!.engine, gas(), { to: toEngine(user), amount: 2n * TOKEN }));
  const paid = { operator: session.operator, token: token!.stellar, player: wallet.account.address, to: user };
  await until("the cash-out", async () => (await session.hub.paid(paid)).result === 2n * TOKEN);
  // Nobody has to say it again.
  assert.equal(session.closing, true);
  await session.stop();
  errors.length = 0;
  session = await open(join(dir, "next"));
  assert.equal(session.closing, true);
  assert.equal((await xlmPool()).cap, 0n);
  // Its log doesn't ask for the limit that would let deposits in again.
  assert(!errors.some((e) => String(e).includes("The faucet brings no")), String(errors));
  const again = async (xlm: bigint) => {
    await session.stop();
    session = await open(join(dir, "next"), { caps: new Map([["XLM", xlm * TOKEN], ["TESTUSD", 0n]]) });
    return [session.closing, (await xlmPool()).cap];
  };
  const reopened = () => events.flatMap((e) => (e.kind === "note" ? [e.why.replace(/.*: /, "")] : []));
  assert.deepEqual(reopened(), []);
  assert.deepEqual(await again(5n), [false, 5n * TOKEN]);
  assert.deepEqual(reopened(), ["the hub may now hold 5 XLM and 0 TESTUSD for it"]);
  // Without deposits, but not about to end.
  assert.deepEqual(await again(0n), [false, 0n]);
  assert.equal(reopened().length, 1);
});

test("a session doesn't start where its hub isn't there, and says so", async () => {
  await session.stop();
  const next = join(dir, "next");
  const file = join(next, "session.json");
  const was = load(file) as object;
  save(file, { ...was, hub: StrKey.encodeContract(randomBytes(32)) });
  await assert.rejects(open(next), /has no contract C.* Keep /);
  save(file, was);
  session = await open(next);
});

test("a session starts although Stellar fails to answer once when its account is read", async () => {
  await session.stop();
  errors.length = 0;
  refusals = 1;
  session = await open(join(dir, "next"));
  assert.equal(refusals, 0);
  // The library says so of any failure.
  const [first] = errors as Error[];
  assert.match(`${first?.message} ${first?.cause}`, /does not answer; trying again .*Account not found/);
});

test("the faucet is filled with the least limits it takes, and says so when it brings nothing with less", async () => {
  await session.stop();
  // All that came before did both, often at the same time.
  assert.deepEqual(met, []);
  const at = join(dir, "least");
  const limits = (xlm: bigint, dollars: bigint) => ({ caps: new Map([["XLM", xlm * TOKEN], ["TESTUSD", dollars * TOKEN]]) });
  const inFaucet = (i: number) => whole(() =>
    ERC20.v0_1.getBalanceOf.view({ client: session.client, address: session.tokens[i]!.engine, args: { addr: session.wallet.account.address } })).then(({ value }) => value);
  const none = () => errors.map((e) => /The faucet brings no (\w+):.* (\d+) or more/.exec(String(e))?.slice(1).join(" ")).filter(Boolean);
  errors.length = 0;
  session = await open(at, limits(36_000n, 2_000_000n));
  await until("both stocks", async () => (await inFaucet(0)) === 18_000n * TOKEN && (await inFaucet(1)) === 1_000_000n * TOKEN);
  assert.deepEqual(none(), []);
  // Half of the limit is used up, which is told once the faucet runs low, and once.
  const isTold = () => errors.filter((e) => String(e).includes("The faucet brings no more XLM")).length;
  await giveAway(1000n);
  await sleep(5000);
  assert.equal(isTold(), 0);
  await giveAway(5000n);
  await until("the operator to hear of it", () => isTold() > 0, 100);
  assert.equal(isTold(), 1);
  await session.stop();
  session = await open(at, limits(35_999n, 1_999_999n));
  assert.deepEqual(none().sort(), ["TESTUSD 2000000", "XLM 36000"]);
});
