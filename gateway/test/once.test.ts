// A deposit retried after any kind of stop is still one deposit.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Address, Asset, type contract, Keypair, nativeToScVal, Operation, rpc, SorobanDataBuilder, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { checkAllowed, type Kept, lateBy, NETWORKS, NoAnswer, NotTaken, sendOnce, sendSurely, signFor, uploadCode } from "@flyby/sdk";
import { assetContract, payRent, Refused } from "../src/stellar.ts";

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

test("a caller that is there for one answer is not told of a failure while the transaction may have landed", async (t) => {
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

  // One that cannot be kept is not sent: the next visit would sign another.
  const full = ledger();
  full.kept.set = () => {
    throw new Error("no room");
  };
  await assert.rejects(sendSurely(net, full.sign, full.kept, full.server), /no room/);
  assert.equal(full.state.landed, 0);

  // If that one never lands, no other is signed for what is not wanted any more.
  const dropped = ledger();
  let signed = 0;
  dropped.state.deaf = true;
  setTimeout(() => dropped.kept.set(), 200);
  setTimeout(() => Object.assign(dropped.state, { deaf: false, late: 200 }), 500);
  await assert.rejects(sendSurely(net, () => (signed++, dropped.sign()), dropped.kept, dropped.server), /not wanted any more/);
  assert.deepEqual([signed, dropped.state.landed], [1, 0]);

  // What was lost was only a look before it was sent, so Stellar's refusal of it is final, and nobody signs twice.
  const asked = ledger();
  let looks = 0;
  signed = 0;
  const picky = {
    ...asked.server,
    getTransaction: async (hash: string) => (looks++ ? asked.server.getTransaction(hash) : Promise.reject(new Error("no answer"))),
    sendTransaction: async () => ({ status: "ERROR" }),
  } as unknown as typeof asked.server;
  await assert.rejects(sendSurely(net, () => (signed++, asked.sign()), asked.kept, picky), /did not take/);
  assert.deepEqual([signed, looks, asked.kept.get()], [1, 2, undefined]);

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

  // A server that answers, but whose ledger stands still.
  const still = ledger();
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const standing = { ...still.server, sendTransaction: async () => ({ status: "PENDING" }), getTransaction: async () => ((later += 50_000), { status: "NOT_FOUND", latestLedgerCloseTime: 1 }) };
  await assert.rejects(sendSurely(net, still.sign, still.kept, standing as unknown as typeof still.server), (e) => e instanceof NoAnswer && /closed no ledger/.test(e.message));
  assert(still.kept.get(), "it may land yet");
  t.mock.restoreAll();

  const gone = ledger();
  gone.state.deaf = true;
  await assert.rejects(sendSurely(net, gone.sign, gone.kept, gone.server, 2), NoAnswer);
});

test("a clock that is behind the ledgers' is told by how much", async () => {
  const server = (ahead: number) => ({ getLatestLedger: async () => ({ closeTime: String(Math.floor(Date.now() / 1000) + ahead) }) }) as unknown as rpc.Server;
  assert.ok(Math.abs((await lateBy(server(120))) - 120) <= 1);
  assert.equal(await lateBy(server(-3)), 0);
  assert.equal(await lateBy(server(1e9)), 86_400);
});

test("nothing is signed that allows more than the deposit itself", () => {
  const [hub, token, thief] = [1, 2, 3].map((n) => StrKey.encodeContract(Buffer.alloc(32, n))) as [string, string, string];
  const from = key.publicKey();
  const to = (who: string, amount: bigint) => [Address.fromString(from).toScVal(), Address.fromString(who).toScVal(), nativeToScVal(amount, { type: "i128" })];
  const built = (root: [string, string, ...xdr.ScVal[]], subs: [string, string, ...xdr.ScVal[]][], times = 1) => {
    const asked = ([contract, name, ...args]: [string, string, ...xdr.ScVal[]], subInvocations: xdr.SorobanAuthorizedInvocation[] = []) =>
      new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(argsOf(contract, name, args)), subInvocations });
    const auth = Array.from({ length: times }, () => new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: asked(root, subs.map((s) => asked(s))) }));
    const operation = Operation.invokeContractFunction({ contract: hub, function: "deposit", args: deposit, auth });
    return { built: new TransactionBuilder(new Account(from, "1"), { fee: "100", networkPassphrase: net.passphrase }).addOperation(operation).setTimeout(60).build() } as unknown as Parameters<typeof checkAllowed>[0];
  };
  const argsOf = (contract: string, name: string, args: xdr.ScVal[]) =>
    new xdr.InvokeContractArgs({ contractAddress: Address.fromString(contract).toScAddress(), functionName: name, args });
  const deposit = [Address.fromString(from).toScVal(), nativeToScVal(100n, { type: "i128" })];
  const check = (...of: Parameters<typeof built>) => checkAllowed(built(...of), token, from, hub, 100n);
  check([hub, "deposit", ...deposit], [[token, "transfer", ...to(hub, 100n)]]);
  const more = /asks for more than this deposit/;
  assert.throws(() => check([token, "transfer", ...to(thief, 100n)], []), more);
  assert.throws(() => check([hub, "deposit", ...deposit], [[token, "transfer", ...to(hub, 101n)]]), more);
  assert.throws(() => check([hub, "deposit", ...deposit], [[token, "transfer", ...to(thief, 100n)]]), more);
  assert.throws(() => check([hub, "deposit", ...deposit], [[token, "transfer", ...to(hub, 100n)], [thief, "transfer", ...to(thief, 9n)]]), more);
  assert.throws(() => check([hub, "deposit", ...deposit], [[token, "transfer", ...to(hub, 100n)]], 2), more);
});

test("someone who approved with a passkey is not asked again because an answer was lost", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const built = new TransactionBuilder(new Account(key.publicKey(), "5"), { fee: "100", networkPassphrase: net.passphrase })
    .addOperation(Operation.bumpSequence({ bumpTo: "0" })).setTimeout(60).build();
  let [asked, looks] = [0, 0];
  const call = (lost: number) => ({
    built,
    simulate: async () => {
      if (++looks <= lost) throw new Error("the answer was lost");
    },
    simulationData: {},
    sign: async () => built.sign(key),
    signed: built,
  }) as unknown as contract.AssembledTransaction<unknown>;
  const from = { address: "", payer: key, approve: async () => void asked++ };
  const wait = async <T>(work: Promise<T>) => {
    let over = false;
    const done = work.finally(() => (over = true));
    done.catch(() => {});
    while (!over) t.mock.timers.tick(1000), await new Promise(setImmediate);
    return done;
  };
  await wait(signFor(call(2), from));
  assert.deepEqual([asked, looks], [1, 3]);
  looks = 0;
  await assert.rejects(wait(signFor(call(Infinity), from)), /lost/);
  assert.deepEqual([asked, looks], [2, 5]);
});

test("one that may not go yet waits, and one that may not go any more is waited for only if it may be on its way already", async () => {
  const { state, sign, server, kept } = ledger();
  let asked = 0;
  await sendSurely(net, sign, kept, server, 60, async () => {
    if (++asked < 3) throw new Error("no answer");
    assert.equal(state.landed, 0);
  });
  assert.deepEqual([asked, state.landed], [3, 1]);

  const no = async () => { throw new NotTaken("closed"); };
  const other = ledger();
  await assert.rejects(sendSurely(net, other.sign, other.kept, other.server, 60, no), /closed/);
  assert.deepEqual([other.kept.get(), other.state.landed], [undefined, 0]);

  // Sent by an earlier visit, whose page never heard so.
  const before = ledger();
  before.kept.set((await before.sign()).toXdr());
  setTimeout(() => void before.server.sendTransaction(TransactionBuilder.fromXdr(before.kept.get()!, net.passphrase) as Transaction), 1500);
  await sendSurely(net, before.sign, before.kept, before.server, 60, no);
  assert.equal(before.state.landed, 1);
});

test("one that was never sent, as the session went silent, says that and not that Stellar was slow", async () => {
  const { state, sign, server, kept } = ledger();
  const silent = async () => {
    state.late += 60;
    throw new Error("The session doesn't answer");
  };
  const why = (e: Error) => e instanceof NotTaken && e.message === "The session doesn't answer";
  await assert.rejects(sendSurely(net, sign, kept, server, 60, silent), why);
  assert.deepEqual([kept.get(), state.landed], [undefined, 0]);

  // Also if Stellar didn't answer either, right after.
  const both = ledger();
  let looks = 0;
  const picky: typeof both.server = { ...both.server, getTransaction: async (hash) => {
    if (++looks === 2) throw new Error("fetch failed");
    return both.server.getTransaction(hash);
  } };
  await assert.rejects(sendSurely(net, both.sign, both.kept, picky, 60, async () => {
    both.state.late += 60;
    throw new Error("The session doesn't answer");
  }), why);
  assert.deepEqual([both.kept.get(), both.state.landed], [undefined, 0]);
});

test("code is not put up if Stellar's server asks for too much", async (t) => {
  const { prototype } = rpc.Server;
  let signed = 0;
  t.mock.method(prototype, "getAccount", async () => new Account(key.publicKey(), "5"));
  t.mock.method(prototype, "getLatestLedger", async () => ({ closeTime: "0" }));
  t.mock.method(prototype, "getContractWasmByHash", async () => { throw new Error("not there"); });
  t.mock.method(prototype, "prepareTransaction", async () => ({ fee: "200000001", sign: () => signed++ }));
  await assert.rejects(uploadCode(net, key, new Uint8Array(8)), /fee of over 20 XLM/);
  assert.equal(signed, 0);
  // The transaction is made up, so it gets no further than the signature.
  await assert.rejects(uploadCode(net, key, new Uint8Array(8), { mostXlm: 21 }), (e: Error) => !/fee of over/.test(e.message));
  assert.equal(signed, 1);
});

test("neither the hub's rent nor a token's contract is paid for at any price", async (t) => {
  const { prototype } = rpc.Server;
  let price = "200000001";
  t.mock.method(prototype, "getAccount", async () => new Account(key.publicKey(), "5"));
  t.mock.method(prototype, "getContractWasmByContractId", async () => Buffer.alloc(8));
  t.mock.method(prototype, "getLedgerEntries", async () => ({ entries: [], latestLedger: 100 }));
  t.mock.method(prototype, "simulateTransaction", async () => ({ minResourceFee: price, transactionData: new SorobanDataBuilder(), result: { auth: [] }, latestLedger: 100, id: "", events: [], _parsed: true }));
  t.mock.method(prototype, "sendTransaction", async () => { throw new Refused("sent"); });
  const hub = StrKey.encodeContract(Buffer.alloc(32, 1));
  await assert.rejects(payRent(net, key, hub), /over the limit/);
  await assert.rejects(assetContract(net, key), /over the limit/);
  price = "60000000";
  await assert.rejects(payRent(net, key, hub), /sent/, "what it does cost is paid");
  await assert.rejects(assetContract(net, key), /sent/);
});
