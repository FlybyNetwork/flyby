// What must hold whatever becomes of the page or of an answer: one press moves money once, nothing is called paid before the hub has
// paid it, and nothing is called failed while it may still arrive.

import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, nativeToScVal, rpc, StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, localStorage, session, signer } from "./pretend.ts";
import type { SignedIn } from "./signin.ts";
import { WalletError } from "./wallet.ts";

const { NoAnswer, NotTaken, TOKEN } = sdk;
const XLM = StrKey.encodeContract(Buffer.alloc(32, 8)), DOLLARS = StrKey.encodeContract(Buffer.alloc(32, 9));
/** What Stellar has: how much of each player's cash-outs it has paid, and what the account holds. */
const stellar = { paid: 0n, isDown: false, there: 990n * TOKEN };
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
  entryOf: async () => ({ numSubEntries: 1, ext: { type: "v0" } }),
} });
const { Purse } = await import("./purse.ts");
const { Account } = await import("./account.ts");

const [me, friend] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const who: SignedIn = { address: me, how: "wallet", signer: async () => signer(me) };
const FIFTY = 50n * TOKEN;

type Exit = { to: string; amount: bigint; total: bigint; block: bigint };
/** A player with 100 of each coin. `next` says what becomes of the next call that sends money, and whether it runs. */
function playing() {
  const { flyby, balances } = session();
  flyby.status.tokens.forEach((token, i) => Object.assign(token, { stellar: [XLM, DOLLARS][i] }));
  const exits: Exit[] = [];
  const world = { exits, tip: 10n, runs: true, fails: undefined as Error | undefined, isSilent: false, indexes: 500n };
  for (const token of Object.keys(balances)) balances[token] = 100n * TOKEN;
  const { ExitEvent } = flyby_engine.v0_1;
  mock.method(ExitEvent, "filter", () => ({}));
  mock.method(ExitEvent, "decode", ({ to, amount, total }: Exit) => ({ fields: { to: sdk.toEngine(to), amount, total } }));
  mock.method(ExitEvent, "singleFromReceipt", (it: Exit) => ({ fields: it }));
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: (world.tip += 60n) }),
    getEvents: async ({ start }: { start: { anchor: { blockHeight: bigint } } }) => {
      if (world.isSilent) throw new Error("no events");
      return { events: exits.filter(({ block }) => block >= start.anchor.blockHeight).map((event) => ({ event, blockHeight: event.block })), nextCursor: null, latestIndexedBlockHeight: (world.tip += world.indexes) };
    },
  });
  flyby.withdraw = (async (_wallet: unknown, token: ContractAddress, to: string, amount: bigint) => {
    const { runs, fails } = world;
    Object.assign(world, { runs: true, fails: undefined });
    let exit: Exit | undefined;
    if (runs) {
      balances[toBase58(token)]! -= amount;
      exit = { to, amount, total: exits.filter((one) => one.to === to).reduce((sum, one) => sum + one.amount, amount), block: ++world.tip };
      exits.push(exit);
    }
    if (fails) throw fails;
    return { receipt: { ...exit, blockHeight: exit!.block } };
  }) as never;
  const account = new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] });
  Object.defineProperty(account, "account", { value: me });
  /** As each page or tab has it. */
  const open = () => new Purse(flyby, "app", account);
  return { flyby, balances, world, exits, open, account };
}
const settled = async (is: () => boolean) => {
  for (const end = Date.now() + 5000; !is(); await new Promise((done) => setTimeout(done, 5))) if (Date.now() > end) assert.fail("It takes too long");
};

beforeEach(() => {
  Object.assign(stellar, { paid: 0n, isDown: false, there: 990n * TOKEN });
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
  // The call could run in the 100 blocks after the look began.
  assert.ok(world.tip > 100n, String(world.tip));
  assert.deepEqual([exits.length, purse.outs], [0, []]);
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
    const { open, exits, flyby } = playing(), [xlm] = open().coins;
    const { withdraw } = flyby;
    flyby.withdraw = (async (...how: Parameters<typeof withdraw>) => {
      if (runs) await withdraw(...how);
      // The page is gone.
      return new Promise(() => {});
    }) as never;
    // The other page has a queue and a turn of its own.
    const { locks } = navigator;
    Object.defineProperty(navigator, "locks", { value: { request: (_name: string, _how: object, work: (lock: object) => unknown) => work({}) }, configurable: true });
    void open().withdraw(xlm!, friend, FIFTY);
    await settled(() => open().outs.length === 1 && exits.length === Number(runs));
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    flyby.withdraw = withdraw;
    const next = new Purse(flyby, "app", Object.defineProperty(new Account(flyby, address(1), { name: "app", start: TOKEN, spends: [] }), "account", { value: me }));
    await next.resume(who);
    await settled(() => next.outs.every(({ total }) => total));
    assert.deepEqual([exits.length, next.outs.length], [Number(runs), Number(runs)]);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
    mock.restoreAll();
  }
});

test("a press in two tabs at once sends it once", async () => {
  const { open, exits } = playing(), [xlm] = open().coins;
  const both = await Promise.allSettled([open(), open()].map((tab) => tab.withdraw(xlm!, friend, FIFTY)));
  assert.deepEqual(both.map(({ status }) => status), ["fulfilled", "rejected"]);
  assert.match(String((both[1] as PromiseRejectedResult).reason), /other tab is sending something/);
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
  assert.deepEqual([exits, purse.outs], [[], []]);
  loses();
  await purse.withdraw(xlm!, me, 90n * TOKEN);
  assert.deepEqual([exits.map(({ amount }) => amount), purse.outs.map(({ amount }) => amount)], [[80n * TOKEN], [String(80n * TOKEN)]]);
});

test("what the session did not take is forgotten, and says why", async () => {
  const { open, world, exits } = playing(), purse = open(), [xlm] = purse.coins;
  Object.assign(world, { runs: false, fails: new NotTaken("Too many cash-outs") });
  await assert.rejects(purse.withdraw(xlm!, me, FIFTY), NotTaken);
  assert.deepEqual([exits, purse.outs], [[], []]);
});

test("the faucet is asked only if they are known to have too little for a call, as it brings test dollars too", async () => {
  const { open, flyby, exits } = playing(), purse = open(), [xlm] = purse.coins, asks = mock.method(flyby, "faucet", async () => {});
  for (const [reads, asked] of [[async () => ({ rawBalance: 6n * TOKEN }), 0], [async () => { throw new Error("the page is reloaded"); }, 0], [async () => ({ rawBalance: 5n * TOKEN }), 1]] as const) {
    Object.assign(flyby.client, { getBalance: reads });
    await purse.withdraw(xlm!, me, TOKEN);
    assert.equal(asks.mock.callCount(), asked);
  }
  // One that has nothing to give stops nobody.
  asks.mock.mockImplementation(async () => { throw new Error("empty"); });
  await purse.withdraw(xlm!, me, TOKEN);
  assert.equal(exits.length, 4);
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
  assert.equal(await purse.bring(who, dollar!, FIFTY, { asks: () => told.push("asks"), sent: (hash) => told.push(hash) }, fill), true);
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
  assert.equal(await purse.bring(who, dollar!, FIFTY, {}, fill), true);
});

test("two tabs bring it once", async () => {
  const it = playing(), [one, other] = [it.open(), it.open()], [, dollar] = one.coins, { seen, fill } = bringing(it);
  let approve = () => {}, waits = 0;
  const first = one.bring(who, dollar!, FIFTY, { prepare: () => new Promise((done) => (approve = done)) }, fill);
  await new Promise((done) => setTimeout(done, 20));
  const second = other.bring(who, dollar!, FIFTY, { prepare: () => assert.fail("nobody is asked twice"), waits: () => void waits++ }, fill);
  await new Promise((done) => setTimeout(done, 20));
  approve();
  assert.deepEqual([await first, await second, waits, seen.sent.length], [true, false, 1, 1]);
});
