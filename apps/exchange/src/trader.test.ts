import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { type Flyby, type StellarSigner, TOKEN } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Keypair, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { claim } from "../../account.ts";
import { address, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { WalletError } from "../../wallet.ts";
import { Exchange } from "./exchange.ts";
import { START, Trader } from "./trader.ts";

const none = () => {};
const offers = (asks: object[]) =>
  mock.method(Exchange.v0_1.orders, "view", async () => ({ value: { bids: [], asks }, stateBlockHeight: 1n }) as never);
const [XLM, DOLLAR] = [toBase58(address(8)), toBase58(address(9))];
const [first, second] = [Keypair.random().publicKey(), Keypair.random().publicKey()];

const keys = JSON.stringify({ stellar: Array(32).fill(7), engine: Array(32).fill(8) });

/** The first account signed in with its wallet, and a player for it. */
function signedIn(flyby: Flyby) {
  localStorage.setItem(`exchange-keys-${first}`, keys);
  assert.equal(claim("exchange", first), true);
  const who: SignedIn = { address: first, how: "wallet", signer: async () => signer(first) };
  return { who, trader: new Trader(flyby, address(1)) };
}

beforeEach(() => {
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) }));
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: 6n, stateBlockHeight: 1n }) });
});

/** Has the page close once a deposit is approved: it is kept, and there is no answer to it. */
function closing(flyby: Flyby) {
  const { deposit } = flyby;
  flyby.deposit = async (_from, _token, _to, _amount, kept) => {
    kept!.set("signed");
    throw new Error("The page is gone");
  };
  return () => { flyby.deposit = deposit; };
}

test("the deposit comes from the account that signed in, and all XLM goes back to it and to nobody else", async () => {
  const { flyby, asked, balances } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  await trader.bring(who, none, none);
  assert.deepEqual([asked.deposits, balances[XLM]], [[first], BigInt(START) * TOKEN]);
  // It was all dollars for a while, and then they bought more than they brought.
  [balances[XLM], balances[DOLLAR]] = [0n, 200n * TOKEN];
  await trader.bring(who, none, none);
  await assert.rejects(trader.cashOut(second), /only to/);
  assert.deepEqual(asked.exits, []);
  await trader.cashOut(who.address);
  assert.deepEqual([asked.exits, balances[XLM]], [[first], 0n]);
});

test("an account with too little for the deposit is filled up, and then asked once", async () => {
  const entry = { balance: 5n * TOKEN, numSubEntries: 0 };
  const { flyby, asked } = session(entry);
  offers([]);
  const { who, trader } = signedIn(flyby);
  const filled: string[] = [];
  await trader.bring(who, none, none, async (_net, account) => {
    filled.push(account);
    entry.balance = 10_000n * TOKEN;
  });
  assert.deepEqual([filled, asked.deposits], [[first], [first]]);
});

test("a deposit that was approved before the page closed is finished by the next one, which asks for nothing", async () => {
  const { flyby, asked, balances } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  assert.equal(trader.isComing, false);
  const open = closing(flyby);
  await assert.rejects(trader.bring(who, none, none), /gone/);
  open();
  const next = new Trader(flyby, address(1));
  assert.equal(next.isComing, true);
  const { deposit } = flyby;
  flyby.deposit = async (...args) => {
    assert.equal(args[4]!.get(), "signed", "the one that was approved goes on");
    await assert.rejects((args[0] as StellarSigner).signTransaction("", {}), WalletError);
    return deposit(...args);
  };
  await next.finish(who, none, none);
  assert.deepEqual([asked.deposits, balances[XLM]], [[first], BigInt(START) * TOKEN]);
  assert.equal(next.isComing, false);
});

test("the first test money comes once, and not to one who has dollars or offers, or a deposit of their own on the way", async () => {
  const { flyby, balances, asked } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  flyby.faucet = async (_engine, _stellar, _tokens, amount) => {
    balances[XLM]! += BigInt(amount ?? 0) * TOKEN;
    return !!amount;
  };
  const isHere = () => new Trader(flyby, address(1)).arrival({} as HTMLElement).isHere();
  /** Whether it is, and still is once that is gone. The next looks as if nothing ever was. */
  const andStays = async (gone: () => void) => {
    const was = await isHere();
    gone();
    const still = await isHere();
    for (const key of Object.keys(localStorage)) if (key.includes("-given-")) localStorage.removeItem(key);
    assert.equal(await isHere(), false);
    return [was, still];
  };
  assert.equal(await isHere(), false);
  balances[DOLLAR] = TOKEN;
  assert.deepEqual(await andStays(() => { balances[DOLLAR] = 0n; }), [true, true]);
  offers([{}]);
  assert.deepEqual(await andStays(() => offers([])), [true, true]);
  const open = closing(flyby);
  await assert.rejects(trader.bring(who, none, none), /gone/);
  open();
  assert.deepEqual(await andStays(() => trader["kept"](first).set()), [true, true]);
  await trader.arrival({} as HTMLElement).bring(none);
  assert.deepEqual([balances[XLM], asked.deposits], [BigInt(START) * TOKEN, []]);
  balances[XLM] = 0n;
  assert.equal(await isHere(), true, "what is spent does not come back by itself");
  balances[XLM] = TOKEN;
  await assert.rejects(trader.cashOut(second), /only to/);
  await trader.cashOut(who.address);
  assert.deepEqual(asked.exits, [first]);
});

const came = async () => {};

test("a further deposit is done once the session has it, and one that is late is waited for again", async (t) => {
  const { flyby, asked } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
    let next = 5n;
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: next, stateBlockHeight: 1n }) });
  t.mock.method(Date, "now", ((now) => () => (now += 40_000))(Date.now()));
  let count = 0;
  const once = async () => void count++;
  await assert.rejects(trader.bringMore(who, none, once), /not arrived/);
  assert.deepEqual([count, trader.isMoreComing], [0, true]);
  next = 6n;
  assert.equal(await trader.bringMore(who, none, once), true);
  assert.deepEqual([count, trader.isMoreComing, asked.deposits.length], [1, false, 2]);
  t.mock.restoreAll();
  // One server of Stellar may not know yet what another one said.
  let asks = 0;
  mock.method(rpc.Server.prototype, "getTransaction", async () => (asks++ ? { status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) } : { status: "NOT_FOUND" }));
  assert.equal(await trader.bringMore(who, none, once), true);
  assert.deepEqual([count, asks], [2, 2]);
});

test("a further deposit comes on top of what they have, and a reload in between makes no second one", async () => {
  const { flyby, asked, balances } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  balances[XLM] = 400n * TOKEN;
  const sent: string[] = [];
  await trader.bringMore(who, (hash) => sent.push(hash), async () => void sent.push("came"));
  assert.deepEqual([balances[XLM], asked.deposits, sent, trader.isMoreComing], [(400n + BigInt(START)) * TOKEN, [first], ["hash", "came"], false]);
  const open = closing(flyby);
  await assert.rejects(trader.bringMore(who, none, came), /gone/);
  open();
  const next = new Trader(flyby, address(1));
  // There is money here, so a look at the balance must not forget it.
  await next.balance();
  assert.deepEqual([next.isMoreComing, next.isComing], [true, false]);
  const { deposit } = flyby;
  flyby.deposit = async (...args) => {
    assert.equal(args[4]!.get(), "signed", "the one that was approved goes on");
    await assert.rejects((args[0] as StellarSigner).signTransaction("", {}), WalletError);
    return deposit(...args);
  };
  await next.bringMore(who, none, came, true);
  assert.equal(next.isMoreComing, false);
});

test("a wallet with too little for a further deposit is filled up first", async () => {
  const { flyby } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  const filled: [string, bigint | undefined][] = [];
  await trader.bringMore(who, none, came, false, async (_net, account, below) => void filled.push([account, below]));
  assert.deepEqual(filled, [[first, 2000n * TOKEN]]);
});

test("each coin leaves by itself, and only to the account that signed in", async () => {
  const { flyby, asked, balances } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  [balances[XLM], balances[DOLLAR]] = [30n * TOKEN, 200n * TOKEN];
  await assert.rejects(trader.cashOutDollars(second), /only to/);
  assert.equal(await trader.cashOutDollars(who.address), 200n * TOKEN);
  assert.deepEqual([asked.exits, balances[XLM], balances[DOLLAR]], [[first], 30n * TOKEN, 0n]);
});

test("two tabs that both go on with a further deposit count it once, and leave the next one alone", async () => {
  const { flyby, asked } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  const open = closing(flyby);
  await assert.rejects(trader.bringMore(who, none, came), /gone/);
  open();
  const sent: string[] = [];
  const tabs = [trader, new Trader(flyby, address(1))];
  const mine = await Promise.all(tabs.map((tab) => tab.bringMore(who, none, async () => void sent.push("came"), true)));
  assert.deepEqual([mine, sent, asked.deposits.length], [[true, false], ["came"], 1]);
  // Pressed in both: these are two, one after the other.
  await Promise.all(tabs.map((tab) => tab.bringMore(who, none, async () => void sent.push("came"))));
  assert.deepEqual([sent.length, asked.deposits.length, trader.isMoreComing], [3, 3, false]);
});
