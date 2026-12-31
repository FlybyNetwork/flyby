// What must hold whatever becomes of the page or of an answer: one press moves money once, nothing is called paid before the hub has
// paid it, and nothing is called failed while it may still arrive.

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { after, beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Contract, Keypair, nativeToScVal, rpc, Account as Source, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import { address, type Exits, exiting, localStorage, replaced, session, signer, Store } from "./pretend.ts";
import type { Call } from "./account.ts";
import type { Out } from "./purse.ts";
import { Told } from "./money.ts";
import { ENOUGH } from "./storage.ts";
import type { SignedIn } from "./signin.ts";
import { WalletError } from "./wallet.ts";

const { NoAnswer, NotTaken, TOKEN } = sdk;
/** A call from block 1 that could run up to 301, and that the session knows nothing of if no exit has its hash. */
const called = (n = 99) => [{ hash: toBase58(address(n)), from: "1", until: "301" }];
const XLM = StrKey.encodeContract(Buffer.alloc(32, 8)), DOLLARS = StrKey.encodeContract(Buffer.alloc(32, 9));
/** What Stellar has: how much of each player's cash-outs it has paid, and what the account holds. */
const stellar = { paid: 0n, offered: 0n, asked: [] as number[], tokens: [] as string[], isDown: false, there: 990n * TOKEN, more: undefined as object | undefined,
  /** Whether the operator is closed for good, and what the hub still counts for the player. */
  closed: false, due: 0n,
  /** The same for one player alone, by their address in hex. */
  dues: {} as Record<string, bigint>,
  wait: undefined as undefined | (() => Promise<void>),
  /** Whether its hub can be left, and how often an account there was looked at. */
  canLeave: false, lacks: "HostError: Error(WasmVm, MissingValue)", looks: 0 };
const openHub = () => ({ paid: async ({ operator, token }: { operator: number; token: string }) => {
  stellar.asked.push(operator);
  stellar.tokens.push(token);
  if (stellar.isDown) throw new Error("no answer");
  return { result: stellar.paid };
}, standing: async () => { await stellar.wait?.(); if (stellar.isDown) throw new Error("no answer"); return { simulation: stellar.canLeave ? {} : { error: stellar.lacks }, result: { closed: stellar.closed } }; },
account: async ({ player }: { player: Uint8Array }) => (stellar.looks++, { result: { deposited: 90n * TOKEN + (stellar.dues[Buffer.from(player).toString("hex")] ?? stellar.due), result: -80n * TOKEN, paid: 10n * TOKEN } }) });
/** What leaving counts, over the same hub. */
mock.module("../sdk/src/stellar.ts", { namedExports: { ...await import("../sdk/src/stellar.ts"), openHub } });
const { dueTo } = await import(`../sdk/src/leave.ts${"?here"}`) as typeof sdk;
mock.module("@flyby/sdk", { namedExports: { ...sdk, openHub, dueTo } });
const { inTime, tied } = await import("./trust.ts");
mock.module("./trust.ts", { namedExports: {
  inTime, tied,
  isXlm: (_net: unknown, token: string) => token === XLM,
  heldThere: async () => {
    if (stellar.isDown) throw new Error("429");
    return stellar.there;
  },
  // The balance is with what is offered for sale, and `heldThere` without.
  entryOf: async () => ({ balance: stellar.there + stellar.offered, numSubEntries: 1, ext: stellar.more ? { type: "v1", v1: { liabilities: { selling: stellar.offered }, ext: { type: "v2", v2: stellar.more } } } : { type: "v0" } }),
} });
// It would ask for names for as long as the test runs.
mock.module("./names.ts", { namedExports: { ...await import("./names.ts"), playAs() {} } });
const { isOld, isUnknown, NoWord, Purse } = await import("./purse.ts");
const { Account, inTurn, keys } = await import("./account.ts");

const [me, friend] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const who: SignedIn = { address: me, how: "wallet", signer: async () => signer(me) };
const FIFTY = 50n * TOKEN;

type Exit = { to: string; amount: bigint; total: bigint; block: bigint; hash?: string };
let sessions = 0;
/** Whether nobody looks at the tab. */
const page = { hidden: false };
Object.assign(globalThis, { document: page });
/** A player with 100 of each coin. `next` says what becomes of the next call that sends money, and whether it runs. */
function playing() {
  const { flyby, balances } = session();
  // One of its own, as the pages of an earlier test still go on asking.
  flyby.status.operator = ++sessions;
  flyby.status.tokens.forEach((token, i) => Object.assign(token, { stellar: [XLM, DOLLARS][i] }));
  const exits: Exit[] = [];
  const world = { exits, tip: 10n, runs: true, fails: undefined as Error | undefined, isSilent: false, indexes: 500n, late: 0n, refused: new Set<string>(), unread: new Set<string>() };
  for (const token of Object.keys(balances)) balances[token] = 100n * TOKEN;
  const { ExitEvent } = flyby_engine.v0_1;
  mock.method(ExitEvent, "singleFromReceipt", (it: Exit) => ({ fields: it }));
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: (world.tip += 60n) }),
    getEvents: async ({ start }: { start: { anchor: { blockHeight: bigint } } }) => {
      if (world.isSilent) throw new Error("no events");
      world.tip += world.indexes;
      assert.ok(start.anchor.blockHeight <= world.tip);
      return { events: [], nextCursor: null, latestIndexedBlockHeight: world.tip };
    },
    getTransactionReceipt: async ({ transactionHash }: { transactionHash: Uint8Array }) => {
      if (world.isSilent) throw new Error("no receipt");
      const hash = toBase58(transactionHash);
      if (world.unread.has(hash)) throw new Error("no receipt of this one");
      if (world.refused.has(hash)) return { execution: { result: "abort" } };
      const exit = exits.find((one) => one.hash === hash && one.block <= world.tip);
      return exit ? { ...exit, execution: { result: "return" } } : null;
    },
  });
  const send = async ({ token, to, amount, hash, until }: Exits) => {
    const { runs, fails } = world;
    Object.assign(world, { runs: true, fails: undefined });
    let exit: Exit | undefined;
    if (runs) {
      balances[toBase58(token)]! -= amount;
      exit = { hash, to, amount, total: exits.filter((one) => one.to === to).reduce((sum, one) => sum + one.amount, amount), block: (world.tip += 1n) + world.late };
      assert.ok(exit.block <= until, "it can't run any more");
      exits.push(exit);
    }
    if (fails) throw fails;
    return { ...exit, blockHeight: exit!.block };
  };
  const calls = { send };
  exiting(flyby, (it) => calls.send(it));
  const account = new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] });
  Object.defineProperty(account, "account", { value: me });
  /** As each page or tab has it. */
  const open = () => new Purse(flyby, "app", account);
  return { flyby, balances, world, exits, open, account, calls };
}
/** As the panel does once it has shown what became of them. */
const sees = (purse: InstanceType<typeof Purse>) => purse.saw(purse.untold);
/** As another tab would. */
const keep = (purse: InstanceType<typeof Purse>, out: Out) => localStorage.setItem(`${purse["place"]}-${out.id}`, JSON.stringify(out));
const settled = async (is: () => boolean) => {
  for (const end = performance.now() + 20_000; !is(); await new Promise((done) => setTimeout(done, 5))) if (performance.now() > end) assert.fail("It takes too long");
};

beforeEach(() => {
  Object.assign(stellar, { paid: 0n, isDown: false, there: 990n * TOKEN, more: undefined, canLeave: false, looks: 0, due: 0n, dues: {} });
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) }));
  mock.method(rpc.Server.prototype, "getHealth", async () => ({ oldestLedger: 1, latestLedger: 1000 }));
  mock.method(rpc.Server.prototype, "getEvents", async () => ({ events: [] }));
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: 6n, stateBlockHeight: 1n }) });
  // No two presses in one millisecond.
  const { now } = Date;
  let calls = 0;
  mock.method(Date, "now", () => now() + calls++);
  // Pauses are as long as they are, and only shorter.
  const { setTimeout: wait } = globalThis;
  mock.method(globalThis, "setTimeout", (work: () => void, ms = 0) => wait(work, Math.min(ms, 5)));
});

// Each one that is still followed would keep this file running.
after(() => { Object.assign(stellar, { isDown: false, paid: 10n ** 18n }); });

test("a cash-out is on its way until the hub has paid it, and then has its transaction", async () => {
  const { open, exits } = playing(), purse = open(), [xlm] = purse.coins;
  const player = [...address(2)];
  mock.method(rpc.Server.prototype, "getEvents", async () => ({ events: [
    { txHash: "others", value: nativeToScVal({ player: Buffer.alloc(32, 3), to: me, amount: FIFTY, total: FIFTY }) },
    { txHash: "to another", value: nativeToScVal({ player: Buffer.from(player), to: friend, amount: FIFTY, total: FIFTY }) },
    { txHash: "one before", value: nativeToScVal({ player: Buffer.from(player), to: me, amount: FIFTY - 1n, total: FIFTY - 1n }) },
    { txHash: "one after", value: nativeToScVal({ player: Buffer.from(player), to: me, amount: TOKEN, total: FIFTY + TOKEN }) },
    { txHash: "a part", value: nativeToScVal({ player: Buffer.from(player), to: me, amount: FIFTY - TOKEN, total: FIFTY }) },
    { txHash: "ours", value: nativeToScVal({ player: Buffer.from(player), to: me, amount: FIFTY, total: FIFTY }) },
  ] }));
  await purse.withdraw(xlm!, me, FIFTY);
  assert.equal(exits.length, 1);
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual([purse.outs[0]!.isPaid, purse.outs[0]!.total], [undefined, String(FIFTY)]);
  stellar.isDown = true;
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(purse.outs[0]!.isPaid, undefined, "Stellar not answering says nothing");
  Object.assign(stellar, { isDown: false, paid: FIFTY });
  await settled(() => !!purse.outs[0]!.tx);
  assert.deepEqual([purse.outs[0]!.isPaid, purse.outs[0]!.tx], [true, "ours"]);
});

test("one without an answer that went out is found, not called failed, and not sent again", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  world.fails = new NoAnswer("no answer");
  await purse.withdraw(xlm!, friend, FIFTY);
  assert.deepEqual([exits.length, purse.outs.length, purse.outs[0]!.total], [1, 1, String(FIFTY)]);
});

test("one without an answer that never ran is called so only once it can't run any more", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  Object.assign(world, { runs: false, fails: new NoAnswer("no answer"), indexes: 1n });
  const said: string[] = [];
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY, (text) => said.push(text)), /nothing was sent/);
  const [out] = purse.outs;
  const [{ from, until }] = out!.calls as [Call];
  assert.equal(BigInt(until) - BigInt(from), 300n, "what `run` gives every call");
  assert.ok(world.tip > BigInt(until), String(world.tip));
  assert.deepEqual([exits.length, out!.isBack], [0, true]);
  assert.match(said.at(-1)!, /^No answer yet/);
});

test("while nobody can say what became of one, no second one goes to another address, and one to their own account may", async (t) => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  const now = Date.now();
  let ahead = 0;
  t.mock.method(Date, "now", () => now + (ahead += 1000));
  Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /No answer yet for your 50 XLM/);
  assert.equal(purse.outs[0]!.total, undefined);
  world.unread.add(purse.outs[0]!.calls[0]!.hash);
  world.isSilent = false;
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /don't know yet what became of the 50 XLM/);
  assert.equal(exits.length, 1);
  await purse.withdraw(xlm!, me, TOKEN);
  assert.deepEqual(exits.map(({ to }) => to), [friend, me]);
  sees(purse);
  world.unread.clear();
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /50 XLM from before did go out, so nothing more was sent/);
  assert.equal(exits.length, 2);
  sees(purse);
  await purse.withdraw(xlm!, friend, TOKEN);
  assert.equal(exits.length, 3, "the next press is one of its own");
});

test("a page that closed before its answer has the next one look first", async () => {
  for (const runs of [true, false]) {
    const { open, exits, flyby, calls } = playing(), [xlm] = open().coins;
    const { send } = calls;
    calls.send = async (it) => {
      if (runs) await send(it);
      // The page is gone.
      return new Promise(() => {});
    };
    // The other page has a queue and a turn of its own.
    const { locks } = navigator;
    Object.defineProperty(navigator, "locks", { value: { request: (_name: string, _how: object, work: (lock: object) => unknown) => work({}) }, configurable: true });
    void open().withdraw(xlm!, friend, FIFTY);
    await settled(() => open().outs.length === 1 && exits.length === Number(runs));
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    calls.send = send;
    assert.equal(open().outs[0]!.isUntold, true, "or the next page would pay again without a word");
    const next = new Purse(flyby, "app", Object.defineProperty(new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] }), "account", { value: me }), () => {}, ({ isBack }) => isBack && said.push("never went out"));
    const said: string[] = [];
    await next.resume(who, () => {});
    await settled(() => next.outs.every(({ total, isBack }) => total || isBack));
    assert.deepEqual([exits.length, next.outs.length, !!next.outs[0]!.isBack], [Number(runs), 1, !runs]);
    if (!runs) assert.deepEqual(said, ["never went out"]);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
    mock.restoreAll();
  }
});

test("a press in two tabs at once sends it once", async () => {
  const { open, exits } = playing(), [xlm] = open().coins;
  const both = await Promise.allSettled([open(), open()].map((tab) => tab.withdraw(xlm!, friend, FIFTY)));
  assert.deepEqual(both.map(({ status }) => status), ["fulfilled", "rejected"]);
  assert.match(String((both[1] as PromiseRejectedResult).reason), /other tab is withdrawing right now/);
  assert.equal(exits.length, 1);
});

test("never more than they have, and after a refusal the rest only of all they had, once, to their own account", async () => {
  const { open, world, exits, balances } = playing(), purse = open(), [xlm] = purse.coins, HERE = Object.keys(balances)[0]!;
  await assert.rejects(purse.withdraw(xlm!, friend, 101n * TOKEN), /less than that here by now, so nothing was sent/);
  assert.deepEqual([exits, purse.outs], [[], []]);
  const refused = Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  /** Another tab takes ten just before the call. */
  const loses = () => {
    Object.assign(world, { runs: false, fails: refused });
    const { fails } = world;
    Object.defineProperty(world, "fails", { configurable: true, get: () => ((balances[HERE]! -= 10n * TOKEN), Object.defineProperty(world, "fails", { value: undefined, writable: true, configurable: true }), fails), set() {} });
  };
  loses();
  await assert.rejects(purse.withdraw(xlm!, friend, 100n * TOKEN), /refused it, so nothing was sent/);
  assert.deepEqual([exits, purse.outs.map(({ isBack }) => isBack)], [[], [true]]);
  loses();
  await purse.withdraw(xlm!, me, 90n * TOKEN);
  assert.deepEqual([exits.map(({ amount }) => amount), purse.outs.map(({ amount }) => amount)], [[80n * TOKEN], [String(80n * TOKEN), String(100n * TOKEN)]]);
});

test("another sum goes only after a refusal, to one who asked for all they had, and never more than that", async () => {
  const refused = Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } }), lost = new NoAnswer("no answer");
  for (const [asked, left, why] of [[50n, 40n, refused], [100n, 0n, refused], [100n, 100n, refused], [100n, 110n, refused], [100n, 90n, lost]] as const) {
    const { open, exits, balances, calls, world } = playing(), purse = open(), [xlm] = purse.coins;
    world.indexes = 5000n;
    let tries = 0;
    calls.send = async () => {
      tries++;
      // What another tab did just before.
      balances[Object.keys(balances)[0]!] = left * TOKEN;
      throw why;
    };
    await assert.rejects(purse.withdraw(xlm!, me, asked * TOKEN), why === refused ? /^Error: The session refused it, so nothing was sent/ : /It didn't go through, so nothing was sent/);
    assert.deepEqual([tries, exits, purse.outs[0]!.isBack], [1, [], true], `${asked} of ${left}`);
  }
});

test("only a receipt that can be read, or the block after the last one it could run in, ends a withdrawal", async () => {
  const { open, flyby } = playing(), purse = open(), out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now(), isUntold: true };
  for (const [seen, receipt, went] of [[301n, null, undefined], [5000n, { execution: { result: "other" } }, undefined], [302n, null, false]] as const) {
    keep(purse, out);
    Object.assign(flyby.client, { getEvents: async () => ({ events: [], latestIndexedBlockHeight: seen }), getTransactionReceipt: async () => receipt });
    assert.equal(await purse["settle"](out, 0), went, String(seen));
    assert.equal(purse.outs[0]!.isBack, went === false ? true : undefined);
  }
});

test("what is found of one counts also if the browser has no more room to keep it", async () => {
  const { open } = playing(), purse = open(), out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() };
  keep(purse, out);
  mock.method(localStorage, "setItem", (() => { throw new Error("QuotaExceededError"); }) as never);
  purse["note"](out, { total: "1", isPaid: true });
  assert.deepEqual(purse.outs.map(({ isPaid }) => isPaid), [true]);
});

test("what the session did not take says why, and is kept as one that was not sent", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  Object.assign(world, { runs: false, fails: new NotTaken("Too many cash-outs") });
  await assert.rejects(purse.withdraw(xlm!, me, FIFTY), NotTaken);
  assert.deepEqual([exits, purse.outs.map(({ isBack }) => isBack)], [[], [true]]);
});

test("the faucet is asked only by one who can't pay for the call, and stops nobody who can", async () => {
  const { open, flyby, exits, calls } = playing(), purse = open(), [xlm] = purse.coins, asks = mock.method(flyby, "faucet", async () => { throw new Error("empty"); });
  const has = (reads: () => Promise<{ rawBalance: bigint }>) => Object.assign(flyby.client, { getBalance: reads });
  for (const reads of [async () => ({ rawBalance: 1n }), async () => { throw new Error("the page is reloaded"); }]) {
    has(reads);
    await purse.withdraw(xlm!, me, TOKEN);
    sees(purse);
  }
  assert.deepEqual([exits.length, asks.mock.callCount()], [2, 0]);
  has(async () => ({ rawBalance: 0n }));
  await purse.withdraw(xlm!, me, TOKEN);
  assert.deepEqual([exits.length, asks.mock.callCount()], [3, 1]);
  sees(purse);
  // The session says so itself, and took nothing.
  has(async () => ({ rawBalance: TOKEN }));
  const { send } = calls;
  let tries = 0;
  calls.send = async (it) => {
    if (!tries++) throw new sdk.TooFewTokens("too few");
    return send(it);
  };
  await purse.withdraw(xlm!, friend, TOKEN);
  assert.deepEqual([exits.length, asks.mock.callCount(), tries, purse.outs.filter(({ to }) => to === friend).length], [4, 2, 2, 1]);
});

test("one that had to be signed again is over only once each of its calls is", async () => {
  const { open, world, exits, balances, calls } = playing(), purse = open(), [xlm] = purse.coins, { send } = calls;
  let tries = 0;
  calls.send = async (it) => {
    if (tries++) {
      // Its answer is lost, and it runs only after a while.
      Object.assign(world, { late: 200n, indexes: 20n, fails: new NoAnswer("no answer") });
      return send(it);
    }
    // Another tab takes ten just before.
    balances[Object.keys(balances)[0]!]! -= 10n * TOKEN;
    world.refused.add(it.hash!);
    throw Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  };
  const out = await purse.withdraw(xlm!, me, 100n * TOKEN);
  assert.deepEqual([out.calls.length, out.isBack, out.total, exits.map(({ amount }) => amount)], [2, undefined, String(90n * TOKEN), [90n * TOKEN]]);
});

test("a call that may still run is not signed again, also if the session says that it had no tokens", async () => {
  const { open, flyby, exits, calls } = playing(), purse = open(), [xlm] = purse.coins, { send } = calls;
  mock.method(flyby, "faucet", async () => {});
  calls.send = async (it) => {
    await send(it);
    throw new sdk.NoTokens("no tokens");
  };
  const out = await purse.withdraw(xlm!, friend, FIFTY);
  assert.deepEqual([out.calls.length, exits.length], [1, 1]);
});

test("a call that lands at the very end of its time is found, and the next press sends nothing", async () => {
  for (const late of [101n, 220n, 299n]) {
    const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
    Object.assign(world, { late, indexes: 7n, fails: new NoAnswer("no answer") });
    await purse.withdraw(xlm!, friend, FIFTY);
    assert.deepEqual([exits.length, purse.outs.length, purse.outs[0]!.total], [1, 1, String(FIFTY)], String(late));
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("nothing that fails ever ends one that may have gone out, however old it is, and only the player can", async (t) => {
  const { open, world, exits, flyby } = playing(), purse = open(), [xlm] = purse.coins;
  const now = Date.now();
  let ahead = 0;
  t.mock.method(Date, "now", () => now + (ahead += 1000));
  Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /No answer yet for your 50 XLM/);
  assert.equal(isOld(purse.outs[0]!), false);
  ahead += 11 * 60_000;
  const { getEvents } = flyby.client;
  for (const why of ["Failed to fetch", "429", "historyUnavailable"]) {
    flyby.client.getEvents = async () => { throw new Error(why); };
    const later = open();
    void later.resume(who);
    await new Promise((done) => setTimeout(done, 60));
    assert.deepEqual([later.outs.length, isUnknown(later.outs[0]!), isOld(later.outs[0]!)], [1, true, true], why);
  }
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /from before.*Look at the account it was for, and remove it/);
  assert.equal(exits.length, 1);
  purse.dismiss(purse.outs[0]!.id);
  Object.assign(world, { isSilent: false });
  flyby.client.getEvents = getEvents;
  await purse.withdraw(xlm!, friend, FIFTY);
  assert.equal(exits.length, 2);
});

test("one that is older than the session keeps is said to be, and never taken for one that never ran", async () => {
  const gone = new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 5000n } } } as never);
  // The blocks can also go between the two questions.
  for (const answers of [0, 1, 2, 3]) {
    const { open, exits, flyby } = playing(), purse = open(), [xlm] = purse.coins;
    const out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() };
    keep(purse, out);
    let asked = 0;
    Object.assign(flyby.client, {
      getEvents: async () => {
        if (asked++ >= answers) throw gone;
        return { events: [], latestIndexedBlockHeight: 6000n };
      },
      getTransactionReceipt: async () => null,
    });
    assert.equal(await purse["settle"](out, 0), undefined, String(answers));
    assert.deepEqual([purse.outs[0]!.isGone, purse.outs[0]!.isBack, isOld(purse.outs[0]!)], [true, undefined, true]);
    await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /older than this session keeps\. Look at the account it was for, and remove it/);
    assert.equal(exits.length, 0);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("one that ran is found by its receipt, also when the block it was made in is gone", async () => {
  const gone = new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 5000n } } } as never);
  const { open, flyby } = playing(), purse = open();
  const out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() };
  keep(purse, out);
  Object.assign(flyby.client, {
    getEvents: async () => { throw gone; },
    getTransactionReceipt: async () => ({ execution: { result: "revert" } }),
  });
  await purse["settle"](out, 0);
  assert.deepEqual([purse.outs[0]!.isGone, purse.outs[0]!.isBack], [undefined, true]);
});

test("of two calls, the receipt of the one that ran counts, also when the session keeps no word of the other", async () => {
  const gone = new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 5000n } } } as never);
  const total = 70n * TOKEN;
  // The blocks can also go between the question for them and the end of the look.
  for (const [result, answers] of [["return", 0], ["return", 1], ["abort", 0], ["abort", 1]] as const) {
    const { open, exits, flyby } = playing(), purse = open(), [xlm] = purse.coins;
    const out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: [...called(98), ...called(99)], at: Date.now() };
    keep(purse, out);
    let asked = 0;
    Object.assign(flyby.client, {
      getEvents: async () => {
        if (asked++ >= answers) throw gone;
        return { events: [], latestIndexedBlockHeight: 6000n };
      },
      getTransactionReceipt: async ({ transactionHash }: { transactionHash: Uint8Array }) => (transactionHash[0] === 99 ? { to: friend, amount: FIFTY, total, block: 3n, execution: { result } } : null),
    });
    const went = result === "return";
    assert.equal(await purse["settle"](out, 0), went ? true : undefined, `${result} ${answers}`);
    const { isGone, isBack, total: paid } = purse.outs[0]!;
    // One that was refused says nothing of the other, which may have run.
    assert.deepEqual([isGone, isBack, paid], went ? [undefined, undefined, String(total)] : [true, undefined, undefined]);
    if (!went) await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /older than this session keeps\. Look at the account it was for, and remove it/);
    assert.equal(exits.length, 0);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("with blocks so slow that no press lives to see the last one, it is settled all the same", async (t) => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  const now = Date.now();
  let ahead = 0;
  t.mock.method(Date, "now", () => now + (ahead += 1000));
  Object.assign(world, { runs: false, indexes: 1n, fails: new NoAnswer("no answer") });
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /No answer yet/);
  assert.equal(purse.outs[0]!.isBack, undefined);
  await settled(() => !!purse.outs[0]!.isBack);
  await purse.withdraw(xlm!, friend, FIFTY);
  assert.equal(exits.length, 1);
});

test("the page goes on asking by itself, also for what another tab left, and says once it has arrived", async () => {
  for (const isOther of [false, true]) {
    stellar.paid = 0n;
    const { world, exits, flyby, account } = playing(), paid: string[] = [];
    const page = () => new Purse(flyby, "app", account, () => {}, ({ amount }) => paid.push(amount));
    const purse = page(), [xlm] = purse.coins, watching = isOther ? page() : purse;
    const now = Date.now();
    let ahead = 0;
    const clock = mock.method(Date, "now", () => now + (ahead += 1000));
    Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
    await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /we can't tell whether it went out\. This page goes on asking while this session runs\. Look at your balance/);
    clock.mock.restore();
    if (isOther) void watching.resume(who);
    world.isSilent = false;
    await settled(() => watching.outs[0]!.total === String(FIFTY));
    assert.equal(paid.length, 0);
    stellar.paid = FIFTY;
    await settled(() => !!watching.outs[0]!.isPaid && paid.length > 0);
    assert.deepEqual([exits.length, paid[0]], [1, String(FIFTY)]);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("a withdrawal that a closed operator can't pay any more is over, and one that the hub counts is still waited for", async () => {
  for (const [due, isOver] of [[FIFTY - 1n, true], [FIFTY, undefined]] as const) {
    Object.assign(stellar, { paid: 0n, closed: true, due });
    const { flyby, account } = playing(), ended: Out[] = [];
    const purse = new Purse(flyby, "app", account, () => {}, (out) => ended.push(out)), [xlm] = purse.coins;
    await purse.withdraw(xlm!, me, FIFTY);
    if (isOver) await settled(() => ended.length > 0);
    else await new Promise((done) => setTimeout(done, 40));
    assert.deepEqual([purse.outs[0]!.isOver, purse.outs[0]!.isPaid, ended.length], [isOver, undefined, isOver ? 1 : 0]);
    stellar.paid = FIFTY;
    if (!isOver) await settled(() => !!purse.outs[0]!.isPaid);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
  Object.assign(stellar, { paid: 0n, closed: false, due: 0n });
});

test("with a closed operator an older withdrawal is over too, as it would be paid only together with the newer one to that address", async () => {
  // Both of 50, and the hub counts 70.
  Object.assign(stellar, { paid: 0n, closed: true, due: 70n * TOKEN });
  const { flyby, account } = playing(), ended: Out[] = [];
  const purse = new Purse(flyby, "app", account, () => {}, (out) => ended.push(out)), [xlm] = purse.coins;
  await purse.withdraw(xlm!, me, FIFTY);
  purse.saw(purse.outs);
  await purse.withdraw(xlm!, me, FIFTY);
  await settled(() => ended.length > 1);
  assert.deepEqual(purse.outs.map(({ isOver }) => isOver), [true, true]);
  Object.assign(stellar, { closed: false, due: 0n });
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
});

test("a withdrawal is over only if two looks in turn find that, as Stellar's servers can be a ledger apart", async () => {
  Object.assign(stellar, { paid: 0n, closed: true, due: 0n });
  const { flyby, account } = playing(), ended: Out[] = [], { length } = stellar.asked;
  // It was paid all along, as the server that says what is left for them already knew.
  const catchesUp = setInterval(() => { if (stellar.asked.length > length + 2) stellar.paid = FIFTY; });
  const purse = new Purse(flyby, "app", account, () => {}, (out) => ended.push(out));
  await purse.withdraw(purse.coins[0]!, me, FIFTY);
  await settled(() => ended.length > 0);
  assert.deepEqual([purse.outs[0]!.isPaid, purse.outs[0]!.isOver], [true, undefined]);
  clearInterval(catchesUp);
  Object.assign(stellar, { paid: 0n, closed: false });
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
});

/** Two tabs, and what each was told. */
function twoTabs(it: ReturnType<typeof playing>) {
  return [0, 1].map(() => {
    const paid: string[] = [], said: string[] = [];
    const purse = new Purse(it.flyby, "app", it.account, () => {}, ({ amount, isBack }) => ((isBack ? said : paid).push(isBack ? "never went out" : amount), !page.hidden));
    return { purse, paid, said, hears: () => void purse.resume(who, (text) => said.push(text)) };
  }) as [Tab, Tab];
}
type Tab = { purse: InstanceType<typeof Purse>; paid: string[]; said: string[]; hears(): void };

test("one tab says once that it has arrived, whichever sees it first", async () => {
  for (const isOtherFirst of [false, true]) {
    stellar.paid = 0n;
    const it = playing(), [here, there] = twoTabs(it), [xlm] = here.purse.coins;
    for (const tab of [here, there]) tab.hears();
    await here.purse.withdraw(xlm!, me, FIFTY);
    there.hears();
    const { outs } = here.purse, [first, second] = isOtherFirst ? [there, here] : [here, there];
    // One of them has its look at the hub, and notes it.
    first.purse["keep"]({ ...outs[0]!, isPaid: true });
    second.hears();
    second.hears();
    await settled(() => first.paid.length > 0);
    stellar.paid = FIFTY;
    await new Promise((done) => setTimeout(done, 40));
    assert.deepEqual([first.paid, second.paid, here.said, there.said], [[String(FIFTY)], [], [], []], String(isOtherFirst));
  }
});

test("one tab says once that one never went out, whichever finds it", async () => {
  for (const isOtherFirst of [false, true]) {
    const it = playing(), [here, there] = twoTabs(it), [xlm] = here.purse.coins, now = Date.now();
    let ahead = 0;
    const clock = mock.method(Date, "now", () => now + (ahead += 1000));
    for (const tab of [here, there]) tab.hears();
    Object.assign(it.world, { runs: false, isSilent: true, fails: new NoAnswer("no answer") });
    await assert.rejects(here.purse.withdraw(xlm!, friend, FIFTY), NoWord);
    clock.mock.restore();
    there.hears();
    const [first, second] = isOtherFirst ? [there, here] : [here, there];
    first.purse["keep"]({ ...here.purse.outs[0]!, isBack: true });
    second.hears();
    second.hears();
    await new Promise((done) => setTimeout(done, 40));
    assert.deepEqual([first.said, second.said, it.exits.length], [["never went out"], [], 0], String(isOtherFirst));
  }
});

/** Runs `test` with a store for each tab, as in a browser: what one writes is in the other only once `arrive` is called. */
async function apart(test: (as: <T>(tab: 0 | 1, work: () => T) => T, arrive: () => void) => Promise<void>) {
  const tab = new AsyncLocalStorage<0 | 1>(), stores = [new Store(), new Store()] as const, late: (() => void)[] = [];
  const mine = () => stores[tab.getStore() ?? 0], other = () => stores[tab.getStore() ? 0 : 1];
  const both = (work: (store: Store) => void) => {
    const there = other();
    work(mine());
    late.push(() => work(there));
  };
  const apart = new Proxy({}, {
    get: (_, name) => ({
      getItem: (key: string) => mine().getItem(key),
      setItem: (key: string, value: string) => both((store) => store.setItem(key, value)),
      removeItem: (key: string) => both((store) => store.removeItem(key)),
    })[name as "getItem"],
    ownKeys: () => Object.keys(mine()),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
  Object.assign(globalThis, { localStorage: apart });
  try {
    await test((which, work) => tab.run(which, work), () => late.splice(0).forEach((write) => write()));
  } finally {
    Object.assign(globalThis, { localStorage });
  }
}

test("a tab that doesn't have another one's newest withdrawal yet takes nothing of it away", async () => {
  for (const end of ["paid", "never ran", "removed", "more than five"] as const) {
    await apart(async (as, arrive) => {
      const it = playing(), { calls, exits } = it, [here, there] = twoTabs(it), [xlm] = here.purse.coins;
      const old: Out = { id: "old", symbol: "XLM", to: me, amount: String(TOKEN), calls: called(), at: 1, total: String(TOKEN) };
      if (end === "more than five") for (let i = 0; i < 4; i++) as(0, () => here.purse["keep"]({ ...old, id: `${i}`, at: 2 + i, total: "1", isPaid: true }));
      as(0, () => here.purse["keep"](old));
      arrive();
      as(0, () => sees(here.purse));
      arrive();
      const { send } = calls;
      calls.send = async (call) => {
        // The other tab writes of the earlier one just now, and knows nothing of this one.
        as(1, () => {
          assert.ok(there.purse.outs.every(({ to }) => to !== friend));
          if (end === "removed") there.purse.dismiss("old");
          else there.purse["keep"](end === "never ran" ? { ...old, isBack: true } : { ...old, isPaid: true });
        });
        arrive();
        return send(call);
      };
      const sent = await as(0, () => here.purse.withdraw(xlm!, friend, FIFTY));
      arrive();
      for (const which of [0, 1] as const) {
        const [newest] = as(which, () => [here, there][which]!.purse.outs);
        assert.deepEqual([newest!.id, newest!.to, newest!.total], [sent.id, friend, String(FIFTY)], `${end} in tab ${which}`);
      }
      assert.equal(exits.length, 1);
      // Nobody follows them any more.
      stellar.paid = 10n ** 18n;
      await settled(() => as(0, () => here.purse.outs.every(({ isPaid, isBack }) => isPaid || isBack)));
      stellar.paid = 0n;
    });
  }
});

test("a withdrawal whose record is gone once it was sent is still followed, and looked up before the next one", async () => {
  for (const hasAnswer of [true, false]) {
    stellar.paid = 0n;
    const { world, exits, calls, open } = playing(), purse = open(), [xlm] = purse.coins, { send } = calls, now = Date.now();
    calls.send = async (it) => {
      for (const { id } of purse.outs) localStorage.removeItem(`${purse["place"]}-${id}`);
      const receipt = await send(it);
      if (!hasAnswer) throw new NoAnswer("no answer");
      return receipt;
    };
    let ahead = 0;
    const clock = mock.method(Date, "now", () => now + (ahead += 1000));
    world.isSilent = !hasAnswer;
    const sent = purse.withdraw(xlm!, friend, FIFTY);
    if (hasAnswer) await sent;
    else await assert.rejects(sent, (e) => e instanceof NoWord && /can't tell whether it went out.*Look at your balance/.test(e.message));
    clock.mock.restore();
    assert.deepEqual(purse.outs.map(({ to }) => to), [friend]);
    world.isSilent = false;
    calls.send = send;
    if (!hasAnswer) await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /did go out, so nothing more was sent/);
    stellar.paid = FIFTY;
    await settled(() => !!purse.outs[0]!.isPaid);
    assert.equal(exits.length, 1);
  }
});

test("one without an end stays known behind any number of later ones, and is looked up before the same address gets more", async (t) => {
  const { open, world, exits, balances } = playing(), purse = open(), [xlm] = purse.coins, now = Date.now();
  let ahead = 0;
  t.mock.method(Date, "now", () => now + (ahead += 1000));
  for (const token of Object.keys(balances)) balances[token] = 1000n * TOKEN;
  Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), NoWord);
  stellar.paid = 10n ** 18n;
  world.unread.add(purse.outs[0]!.calls[0]!.hash);
  world.isSilent = false;
  for (let i = 1; i <= 7; i++) {
    const { id } = await purse.withdraw(xlm!, me, BigInt(i) * TOKEN);
    sees(purse);
    await settled(() => !!purse.outs.find((out) => out.id === id)!.isPaid);
  }
  assert.equal(purse.outs.filter(({ to }) => to === friend).length, 1);
  assert.equal(purse.outs.length, 6);
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /We don't know yet what became of the 50 XLM from before/);
  world.unread.clear();
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /did go out, so nothing more was sent/);
  assert.equal(exits.filter(({ to }) => to === friend).length, 1);
});

test("of two alike each has its own exit: one that never ran is not taken for the later one", async (t) => {
  for (const isEarly of [false, true]) {
    const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins, now = Date.now();
    let ahead = 0;
    const clock = t.mock.method(Date, "now", () => now + (ahead += 1000));
    Object.assign(world, { runs: false, isSilent: true, fails: new NoAnswer("no answer") });
    await assert.rejects(purse.withdraw(xlm!, me, FIFTY), NoWord);
    const old = purse.outs[0]!;
    world.unread.add(old.calls[0]!.hash);
    world.isSilent = false;
    // Slow blocks, so that the second one runs while the first still could.
    world.tip = isEarly ? BigInt(old.calls[0]!.from) : 5000n;
    await purse.withdraw(xlm!, me, FIFTY);
    clock.mock.restore();
    world.unread.clear();
    void open().resume(who);
    await settled(() => !!purse.outs.find(({ id }) => id === old.id)!.isBack);
    assert.deepEqual([exits.length, purse.outs[0]!.total], [1, String(FIFTY)]);
  }
});

test("only its own call ends one: not another just like it, and at once if the session refused it", async () => {
  for (const isRefused of [false, true]) {
    const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
    exits.push({ to: me, amount: FIFTY, total: FIFTY, block: 20n, hash: toBase58(address(7)) });
    Object.assign(world, { tip: 20n, indexes: isRefused ? 0n : 40n });
    if (isRefused) world.refused.add(called()[0]!.hash);
    const out: Out = { id: "a", symbol: "XLM", to: me, amount: String(FIFTY), calls: called(), at: Date.now() };
    keep(purse, out);
    assert.equal(await purse["settle"](out), false);
    assert.deepEqual([purse.outs[0]!.isBack, world.tip > 301n], [true, !isRefused]);
    await purse.withdraw(xlm!, me, TOKEN);
    assert.equal(exits.length, 2);
  }
});

test("the hash of a call is kept before it is sent, and one that can't be kept isn't", async () => {
  const { open, calls, exits } = playing(), purse = open(), [xlm] = purse.coins, { send } = calls, kept: boolean[] = [];
  let tries = 0;
  calls.send = async (it) => {
    kept.push(Object.values(localStorage).some((text) => String(text).includes(`"hash":"${it.hash}"`) && String(text).includes(`"until":"${it.until}"`)));
    if (!tries++) throw new sdk.TooFewTokens("too few");
    return send(it);
  };
  await purse.withdraw(xlm!, friend, FIFTY);
  assert.deepEqual([kept, purse.outs.length, purse.outs[0]!.calls.length, exits[0]!.hash], [[true, true], 1, 2, purse.outs[0]!.calls[1]!.hash]);
});

/** Each answer of the session takes so long, whatever the page's own pauses do. */
const really = globalThis.setTimeout;
const rest = (ms: number) => new Promise((done) => really(done, ms));
function slow({ flyby: { client } }: ReturnType<typeof playing>, trip: () => number) {
  for (const name of ["getEvents", "getTransactionReceipt"] as const) {
    const ask = client[name] as (asked: unknown) => Promise<unknown>;
    client[name] = (async (asked: unknown) => { await rest(trip()); return ask(asked); }) as never;
  }
}

test("a press while the page's own look finds that the one before went out sends nothing more", async () => {
  const it = playing(), { open, world, exits } = it, page = open(), [xlm] = page.coins;
  exits.push({ to: friend, amount: FIFTY, total: FIFTY, block: 20n, hash: called()[0]!.hash });
  world.tip = 5000n;
  keep(page, { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() });
  let asks = 0;
  slow(it, () => [10, 10, 30, 30][asks++] ?? 10);
  void page.resume(who);
  await assert.rejects(page.withdraw(xlm!, friend, FIFTY), /did go out, so nothing more was sent/);
  assert.equal(exits.length, 1);
});

test("a press without an answer is not called unsent because another tab found it first", async () => {
  const it = playing(), { open, world, exits } = it, [here, there] = [open(), open()], [xlm] = here.coins;
  Object.assign(world, { fails: new NoAnswer("no answer"), indexes: 5000n });
  let asks = 0;
  slow(it, () => (asks++ ? 10 : 40));
  const sent = here.withdraw(xlm!, friend, FIFTY);
  while (!asks) await rest(1);
  void there.resume(who);
  await sent;
  assert.deepEqual([exits.length, here.outs[0]!.total, here.outs[0]!.isBack], [1, String(FIFTY), undefined]);
});

test("one look at a time in all tabs, and whoever waited for it takes what it found", async () => {
  for (const went of [true, false]) {
    const it = playing(), { open, world, exits, flyby } = it, tabs = [open(), open(), open()];
    if (went) exits.push({ to: friend, amount: FIFTY, total: FIFTY, block: 20n, hash: called()[0]!.hash });
    world.tip = 5000n;
    const out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() };
    keep(tabs[0]!, out);
    slow(it, () => 5);
    const asks = mock.method(flyby.client, "getTransactionReceipt");
    assert.deepEqual(await Promise.all(tabs.map((tab) => tab["settle"](out))), [went, went, went]);
    assert.equal(asks.mock.callCount(), 2, "once more after the next blocks");
  }
});

test("one that the player removes while it is looked up stays away", async () => {
  const it = playing(), { open, world, exits } = it, purse = open();
  exits.push({ to: friend, amount: FIFTY, total: FIFTY, block: 20n, hash: called()[0]!.hash });
  world.tip = 5000n;
  const out: Out = { id: "a", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() };
  keep(purse, out);
  slow(it, () => 20);
  const look = purse["settle"](out);
  await rest(5);
  purse.dismiss("a");
  assert.deepEqual([await look, purse.outs], [true, []]);
});

test("whoever has enough for the call but not for what it stores gets that once it came to nothing, and the next press goes through", async () => {
  const { open, flyby, exits, world, calls } = playing(), purse = open(), [xlm] = purse.coins, { send } = calls;
  let has = 2n * TOKEN;
  flyby.client.getBalance = (async () => ({ rawBalance: has })) as never;
  const asks = mock.method(flyby, "faucet", async () => void (has = 6n * TOKEN));
  // The session runs the call and undoes it, and doesn't say why.
  calls.send = async (it) => {
    if (has >= ENOUGH) return send(it);
    world.refused.add(it.hash!);
    throw new NoAnswer("no answer");
  };
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /nothing was sent/);
  await purse.withdraw(xlm!, friend, FIFTY);
  assert.deepEqual([exits.length, asks.mock.callCount()], [1, 1]);
});

test("while the faucet is asked before a call is signed again, no other tab ends the withdrawal", async () => {
  const it = playing(), { world, calls, exits, flyby } = it, [here, there] = twoTabs(it), [xlm] = here.purse.coins, { send } = calls;
  let give = () => {}, tries = 0;
  flyby.client.getBalance = (async () => ({ rawBalance: TOKEN })) as never;
  mock.method(flyby, "faucet", () => new Promise<void>((done) => (give = done)));
  calls.send = async (call) => {
    if (!tries++) throw new sdk.TooFewTokens("too few");
    return send(call);
  };
  const sent = here.purse.withdraw(xlm!, friend, FIFTY);
  await settled(() => tries === 1 && there.purse.outs.length === 1);
  // By now its first call can't run any more.
  world.tip = 5000n;
  there.hears();
  await rest(60);
  assert.deepEqual([there.said, there.purse.outs[0]!.isBack], [[], undefined]);
  give();
  await sent;
  stellar.paid = FIFTY;
  await settled(() => (there.hears(), here.hears(), there.paid.length + here.paid.length > 0));
  assert.deepEqual([exits.length, there.said, [...there.paid, ...here.paid]], [1, [], [String(FIFTY)]]);
});

/** As a page that is gone from one moment on: its locks are free, and nothing it waited for ever comes. */
async function leaving(work: () => Promise<unknown>, isGone: () => boolean) {
  const { locks } = navigator;
  Object.defineProperty(navigator, "locks", { value: { request: (_name: string, _how: object, then: (lock: object) => unknown) => then({}) }, configurable: true });
  void work().catch(() => {});
  await settled(isGone);
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
}

test("a reload at any moment of a withdrawal never has the next press send the same money again", async () => {
  const never = () => new Promise<never>(() => {});
  for (const at of ["before it is signed", "before it is sent", "before its answer", "at the faucet", "before it is paid"] as const) {
    stellar.paid = 0n;
    const it = playing(), { world, calls, exits, flyby, open } = it, [xlm] = open().coins, { send } = calls, { getChainTip } = flyby.client;
    let isThere = false;
    const stop = () => ((isThere = true), never());
    if (at === "before it is signed") flyby.client.getChainTip = stop;
    if (at === "before it is sent") calls.send = stop;
    if (at === "before its answer") calls.send = async (call) => { await send(call); return stop(); };
    if (at === "at the faucet") {
      calls.send = async () => { throw new sdk.TooFewTokens("too few"); };
      flyby.client.getBalance = (async () => ({ rawBalance: TOKEN })) as never;
      mock.method(flyby, "faucet", stop);
    }
    const first = open();
    await leaving(() => first.withdraw(xlm!, friend, FIFTY).then(() => (isThere = true)), () => isThere);
    Object.assign(calls, { send });
    flyby.client.getChainTip = getChainTip;
    const wentOut = at === "before its answer", isKnown = at === "before it is paid";
    assert.equal(exits.length, Number(wentOut || isKnown), at);
    // The account of the page before still waits for its answer.
    const next = new Purse(flyby, "app", Object.defineProperty(new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] }), "account", { value: me }));
    assert.equal(next.outs.length, Number(at !== "before it is signed"), at);
    void next.resume(who);
    if (isKnown) {
      // It was on its way before, so the next press is another one.
      stellar.paid = FIFTY;
      await settled(() => !!next.outs[0]!.isPaid);
      assert.equal(exits.length, 1);
      continue;
    }
    const pressed = next.withdraw(xlm!, friend, FIFTY);
    if (wentOut) await assert.rejects(pressed, /did go out, so nothing more was sent/, at);
    else await pressed;
    assert.equal(exits.length, 1, at);
    mock.restoreAll();
  }
});

test("a press after a reload sends nothing more if another tab found meanwhile that the one before went out", async () => {
  for (const isPaid of [false, true]) {
    stellar.paid = 0n;
    const it = playing(), { world, exits } = it, [before, other] = twoTabs(it), [xlm] = before.purse.coins, now = Date.now();
    let ahead = 0;
    const clock = mock.method(Date, "now", () => now + (ahead += 1000));
    Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
    await assert.rejects(before.purse.withdraw(xlm!, friend, FIFTY), NoWord);
    clock.mock.restore();
    // The other tab is behind the new one, so what it says is said to nobody.
    page.hidden = true;
    if (isPaid) stellar.paid = FIFTY;
    other.hears();
    world.isSilent = false;
    await settled(() => (other.hears(), isPaid ? other.paid.length > 0 : !!other.purse.outs[0]!.total));
    page.hidden = false;
    const [reloaded] = twoTabs(it);
    if (isPaid) {
      reloaded.hears();
      reloaded.hears();
      assert.deepEqual(reloaded.paid, [String(FIFTY)], "it is told here, once");
    }
    // A notice on the page may have passed unread.
    await assert.rejects(reloaded.purse.withdraw(xlm!, friend, FIFTY), /did go out, so nothing more was sent\. Press again/);
    assert.equal(exits.length, 1);
    sees(reloaded.purse);
    const [next] = twoTabs(it);
    next.hears();
    assert.deepEqual(next.paid, []);
    await reloaded.purse.withdraw(xlm!, friend, FIFTY);
    assert.equal(exits.length, 2);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("a withdrawal that a crash undid is not on its way, and never said to have arrived", async () => {
  const { flyby, world, exits, account } = playing(), paid: string[] = [];
  const purse = new Purse(flyby, "app", account, () => {}, ({ id }) => paid.push(id)), [xlm] = purse.coins, { getChainTip } = flyby.client;
  world.indexes = 60n;
  // The answer comes, and then the session starts again without its newest block.
  let asks = 0;
  flyby.client.getChainTip = async () => {
    if (++asks === 2) exits.splice(0);
    return getChainTip();
  };
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /It didn't go through, so nothing was sent/);
  assert.deepEqual([purse.outs[0]!.isBack, purse.outs[0]!.total], [true, undefined]);
  await purse.withdraw(xlm!, friend, FIFTY);
  stellar.paid = FIFTY;
  await settled(() => paid.length > 0);
  await rest(30);
  assert.deepEqual([exits.length, paid], [1, [purse.outs[0]!.id]]);
});

test("what a new session at the same place has ends no withdrawal of the old one, also if it comes in the middle of a look", async (t) => {
  for (const by of [undefined, { hub: "another hub" }]) for (const isLate of [false, true]) {
    const { flyby, world, exits, open } = playing(), purse = open(), [xlm] = purse.coins, { getEvents } = flyby.client;
    const now = Date.now();
    let ahead = 0;
    const clock = t.mock.method(Date, "now", () => now + (ahead += 1000));
    Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
    await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /No answer yet for your 50 XLM/);
    const until = BigInt(purse.outs[0]!.calls[0]!.until);
    // The new one starts low, knows nothing of the call, and grows past its last block.
    exits.splice(0);
    Object.assign(world, { tip: 1n, indexes: 100n });
    let reads = 0;
    const start = () => replaced(flyby, by);
    if (!isLate) start();
    flyby.client.getEvents = (async (ask: never) => {
      const seen = await getEvents(ask);
      // What was read first still came from the old one.
      if (seen.latestIndexedBlockHeight > until && ++reads === 2) start();
      return seen;
    }) as never;
    world.isSilent = false;
    await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /don't know yet what became of the 50 XLM/);
    assert.ok(reads >= 2, "it was read past that block");
    assert.deepEqual([exits.length, purse.outs[0]!.isBack, purse.outs[0]!.total], [0, undefined, undefined]);
    clock.mock.restore();
    purse.dismiss(purse.outs[0]!.id);
  }
});

test("what had left before its session was replaced is still said to have arrived once the hub has paid it", async () => {
  const { flyby, world, account } = playing(), paid: string[] = [];
  const page = () => new Purse(flyby, "app", account, () => {}, ({ id }) => paid.push(id));
  const [xlm] = page().coins, out = await page().withdraw(xlm!, friend, FIFTY);
  replaced(flyby);
  world.isSilent = true;
  const next = page();
  void next.resume(who);
  await rest(30);
  assert.deepEqual([paid, next.outs[0]!.isPaid], [[], undefined]);
  stellar.paid = FIFTY;
  await settled(() => !!next.outs[0]!.isPaid && paid.includes(out.id));
});

test("how a deposit ended while nobody looked is said once also after its session was replaced", async () => {
  const { flyby, account } = playing(), said: string[][] = [];
  const page = () => new Purse(flyby, "app", account, () => {}), before = page();
  before["ended"](before.coins[0]!, "50 XLM from Stellar is here.");
  flyby.status.operator = ++sessions;
  replaced(flyby, {});
  const next = page();
  for (let looks = 2; looks--; ) await next.resume(who, (...how) => said.push(how));
  assert.deepEqual(said, [["50 XLM from Stellar is here. That was in an earlier session.", "XLM"]]);
  assert.deepEqual(Object.keys(localStorage).filter((key) => key.includes("-end-")), []);
});

test("the end of an old one is said, however many came after it", async () => {
  const it = playing(), [here, there] = twoTabs(it), [xlm] = here.purse.coins, old: Out = { id: "old", symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), at: Date.now() - 5000 };
  mock.method(Purse.prototype, "follow" as never, async () => {});
  keep(here.purse, { ...old, total: String(FIFTY) });
  for (let i = 0; i < 6; i++) keep(here.purse, { ...old, id: `new${i}`, at: Date.now(), total: String(FIFTY), isPaid: true });
  for (const tab of [here, there]) tab.hears();
  here.purse["note"](old, { isPaid: true });
  there.hears();
  assert.deepEqual([here.paid, there.paid], [[String(FIFTY)], []]);
  sees(here.purse);
  await here.purse.withdraw(xlm!, me, TOKEN);
  assert.deepEqual([here.purse.outs.length, here.purse.outs.some(({ id }) => id === "old")], [5, false]);
});

test("a session that goes silent and comes back pays each press once at most, whichever tab looks or presses", async () => {
  const now = Date.now();
  let [ahead, seed] = [0, 20_261_229];
  /** Below `n`, and the same in each run. */
  const any = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  mock.method(Date, "now", () => now + (ahead += 4000));
  const ways: Record<string, number> = {};
  for (let round = 0; round < 200; round++) {
    await apart(async (as, arrive) => {
      const it = playing(), { world, exits } = it, tabs = twoTabs(it), [xlm] = tabs[0].purse.coins;
      slow(it, () => any(6));
      Object.assign(world, { indexes: BigInt(1 + any(400)), runs: any(4) > 0, isSilent: any(3) > 0, fails: any(5) ? new NoAnswer("no answer") : undefined });
      if (!world.fails) world.runs = true;
      const hear = () => {
        arrive();
        for (const which of [0, 1] as const) as(which, () => tabs[which].hears());
      };
      const late = setInterval(hear, 1 + any(4)), back = rest(any(40)).then(() => (world.isSilent = false));
      // They press again for as long as the page says that nothing was sent, or that it can't tell.
      for (let press = 0, isDone = false; !isDone; press++) {
        assert.ok(press < 500, `round ${round} has no end`);
        const which = any(2) as 0 | 1;
        // Nobody changes tabs as fast as that.
        arrive();
        const says = await as(which, () => tabs[which].purse.withdraw(xlm!, friend, FIFTY)).then(() => "went", (e: Error) => e.message);
        isDone = says === "went" || /did go out/.test(says);
        ways[says.split(/[,.]/)[0]!] = (ways[says.split(/[,.]/)[0]!] ?? 0) + 1;
        if (!isDone) await rest(any(8));
      }
      assert.equal(exits.length, 1, `round ${round}`);
      await back;
      // Nobody follows them any more.
      stellar.paid = 10n ** 18n;
      await settled(() => ([0, 1] as const).every((which) => as(which, () => tabs[which].purse.outs.every(({ isPaid, isBack }) => isPaid || isBack))));
      clearInterval(late);
      assert.deepEqual(tabs.map(({ said }) => said.filter((text) => text !== "never went out")), [[], []]);
      stellar.paid = 0n;
    });
  }
  assert.ok(Object.keys(ways).length >= 5, JSON.stringify(ways));
});

test("on a page without https money can leave, and one turn within another of another name is not waited for by itself", async () => {
  const { locks } = navigator, { randomUUID } = crypto;
  Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const { open, exits } = playing(), purse = open(), [xlm] = purse.coins, order: string[] = [];
    await purse.withdraw(xlm!, friend, FIFTY);
    assert.equal(exits.length, 1);
    await Promise.all([1, 2].map((n) => inTurn("one", async () => { order.push(`${n} begins`); await rest(5); order.push(`${n} ends`); })));
    assert.deepEqual(order, ["1 begins", "1 ends", "2 begins", "2 ends"]);
  } finally {
    Object.defineProperty(crypto, "randomUUID", { value: randomUUID, configurable: true });
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  }
});

test("a paid one whose transaction didn't show in time has it looked up once more by the next page, which says nothing of it", async () => {
  const { flyby, account } = playing(), said: string[] = [];
  const page = () => new Purse(flyby, "app", account, () => {}, () => said.push("over"));
  const value = nativeToScVal({ player: Buffer.from(address(2)), to: me, amount: FIFTY, total: FIFTY });
  // Pages of earlier tests may still look for theirs.
  const operator = nativeToScVal(flyby.status.operator, { type: "u32" }).toXdr("base64");
  let isThere = false, asks = 0;
  mock.method(rpc.Server.prototype, "getEvents", async ({ filters }: { filters: { topics: string[][] }[] }) => {
    if (filters[0]!.topics[0]![1] === operator) asks++;
    return { events: isThere ? [{ txHash: "ours", value }] : [] };
  });
  const out = { symbol: "XLM", to: me, amount: String(FIFTY), total: String(FIFTY), calls: called(), isPaid: true };
  const old = { ...out, id: "too long ago", at: Date.now() - 13 * 3_600_000 };
  for (const one of [{ ...out, id: "a", at: Date.now() - 3_600_000 }, old]) keep(page(), one);
  const first = page(), look = () => void first.resume(who, (text) => said.push(text));
  look();
  look();
  await settled(() => asks === 5);
  await rest(60);
  look();
  await rest(60);
  assert.deepEqual([asks, first.outs[0]!.tx], [5, undefined], "each page looks for it once, and not for one that Stellar's servers no longer show");
  isThere = true;
  const next = page();
  void next.resume(who, (text) => said.push(text));
  await settled(() => next.outs[0]!.tx === "ours");
  await rest(30);
  assert.deepEqual([asks, next.outs[1], said], [6, old, []]);
});

test("a paid one whose transaction can't even be asked for breaks nothing, and stays as it is", async (t) => {
  const { flyby, account } = playing(), warned = t.mock.method(console, "warn", () => {}).mock;
  flyby.status.tokens[1]!.stellar = "no address";
  const purse = new Purse(flyby, "app", account);
  const out = { id: "a", symbol: "TESTUSD", to: me, amount: String(FIFTY), total: String(FIFTY), calls: called(), isPaid: true, at: Date.now() };
  keep(purse, out);
  // Asked for itself, as what nobody catches fails the file and no test in it.
  await purse["link"](out);
  assert.ok(warned.calls.some(({ arguments: [text] }) => /does not show the transaction/.test(text)));
  assert.deepEqual(purse.outs, [out]);
});

test("whoever closes the panel while an earlier one is looked up has nothing sent, also when the call was to go once more", async () => {
  const { open, world, exits, calls } = playing(), purse = open(), [xlm] = purse.coins;
  let isOpen = true;
  const still = () => { if (!isOpen) throw new Told("Nothing was sent, as you closed this before it was ready."); };
  keep(purse, { id: "a", symbol: "XLM", to: friend, amount: String(TOKEN), calls: called(), at: Date.now() });
  world.indexes = 40n;
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY, (text) => { if (text.startsWith("One moment")) isOpen = false; }, still), /as you closed this/);
  assert.deepEqual([exits.length, purse.outs.map(({ id }) => id)], [0, ["a"]]);
  isOpen = true;
  calls.send = async () => {
    isOpen = false;
    throw new sdk.TooFewTokens("too few");
  };
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY, () => {}, still), /as you closed this/);
  assert.deepEqual([exits.length, purse.outs[0]!.isBack], [0, true]);
});

test("what an account reserves for others or offers for sale can't be sent, and what others reserve for it can", async () => {
  const { open } = playing(), purse = open(), [xlm] = purse.coins;
  const free = async (numSponsoring: number, numSponsored: number) => {
    stellar.more = { numSponsoring, numSponsored };
    return (await purse.there(xlm!)).free;
  };
  const plain = await free(0, 0), HALF = TOKEN / 2n;
  assert.deepEqual([plain - await free(3, 0), await free(0, 1) - plain], [3n * HALF, HALF]);
  // Another 7 XLM on offer, of which the rest is as before.
  stellar.offered = 7n * TOKEN;
  assert.equal(await free(0, 0), plain, "what is offered counts once");
  const it = playing(), next = it.open(), { seen, fill } = bringing(it);
  await next.bring(who, next.coins[1]!, TOKEN, {}, fill);
  assert.deepEqual(seen.fees, [95_000_000n], "and so for the fee");
  Object.assign(stellar, { offered: 0n, more: undefined });
});

test("a press while this page and another tab look up an earlier one says so, and blames nobody", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  keep(purse, { id: "a", symbol: "XLM", to: friend, amount: String(TOKEN), calls: called(), at: Date.now() });
  Object.assign(world, { indexes: 40n });
  for (const page of [purse, open()]) void page.resume(who);
  const said: string[] = [];
  await purse.withdraw(xlm!, me, FIFTY, (text) => said.push(text));
  assert.equal(said[0], "One moment, looking up an earlier withdrawal");
  assert.deepEqual(exits.map(({ to }) => to), [me]);
});

test("each coin leaves by itself", async () => {
  const { open, balances, exits } = playing(), purse = open(), [, dollar] = purse.coins;
  await purse.withdraw(dollar!, friend, FIFTY);
  assert.deepEqual([Object.values(balances), exits.length], [[100n * TOKEN, FIFTY], 1]);
});

test("the transaction that paid is found also behind a page full of others", async () => {
  const { open } = playing(), purse = open(), [xlm] = purse.coins;
  const event = (txHash: string, n: number) => ({ txHash, value: nativeToScVal({ player: Buffer.alloc(32, n), to: me, amount: FIFTY, total: FIFTY }) });
  const others = Array.from({ length: 1000 }, () => event("others", 3));
  mock.method(rpc.Server.prototype, "getEvents", async ({ cursor }: { cursor?: string }) => (cursor ? { events: [event("ours", 2)] } : { events: others, cursor: "next" }));
  stellar.paid = FIFTY;
  await purse.withdraw(xlm!, me, FIFTY);
  await settled(() => !!purse.outs[0]!.tx);
  assert.equal(purse.outs[0]!.tx, "ours");
});

test("a browser that has no room sends to their own account all the same, and to nobody else", async () => {
  const { open, exits } = playing(), purse = open(), [xlm] = purse.coins;
  mock.method(localStorage, "setItem", (() => { throw new Error("QuotaExceededError"); }) as never);
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /no room to note where the money goes, so nothing was sent\. Free some space .* but not this site's/);
  assert.deepEqual(exits, []);
  await purse.withdraw(xlm!, me, FIFTY);
  assert.deepEqual([exits.length, purse.outs.length], [1, 1]);
});

test("a press sends nothing if the page has just found that the one before went out, and hasn't said so", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins, now = Date.now();
  let ahead = 0;
  const clock = mock.method(Date, "now", () => now + (ahead += 1000));
  Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), NoWord);
  clock.mock.restore();
  world.isSilent = false;
  await settled(() => !!purse.outs[0]!.total);
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /did go out, so nothing more was sent\. Press again/);
  assert.equal(exits.length, 1);
  sees(purse);
  await purse.withdraw(xlm!, friend, TOKEN);
  sees(purse);
  await purse.withdraw(xlm!, friend, TOKEN);
  assert.equal(exits.length, 3, "one that had its answer keeps nobody waiting");
});

/** Has deposits do as the SDK's: what is signed is kept before it is sent, and one that is kept is finished instead of making another. */
function bringing({ flyby, balances }: ReturnType<typeof playing>) {
  const seen = { signed: 0, sent: [] as string[], isSilent: false, fees: [] as (bigint | undefined)[] };
  flyby.deposit = async (from, token, _to, sum, kept) => {
    if (!kept!.get()) {
      await (from as sdk.StellarSigner).signTransaction("", {} as never);
      kept!.set(`signed-${++seen.signed}-for-${sum}`);
    }
    const xdr = kept!.get()!;
    assert.equal(xdr.split("-for-")[1], String(sum), "the same call as the one that is kept");
    if (!seen.sent.includes(xdr)) {
      seen.sent.push(xdr);
      stellar.there -= sum;
      balances[Object.keys(balances)[token === XLM ? 0 : 1]!]! += sum;
    }
    if (seen.isSilent) throw new NoAnswer("Stellar does not say what became of the transaction");
    return "hash";
  };
  return { ...seen, seen, fill: async (_net: unknown, _account: string, below?: bigint) => void seen.fees.push(below) };
}

test("an amount comes from Stellar, its fee is paid, and the next one is another one", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  const told: unknown[] = [];
  assert.equal(await purse.bring(who, dollar!, FIFTY, { asks: () => told.push("asks"), sent: (hash) => told.push(hash) }, fill), FIFTY);
  assert.deepEqual([told, stellar.there, purse.coming(dollar!)], [["asks", "hash"], 940n * TOKEN, 0n]);
  // A fee, and what the account has to keep by itself and for what it holds.
  assert.deepEqual(seen.fees, [25_000_000n]);
  await purse.bring(who, dollar!, TOKEN, {}, fill);
  assert.equal(seen.sent.length, 2);
});

test("never more comes than the account can send, and of XLM it keeps what it needs", async () => {
  const it = playing(), purse = it.open(), [xlm, dollar] = purse.coins, { seen, fill } = bringing(it);
  const steps = { asks: () => assert.fail("asked") };
  assert.deepEqual(await purse.there(dollar!), { all: 990n * TOKEN, free: 990n * TOKEN });
  assert.deepEqual(await purse.there(xlm!), { all: 990n * TOKEN, free: 9_875_000_000n });
  await assert.rejects(purse.bring(who, xlm!, 9_875_000_001n, steps, fill), /less than that to send, so nothing was sent/);
  assert.equal(await purse.bring(who, xlm!, 9_875_000_000n, {}, fill), 9_875_000_000n);
  seen.sent.length = 0;
  stellar.there = TOKEN;
  assert.equal((await purse.there(xlm!)).free, 0n);
  stellar.isDown = true;
  await assert.rejects(purse.bring(who, dollar!, TOKEN, steps, fill), /Stellar didn't answer, so nothing was sent/);
  assert.deepEqual([seen.sent, seen.fees], [[], []]);
});

test("whoever brings money has what pays for calls before they approve it, and gets none if they have enough", async () => {
  for (const [has, says] of [[0n, ["faucet", "asks"]], [ENOUGH, ["asks"]]] as const) {
    const it = playing(), purse = it.open(), [, dollar] = purse.coins, { fill } = bringing(it), told: string[] = [];
    mock.method(it.flyby, "faucet", async () => void told.push("faucet"));
    Object.assign(it.flyby.client, { getBalance: async () => ({ rawBalance: has }) });
    await purse.bring(who, dollar!, TOKEN, { asks: () => told.push("asks") }, fill);
    assert.deepEqual(told, says);
  }
});

test("a deposit whose answer was lost is finished by itself, never made twice, and a new one waits for it", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoWord);
  assert.equal(it.open().coming(dollar!), FIFTY);
  await assert.rejects(purse.bring(who, dollar!, TOKEN, {}, fill), /Your \$50\.00 from before is still on its way/);
  const said: string[] = [];
  const resumed = it.open().resume({ ...who, signer: async () => ({ ...signer(me), signTransaction: () => assert.fail("nobody is asked again") }) }, (text) => said.push(text));
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(said, [], "it goes on asking");
  seen.isSilent = false;
  await resumed;
  assert.deepEqual([seen.signed, seen.sent.length, said, purse.coming(dollar!)], [1, 1, ["$50.00 from Stellar is here."], 0n]);
});

test("a deposit whose record is gone once it was sent is never called unsent, and is seen through", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it), { deposit } = it.flyby;
  seen.isSilent = true;
  it.flyby.deposit = async (...how) => deposit(...how).finally(() => {
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  });
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), (e: Error) => e instanceof NoWord && e.message === "No answer yet for your $50.00. This page goes on asking while this session runs, also if you open it again later.");
  assert.equal(purse.coming(dollar!), FIFTY);
  // And once more while the page goes on with it by itself.
  await assert.rejects(purse.bring(who, dollar!), NoWord);
  assert.equal(purse.coming(dollar!), FIFTY);
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), /still on its way/);
  it.flyby.deposit = deposit;
  seen.isSilent = false;
  const said: string[] = [];
  await purse.resume(who, (text) => said.push(text));
  assert.deepEqual([said, seen.sent.length, purse.coming(dollar!)], [["$50.00 from Stellar is here."], 1, 0n]);
});

test("one that Stellar can't say anything of any more is told of and forgotten", async (t) => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoWord);
  for (const [error, says] of [["Stellar cannot say whether the transaction ab landed", /don't know yet whether it went through/]] as const) {
    it.flyby.deposit = async (...how) => {
      how[4]!.set();
      throw new Error(error);
    };
    const said: string[] = [];
    await purse.resume(who, (text) => said.push(text));
    assert.match(said.join(), says);
    assert.equal(purse.coming(dollar!), 0n);
  }
  // Offline too it isn't called unsent.
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  t.after(() => Reflect.deleteProperty(navigator, "onLine"));
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), /cannot say whether/);
});

test("a deposit that was approved and can't be sent any more asks nobody anew", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoWord);
  it.flyby.deposit = async (from, ...rest) => {
    rest[3]!.set();
    rest[3]!.anew!();
    await (from as sdk.StellarSigner).signTransaction("", {} as never);
    return "hash";
  };
  const said: string[] = [];
  await purse.resume({ ...who, signer: async () => ({ ...signer(me), signTransaction: () => assert.fail("nobody pressed anything") }) }, (text) => said.push(text));
  assert.deepEqual(said, ["The deposit you approved wasn't sent in time, so nothing was taken. You can add it again."]);
  // Another sum takes another press, and is what is signed then.
  const { seen: next, fill: pays } = bringing(it);
  await purse.bring(who, dollar!, TOKEN, {}, pays);
  assert.deepEqual(next.sent, [`signed-1-for-${TOKEN}`]);
});

test("whoever is offline before anything is signed hears that nothing was sent, both ways", async (t) => {
  const it = playing(), purse = it.open(), [xlm, dollar] = purse.coins, { seen, fill } = bringing(it);
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  t.after(() => Reflect.deleteProperty(navigator, "onLine"));
  const no = async () => { throw new TypeError("fetch failed"); };
  it.flyby.client.getChainTip = no;
  const says = (e: Error) => e instanceof Told && e.message === "You're offline, so nothing was sent. Connect and try again.";
  await assert.rejects(purse.withdraw(xlm!, me, TOKEN), says);
  await assert.rejects(purse.bring({ ...who, signer: no }, dollar!, FIFTY, {}, fill), says);
  assert.deepEqual([purse.outs, purse.coming(dollar!), seen.sent], [[], 0n, []]);
});

test("a wallet that says no leaves everything as it was", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  const no = { ...who, signer: async () => ({ ...signer(me), signTransaction: async () => { throw new WalletError("The wallet did not approve it"); } }) };
  await assert.rejects(purse.bring(no, dollar!, FIFTY, {}, fill), WalletError);
  assert.deepEqual([purse.coming(dollar!), seen.sent], [0n, []]);
  const steps: string[] = [];
  assert.equal(await purse.bring(who, dollar!, FIFTY, { asks: () => steps.push("asks"), signed: () => steps.push("signed"), sent: () => steps.push("sent") }, fill), FIFTY);
  assert.deepEqual(steps, ["asks", "signed", "sent"]);
});

test("two tabs bring it once", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it);
  let approve = () => {}, waits = 0;
  const first = one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill);
  await new Promise((done) => setTimeout(done, 20));
  const second = other.bring(who, dollar!, FIFTY, { prepare: () => assert.fail("nobody is asked twice"), waits: () => void waits++ }, fill);
  await new Promise((done) => setTimeout(done, 20));
  approve();
  assert.deepEqual([await first, await second, waits, seen.sent.length], [FIFTY, 0n, 1, 1]);
});

test("a press doesn't wait for ever for another tab's deposit", async (t) => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it), { timeout } = AbortSignal, asked: number[] = [];
  let approve = () => {};
  const first = one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill);
  await new Promise((done) => setTimeout(done, 20));
  t.mock.method(AbortSignal, "timeout", (ms: number) => { asked.push(ms); return timeout.call(AbortSignal, 20); });
  await assert.rejects(other.bring(who, dollar!, FIFTY, {}, fill), /Your other tab is still adding money, so nothing was sent from this one\. Finish it there or close that tab, then try again\./);
  assert.deepEqual([asked, seen.sent.length], [[60_000], 0]);
  t.mock.restoreAll();
  approve();
  assert.deepEqual([await first, seen.sent.length], [FIFTY, 1]);
});

test("a tab that waited for another, and then finishes that one's deposit, says how much came", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it);
  let approve = () => {};
  // Only the first gets no answer.
  const { deposit } = it.flyby;
  seen.isSilent = true;
  it.flyby.deposit = (...how) => deposit(...how).finally(() => (seen.isSilent = false));
  const first = one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill);
  await new Promise((done) => setTimeout(done, 20));
  const lost = assert.rejects(first, NoWord);
  const second = other.bring(who, dollar!, 5n * TOKEN, {}, fill);
  await new Promise((done) => setTimeout(done, 20));
  approve();
  await lost;
  assert.deepEqual([await second, seen.sent], [FIFTY, [`signed-1-for-${FIFTY}`]]);
});

test("a tab whose account was slow to answer brings nothing if another one's deposit has no end by then", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it);
  let ready = () => {};
  const slow = { ...who, signer: () => new Promise<ReturnType<typeof signer>>((done) => (ready = () => done(signer(me)))) };
  // Of the same amount, so that it could pass for this one.
  const second = assert.rejects(other.bring(slow, dollar!, FIFTY, { asks: () => assert.fail("nobody is asked twice") }, fill), /Your \$50\.00 from before is still on its way/);
  seen.isSilent = true;
  await assert.rejects(one.bring(who, dollar!, FIFTY, {}, fill), NoWord);
  seen.isSilent = false;
  ready();
  await second;
  assert.deepEqual([seen.sent.length, other.coming(dollar!)], [1, FIFTY]);
});

test("a tab that takes another one's deposit over and then gets no answer never says that nothing was sent", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it), { deposit } = it.flyby;
  let approve = () => {}, turns = 0;
  it.flyby.deposit = async (...how) => {
    const hash = await deposit(...how);
    if (!turns++) throw new NoAnswer("Stellar does not say what became of the transaction");
    return hash;
  };
  const first = assert.rejects(one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill), NoWord);
  await new Promise((done) => setTimeout(done, 20));
  const steps: string[] = [];
  const second = assert.rejects(other.bring(who, dollar!, 5n * TOKEN, {
    waits: () => steps.push("waits"),
    sent: () => { steps.push("sent"); throw new TypeError("Failed to fetch"); },
  }, fill), (e: Error) => e instanceof NoWord && e.message.startsWith("No answer yet for your $50.00."));
  await new Promise((done) => setTimeout(done, 20));
  approve();
  await Promise.all([first, second]);
  assert.deepEqual([steps, seen.sent.length, other.coming(dollar!)], [["waits", "sent"], 1, FIFTY]);
});

test("a tab that fails before its turn says so of the one on its way, if there is one", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it);
  let approve = () => {};
  seen.isSilent = true;
  const first = assert.rejects(one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill), NoWord);
  await new Promise((done) => setTimeout(done, 20));
  const signs = async () => {
    await first;
    throw new Error("Too many requests");
  };
  const second = other.bring({ ...who, signer: signs }, dollar!, FIFTY, {}, fill);
  const says = assert.rejects(second, /Your \$50\.00 from before is still on its way/);
  await new Promise((done) => setTimeout(done, 20));
  approve();
  await says;
  assert.equal(seen.sent.length, 1);
});

test("a deposit that another tab sees through is said once in all, and one that a press brings is told by that", async () => {
  const it = playing(), [here, there] = twoTabs(it), [, dollar] = here.purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  const { deposit } = it.flyby;
  let turns = 0;
  // The first gets no answer, and by then the other one is next.
  it.flyby.deposit = async (...how) => {
    if (turns++) seen.isSilent = false;
    return deposit(...how);
  };
  await assert.rejects(here.purse.bring(who, dollar!, FIFTY, {}, fill), NoWord);
  there.hears();
  here.hears();
  await settled(() => there.said.length > 0);
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual([there.said, here.said, seen.sent.length], [["$50.00 from Stellar is here."], [], 1]);
  // One that this page brings itself is told by whoever asked for it.
  const mine = here.purse.bring(who, dollar!, FIFTY, {}, fill);
  await settled(() => !!here.purse.coming(dollar!) || seen.sent.length > 1);
  here.hears();
  assert.equal(await mine, FIFTY);
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual([here.said.length, there.said.length], [0, 1]);
});

test("one whose end could not be told is told once it can be, and stops a second press until it was seen", async () => {
  const it = playing(), told: string[] = [];
  let fails = true;
  const tell = (id: string) => {
    if (fails) throw new Error("The page can't say it yet");
    told.push(id);
  };
  const open = () => new Purse(it.flyby, "app", it.account, () => {}, ({ id }) => tell(id));
  const page = open(), [xlm] = page.coins, one = { symbol: "XLM", to: friend, amount: String(TOKEN), calls: called(), at: Date.now() };
  page["keep"]({ ...one, id: "back", isBack: true, isUntold: true });
  page["keep"]({ ...one, id: "paid", total: "1", isPaid: true, isUntold: true });
  await page.resume(who, () => {});
  await assert.rejects(page.withdraw(xlm!, friend, TOKEN), /did go out, so nothing more was sent/);
  assert.equal(it.exits.length, 0);
  fails = false;
  for (const _ of [1, 2]) await page.resume(who, () => {});
  assert.deepEqual(told.sort(), ["back", "paid"]);
  assert.deepEqual(page.outs.map(({ isUntold }) => isUntold), [true, true]);
  sees(page);
  await page.withdraw(xlm!, friend, TOKEN);
  assert.equal(it.exits.length, 1);
});

test("a press doesn't wait for a tab that sleeps while it looks", { skip: !navigator.locks }, async () => {
  const it = playing(), purse = it.open(), out = { id: "a", symbol: "XLM", to: me, amount: String(TOKEN), at: Date.now(), calls: called() };
  purse["keep"](out);
  let wakes = () => {};
  const sleeps = navigator.locks.request(`${purse["place"]}-a`, () => new Promise<void>((done) => (wakes = done)));
  assert.equal(await purse["settle"](out, 50), undefined, "nobody can tell yet");
  assert.equal(isUnknown(purse.outs[0]!), true);
  // Unless that tab wrote down what it found.
  purse["keep"]({ ...out, total: "1" });
  assert.equal(await purse["settle"](out, 50), true);
  wakes();
  await sleeps;
});

for (const isDeclined of [false, true]) test(`a tab that only follows never brings back a deposit that ${isDeclined ? "failed" : "came"} in another one`, async () => {
  const it = playing(), [here, there] = twoTabs(it), [, dollar] = here.purse.coins, { seen, fill } = bringing(it), { deposit } = it.flyby;
  let [ends, fails] = [() => {}, () => {}];
  it.flyby.deposit = async (...how) => {
    const [from, , , sum, kept] = how;
    await (from as sdk.StellarSigner).signTransaction("", {} as never);
    kept!.set(`signed-0-for-${sum}`);
    await new Promise<void>((done) => (ends = done));
    if (!isDeclined) return deposit(...how);
    kept!.set();
    throw new Error("The balance is too low");
  };
  const mine = here.purse.bring(who, dollar!, FIFTY, {}, fill).catch((e: Error) => e.message);
  await settled(() => !!here.purse.coming(dollar!));
  void there.purse.resume({ ...who, signer: () => new Promise((_, no) => (fails = () => no(new Error("Too many requests")))) }, (text) => there.said.push(text));
  ends();
  assert.equal(await mine, isDeclined ? "The balance is too low" : FIFTY);
  fails();
  await rest(40);
  assert.deepEqual([there.purse.coming(dollar!), seen.sent.length], [0n, isDeclined ? 0 : 1]);
  assert.deepEqual(there.said, [], "the press says it");
});

test("a deposit that Roulette or Tapline kept before they had this is seen through, once", async () => {
  const it = playing(), player = toBase58(address(2)), { seen } = bringing(it);
  const { hub, operator } = it.flyby.status;
  seen.sent.push(`signed-0-for-${FIFTY}`);
  for (const [name, whose, kept] of [["roulette", `${player}-${me}`, `${FIFTY} signed-0-for-${FIFTY}`], ["tapline", `${me}-${player}`, JSON.stringify({ xdr: `signed-0-for-${FIFTY}`, amount: String(FIFTY) })]] as const) {
    localStorage.setItem(`${name}-back-${hub}-${operator}-${whose}`, kept);
    const said: string[] = [];
    await new Purse(it.flyby, name, it.account).resume(who, (text) => said.push(text));
    assert.deepEqual([said, seen.sent.length, Object.keys(localStorage).filter((key) => /-(back|in)-/.test(key))], [["$50.00 from Stellar is here."], 1, []], name);
  }
});

test("one that Roulette or Tapline kept so in an earlier session is listed with what that left", () => {
  const it = playing(), player = toBase58(it.account.address), { hub, operator } = it.flyby.status;
  for (const [name, whose] of [["roulette", `${player}-${me}`], ["tapline", `${me}-${player}`]]) {
    localStorage.setItem(`${name}-back-${hub}-${9000 + operator}-${whose}`, `${FIFTY} signed`);
    const purse = new Purse(it.flyby, name!, it.account);
    void purse.resume(who);
    assert.deepEqual(purse.lost.map(({ symbol, sum }) => [symbol, sum]), [["TESTUSD", FIFTY]], name);
    purse.forget(purse.lost[0]!.place);
    assert.deepEqual(purse.lost, []);
  }
});

test("the file of an earlier session names the token of a deposit that was never seen there, as the kept call has it", async (t) => {
  const it = playing(), { hub, operator, network } = it.flyby.status, theirs = StrKey.encodeContract(Buffer.alloc(32, 77));
  const call = new Contract(StrKey.encodeContract(Buffer.alloc(32, 1))).call("deposit",
    nativeToScVal(me, { type: "address" }), nativeToScVal(9000, { type: "u32" }), nativeToScVal(theirs, { type: "address" }), nativeToScVal(Buffer.alloc(32, 2)), nativeToScVal(FIFTY, { type: "i128" }));
  const xdr = new TransactionBuilder(new Source(me, "1"), { fee: "100", networkPassphrase: network.passphrase }).addOperation(call).setTimeout(60).build().toXdr();
  t.mock.method(console, "warn", () => {});
  const place = `app-in-${hub}-${9000 + operator}-${toBase58(it.account.address)}-${me}-TESTUSD`;
  for (const [kept, isNamed] of [[xdr, true], ["unreadable", false]] as const) {
    localStorage.setItem(place, `${FIFTY} ${kept}`);
    const [lost] = it.open().lost;
    assert.deepEqual([lost!.sum, lost!.isNamed, lost!.old.isWhole, lost!.old.session.status.tokens.map(({ stellar }) => stellar)], [FIFTY, isNamed, isNamed, [XLM, ...(isNamed ? [theirs] : [])]]);
  }
  localStorage.removeItem(place);
});

test("a withdrawal that came in parts has no transaction, and one that came whole before another has its own", async () => {
  const { flyby, account } = playing(), page = () => new Purse(flyby, "app", account);
  const paid = (tx: string, amount: bigint, total: bigint) => ({ txHash: tx, value: nativeToScVal({ player: Buffer.from(address(2)), to: me, amount: amount * TOKEN, total: total * TOKEN }) });
  const out = { symbol: "XLM", to: me, calls: called(), isPaid: true, isSaid: true };
  for (const [events, first, second] of [[[paid("a", 7n, 10n), paid("b", 3n, 10n)], undefined, undefined], [[paid("a", 4n, 4n), paid("b", 6n, 10n)], "a", "b"], [[paid("a", 10n, 10n)], "a", "a"]] as const) {
    mock.method(rpc.Server.prototype, "getEvents", async () => ({ events }));
    const purse = page();
    for (const [id, amount, total] of [["1", 4n, 4n], ["2", 6n, 10n]] as const) assert.equal(await purse["paidIn"]({ ...out, id, at: Date.now(), amount: String(amount * TOKEN), total: String(total * TOKEN) }, XLM), id === "1" ? first : second);
  }
});

test("one that is kept is seen through without the account, which may take long to open or not open at all", async () => {
  for (const how of ["wallet", "passkey"] as const) {
    const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
    seen.isSilent = true;
    await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoWord);
    seen.isSilent = false;
    const { deposit } = it.flyby, from: object[] = [];
    it.flyby.deposit = (...args) => (from.push(args[0]), deposit(...args));
    const said: string[] = [];
    await purse.resume({ address: me, how, signer: async () => { throw new Error("Stellar didn't answer"); } }, (text) => said.push(text));
    assert.deepEqual([said, purse.coming(dollar!), seen.sent.length], [["$50.00 from Stellar is here."], 0n, 1]);
    assert.deepEqual([sdk.addressOf(from[0] as never), "payer" in from[0]!], [me, how === "passkey"]);
  }
});

test("one that an old page leaves behind while there is a new one on its way waits for that, and neither is lost", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it), { hub, operator } = it.flyby.status;
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoWord);
  const old = `app-back-${hub}-${operator}-${toBase58(address(2))}-${me}`;
  localStorage.setItem(old, `${TOKEN} signed-0-for-${TOKEN}`);
  seen.isSilent = false;
  const said: string[] = [];
  await purse.resume(who, (text) => said.push(text));
  assert.deepEqual([said, localStorage.getItem(old)], [["$50.00 from Stellar is here."], `${TOKEN} signed-0-for-${TOKEN}`]);
  await purse.resume(who, (text) => said.push(text));
  assert.deepEqual([said[1], localStorage.getItem(old), seen.sent.length], ["$1.00 from Stellar is here.", null, 2]);
});

test("what a page from before kept is read as it is, also what was half done, and each end is said once", async () => {
  const it = playing(), { hub, operator } = it.flyby.status, player = toBase58(address(2)), { seen } = bringing(it), hash = toBase58(address(98));
  const at = Date.now() - 60_000, more = `"symbol":"XLM","to":"${friend}","amount":"${FIFTY}","calls":[{"hash":"${toBase58(address(99))}","from":"1","until":"301"}]`;
  // Word for word, as those pages wrote them.
  for (const [id, text] of [
    ["asked", `{"id":"asked","symbol":"XLM","to":"${friend}","amount":"${TOKEN}","at":${at},"calls":[{"hash":"${hash}","from":"1","until":"301"}],"isUntold":true}`],
    ["leaving", `{"id":"leaving",${more},"at":${at - 1},"isUntold":false,"total":"${FIFTY}"}`],
    ["unheard", `{"id":"unheard",${more},"at":${at - 2},"isUntold":true,"total":"1","isPaid":true,"tx":"ab"}`],
    ["heard", `{"id":"heard",${more},"at":${at - 3},"isUntold":false,"total":"1","isPaid":true,"tx":"ab"}`],
    ["refused", `{"id":"refused",${more},"at":${at - 4},"isUntold":false,"isBack":true}`],
  ] as const) localStorage.setItem(`app-outs-${hub}-${operator}-${player}-${id}`, text);
  localStorage.setItem(`app-in-${hub}-${operator}-${player}-${me}-TESTUSD`, `${FIFTY} signed-0-for-${FIFTY}`);
  it.world.isSilent = true;
  const page = () => {
    const said: string[] = [];
    const purse = new Purse(it.flyby, "app", it.account, () => {}, ({ id }) => said.push(id));
    void purse.resume(who, (text) => said.push(text));
    return { purse, said };
  };
  const first = page();
  await settled(() => first.said.length === 2);
  assert.deepEqual([first.said, seen.sent.length], [["unheard", "$50.00 from Stellar is here."], 1]);
  assert.deepEqual(first.purse.untold.map(({ id }) => id), ["unheard"], "until the panel has shown it");
  const next = page(), [xlm] = next.purse.coins;
  await rest(30);
  assert.deepEqual(next.said, []);
  it.exits.push({ hash, to: friend, amount: TOKEN, total: FIFTY + TOKEN, block: 5n });
  it.world.isSilent = false;
  await assert.rejects(next.purse.withdraw(xlm!, friend, TOKEN), /The 1 XLM from before did go out, so nothing more was sent/);
  stellar.paid = FIFTY + TOKEN;
  await settled(() => first.said.length + next.said.length === 4);
  await rest(30);
  assert.deepEqual([...first.said.slice(2), ...next.said].sort(), ["asked", "leaving"]);
  assert.equal(it.exits.length, 1);
});

test("an end that nobody was there to hear is said by the next page that they look at, and by none after it", async () => {
  const it = playing(), one = { symbol: "XLM", to: friend, amount: String(TOKEN), calls: called(), at: Date.now() };
  page.hidden = true;
  const [behind] = twoTabs(it);
  behind.hears();
  behind.purse["keep"]({ ...one, id: "a", total: "1", isUntold: false });
  behind.purse["note"]({ ...one, id: "a" }, { isPaid: true });
  page.hidden = false;
  const [front, last] = twoTabs(it);
  front.hears();
  last.hears();
  assert.deepEqual([front.paid, last.paid], [[String(TOKEN)], []]);
});

test("a tab that said it can't tell stops one press also if the record is gone by then, and says why", async () => {
  const { open, world, exits } = playing(), [here, there] = [open(), open()], [xlm] = here.coins, now = Date.now();
  let ahead = 0;
  const clock = mock.method(Date, "now", () => now + (ahead += 1000));
  Object.assign(world, { isSilent: true, fails: new NoAnswer("no answer") });
  await assert.rejects(here.withdraw(xlm!, friend, FIFTY), NoWord);
  clock.mock.restore();
  world.isSilent = false;
  // They hear of it in the other tab, where later ones leave no room for that one.
  await assert.rejects(there.withdraw(xlm!, friend, FIFTY), /did go out/);
  sees(there);
  there["drop"](there.outs[0]!.id);
  await assert.rejects(here.withdraw(xlm!, friend, FIFTY), /The 50 XLM from before ended or was removed in another tab, so nothing more was sent/);
  assert.equal(exits.length, 1);
  await here.withdraw(xlm!, friend, FIFTY);
  assert.equal(exits.length, 2);
});

test("what an earlier session left open is shown and followed, stops nothing new, and says once that it has arrived", async () => {
  const it = playing(), { status } = it.flyby, now = status.operator, one = { symbol: "XLM", to: friend, amount: String(FIFTY), calls: called(), isUntold: true };
  const [xlm, dollar] = it.open().coins;
  // As it was kept while that session ran.
  status.operator = 1000 + now;
  const then = it.open();
  keep(then, { ...one, id: "asked", at: Date.now() - 2 });
  keep(then, { ...one, id: "leaving", at: Date.now() - 1, total: String(FIFTY) });
  localStorage.setItem(then["deposit"](dollar!).place, `${FIFTY} signed`);
  status.operator = now;
  const [here, there] = twoTabs(it), ids = (purse: typeof here.purse) => purse.all.map(({ id }) => id);
  for (const tab of [here, there]) tab.hears();
  await rest(30);
  assert.deepEqual([ids(here.purse), here.purse.outs, here.purse.before.map((old) => old.coming(dollar!)), here.purse.coming(dollar!)], [["leaving", "asked"], [], [FIFTY], 0n]);
  await here.purse.withdraw(xlm!, friend, TOKEN);
  assert.equal(it.exits.length, 1);
  assert.ok(stellar.asked.includes(1000 + now), "its own count is asked for");
  sees(here.purse);
  assert.deepEqual([here.purse.untold, here.purse.outs.length], [[], 1], "what was seen stays where it was kept");
  stellar.paid = FIFTY;
  const all = () => [...here.paid, ...there.paid].filter((sum) => sum === String(FIFTY));
  await settled(() => all().length > 0);
  await rest(30);
  assert.equal(all().length, 1);
  assert.equal(isUnknown(here.purse.all.find(({ id }) => id === "asked")!), true, "nobody can tell any more");
  here.purse.dismiss("asked");
  here.purse.forget(here.purse.lost[0]!.place);
  assert.deepEqual([it.open().all.some(({ id }) => id === "asked"), it.open().before.map((old) => old.coming(dollar!))], [false, [0n]]);
  // Another account's or another player's are none of theirs.
  localStorage.setItem(`app-outs-${status.hub}-7-${toBase58(address(3))}-x`, JSON.stringify({ ...one, id: "x", at: 1 }));
  assert.ok(!ids(it.open()).includes("x"));
});

test("what ended in an earlier session goes after a week once it was said, and nothing else does", () => {
  const it = playing(), { status } = it.flyby, now = status.operator, old = Date.now() - 8 * 86_400_000;
  status.operator = 1000 + now;
  const then = it.open(), one = { symbol: "XLM", to: me, amount: String(FIFTY), calls: called(), at: old };
  keep(then, { ...one, id: "said", total: "1", isPaid: true, isSaid: true });
  keep(then, { ...one, id: "of old", isBack: true });
  keep(then, { ...one, id: "lately", total: "1", isPaid: true, isSaid: true, at: Date.now() });
  keep(then, { ...one, id: "not said", total: "1", isPaid: true, isSaid: false });
  keep(then, { ...one, id: "on its way", total: "1" });
  keep(then, { ...one, id: "asked" });
  status.operator = now;
  assert.deepEqual(it.open().all.map(({ id }) => id).sort(), ["asked", "lately", "not said", "on its way"]);
});

/** The player's address on the session, as the keys that this browser keeps for the app have it. */
const mine = (seed = keys("app-test-keys").engine) => Buffer.from(sdk.engineAddress(sdk.playerOf(Keypair.fromRawEd25519Seed(seed).rawPublicKey())) as Uint8Array).toString("hex");

test("money left in a session that was replaced is found by the note of its tokens, whoever of theirs the hub counts it for", async () => {
  const { open, flyby } = playing(), { hub, operator } = flyby.status, note = (n: number) => localStorage.setItem(`app-tokens-${hub}-${n + operator}`, `${XLM} ${DOLLARS}`);
  for (const n of [0, 1000]) note(n);
  const old = open();
  void old.resume(who);
  await rest(30);
  assert.deepEqual([old.before.length, old.before[0]!.due], [1, undefined], "nobody is asked before somebody looks");
  old.lookBefore("opened");
  await settled(() => !!old.before[0]!.due);
  assert.deepEqual([old.before[0]!.canLeave, old.before[0]!.due, stellar.looks], [false, [], 0]);
  localStorage.removeItem(old.before[0]!["empty"]);
  // A contract of the session holds it for their account, their keys have some, and so have keys that were put aside. One of those can't be read.
  const aside = new Uint8Array(32).fill(5);
  localStorage.setItem("app-older-guest-0", JSON.stringify({ engine: [...aside] }));
  localStorage.setItem("app-older-guest-1", "{");
  Object.assign(stellar, { canLeave: true, dues: { [Buffer.from(sdk.standIn(me) as Uint8Array).toString("hex")]: 90n, [mine()]: 7n, [mine(aside)]: 3n } });
  const purse = open(), [then] = purse.before, both = (sum: bigint) => [{ symbol: "XLM", sum }, { symbol: "TESTUSD", sum }];
  purse.lookBefore("opened");
  await settled(() => !!then!.due);
  assert.deepEqual([then!.session.status.operator, then!.due, then!.older], [1000 + operator, both(97n), [{ seed: aside, sums: both(3n) }]]);
  // Once something of it has arrived, or is taken off the list, what was counted before is old.
  for (const ends of [() => then!["note"](then!.outs[0]!, { isPaid: true }), () => purse.dismiss("a")]) {
    stellar.dues = { [mine()]: 7n };
    keep(then!, { id: "a", symbol: "XLM", to: friend, amount: "5", total: "5", calls: called(), at: Date.now() });
    purse.lookBefore();
    await settled(() => !!then!.due);
    assert.deepEqual(then!.due, both(7n));
    stellar.dues = {};
    ends();
    assert.equal(then!.due, undefined);
    stellar.looks = 0;
    purse.lookBefore();
    await settled(() => !!then!.due);
    assert.deepEqual([then!.due, stellar.looks], [[], 6]);
    // One with nothing left isn't asked again for an hour at a log-out, and as the panel opens not for two minutes. If it still has nothing after an hour, it's a day.
    const note = () => localStorage.getItem(then!["empty"])!.split(" ").map(Number) as [number, number], [at] = note();
    const asks = async (minutes: number, ms: number, why?: "opened") => {
      stellar.looks = 0;
      for (const one of [purse, open()]) {
        localStorage.setItem(then!["empty"], `${Date.now() - minutes * 60_000} ${ms}`);
        one.before[0]!["counted"] = undefined;
        one.lookBefore(why);
        await settled(() => !!one.before[0]!.due && !one.before[0]!["isAsking"]);
      }
      return stellar.looks;
    };
    const HOUR = 3_600_000;
    assert.deepEqual([Date.now() - at < 60_000, note()[1]], [true, HOUR]);
    assert.deepEqual([await asks(1, HOUR, "opened"), await asks(59, HOUR), await asks(23 * 60, 24 * HOUR)], [0, 0, 0]);
    assert.deepEqual([await asks(3, HOUR, "opened"), note()[1]], [12, HOUR]);
    assert.deepEqual([await asks(61, HOUR), note()[1]], [12, 24 * HOUR]);
    assert.equal(await asks(25 * 60, 24 * HOUR), 12);
    localStorage.removeItem(then!["empty"]);
  }
  localStorage.removeItem("app-older-guest-0");
  localStorage.removeItem("app-older-guest-1");
});

test("only a hub without the call has no way out, and any other word of Stellar is asked for again", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { open, flyby } = playing(), { hub, operator } = flyby.status, { lacks } = stellar;
  // The pause before the next try is as long as it is.
  t.mock.method(globalThis, "setTimeout", (work: () => void, ms = 0) => (ms < 10_000 ? really(work, ms) : really(work, ms).unref()));
  localStorage.setItem(`app-tokens-${hub}-${1000 + operator}`, `${XLM} ${DOLLARS}`);
  const purse = open(), [then] = purse.before;
  for (const trouble of [{ isDown: true }, { isDown: false, lacks: "HostError: Error(Budget, ExceededLimit)" }]) {
    Object.assign(stellar, trouble);
    purse.lookBefore("opened");
    await rest(30);
    assert.deepEqual([then!.canLeave, then!.due], [undefined, undefined]);
  }
  // Whoever opens the panel doesn't wait for the pause to end.
  stellar.lacks = lacks;
  await rest(30);
  assert.equal(then!.due, undefined);
  purse.lookBefore("opened");
  await settled(() => !!then!.due);
  assert.equal(then!.canLeave, false);
});

test("no more than three hubs of earlier sessions are asked at a time", async (t) => {
  const { open, flyby } = playing(), { hub, operator } = flyby.status;
  for (let n = 1; n < 9; n++) localStorage.setItem(`app-tokens-${hub}-${n * 1000 + operator}`, `${XLM} ${DOLLARS}`);
  const answers: (() => void)[] = [], purse = open();
  stellar.wait = () => new Promise<void>((done) => answers.push(done));
  t.after(() => { stellar.wait = undefined; });
  purse.lookBefore("opened");
  for (let asked = 3; asked < 9; asked++) {
    await rest(5);
    assert.equal(answers.length, asked);
    answers[asked - 3]!();
  }
  for (const answer of answers) answer();
  await settled(() => purse.before.every(({ due }) => due));
});

test("a record that the player removes leaves the session and its token known, also one of keys that were put aside", () => {
  const { open, flyby, account } = playing(), { hub, operator, network } = flyby.status, theirs = StrKey.encodeContract(Buffer.alloc(32, 77)), aside = new Uint8Array(32).fill(5);
  const call = new Contract(StrKey.encodeContract(Buffer.alloc(32, 1))).call("deposit",
    nativeToScVal(me, { type: "address" }), nativeToScVal(9000, { type: "u32" }), nativeToScVal(theirs, { type: "address" }), nativeToScVal(Buffer.alloc(32, 2)), nativeToScVal(FIFTY, { type: "i128" }));
  const xdr = new TransactionBuilder(new Source(me, "1"), { fee: "100", networkPassphrase: network.passphrase }).addOperation(call).setTimeout(60).build().toXdr();
  const known = () => open().before.map(({ session: { status } }) => [status.operator - operator, status.tokens.map(({ stellar }) => stellar)]);
  localStorage.setItem(`app-in-${hub}-${1000 + operator}-${toBase58(account.address)}-${me}-TESTUSD`, `${FIFTY} ${xdr}`);
  open().forget(open().lost[0]!.place);
  assert.deepEqual([open().lost, known()], [[], [[1000, [XLM, theirs]]]]);
  localStorage.setItem(`app-outs-${hub}-${2000 + operator}-${toBase58(account.address)}-a`, JSON.stringify({ id: "a", symbol: "TESTUSD", token: DOLLARS, to: me, amount: "5", total: "5", calls: called(), at: Date.now() }));
  open().dismiss("a");
  assert.deepEqual([open().all, known()], [[], [[1000, [XLM, theirs]], [2000, [XLM, DOLLARS]]]]);
  localStorage.setItem("app-older-guest-0", JSON.stringify({ engine: [...aside] }));
  localStorage.setItem(`app-given-${hub}-${3000 + operator}-${toBase58(Buffer.from(mine(aside), "hex"))}`, "yes");
  assert.deepEqual(known().map(([n]) => n).sort(), [1000, 2000, 3000]);
  localStorage.removeItem("app-older-guest-0");
});

test("a session is known by the mark of its test money, and still is once its last withdrawal is dropped", async () => {
  const it = playing(), { status } = it.flyby, now = status.operator, player = toBase58(it.account.address);
  localStorage.setItem(`app-given-${status.hub}-${3000 + now}-${player}`, "yes");
  localStorage.setItem(`app-given-${status.hub}-${4000 + now}-${toBase58(address(3))}`, "yes");
  status.operator = 1000 + now;
  const then = it.open();
  keep(then, { id: "a", symbol: "XLM", to: me, amount: "5", total: "5", isPaid: true, isSaid: true, calls: called(), at: Date.now() - 8 * 86_400_000 });
  status.operator = now;
  // Without room for a note it stays.
  const { setItem } = localStorage;
  localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
  const known = () => { const { before } = it.open(); return [before.map(({ session }) => session.status.operator - now).sort(), before.flatMap(({ outs }) => outs).length]; };
  assert.deepEqual(known(), [[1000, 3000], 1]);
  localStorage.setItem = setItem;
  for (const _ of [1, 2]) assert.deepEqual(known(), [[1000, 3000], 0]);
  // XLM is all that this browser knows of them, and the note doesn't make that more. So nothing found there isn't noted as nothing.
  const { before } = it.open();
  assert.deepEqual(before.map(({ isWhole }) => isWhole), [false, false]);
  Object.assign(stellar, { canLeave: true, dues: { [mine()]: 0n, [Buffer.from(sdk.standIn(me) as Uint8Array).toString("hex")]: 0n } });
  await Promise.all(before.map((old) => old["asksHub"]()));
  assert.deepEqual(before.map((old) => [old.due, localStorage.getItem(old["empty"])]), [[[], null], [[], null]]);
});

test("Stellar isn't asked any more about a withdrawal that the player took off the list", async () => {
  const { open } = playing(), [purse, other] = [open(), open()];
  keep(purse, { id: "a", symbol: "XLM", to: friend, amount: "5", total: "5", calls: called(), at: Date.now() });
  stellar.paid = 0n;
  let over = 0;
  for (const tab of [purse, other]) void tab["follow"](tab.outs[0]!).then(() => over++);
  await rest(5);
  assert.equal(over, 0);
  purse.dismiss("a");
  await settled(() => over === 2);
});

test("the file that one tab saved is known in the others", () => {
  const { open } = playing(), [one, other] = [open(), open()];
  assert.equal(other.hasFile, false);
  one.saved();
  assert.deepEqual([one.hasFile, other.hasFile], [true, true]);
});

test("the file that a page without a purse saved is known to one that has it", async () => {
  const { flyby } = session(), { noteSaved } = await import("./wayout.ts"), account = new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] });
  // The one that a session gives a wallet with this key.
  Object.assign(account, { address: sdk.engineAddress(sdk.playerOf(Keypair.fromRawEd25519Seed(keys("app-test-keys").engine).rawPublicKey())) });
  const purse = new Purse(flyby, "app", account);
  assert.equal(purse.hasFile, false);
  noteSaved(flyby, "app");
  assert.equal(purse.hasFile, true);
});

test("a browser with no room to note the file knows for this visit that it was saved", async (t) => {
  const { flyby } = session();
  Object.assign(flyby.status, { operator: 78 });
  const { noteSaved } = await import("./wayout.ts"), account = new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] });
  Object.assign(account, { address: sdk.engineAddress(sdk.playerOf(Keypair.fromRawEd25519Seed(keys("app-test-keys").engine).rawPublicKey())) });
  const purse = new Purse(flyby, "app", account);
  t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", () => { throw new DOMException("Full", "QuotaExceededError"); });
  noteSaved({ status: { ...flyby.status, operator: 77 } }, "app");
  assert.equal(purse.hasFile, false, "that was another session's");
  noteSaved(flyby, "app");
  assert.equal(purse.hasFile, true);
});

test("the file of somebody who has no keys in this browser yet gets new ones, and is a whole one", async () => {
  const { claim, hasKeys, wayOut } = { ...await import("./account.ts"), ...await import("./wayout.ts") }, { flyby } = session();
  assert.equal(claim("elsewhere", me), true);
  assert.equal(hasKeys("elsewhere", me), false);
  Object.assign(globalThis, { location: { hostname: "localhost" } });
  const { key, operator } = wayOut(flyby, "elsewhere");
  Reflect.deleteProperty(globalThis, "location");
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(operator, flyby.status.operator);
  assert.equal(hasKeys("elsewhere", me), true, "and the page goes on with them");
});

test("newer ones push out what has ended, but not what only the file gets out", async () => {
  const { open } = playing(), before = open(), one = { symbol: "XLM", to: me, amount: String(FIFTY), total: "1", calls: called(), isSaid: true, isUntold: false };
  keep(before, { ...one, id: "over", at: 1, isOver: true });
  keep(before, { ...one, id: "paid", at: 2, isPaid: true });
  for (let i = 0; i < 5; i++) keep(before, { ...one, id: `${i}`, at: 3 + i, isPaid: true });
  const purse = open();
  await purse.withdraw(purse.coins[0]!, me, FIFTY);
  const ids = purse.outs.map(({ id }) => id);
  assert.deepEqual([ids.includes("over"), ids.includes("paid")], [true, false]);
});

test("test dollars from an earlier session are looked up as that session's, and without a note of which they were, not at all", async () => {
  const it = playing(), { status } = it.flyby, now = status.operator, [, dollar] = it.open().coins;
  status.operator = 1000 + now;
  const then = it.open(), sent = await then.withdraw(dollar!, me, FIFTY);
  const { token: _, ...bare } = sent;
  keep(then, { ...bare, id: "bare" });
  keep(then, { ...bare, id: "coin", symbol: "XLM" });
  status.operator = now;
  // A new session makes its own.
  const NEW = StrKey.encodeContract(Buffer.alloc(32, 10));
  status.tokens[1]!.stellar = NEW;
  const purse = it.open(), of = (id: string) => purse.all.find((out) => out.id === id)!;
  assert.deepEqual([sent.id, "bare", "coin"].map((id) => purse.tokenOf(of(id))), [DOLLARS, undefined, XLM]);
  stellar.tokens = [];
  stellar.paid = 200n * TOKEN;
  void purse.resume(who);
  await settled(() => !!of(sent.id).isPaid && !!of("coin").isPaid);
  assert.deepEqual([stellar.tokens.includes(NEW), of("bare").isPaid], [false, undefined]);
  // A page that noted the session's tokens while it ran has only one that isn't XLM.
  localStorage.setItem(purse.before[0]!["lists"], `${XLM} ${DOLLARS}`);
  assert.equal(purse.tokenOf(of("bare")), DOLLARS);
});

test("a deposit that Exchange's own button made in an earlier session is listed with the others, until it is removed", () => {
  const it = playing(), { hub, operator } = it.flyby.status, player = toBase58(it.account.address);
  localStorage.setItem(`app-more-1000-${hub}-${operator}-${player}-${me}`, "this one's");
  localStorage.setItem(`app-more-1000-${hub}-${9000 + operator}-${player}-${me}`, "signed");
  localStorage.setItem(`app-more-1000-${hub}-${9000 + operator}-${player}-${friend}`, "another account's");
  const purse = it.open(), ours = () => purse.lost.filter(({ place }) => place.includes(`-${9000 + operator}-`));
  assert.deepEqual(ours().map(({ symbol, sum }) => [symbol, sum]), [["XLM", 1000n * TOKEN]]);
  purse.forget(ours()[0]!.place);
  assert.deepEqual(ours(), []);
});

test("of one that is paid in parts it is known how much of it has arrived, and it has arrived only once all has", async () => {
  const { open } = playing(), purse = open(), one = { symbol: "XLM", to: me, calls: called(), at: Date.now() };
  // All that ever went there: 50, then 20 and 30.
  keep(purse, { ...one, id: "first", at: one.at - 1, amount: String(20n * TOKEN), total: String(70n * TOKEN) });
  keep(purse, { ...one, id: "second", amount: String(30n * TOKEN), total: String(100n * TOKEN) });
  const parts = () => ["first", "second"].map((id) => purse.arrived.get(id));
  stellar.paid = 50n * TOKEN;
  const look = async () => { for (const out of purse.outs) void purse["follow"](out); await rest(30); };
  await look();
  assert.deepEqual(parts(), [undefined, undefined]);
  stellar.paid = 62n * TOKEN;
  await settled(() => parts()[0] === 12n * TOKEN);
  assert.deepEqual([parts()[1], purse.outs.some(({ isPaid }) => isPaid)], [undefined, false]);
  stellar.paid = 75n * TOKEN;
  await settled(() => parts()[1] === 5n * TOKEN);
  assert.deepEqual(purse.outs.map(({ id, isPaid }) => [id, !!isPaid]), [["second", false], ["first", true]]);
  stellar.paid = 100n * TOKEN;
  await settled(() => purse.outs.every(({ isPaid }) => isPaid));
});
