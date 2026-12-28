import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN, toEngine } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Account, Keypair, type Operation, rpc, scValToNative, StrKey, type Transaction } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { earned, needed, Payer } from "./payer.ts";
import type { stream as types } from "./stream.ts";

const at = (seconds: number) => BigInt(seconds) * 1_000_000_000n;
const stream = { per_second: 5n, since: at(100), ends: at(160), time: at(60), left: 200n, owed: 3n, paid: 10n } as types.v0_1.Stream;

test("a page counts on from the contract's last sum", () => {
  assert.equal(earned(stream, 99_000), 13n);
  assert.equal(earned(stream, 100_000), 13n);
  assert.equal(earned(stream, 102_500), 25n);
  // Not past what is there, nor past the end.
  assert.equal(earned(stream, 150_000), 213n);
  assert.equal(earned({ ...stream, left: 1000n }, 500_000), 313n);
  assert.equal(earned({ ...stream, paused: at(101) }, 150_000), 13n, "nothing comes while it is paused");
});

test("money added later still covers the signed rate until the end", () => {
  assert.equal(needed(stream, 100_000), 300n);
  assert.equal(needed(stream, 129_500), 155n);
  assert.equal(needed(stream, 170_000), 5n);
});

test("the first money is all that was promised, however long the signing took", () => {
  const waits = { ...stream, ends: at(700), left: 0n, owed: 0n, paid: 0n };
  for (const now of [100_000, 115_000, 170_000]) assert.equal(needed(waits, now), 300n);
});

const [home, passkey] = [StrKey.encodeContract(new Uint8Array(32).fill(3)), StrKey.encodeContract(new Uint8Array(32).fill(4))];
const place = `stream-last-${home}-1`;

/** A payer whose calls to Stellar are noted, and go no further. */
function payer() {
  const { flyby } = session();
  Object.assign(flyby.client, { getBalance: async () => ({ rawBalance: 100n * TOKEN }) });
  const asked: { source: string; args: unknown[] }[] = [];
  mock.method(rpc.Server.prototype, "getAccount", async (id: string) => new Account(id, "7"));
  mock.method(rpc.Server.prototype, "simulateTransaction", async ({ source, operations: [call] }: Transaction) => {
    const { func } = call as Operation.InvokeHostFunction;
    assert(func.type === "hostFunctionTypeInvokeContract");
    asked.push({ source, args: func.invokeContract.args.map((arg) => scValToNative(arg)) });
    throw new Error("far enough");
  });
  return { me: new Payer(flyby, { home, app: toBase58(address(1)) }), asked };
}

test("the terms name whoever signed in as the payer, who gets back what nobody earns", async () => {
  const { me, asked } = payer();
  const sender = Keypair.random();
  const who = { address: passkey, how: "passkey", signer: async () => ({ address: passkey, payer: sender }) } as unknown as SignedIn;
  await assert.rejects(me.open(who, passkey, 5n, 40), /far enough/);
  const [{ source, args }] = asked as [(typeof asked)[0]];
  assert.deepEqual([source, ...args.slice(0, 4)], [sender.publicKey(), passkey, passkey, 5n, 40n]);
  assert.deepEqual(Uint8Array.from(args[4] as Uint8Array), Uint8Array.from(me.address), "only this player's money starts it");
});

test("each player has a stream of their own, and one from before there was a sign-in is ended with the key that opened it", async () => {
  const another = `${place}-${toBase58(address(5))}`;
  localStorage.setItem(another, "theirs");
  localStorage.setItem(place, JSON.stringify({ id: "1", session: "2" }));
  const { me, asked } = payer();
  const account = Keypair.random().publicKey();
  const who: SignedIn = { address: account, how: "wallet", signer: async () => signer(account) };
  assert.deepEqual(me.place, { id: 1n, session: 2n, payer: undefined });
  await assert.rejects(me.end(who), /far enough/);
  localStorage.setItem(`${place}-${toBase58(address(2))}`, JSON.stringify({ id: "3", session: "4", payer: account }));
  await assert.rejects(me.end(who), /far enough/);
  assert.deepEqual(asked.map(({ args }) => args), [[asked[0]!.source, 1n], [account, 3n]]);
  assert.notEqual(asked[0]!.source, account);
  assert.equal(asked[1]!.source, account);
  assert.equal(localStorage.getItem(place), null);
  assert.equal(localStorage.getItem(another), "theirs");
});

test("a stream that another browser opened is found on Stellar, if it still runs on this session", async () => {
  const { me } = payer();
  const now = { over: false, operator: 1, session: 6n };
  /** What those before the newest are like. */
  let older: object = { over: true };
  let count = 0n;
  const home = {
    streams: async () => ({ result: count }),
    stream: async ({ payer, id }: { payer: string; id: bigint }) => (assert.equal(payer, passkey), { result: { unwrap: () => (id === count - 1n ? now : { ...now, ...older, session: id }) } }),
  } as unknown as Parameters<typeof me.find>[1];
  await me.find(passkey, home);
  assert.equal(me.place, undefined, "they never had one");
  count = 3n;
  for (const other of [{ over: true }, { operator: 2 }]) {
    Object.assign(now, { over: false, operator: 1 }, other);
    await me.find(passkey, home);
    assert.equal(me.place, undefined);
  }
  Object.assign(now, { over: false, operator: 1 });
  await me.find(passkey, home);
  assert.deepEqual(me.place, { id: 2n, session: 6n, payer: passkey });
  localStorage.setItem(`${place}-${toBase58(address(2))}`, JSON.stringify({ id: "2", session: "5", payer: Keypair.random().publicKey() }));
  await me.find(passkey, home);
  assert.deepEqual(me.place, { id: 2n, session: 6n, payer: passkey }, "another payer's has the same number");
  // A short one was opened after it, and is over.
  Object.assign(now, { over: true });
  older = { over: false };
  await me.find(passkey, home);
  assert.deepEqual(me.place, { id: 1n, session: 1n, payer: passkey });
});

test("money counts as with the worker only once Stellar has paid the call that sent it", async (t) => {
  const { me } = payer();
  const { client } = (me as unknown as { flyby: { client: object } }).flyby;
  const [worker, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  const { ExitEvent } = flyby_engine.v0_1;
  t.mock.method(ExitEvent, "allFromReceipt", ((receipt: { to: string[] }) => receipt.to.map((to) => ({ topics: { player: address(3) }, fields: { to: toEngine(to), total: 30n } }))) as never);
  let indexed = 8n;
  const waited: unknown[][] = [];
  Object.assign(client, {
    getChainTip: async () => ({ blockHeight: 9n }),
    // The newest is there only a moment after the block that the page has read.
    getEvents: async ({ cursor }: { cursor?: string }) => ({
      latestIndexedBlockHeight: indexed++, nextCursor: cursor === "end" ? null : cursor ? "end" : "more",
      events: (indexed <= 9n ? ["older"] : cursor === "end" ? ["payout", "older"] : cursor ? [] : ["end"]).map((transactionHash) => ({ transactionHash })),
    }),
    getTransactionReceipt: async () => null,
    waitForTransactionReceipt: async (of: string) => ({ of, to: of === "end" ? [other] : [worker] }),
  });
  Object.assign((me as unknown as { flyby: object }).flyby, { paidOut: async (_token: unknown, { of }: { of: string }, to: string) => void waited.push([of, to]) });
  const hub = { paid: async ({ to }: { to: string }) => (assert.equal(to, worker), { result: 10n }) } as unknown as Parameters<typeof me.landed>[3];
  const coming = (amount: bigint) => void waited.push([amount]);
  await me.landed(2n, worker, coming, hub);
  assert.deepEqual(waited, [[20n], ["payout", worker]], "at the end only the payer got something");
  await assert.rejects(me.landed(2n, Keypair.random().publicKey(), coming, hub), /does not show/);
});

test("of two streams to one worker neither counts what the other paid", async (t) => {
  const { me } = payer();
  const worker = Keypair.random().publicKey();
  // The first paid 30, and then the second 50. The totals are the worker's, over both.
  const totals: Record<string, bigint> = { "1": 30n, "2": 80n };
  t.mock.method(flyby_engine.v0_1.ExitEvent, "allFromReceipt", (({ of }: { of: string }) => [{ topics: { player: address(3) }, fields: { to: toEngine(worker), total: totals[of] } }]) as never);
  const { flyby } = me as unknown as { flyby: { client: object } };
  Object.assign(flyby, { paidOut: async () => {} });
  let asked = "";
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: 9n }),
    getEvents: async () => ({ latestIndexedBlockHeight: 9n, nextCursor: null, events: [{ transactionHash: asked }] }),
    waitForTransactionReceipt: async (of: string) => ({ of }),
  });
  const coming = async (id: bigint, result: bigint) => {
    let left: bigint | undefined;
    asked = `${id}`;
    await me.landed(id, worker, (amount) => { left = amount; }, { paid: async () => ({ result }) } as unknown as Parameters<typeof me.landed>[3]);
    return left;
  };
  assert.deepEqual([await coming(1n, 80n), await coming(2n, 80n)], [0n, 0n], "all is there");
  assert.deepEqual([await coming(1n, 30n), await coming(2n, 30n)], [0n, 50n], "only the first is there");
  assert.equal(await coming(1n, 10n), 20n);
});

test("of a stream kept here and one that an old tab still kept as before, the later one is shown", () => {
  localStorage.setItem(`${place}-${toBase58(address(2))}`, JSON.stringify({ id: "9", session: "4" }));
  const { me } = payer();
  localStorage.setItem(place, JSON.stringify({ id: "10", session: "5" }));
  assert.equal(me.place!.id, 10n);
  localStorage.setItem(place, JSON.stringify({ id: "20", session: "1" }));
  assert.equal(me.place!.id, 10n, "each payer has numbers of their own, and only those of the session tell which came later");
  assert.equal(localStorage.getItem(place), null);
});

test("what went into the last one is kept apart for each session, which all count from one", () => {
  const { flyby } = session();
  const next = { ...flyby, status: { ...flyby.status, operator: 2 } } as typeof flyby;
  const contracts = { home, app: toBase58(address(1)) };
  const saved = JSON.stringify({ id: "11", session: "6" });
  localStorage.setItem(`${place}-${toBase58(address(2))}`, saved);
  localStorage.setItem(`stream-last-${home}-2-${toBase58(address(2))}`, saved);
  const [me, there] = [new Payer(flyby, contracts), new Payer(next, contracts)];
  assert.equal(me.place!.session, there.place!.session);
  me.put = 5n;
  assert.deepEqual([me.put, there.put], [5n, 0n]);
});
