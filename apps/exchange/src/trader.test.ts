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

const ready = { prepare: async () => {} };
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
  await trader.bring(who, ready);
  assert.deepEqual([asked.deposits, balances[XLM]], [[first], BigInt(START) * TOKEN]);
  // It was all dollars for a while, and then they bought more than they brought.
  [balances[XLM], balances[DOLLAR]] = [0n, 200n * TOKEN];
  await trader.bring(who, ready);
  await assert.rejects(trader.cashOut(second), /only to/);
  assert.deepEqual(asked.exits, []);
  await trader.cashOut(who.address);
  assert.deepEqual([asked.exits, balances[XLM]], [[first], 0n]);
});

test("a deposit that was approved before the page closed is finished by the next one, which asks for nothing", async () => {
  const { flyby, asked, balances } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  assert.equal(trader.isComing, false);
  const open = closing(flyby);
  await assert.rejects(trader.bring(who, ready), /gone/);
  open();
  const next = new Trader(flyby, address(1));
  assert.equal(next.isComing, true);
  const { deposit } = flyby;
  flyby.deposit = async (...args) => {
    assert.equal(args[4]!.get(), "signed", "the one that was approved goes on");
    await assert.rejects((args[0] as StellarSigner).signTransaction("", {}), /nothing was taken/);
    return deposit(...args);
  };
  // There is money here by now, so a look at the balance must not forget it.
  balances[XLM] = 400n * TOKEN;
  await next.balance();
  assert.equal(await next.bring(who), true);
  assert.deepEqual([asked.deposits, balances[XLM]], [[first], (400n + BigInt(START)) * TOKEN]);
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
  await assert.rejects(trader.bring(who, ready), /gone/);
  open();
  assert.deepEqual(await andStays(() => trader["deposit"].set()), [true, true]);
  const told: unknown[] = [];
  const arrival = trader.arrival({} as HTMLElement);
  for (let asked = 0; asked < 2; asked++) await arrival.bring((_, places) => told.push(places));
  assert.deepEqual([new Set(told).size, (told[0] as string[][]).at(-1)], [1, ["Your balance", "With up to 1,000 TESTUSD"]]);
  assert.deepEqual([balances[XLM], asked.deposits], [BigInt(START) * TOKEN, []]);
  balances[XLM] = 0n;
  assert.equal(await isHere(), true, "what is spent does not come back by itself");
  balances[XLM] = TOKEN;
  await assert.rejects(trader.cashOut(second), /only to/);
  await trader.cashOut(who.address);
  assert.deepEqual(asked.exits, [first]);
});

test("a further deposit is done once the session has it, and one that is late is waited for again", async (t) => {
  const { flyby, asked } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  let next = 5n;
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: next, stateBlockHeight: 1n }) });
  t.mock.method(Date, "now", ((now) => () => (now += 40_000))(Date.now()));
  await assert.rejects(trader.bring(who, ready), /not arrived/);
  assert.equal(trader.isComing, true);
  next = 6n;
  const { balance } = flyby;
  flyby.balance = async () => { throw new Error("no answer"); };
  await assert.rejects(trader.bring(who), /no answer/);
  assert.equal(trader.isComing, true);
  flyby.balance = balance;
  assert.equal(await trader.bring(who), true);
  assert.deepEqual([trader.isComing, asked.deposits.length], [false, 3]);
  t.mock.restoreAll();
  // One server of Stellar may not know yet what another one said.
  let asks = 0;
  mock.method(rpc.Server.prototype, "getTransaction", async () => (asks++ ? { status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) } : { status: "NOT_FOUND" }));
  assert.equal(await trader.bring(who, ready), true);
  assert.equal(asks, 2);
});

test("a wallet with too little for a further deposit is filled up first", async () => {
  const { flyby } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  const did: unknown[] = [];
  const { deposit } = flyby;
  flyby.deposit = async (...args) => {
    await (args[0] as StellarSigner).signTransaction("", {}).catch(() => {});
    return deposit(...args);
  };
  await trader.bring(who, { prepare: async () => void did.push("made"), asks: () => did.push("asked") }, async (_net, account, below) => void did.push([account, below]));
  // One that has enough needs nothing from Friendbot, which may have nothing.
  assert.deepEqual(did, ["made", [first, 1002n * TOKEN], "asked"]);
});

test("a wallet that holds many things is filled up to more, and a passkey's account like any other", async () => {
  const { flyby } = session({ balance: 1012n * TOKEN, numSubEntries: 30 });
  offers([]);
  const { who, trader } = signedIn(flyby);
  const below: bigint[] = [];
  const fill = async (_net: unknown, _account: string, least?: bigint) => void below.push(least!);
  await trader.bring(who, ready, fill);
  const passkey = { address: first, payer: Keypair.random(), approve: async () => {} };
  await trader.bring({ ...who, how: "passkey", signer: async () => passkey }, ready, fill);
  await trader.bring({ ...who, how: "passkey", signer: async () => passkey }, ready, fill);
  assert.deepEqual(below, [1017n * TOKEN, 1002n * TOKEN, 1002n * TOKEN]);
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

test("two tabs see one deposit through together, and a press in the second while the first asks makes no other", async () => {
  const { flyby, asked } = session();
  offers([]);
  const { who, trader } = signedIn(flyby);
  const tabs = [trader, new Trader(flyby, address(1))] as const;
  const open = closing(flyby);
  await assert.rejects(trader.bring(who, ready), /gone/);
  open();
  assert.deepEqual(await Promise.all(tabs.map((tab) => tab.bring(who))), [true, false]);
  assert.equal(asked.deposits.length, 1);
  let approve = () => {}, waits = 0;
  const one = tabs[0].bring(who, { prepare: () => new Promise((done) => (approve = done)) });
  await new Promise((done) => setTimeout(done, 20));
  const other = tabs[1].bring(who, { prepare: () => assert.fail("nobody is asked twice"), waits: () => void waits++ });
  await new Promise((done) => setTimeout(done, 20));
  approve();
  assert.deepEqual([await one, await other, waits, asked.deposits.length, trader.isComing], [true, false, 1, 2, false]);
});
