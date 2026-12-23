// A deposit retried after any kind of stop is still one deposit.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, rpc, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { type Kept, NETWORKS, sendOnce } from "@flyby/sdk";

const net = NETWORKS.local;
const key = Keypair.random();

/** A ledger that takes each account number once, as Stellar does. */
function ledger() {
  let number = 5n;
  const taken = new Map<string, "SUCCESS" | "FAILED">();
  const state = { late: 0, refuse: false, lose: false, deaf: false, forget: false, landed: 0 };
  const time = () => Math.floor(Date.now() / 1000) + state.late;
  const server = {
    getTransaction: async (hash: string) => ({
      status: (!state.forget && taken.get(hash)) || "NOT_FOUND",
      latestLedgerCloseTime: time(),
    }),
    getAccount: async () => new Account(key.publicKey(), String(number)),
    sendTransaction: async (tx: Transaction) => {
      if (state.deaf) throw new Error("not reached");
      if (BigInt(tx.sequence) !== number + 1n) return { status: "ERROR" };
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
  return { state, send: () => sendOnce(net, sign, kept, server) };
}

test("a lost answer is looked up, not sent again", async () => {
  const { state, send } = ledger();
  state.lose = true;
  await assert.rejects(send(), /answer was lost/);
  state.lose = false;
  assert.equal(await send(), await send());
  assert.equal(state.landed, 1);
});

test("one that landed counts even after the server forgot it", async () => {
  const { state, send } = ledger();
  await send();
  Object.assign(state, { forget: true, late: 1_000_000 });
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

test("a refused one is over, and the next is new", async () => {
  const { state, send } = ledger();
  state.refuse = true;
  await assert.rejects(send(), /refused/);
  state.refuse = false;
  await send();
  assert.equal(state.landed, 1);
});
