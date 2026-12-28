// Dollars that come back from the account that signed in. What must hold: one press is one deposit at most, whatever becomes of its
// answer, and whoever finishes it asks for the same sum.

import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { type Kept, NoAnswer, type StellarSigner } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Asset, contract, Keypair, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { claim } from "../../account.ts";
import { address, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { WalletError } from "../../wallet.ts";
import { Player } from "./player.ts";
import { DOLLAR } from "./table.ts";

const app = toBase58(address(1));
const DOLLARS = toBase58(address(9));
const asset = new Asset("TESTUSD", Keypair.random().publicKey());
const me = Keypair.random().publicKey();
const isNew = { prepare: async () => {} };

/** A player who signed in with a wallet and has `there` on Stellar, and a deposit that does as the SDK's: what is signed is kept
 * before it is sent, and one that is kept is finished instead of making another. */
function playing(there: bigint) {
  const { flyby, balances } = session();
  Object.assign(flyby.status.tokens[1]!, { stellar: asset.contractId("Test") });
  localStorage.setItem(`roulette-keys-${me}`, JSON.stringify({ stellar: Array(32).fill(7), engine: Array(32).fill(8) }));
  assert.equal(claim("roulette", me), true);
  const stellar = { there, sent: [] as string[], signed: 0, isSilent: false, fees: [] as bigint[] };
  mock.method(contract.AssembledTransaction, "build", async () => ({ result: `TESTUSD:${asset.getIssuer()}` }));
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [{ val: { value: { balance: stellar.there, ext: { type: "v0" } } } }] }));
  flyby.deposit = async (from, token, _to, sum, kept?: Kept) => {
    assert.equal(token, asset.contractId("Test"));
    if (!kept!.get()) {
      await (from as StellarSigner).signTransaction("", {} as never);
      kept!.set(`signed-${++stellar.signed}-for-${sum}`);
    }
    const xdr = kept!.get()!;
    assert.equal(xdr.split("-for-")[1], String(sum), "the same call as the one that is kept");
    if (!stellar.sent.includes(xdr)) {
      stellar.sent.push(xdr);
      stellar.there -= sum;
      balances[DOLLARS]! += sum;
    }
    if (stellar.isSilent) throw new NoAnswer("Stellar does not say what became of the transaction");
    return "hash";
  };
  const who: SignedIn = { address: me, how: "wallet", signer: async () => signer(me) };
  const fill = async (_net: unknown, _account: string, below?: bigint) => void stellar.fees.push(below!);
  return { flyby, balances, stellar, who, fill, open: () => new Player(flyby, { app }) };
}

const answering = () => {
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) }));
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: 6n, stateBlockHeight: 1n }) });
};
beforeEach(answering);

test("all dollars of the account come back, and its fee is paid", async () => {
  const { open, stellar, who, fill, balances } = playing(990n * DOLLAR);
  const player = open();
  assert.equal(await player.there(), 990n * DOLLAR);
  const told: unknown[] = [];
  assert.equal(await player.bringBack(who, { ...isNew, all: (sum) => told.push(sum), asks: () => told.push("asks"), sent: (hash) => told.push(hash) }, fill), true);
  assert.deepEqual([balances[DOLLARS], await player.there(), player.comingBack, told], [990n * DOLLAR, 0n, 0n, [990n * DOLLAR, "asks", "hash"]]);
  // A fee, and what the account has to keep by itself.
  assert.deepEqual(stellar.fees, [20_000_000n]);
  // The next one is another one.
  stellar.there = 5n * DOLLAR;
  await player.bringBack(who, isNew, fill);
  assert.deepEqual([balances[DOLLARS], stellar.sent.length], [995n * DOLLAR, 2]);
});

test("a deposit whose answer was lost is finished by the next press, or by itself, and never made twice", async () => {
  for (const steps of [isNew, {}]) {
    const { open, stellar, who, fill, balances } = playing(990n * DOLLAR);
    const player = open();
    stellar.isSilent = true;
    await assert.rejects(player.bringBack(who, isNew, fill), NoAnswer);
    assert.equal(player.comingBack, 990n * DOLLAR);
    // Other dollars got to the account meanwhile. The kept one is still of the first sum.
    stellar.there = 3n * DOLLAR;
    await assert.rejects(player.bringBack(who, steps, fill), NoAnswer);
    stellar.isSilent = false;
    const { signer: willing } = who;
    who.signer = async () => ({ ...(await willing()) as StellarSigner, signTransaction: () => assert.fail("nobody is asked again") });
    assert.equal(await player.bringBack(who, steps, fill), true);
    assert.deepEqual([stellar.signed, stellar.sent.length, stellar.there, balances[DOLLARS], player.comingBack], [1, 1, 3n * DOLLAR, 990n * DOLLAR, 0n]);
    assert.equal(await player.bringBack(who, {}, fill), false, "by itself it makes no new one");
    assert.equal(stellar.sent.length, 1);
    mock.restoreAll();
    answering();
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("a page that is loaded again goes on with the deposit until the session has it", async (t) => {
  const { open, stellar, who, fill, balances } = playing(990n * DOLLAR);
  let next = 5n;
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: next, stateBlockHeight: 1n }) });
  t.mock.method(Date, "now", ((now) => () => (now += 40_000))(Date.now()));
  // Stellar has it, and the session does not show it in time.
  await assert.rejects(open().bringBack(who, isNew, fill), /not arrived/);
  const again = open();
  assert.equal(again.comingBack, 990n * DOLLAR);
  next = 6n;
  assert.equal(await again.bringBack(who, {}, fill), true);
  assert.deepEqual([stellar.signed, stellar.sent.length, balances[DOLLARS], again.comingBack], [1, 1, 990n * DOLLAR, 0n]);
});

test("a wallet that says no leaves everything as it was, and can be asked again", async () => {
  const { open, stellar, who, fill, balances } = playing(990n * DOLLAR);
  const player = open();
  const { signer: willing } = who;
  who.signer = async () => ({ ...(await willing()) as StellarSigner, signTransaction: async () => { throw new WalletError("The wallet did not approve it"); } });
  await assert.rejects(player.bringBack(who, isNew, fill), WalletError);
  assert.deepEqual([player.comingBack, stellar.sent, stellar.there, balances[DOLLARS]], [0n, [], 990n * DOLLAR, 0n]);
  who.signer = willing;
  assert.equal(await player.bringBack(who, isNew, fill), true);
  assert.deepEqual([stellar.sent.length, balances[DOLLARS]], [1, 990n * DOLLAR]);
});

test("an account without dollars is told so, and asked for nothing", async () => {
  const { open, stellar, who, fill } = playing(0n);
  await assert.rejects(open().bringBack(who, { ...isNew, asks: () => assert.fail("asked") }, fill), /no test dollars/);
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] }));
  assert.equal(await open().there(), 0n);
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => { throw new Error("429 Too Many Requests"); });
  await assert.rejects(open().there(), /429/);
  await assert.rejects(open().bringBack(who, { ...isNew, asks: () => assert.fail("asked") }, fill), /Stellar didn't answer, so nothing was sent/);
  assert.deepEqual([stellar.sent, stellar.fees], [[], []]);
});

test("two tabs bring it once", async () => {
  const { open, stellar, who, fill } = playing(990n * DOLLAR);
  const [one, other] = [open(), open()];
  let approve = () => {}, waits = 0;
  const first = one.bringBack(who, { prepare: () => new Promise((done) => (approve = done)) }, fill);
  await new Promise((done) => setTimeout(done, 20));
  const second = other.bringBack(who, { prepare: () => assert.fail("nobody is asked twice"), waits: () => void waits++ }, fill);
  await new Promise((done) => setTimeout(done, 20));
  approve();
  assert.deepEqual([await first, await second, waits, stellar.sent.length], [true, false, 1, 1]);
});
