import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { standIn, TOKEN, toEngine } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Account, Keypair, type Operation, rpc, scValToNative, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, inBrowser, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { earned, needed, Payer } from "./payer.ts";
import { Streams, stream as types } from "./stream.ts";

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
  const first = me.place!;
  await assert.rejects(me.end(who, first), /far enough/);
  localStorage.setItem(`${place}-${toBase58(address(2))}`, JSON.stringify({ id: "3", session: "4", payer: account }));
  // A passkey that this app has no proof of yet signs one first, and the page says so before.
  let isAsked = false;
  const asks = () => { isAsked = true; };
  who.signer = async (asks) => (asks?.(), signer(account));
  await assert.rejects(me.end(who, me.place!, asks), /far enough/);
  assert(isAsked);
  // The one that is named, though another was opened since.
  await assert.rejects(me.end(who, first), /far enough/);
  assert.deepEqual(asked.map(({ args }) => args), [[asked[0]!.source, 1n], [account, 3n], [asked[0]!.source, 1n]]);
  assert.notEqual(asked[0]!.source, account);
  assert.equal(asked[1]!.source, account);
  assert.equal(localStorage.getItem(place), null);
  assert.equal(localStorage.getItem(another), "theirs");
});

test("a stream that another browser opened is found on Stellar, if it still runs on this session", async (t) => {
  const mine = `${place}-${toBase58(address(2))}`;
  /** Looks among streams that are over on Stellar but for these, and gives the one kept and what was asked. */
  const find = async (count: number, those: Record<number, { over?: boolean; operator?: number; session?: bigint }>, isKnown = false) => {
    const { me } = payer();
    if (!isKnown) for (const key of Object.keys(localStorage)) if (key.startsWith("stream-done-")) localStorage.removeItem(key);
    const seen: string[] = [];
    t.mock.method(me, "look", async (session: bigint) => (seen.push(`session ${session}`), session === 70n ? undefined : { over: session === 60n }));
    const isComing = await me.find(passkey, {
      streams: async () => (seen.push("streams"), { result: BigInt(count) }),
      stream: async ({ payer, id }: { payer: string; id: bigint }) => {
        assert.equal(payer, passkey);
        seen.push(`stream ${id}`);
        return { result: { unwrap: () => ({ over: !those[Number(id)], operator: 1, session: id + 10n, ...those[Number(id)] }) } };
      },
    } as unknown as Parameters<typeof me.find>[1]);
    const found = me.place;
    localStorage.removeItem(mine);
    return { seen, found, isComing };
  };
  assert.equal((await find(0, {})).found, undefined, "they never had one");
  assert.equal((await find(3, {})).found, undefined);
  assert.equal((await find(3, { 2: { operator: 2 } })).found, undefined, "it runs on another session");
  assert.deepEqual((await find(3, { 2: {} })).found, { id: 2n, session: 12n, payer: passkey });
  assert.deepEqual((await find(3, { 1: {} })).found, { id: 1n, session: 11n, payer: passkey }, "a short one was opened after it, and is over");
  assert.equal((await find(3, { 2: { session: 60n } })).found, undefined, "the session ended it, and Stellar has yet to hear of it");
  assert.equal((await find(3, { 2: {} }, true)).found?.id, 2n, "a crash undid that");
  // It is not shown before the session has it.
  const coming = await find(3, { 2: { session: 70n } });
  assert.deepEqual([coming.isComing, coming.found], [true, undefined]);
  assert.equal((await find(3, { 2: {} }, true)).isComing, false);
  // One that Stellar has yet to hear the end of is asked for again, and only that one.
  await find(12, { 11: { session: 60n } });
  assert.deepEqual((await find(12, { 11: { session: 60n } }, true)).seen, ["streams", "stream 11", "session 60"]);
  localStorage.setItem(mine, JSON.stringify({ id: "2", session: "5", payer: Keypair.random().publicKey() }));
  assert.deepEqual((await find(3, { 2: {} })).found, { id: 2n, session: 12n, payer: passkey }, "another payer's has the same number");
  // However many came after it.
  assert.equal((await find(23, { 0: {} })).found?.id, 0n);
  // Those that are over stay so, and only later ones are asked for, also after a reload.
  assert.equal((await find(7, {})).seen.length, 8);
  assert.deepEqual((await find(7, {}, true)).seen, ["streams"]);
  const later = await find(8, { 7: {} }, true);
  assert.deepEqual([later.found?.id, later.seen.includes("stream 1")], [7n, false]);
});

test("a stream is read as of this player's last call, though the session shows it a moment later", async (t) => {
  const { me } = payer();
  let block = 6n;
  t.mock.method(Streams.v0_1.stream, "view", async () => ({ value: { paused: block < 8n ? null : 1n }, stateBlockHeight: block++ }) as never);
  me.changed(8n);
  assert.equal((await me.look(1n))!.paused, 1n);
});

test("a pause waits for no other call of this player", async (t) => {
  const { me } = payer();
  const { wallet, inTurn } = me as unknown as { wallet: object; inTurn(send: () => Promise<void>): Promise<void> };
  const sent: unknown[] = [];
  t.mock.method(Streams.v0_1.pause, "invocation", (_app: unknown, _gas: unknown, args: unknown) => args);
  Object.assign(wallet, { executeAndWait: async ({ invocation }: { invocation: unknown }) => (sent.push(invocation), { receipt: { success: true, events: [], blockHeight: 3n } }) });
  // A cash-out that Stellar does not answer.
  void inTurn.call(me, () => new Promise(() => {}));
  await me.pause(7n, true);
  assert.deepEqual(sent, [{ id: 7n, paused: true }]);
});

/** A call's events: what it had the token send, and which stream that was for. */
type Sent = { to: string; amount: bigint; total: bigint; player?: number } | { collected: bigint } | { over: bigint; returned: bigint };
/** A page whose session shows these calls, the newest first. It tells how much of a stream's money is still to come, and which total it waits for. */
function pageOf(t: TestContext, calls: Sent[][], oldest = 1n) {
  const { me } = payer();
  const events = <T>(turn: (sent: Sent) => T | undefined) => (({ events }: { events: Sent[] }) => events.flatMap((one) => turn(one) ?? [])) as never;
  t.mock.method(flyby_engine.v0_1.ExitEvent, "allFromReceipt", events((one) => ("to" in one ? { topics: { player: one.player ? address(one.player) : standIn(one.to) }, fields: { ...one, to: toEngine(one.to) } } : undefined)));
  t.mock.method(types.v0_1.CollectEvent, "allFromReceipt", events((one) => ("collected" in one ? { topics: { stream: one.collected } } : undefined)));
  t.mock.method(types.v0_1.OverEvent, "allFromReceipt", events((one) => ("over" in one ? { topics: { stream: one.over }, fields: one } : undefined)));
  const { flyby } = me as unknown as { flyby: { client: object } };
  let [asked, waitsFor, indexed] = [0n, 0n, 8n];
  Object.assign(flyby, { paidOut: async (_token: unknown, { events: [exit] }: { events: { total: bigint }[] }) => { waitsFor = exit!.total; } });
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: 9n }),
    // One on each page, and none on the first. The newest is there only a moment after the block that the page has read.
    getEvents: async ({ cursor = 0 }: { cursor?: number }) => {
      const mine = calls.filter((call) => call.some((one) => ("collected" in one ? one.collected : "over" in one ? one.over : undefined) === asked));
      const isBehind = !cursor && indexed < 9n;
      return { oldestIndexedBlockHeight: oldest, latestIndexedBlockHeight: indexed++, nextCursor: cursor < mine.length ? cursor + 1 : null, events: isBehind ? [{ transactionHash: calls.at(-1) }] : mine.slice(Math.max(0, cursor - 1), cursor).map((transactionHash) => ({ transactionHash })) };
    },
    waitForTransactionReceipt: async (events: Sent[]) => ({ events }),
  });
  return async (id: bigint, to: string, paid: bigint) => {
    [asked, indexed] = [id, 8n];
    let left: bigint | undefined;
    const landed = await me.landed(id, to, (amount) => { left = amount; }, { paid: async (of: { player: Uint8Array; to: string }) => (assert.deepEqual([of.player, of.to], [standIn(to), to]), { result: paid }) } as unknown as Parameters<typeof me.landed>[3]);
    return landed === undefined ? "too old" : [left, waitsFor];
  };
}
const [worker, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()];

test("money counts as with the worker only once Stellar has paid the call that sent it", async (t) => {
  const coming = pageOf(t, [
    // At the end only the payer got something, as the worker had all of theirs before.
    [{ to: other, amount: 5n, total: 5n }, { over: 2n, returned: 5n }],
    [{ to: worker, amount: 20n, total: 30n }, { collected: 2n }],
    [{ to: worker, amount: 10n, total: 10n }, { collected: 2n }],
  ]);
  assert.deepEqual(await coming(2n, worker, 0n), [30n, 30n]);
  assert.deepEqual(await coming(2n, worker, 10n), [20n, 30n]);
  assert.deepEqual(await coming(2n, worker, 30n), [0n, 30n]);
  await assert.rejects(coming(2n, Keypair.random().publicKey(), 10n), /does not show/);
});

test("payouts from before the oldest block there is are called too old, and later ones still count", async (t) => {
  const coming = pageOf(t, [[{ to: worker, amount: 20n, total: 30n }, { collected: 2n }], [{ to: other, amount: 5n, total: 5n }, { over: 3n, returned: 5n }]], 50n);
  assert.deepEqual([await coming(1n, worker, 0n), await coming(3n, worker, 0n), await coming(2n, worker, 10n)], ["too old", "too old", [20n, 30n]]);
});

test("of two streams to one worker neither counts what the other paid, nor what it still has to", async (t) => {
  // By turns: 10 from the first, 25 from the second, 5 from the first, 40 from the second.
  const coming = pageOf(t, [
    [{ to: worker, amount: 40n, total: 80n }, { collected: 2n }],
    [{ to: worker, amount: 5n, total: 40n }, { collected: 1n }],
    [{ to: worker, amount: 25n, total: 35n }, { collected: 2n }],
    [{ to: worker, amount: 10n, total: 10n }, { collected: 1n }],
  ]);
  const both = async (paid: bigint) => [await coming(1n, worker, paid), await coming(2n, worker, paid)];
  assert.deepEqual(await both(0n), [[15n, 40n], [65n, 80n]]);
  assert.deepEqual(await both(10n), [[5n, 40n], [65n, 80n]], "the first has its 10 while the other's 25 are on their way");
  assert.deepEqual(await both(35n), [[5n, 40n], [40n, 80n]]);
  assert.deepEqual(await both(40n), [[0n, 40n], [40n, 80n]]);
  assert.deepEqual(await both(80n), [[0n, 40n], [0n, 80n]]);
});

test("one call that pays out two streams tells each its own", async (t) => {
  const coming = pageOf(t, [[
    { to: worker, amount: 7n, total: 7n, player: 9 },
    { to: worker, amount: 10n, total: 10n }, { to: other, amount: 1n, total: 1n }, { over: 1n, returned: 1n },
    { to: worker, amount: 25n, total: 35n }, { over: 2n, returned: 0n },
  ]]);
  assert.deepEqual([await coming(1n, worker, 0n), await coming(2n, worker, 0n)], [[10n, 10n], [25n, 35n]], "7 are another contract's");
  assert.deepEqual([await coming(1n, worker, 10n), await coming(2n, worker, 10n)], [[0n, 10n], [25n, 35n]]);
});

test("who pays their own account is not told that what comes back was earned", async (t) => {
  const coming = pageOf(t, [
    [{ to: worker, amount: 10n, total: 30n }, { to: worker, amount: 70n, total: 100n }, { over: 1n, returned: 70n }],
    [{ to: worker, amount: 20n, total: 20n }, { collected: 1n }],
    [{ to: worker, amount: 50n, total: 1050n }, { over: 2n, returned: 50n }],
  ]);
  assert.deepEqual(await coming(1n, worker, 20n), [10n, 30n]);
  assert.deepEqual(await coming(1n, worker, 30n), [0n, 30n], "what comes back may still be on its way");
  await assert.rejects(coming(2n, worker, 0n), /does not show/, "all of it came back");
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

test("a press brings more test money when the next stream takes more than is left, and only then", async () => {
  const made = session();
  const me = new Payer(made.flyby, { home, app: toBase58(address(1)) });
  const engine = toBase58(address(8));
  made.balances[engine] = 40n * TOKEN;
  const none = () => {};
  await me.start(none, none);
  me.takes = 40n * TOKEN;
  await me.start(none, none);
  assert.equal(made.asked.deposits.length, 0);
  me.takes = 60n * TOKEN;
  await me.start(none, none);
  assert.deepEqual([made.asked.deposits.length, made.balances[engine]], [1, 140n * TOKEN]);
});

test("whoever closes a stream on a new device first gets what the call costs, and one whose faucet is empty still tries", async (t) => {
  const { flyby } = session(), did: string[] = [];
  const me = new Payer(flyby, { home, app: toBase58(address(1)) });
  t.mock.method(console, "warn", () => {});
  Object.assign(me, { call: async () => void did.push("close") });
  Object.assign(flyby, { faucet: async () => void did.push("faucet") });
  await me.close(7n);
  Object.assign(flyby, { faucet: async () => { throw new Error("Too many faucet requests"); } });
  await me.close(7n);
  assert.deepEqual(did, ["faucet", "close", "close"]);
});

test("a browser asks Stellar about what was earned, in the bytes that the session sends", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { me } = payer();
  t.mock.method(me, "look", async () => ({ paid: (3n << 64n) + 10n }));
  const asked: { key: Uint8Array; old: Uint8Array; new: Uint8Array }[] = [];
  let said: boolean | undefined;
  await inBrowser(async () => {
    void me.broke({ id: 1n, session: 2n, payer: passkey }, {
      stream: async () => ({ result: { unwrap: () => ({ over: false }) } }),
      flyby_check: async (args: (typeof asked)[0]) => (asked.push(args), { result: { isOk: () => false } }),
    } as unknown as Parameters<typeof me.broke>[1]).then((it) => { said = it; });
    for (let i = 0; i < 60; i++) {
      await turn();
      t.mock.timers.tick(5000);
    }
  });
  assert.equal(said, true);
  const [{ key, old, new: state }] = asked as [(typeof asked)[0]];
  assert.deepEqual([scValToNative(xdr.ScVal.fromXdr(key)), old.length], [[passkey, 1n], 0]);
  assert.deepEqual(state, Uint8Array.from([...new Uint8Array(7), 3, ...new Uint8Array(7), 10]));
});
