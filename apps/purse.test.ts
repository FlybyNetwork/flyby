// What must hold whatever becomes of the page or of an answer: one press moves money once, nothing is called paid before the hub has
// paid it, and nothing is called failed while it may still arrive.

import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, nativeToScVal, rpc, StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, type Exits, exiting, localStorage, session, signer } from "./pretend.ts";
import { Told } from "./money.ts";
import type { SignedIn } from "./signin.ts";
import { WalletError } from "./wallet.ts";

const { NoAnswer, NotTaken, TOKEN } = sdk;
const XLM = StrKey.encodeContract(Buffer.alloc(32, 8)), DOLLARS = StrKey.encodeContract(Buffer.alloc(32, 9));
/** What Stellar has: how much of each player's cash-outs it has paid, and what the account holds. */
const stellar = { paid: 0n, isDown: false, there: 990n * TOKEN, more: undefined as object | undefined };
mock.module("@flyby/sdk", { namedExports: { ...sdk, openHub: () => ({ paid: async () => {
  if (stellar.isDown) throw new Error("no answer");
  return { result: stellar.paid };
} }) } });
mock.module("./trust.ts", { namedExports: {
  isXlm: (_net: unknown, token: string) => token === XLM,
  heldThere: async () => {
    if (stellar.isDown) throw new Error("429");
    return stellar.there;
  },
  entryOf: async () => ({ numSubEntries: 1, ext: stellar.more ? { type: "v1", v1: { ext: { type: "v2", v2: stellar.more } } } : { type: "v0" } }),
} });
const { isOld, isUnknown, NoWord, Purse } = await import("./purse.ts");
const { Account } = await import("./account.ts");

const [me, friend] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const who: SignedIn = { address: me, how: "wallet", signer: async () => signer(me) };
const FIFTY = 50n * TOKEN;

type Exit = { to: string; amount: bigint; total: bigint; block: bigint; of?: ContractAddress };
let sessions = 0;
/** A player with 100 of each coin. `next` says what becomes of the next call that sends money, and whether it runs. */
function playing() {
  const { flyby, balances } = session();
  // One of its own, as the pages of an earlier test still go on asking.
  flyby.status.operator = ++sessions;
  flyby.status.tokens.forEach((token, i) => Object.assign(token, { stellar: [XLM, DOLLARS][i] }));
  const exits: Exit[] = [];
  const world = { exits, tip: 10n, runs: true, fails: undefined as Error | undefined, isSilent: false, indexes: 500n, late: 0n };
  for (const token of Object.keys(balances)) balances[token] = 100n * TOKEN;
  const { ExitEvent } = flyby_engine.v0_1;
  mock.method(ExitEvent, "filter", () => ({}));
  mock.method(ExitEvent, "decode", ({ to, amount, total, of = address(2) }: Exit) => ({ topics: { player: of }, fields: { to: sdk.toEngine(to), amount, total } }));
  mock.method(ExitEvent, "singleFromReceipt", (it: Exit) => ({ fields: it }));
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: (world.tip += 60n) }),
    getEvents: async ({ start }: { start: { anchor: { blockHeight: bigint } } }) => {
      if (world.isSilent) throw new Error("no events");
      world.tip += world.indexes;
      return { events: exits.filter(({ block }) => block >= start.anchor.blockHeight && block <= world.tip).map((event) => ({ event, blockHeight: event.block })), nextCursor: null, latestIndexedBlockHeight: world.tip };
    },
  });
  const send = async ({ token, to, amount, until }: Exits) => {
    const { runs, fails } = world;
    Object.assign(world, { runs: true, fails: undefined });
    let exit: Exit | undefined;
    if (runs) {
      balances[toBase58(token)]! -= amount;
      exit = { to, amount, total: exits.filter((one) => one.to === to).reduce((sum, one) => sum + one.amount, amount), block: (world.tip += 1n) + world.late };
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
const settled = async (is: () => boolean) => {
  for (const end = performance.now() + 5000; !is(); await new Promise((done) => setTimeout(done, 5))) if (performance.now() > end) assert.fail("It takes too long");
};

beforeEach(() => {
  Object.assign(stellar, { paid: 0n, isDown: false, there: 990n * TOKEN, more: undefined });
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) }));
  mock.method(rpc.Server.prototype, "getHealth", async () => ({ oldestLedger: 1, latestLedger: 1000 }));
  mock.method(rpc.Server.prototype, "getEvents", async () => ({ events: [] }));
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: 6n, stateBlockHeight: 1n }) });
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
    { txHash: "others", value: nativeToScVal({ player: Buffer.alloc(32, 3), to: me, total: FIFTY }) },
    { txHash: "ours", value: nativeToScVal({ player: Buffer.from(player), to: me, total: FIFTY }) },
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
  assert.equal(BigInt(out!.until) - BigInt(out!.from), 300n, "what `run` gives every call");
  assert.ok(world.tip > BigInt(out!.until), String(world.tip));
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
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /don't know yet what became of the 50 XLM/);
  assert.equal(exits.length, 1);
  await purse.withdraw(xlm!, me, TOKEN);
  assert.deepEqual(exits.map(({ to }) => to), [friend, me]);
  world.isSilent = false;
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /50 XLM from before did go out, so nothing more was sent/);
  assert.equal(exits.length, 2);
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
    const next = new Purse(flyby, "app", Object.defineProperty(new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] }), "account", { value: me }));
    const said: string[] = [];
    await next.resume(who, (text) => said.push(text));
    await settled(() => next.outs.every(({ total, isBack }) => total || isBack));
    assert.deepEqual([exits.length, next.outs.length, !!next.outs[0]!.isBack], [Number(runs), 1, !runs]);
    if (!runs) assert.deepEqual(said, ["Your 50 XLM didn't go out, so nothing was sent. Your money is still here."]);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
    mock.restoreAll();
  }
});

test("a press in two tabs at once sends it once", async () => {
  const { open, exits } = playing(), [xlm] = open().coins;
  const both = await Promise.allSettled([open(), open()].map((tab) => tab.withdraw(xlm!, friend, FIFTY)));
  assert.deepEqual(both.map(({ status }) => status), ["fulfilled", "rejected"]);
  assert.match(String((both[1] as PromiseRejectedResult).reason), /other tab is busy with a withdrawal/);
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
  }
  assert.deepEqual([exits.length, asks.mock.callCount()], [2, 0]);
  has(async () => ({ rawBalance: 0n }));
  await purse.withdraw(xlm!, me, TOKEN);
  assert.deepEqual([exits.length, asks.mock.callCount()], [3, 1]);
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
    await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /This page goes on asking/);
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

/** Two tabs, and what each was told. */
function twoTabs(it: ReturnType<typeof playing>) {
  return [0, 1].map(() => {
    const paid: string[] = [], said: string[] = [];
    const purse = new Purse(it.flyby, "app", it.account, () => {}, ({ amount }) => paid.push(amount));
    return { purse, paid, said, hears: () => void purse.resume(who, (text) => said.push(text)) };
  }) as [Tab, Tab];
}
type Tab = { purse: InstanceType<typeof Purse>; paid: string[]; said: string[]; hears(): void };

test("each tab says once that it has arrived, whichever sees it first", async () => {
  for (const isOtherFirst of [false, true]) {
    stellar.paid = 0n;
    const it = playing(), [here, there] = twoTabs(it), [xlm] = here.purse.coins;
    for (const tab of [here, there]) tab.hears();
    await here.purse.withdraw(xlm!, me, FIFTY);
    there.hears();
    const { outs } = here.purse, [first, second] = isOtherFirst ? [there, here] : [here, there];
    // One of them has its look at the hub, and notes it.
    first.purse["note"](outs[0]!.id, { isPaid: true });
    second.hears();
    second.hears();
    await settled(() => here.paid.length > 0 && there.paid.length > 0);
    stellar.paid = FIFTY;
    await new Promise((done) => setTimeout(done, 40));
    assert.deepEqual([here.paid, there.paid, here.said, there.said], [[String(FIFTY)], [String(FIFTY)], [], []], String(isOtherFirst));
  }
});

test("each tab says once that one never went out, whichever finds it", async () => {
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
    first.purse["note"](here.purse.outs[0]!.id, { isBack: true });
    second.hears();
    second.hears();
    await new Promise((done) => setTimeout(done, 40));
    const says = ["Your 50 XLM didn't go out, so nothing was sent. Your money is still here."];
    assert.deepEqual([here.said, there.said, it.exits.length], [says, says, 0], String(isOtherFirst));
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
  for (let i = 1; i <= 7; i++) {
    const id = await purse.withdraw(xlm!, me, BigInt(i) * TOKEN);
    await settled(() => !!purse.outs.find((out) => out.id === id)!.isPaid);
  }
  assert.equal(purse.outs.filter(({ to }) => to === friend).length, 1);
  assert.equal(purse.outs.length, 6);
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /We don't know yet what became of the 50 XLM from before/);
  world.isSilent = false;
  await assert.rejects(open().withdraw(xlm!, friend, FIFTY), /did go out, so nothing more was sent/);
  assert.equal(exits.filter(({ to }) => to === friend).length, 1);
});

test("of two alike each has its own exit: one that never ran is not taken for the later one", async (t) => {
  for (const [isEarly, isLooking] of [[false, false], [true, false], [false, true], [true, true]]) {
    const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins, now = Date.now();
    let ahead = 0;
    const clock = t.mock.method(Date, "now", () => now + (ahead += 1000));
    Object.assign(world, { runs: false, isSilent: true, fails: new NoAnswer("no answer") });
    await assert.rejects(purse.withdraw(xlm!, me, FIFTY), NoWord);
    const old = purse.outs[0]!;
    // Slow blocks, so that the second one runs while the first still could.
    world.tip = isEarly ? BigInt(old.from) : 5000n;
    // A look at the first one goes on all the while that the second is pressed.
    const look = isLooking ? open()["settle"](old, 1e9) : undefined;
    await purse.withdraw(xlm!, me, FIFTY);
    if (!isEarly && !isLooking) {
      // Even if a look at the first one began before the second was noted.
      assert.ok(exits[0]!.block > BigInt(old.until));
      localStorage.setItem(purse["place"], JSON.stringify(purse.outs.filter(({ id }) => id === old.id)));
    }
    clock.mock.restore();
    world.isSilent = false;
    void open().resume(who);
    await settled(() => !!purse.outs.find(({ id }) => id === old.id)!.isBack);
    assert.deepEqual([await look, exits.length], [isLooking ? false : undefined, 1]);
  }
});

test("looking one up reads no further than the blocks it can run in, and takes no one else's", async () => {
  const { open, world, exits, flyby } = playing(), purse = open(), [xlm] = purse.coins;
  const one = { to: me, amount: FIFTY, total: FIFTY };
  exits.push({ ...one, block: 20n, of: address(7) }, { ...one, block: 400n, of: address(7) }, { ...one, block: 401n });
  world.tip = 1_000_000n;
  localStorage.setItem(purse["place"], JSON.stringify([{ id: "a", symbol: "XLM", to: me, amount: String(FIFTY), from: "1", until: "301", at: Date.now() }]));
  // Each page has one event, and there is always one more.
  let pages = 0;
  const { getEvents } = flyby.client;
  flyby.client.getEvents = (async (asked: { limit: number; cursor?: string; start?: object }) => {
    if (asked.limit === 1) return getEvents(asked as never);
    pages++;
    const at = Number(asked.cursor ?? 0);
    return { events: exits.slice(at, at + 1).map((event) => ({ event, blockHeight: event.block })), nextCursor: String(at + 1), latestIndexedBlockHeight: world.tip };
  }) as never;
  void purse.resume(who);
  await settled(() => !!purse.outs[0]!.isBack);
  assert.equal(pages, 2);
});

test("whoever closes the panel while an earlier one is looked up has nothing sent, also when the call was to go once more", async () => {
  const { open, world, exits, calls } = playing(), purse = open(), [xlm] = purse.coins;
  let isOpen = true;
  const still = () => { if (!isOpen) throw new Told("Nothing was sent, as you closed this before it was ready."); };
  localStorage.setItem(purse["place"], JSON.stringify([{ id: "a", symbol: "XLM", to: friend, amount: String(TOKEN), from: "1", until: "301", at: Date.now() }]));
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

test("what an account reserves for others can't be sent, and what others reserve for it can", async () => {
  const { open } = playing(), purse = open(), [xlm] = purse.coins;
  const free = async (numSponsoring: number, numSponsored: number) => {
    stellar.more = { numSponsoring, numSponsored };
    return (await purse.there(xlm!)).free;
  };
  const plain = await free(0, 0), HALF = TOKEN / 2n;
  assert.deepEqual([plain - await free(3, 0), await free(0, 1) - plain], [3n * HALF, HALF]);
});

test("a press while this page and another tab look up an earlier one says so, and blames nobody", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  localStorage.setItem(purse["place"], JSON.stringify([
    { id: "a", symbol: "XLM", to: friend, amount: String(TOKEN), from: "1", until: "301", at: Date.now() },
  ]));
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
  const event = (txHash: string, n: number) => ({ txHash, value: nativeToScVal({ player: Buffer.alloc(32, n), to: me, total: FIFTY }) });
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
  await assert.rejects(purse.withdraw(xlm!, friend, FIFTY), /no room to note where the money goes, so nothing was sent/);
  assert.deepEqual(exits, []);
  await purse.withdraw(xlm!, me, FIFTY);
  assert.deepEqual([exits.length, purse.outs.length], [1, 1]);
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
  await assert.rejects(purse.bring(who, xlm!, 988n * TOKEN, steps, fill), /less than that to send, so nothing was sent/);
  stellar.there = TOKEN;
  assert.equal((await purse.there(xlm!)).free, 0n);
  stellar.isDown = true;
  await assert.rejects(purse.bring(who, dollar!, TOKEN, steps, fill), /Stellar didn't answer, so nothing was sent/);
  assert.deepEqual([seen.sent, seen.fees], [[], []]);
});

test("a deposit whose answer was lost is finished by itself, never made twice, and a new one waits for it", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoAnswer);
  assert.equal(it.open().coming(dollar!), FIFTY);
  await assert.rejects(purse.bring(who, dollar!, TOKEN, {}, fill), /Your 50 TESTUSD from before is still on its way/);
  const said: string[] = [];
  const resumed = it.open().resume({ ...who, signer: async () => ({ ...signer(me), signTransaction: () => assert.fail("nobody is asked again") }) }, (text) => said.push(text));
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(said, [], "it goes on asking");
  seen.isSilent = false;
  await resumed;
  assert.deepEqual([seen.signed, seen.sent.length, said, purse.coming(dollar!)], [1, 1, ["50 TESTUSD from Stellar is here."], 0n]);
});

test("one that Stellar can't say anything of any more is told of and forgotten", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoAnswer);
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
});

test("a deposit that was approved and can't be sent any more asks nobody anew", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  await assert.rejects(purse.bring(who, dollar!, FIFTY, {}, fill), NoAnswer);
  it.flyby.deposit = async (from, ...rest) => {
    rest[3]!.set();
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

test("a wallet that says no leaves everything as it was", async () => {
  const it = playing(), purse = it.open(), [, dollar] = purse.coins, { seen, fill } = bringing(it);
  const no = { ...who, signer: async () => ({ ...signer(me), signTransaction: async () => { throw new WalletError("The wallet did not approve it"); } }) };
  await assert.rejects(purse.bring(no, dollar!, FIFTY, {}, fill), WalletError);
  assert.deepEqual([purse.coming(dollar!), seen.sent], [0n, []]);
  assert.equal(await purse.bring(who, dollar!, FIFTY, {}, fill), FIFTY);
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

test("a tab that waited for another, and then finishes that one's deposit, says how much came", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it);
  let approve = () => {};
  // Only the first gets no answer.
  const { deposit } = it.flyby;
  seen.isSilent = true;
  it.flyby.deposit = (...how) => deposit(...how).finally(() => (seen.isSilent = false));
  const first = one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill);
  await new Promise((done) => setTimeout(done, 20));
  const lost = assert.rejects(first, NoAnswer);
  const second = other.bring(who, dollar!, 5n * TOKEN, {}, fill);
  await new Promise((done) => setTimeout(done, 20));
  approve();
  await lost;
  assert.deepEqual([await second, seen.sent], [FIFTY, [`signed-1-for-${FIFTY}`]]);
});

test("a tab whose deposit another one sees through says so once, and its own is told as before", async () => {
  const it = playing(), [here, there] = twoTabs(it), [, dollar] = here.purse.coins, { seen, fill } = bringing(it);
  seen.isSilent = true;
  const { deposit } = it.flyby;
  let turns = 0;
  // The first gets no answer, and by then the other one is next.
  it.flyby.deposit = async (...how) => {
    if (turns++) seen.isSilent = false;
    return deposit(...how);
  };
  await assert.rejects(here.purse.bring(who, dollar!, FIFTY, {}, fill), NoAnswer);
  there.hears();
  here.hears();
  await settled(() => here.said.length > 0 && there.said.length > 0);
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual([there.said, here.said, seen.sent.length], [["50 TESTUSD from Stellar is here."], ["Your other tab is done with your 50 TESTUSD from Stellar. Your balance shows what came."], 1]);
  // One that this page brings itself is told by whoever asked for it.
  const mine = here.purse.bring(who, dollar!, FIFTY, {}, fill);
  await settled(() => !!here.purse.coming(dollar!) || seen.sent.length > 1);
  here.hears();
  assert.equal(await mine, FIFTY);
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(here.said.length, 1);
});

test("a deposit that Roulette or Tapline kept before they had this is seen through, once", async () => {
  const it = playing(), player = toBase58(address(2)), { seen } = bringing(it);
  const { hub, operator } = it.flyby.status;
  seen.sent.push(`signed-0-for-${FIFTY}`);
  for (const [name, whose, kept] of [["roulette", `${player}-${me}`, `${FIFTY} signed-0-for-${FIFTY}`], ["tapline", `${me}-${player}`, JSON.stringify({ xdr: `signed-0-for-${FIFTY}`, amount: String(FIFTY) })]] as const) {
    localStorage.setItem(`${name}-back-${hub}-${operator}-${whose}`, kept);
    const said: string[] = [];
    await new Purse(it.flyby, name, it.account).resume(who, (text) => said.push(text));
    assert.deepEqual([said, seen.sent.length, Object.keys(localStorage).filter((key) => /-(back|in)-/.test(key))], [["50 TESTUSD from Stellar is here."], 1, []], name);
  }
});
