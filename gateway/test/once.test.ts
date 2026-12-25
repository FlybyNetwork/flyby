// A deposit retried after any kind of stop is still one deposit.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, rpc, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { type Kept, NETWORKS, NoAnswer, sendOnce, sendSurely } from "@flyby/sdk";

const net = NETWORKS.local;
const key = Keypair.random();

/** A ledger that takes each account number once, as Stellar does. */
function ledger() {
  let number = 5n;
  const taken = new Map<string, "SUCCESS" | "FAILED">();
  const state = { late: 0, others: 0, refuse: false, lose: false, deaf: false, forget: false, landed: 0 };
  const time = () => Math.floor(Date.now() / 1000) + state.late;
  const server = {
    getTransaction: async (hash: string) => ({
      status: (!state.forget && taken.get(hash)) || "NOT_FOUND",
      latestLedgerCloseTime: time(),
    }),
    getAccount: async () => new Account(key.publicKey(), String(number + BigInt(state.others))),
    sendTransaction: async (tx: Transaction) => {
      if (state.deaf) throw new Error("not reached");
      const late = time() > Number(tx.timeBounds!.maxTime);
      if (late || BigInt(tx.sequence) !== number + 1n) return { status: "ERROR" };
      number++;
      taken.set(Buffer.from(tx.hash()).toString("hex"), state.refuse ? "FAILED" : "SUCCESS");
      if (!state.refuse) state.landed++;
      if (state.lose) throw new Error("the answer was lost");
      return { status: "PENDING" };
    },
  } as unknown as Pick<rpc.Server, "getTransaction" | "getAccount" | "sendTransaction">;
  const sign = async () => {
    const tx = new TransactionBuilder(new Account(key.publicKey(), String(number)), {
      fee: "100",
      networkPassphrase: net.passphrase,
      timebounds: { minTime: 0, maxTime: time() + 60 },
    })
      .addOperation(Operation.payment({ destination: key.publicKey(), asset: Asset.native(), amount: "1" }))
      .build();
    tx.sign(key);
    return tx;
  };
  let xdr: string | undefined;
  const kept: Kept = { get: () => xdr, set: (now) => (xdr = now) };
  return { state, sign, server, kept, send: () => sendOnce(net, sign, kept, server) };
}

test("a lost answer is looked up, not sent again", async () => {
  const { state, send } = ledger();
  state.lose = true;
  await assert.rejects(send(), /answer was lost/);
  state.lose = false;
  assert.equal(await send(), await send());
  assert.equal(state.landed, 1);
});

test("one the server forgot is never called landed, nor sent again unasked", async () => {
  for (const refuse of [false, true]) {
    const { state, send } = ledger();
    Object.assign(state, { refuse, lose: true });
    await assert.rejects(send(), /answer was lost/);
    Object.assign(state, { refuse: false, lose: false, forget: true, late: 1_000_000 });
    await assert.rejects(send(), /cannot say/);
    assert.equal(state.landed, refuse ? 0 : 1);
    state.forget = false;
    await send();
    assert.equal(state.landed, refuse ? 1 : 2);
  }
});

test("another transaction on the same account number does not count as this one", async () => {
  const { state, send } = ledger();
  state.deaf = true;
  await assert.rejects(send(), /not reached/);
  Object.assign(state, { deaf: false, others: 1, late: 1000 });
  await assert.rejects(send(), /cannot say/);
  assert.equal(state.landed, 0);
  await send();
  assert.equal(state.landed, 1);
});

test("one that never left is sent later, or replaced once it is too old", async () => {
  for (const late of [0, 1000]) {
    const { state, send } = ledger();
    state.deaf = true;
    await assert.rejects(send(), /not reached/);
    Object.assign(state, { deaf: false, late });
    await send();
    assert.equal(state.landed, 1);
  }
});

test("a transaction that a server behind the others refuses, as it landed already, is not called refused", async () => {
  const { state, sign, server, kept } = ledger();
  state.lose = state.forget = true;
  setTimeout(() => (state.forget = false), 2500);
  await sendSurely(net, sign, kept, server);
  assert.equal(state.landed, 1);
});

test("a refused one is over, and the next is new", async () => {
  const { state, send } = ledger();
  state.refuse = true;
  await assert.rejects(send(), /refused/);
  state.refuse = false;
  await send();
  assert.equal(state.landed, 1);
});

test("one that is only just too old is waited out, then replaced", async () => {
  const { state, send } = ledger();
  state.deaf = true;
  await assert.rejects(send(), /not reached/);
  state.deaf = false;
  state.late = 75;
  setTimeout(() => (state.late = 100), 1500);
  await send();
  assert.equal(state.landed, 1);
});

test("a caller that is there for one answer is not told of a failure while the transaction may have landed", async () => {
  const { state, sign, server, kept } = ledger();
  state.lose = true;
  await sendSurely(net, sign, kept, server);
  assert.equal(state.landed, 1);

  // Whoever sees the money arrive may forget the transaction before Stellar's answer is here.
  const early = ledger();
  early.state.lose = true;
  setTimeout(() => early.kept.set(), 200);
  await sendSurely(net, early.sign, early.kept, early.server);
  assert.equal(early.state.landed, 1);

  // If that one never lands, no other is signed for what is not wanted any more.
  const dropped = ledger();
  let signed = 0;
  dropped.state.deaf = true;
  setTimeout(() => dropped.kept.set(), 200);
  setTimeout(() => Object.assign(dropped.state, { deaf: false, late: 200 }), 500);
  await assert.rejects(sendSurely(net, () => (signed++, dropped.sign()), dropped.kept, dropped.server), /not wanted any more/);
  assert.deepEqual([signed, dropped.state.landed], [1, 0]);

  // Refused for good, or turned away by the one who signs, it does not ask on.
  const bad = ledger();
  bad.state.refuse = true;
  await assert.rejects(sendSurely(net, bad.sign, bad.kept, bad.server), /refused/);
  await assert.rejects(sendSurely(net, async () => { throw new Error("declined"); }, ledger().kept, bad.server), /declined/);

  // One that Stellar turned away is over, so the next try signs afresh and hears at once too.
  const away = ledger();
  const turning = { ...away.server, sendTransaction: async () => ({ status: "ERROR" }) } as unknown as typeof away.server;
  for (let i = 0; i < 2; i++) {
    const from = Date.now();
    await assert.rejects(sendSurely(net, away.sign, away.kept, turning), /did not take/);
    assert(Date.now() - from < 900, "it waits for nothing");
    assert.equal(away.kept.get(), undefined);
  }

  // What another deposit left in the place of this one is not this one's to clear.
  const first = ledger();
  first.state.forget = true;
  setTimeout(() => first.kept.set("another"), 200);
  setTimeout(() => (first.state.late = 1_000), 500);
  await assert.rejects(sendSurely(net, first.sign, first.kept, first.server, 1));
  assert.equal(first.kept.get(), "another");

  const gone = ledger();
  gone.state.deaf = true;
  await assert.rejects(sendSurely(net, gone.sign, gone.kept, gone.server, 2), NoAnswer);
});
