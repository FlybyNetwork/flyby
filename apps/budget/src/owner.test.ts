import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { Account, Keypair, nativeToScVal, type Operation, rpc, scValToNative, SorobanDataBuilder, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import { address, inBrowser, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { isWaiting, Owner, paid } from "./owner.ts";

const [home, passkey] = [StrKey.encodeContract(new Uint8Array(32).fill(3)), StrKey.encodeContract(new Uint8Array(32).fill(4))];
const place = `budget-open-${home}-1`;
const mine = `-${toBase58(address(2))}`;

const limits = { programs: [{ perMinute: 5n, to: address(6) }], time: 40, total: 9n };

/** Budgets that are over on the session, by their number there. */
let ended: bigint[] = [];
/** The program of each budget on the session. */
let running: Record<string, ContractAddress> = {};
/** When each ends, in milliseconds. */
let ends: Record<string, number> = {};
/** A session where the first wallet is the player's, and each other one has its key for an address. */
function keyed() {
  const { flyby } = session();
  let player: Uint8Array | undefined;
  Object.assign(flyby, { wallet: (seed: Uint8Array) => ({ account: { address: seed === (player ??= seed) ? address(2) : seed } }) });
  return { flyby };
}

/** An owner whose calls to Stellar are noted, and go no further. */
function owner() {
  const { flyby } = keyed();
  Object.assign(flyby.client, { getBalance: async () => ({ rawBalance: 100n * TOKEN }) });
  const asked: { source: string; args: unknown[] }[] = [];
  mock.method(rpc.Server.prototype, "getAccount", async (id: string) => new Account(id, "7"));
  mock.method(rpc.Server.prototype, "simulateTransaction", async ({ source, operations: [call] }: Transaction) => {
    const { func } = call as Operation.InvokeHostFunction;
    assert(func.type === "hostFunctionTypeInvokeContract");
    asked.push({ source, args: func.invokeContract.args.map((arg) => scValToNative(arg)) });
    throw new Error("far enough");
  });
  Object.assign(flyby, { arrived: async () => {} });
  mock.method(Owner.prototype, "look", async (id: bigint) => ({ over: ended.includes(id), programs: [{ agent: running[String(id)] ?? address(7) }], ends: BigInt(ends[String(id)] ?? Date.now()) * 1_000_000n }));
  return { me: new Owner(flyby, { home, app: toBase58(address(1)) }), asked };
}

test("the limits name whoever signed in as the owner, who gets back what is left", async () => {
  const { me, asked } = owner();
  const sender = Keypair.random();
  const who = { address: passkey, how: "passkey", signer: async () => ({ address: passkey, payer: sender }) } as unknown as SignedIn;
  await assert.rejects(me.open(who, limits), /far enough/);
  const [{ source, args }] = asked as [(typeof asked)[0]];
  assert.equal(source, sender.publicKey());
  assert.equal(args[0], passkey);
  assert.deepEqual(args.slice(2, 4), [40n, 9n]);
  const named = (args: unknown[]) => (args[1] as { agent: Uint8Array; to: Uint8Array; per_minute: bigint }[]).map(({ agent, to, per_minute }) => [Uint8Array.from(agent), Uint8Array.from(to), per_minute]);
  const [[ready]] = named(args) as [[Uint8Array]];
  assert.deepEqual([named(args), Uint8Array.from(args[4] as Uint8Array)], [[[ready, address(6), 5n]], address(2)], "it pays only the shop, and only this player's money starts it");
  // Stellar was not asked to open that one, so the program that is ready stays.
  await assert.rejects(me.open(who, limits), /far enough/);
  assert.deepEqual(asked[1]!.args[1], args[1]);
  await assert.rejects(me.open(who, { ...limits, programs: [{ perMinute: 1n, to: address(6), agent: address(5) }, ...limits.programs, { perMinute: 2n, to: address(8) }] }), /far enough/);
  const [outside, first, second] = named(asked[2]!.args) as [Uint8Array[], Uint8Array[], Uint8Array[]];
  assert.deepEqual([outside, first, second.slice(1)], [[address(5), address(6), 1n], [ready, address(6), 5n], [address(8), 2n]], "a program that runs elsewhere signs with its own key");
  assert.notDeepEqual(second[0], ready, "each program has a key of its own");
});

test("each player has a budget of their own, and what is from before there was a sign-in goes on", async () => {
  localStorage.setItem(`${place}-another`, "theirs");
  localStorage.setItem(place, JSON.stringify({ id: "1", session: "2", keys: [[...address(7)]] }));
  const { me, asked } = owner();
  const account = Keypair.random().publicKey();
  const who: SignedIn = { address: account, how: "wallet", signer: async () => signer(account) };
  assert.deepEqual(me.place, { id: 1n, session: 2n, keys: [address(7)], owner: undefined });
  await assert.rejects(me.end(who), /far enough/);
  localStorage.setItem(place + mine, JSON.stringify({ id: "3", session: "4", keys: [[...address(7)]], owner: account }));
  // A passkey that this app has no proof of yet signs one first, and the page says so before.
  let isAsked = false;
  const asks = () => { isAsked = true; };
  who.signer = async (asks) => (asks?.(), signer(account));
  await assert.rejects(me.end(who, undefined, undefined, asks), /far enough/);
  assert(isAsked);
  assert.deepEqual(asked.map(({ args }) => args), [[asked[0]!.source, 1n], [account, 3n]]);
  assert.notEqual(asked[0]!.source, account);
  assert.equal(asked[1]!.source, account);
  assert.equal(localStorage.getItem(place), null);
  assert.equal(localStorage.getItem(`${place}-another`), "theirs");
});

test("an owner stops one program from another device than the budget was opened on, with their passkey", async () => {
  localStorage.setItem(place + mine, JSON.stringify({ id: "3", session: "4", agents: [], owner: passkey }));
  const { me, asked } = owner();
  const payer = Keypair.random();
  const who = { address: passkey, how: "passkey", signer: async () => ({ address: passkey, payer }) } as unknown as SignedIn;
  // Nothing of the browser that opened it is here.
  assert.equal(me.place!.keys, undefined);
  const keys: unknown[] = [];
  const hub = (before?: bigint) => ({
    record: async ({ app, key }: { app: string; key: Uint8Array }) => {
      keys.push([app, ...(scValToNative(xdr.ScVal.fromXdr(key as never)) as unknown[])]);
      return { result: before && { delegation: before } };
    },
  }) as unknown as Parameters<Owner["stop"]>[4];
  await assert.rejects(me.stop(who, me.place!, address(5), undefined, undefined, hub()), /far enough/);
  const [{ source, args: [by, id, agent] }] = asked as [{ source: string; args: [string, bigint, Uint8Array] }];
  assert.deepEqual([source, by, id, Uint8Array.from(agent)], [payer.publicKey(), passkey, 3n, address(5)]);
  // A second press, while Stellar still waits for what became of the first.
  assert.deepEqual(await me.stop(who, me.place!, address(5), undefined, undefined, hub(12n)), { arrival: 12n, isNew: false });
  assert.equal(asked.length, 1, "nothing is signed for it");
  assert.deepEqual(keys.map((key) => (key as unknown[]).map((part) => (part instanceof Uint8Array ? Uint8Array.from(part) : part))), Array(2).fill([home, passkey, 3n, address(5)]));
});

test("on a slow link a stop or an end is ready for the second press, and nobody is asked for a passkey too late", async (t) => {
  localStorage.setItem(place + mine, JSON.stringify({ id: "3", session: "4", agents: [], owner: passkey }));
  const { me, asked } = owner();
  const ready = { result: { auth: [], retval: xdr.ScVal.scvVoid() }, latestLedger: 1, minResourceFee: "1", events: [], transactionData: new SorobanDataBuilder(), _parsed: true, id: "1" };
  mock.method(rpc.Server.prototype, "simulateTransaction", async ({ operations: [call] }: Transaction) => {
    const { func } = call as Operation.InvokeHostFunction;
    asked.push({ source: "", args: [func.type === "hostFunctionTypeInvokeContract" && func.invokeContract.functionName.toString()] });
    return ready;
  });
  let [prompts, looks, now] = [0, 0, Date.now()];
  t.mock.method(Date, "now", () => now);
  const who = { address: passkey, how: "passkey", signer: async () => ({ address: passkey, payer: Keypair.random(), approve: async () => { prompts++; throw new Error("asked"); } }) } as unknown as SignedIn;
  const hub = { record: async () => (looks++, { result: undefined }) } as unknown as Parameters<Owner["stop"]>[4];
  const stop = (isLate: boolean, agent = address(5)) => me.stop(who, me.place!, agent, () => isLate, undefined, hub);
  for (const press of [(isLate: boolean) => me.end(who, undefined, () => isLate), stop]) {
    [prompts, asked.length] = [0, 0];
    assert.ok(!(await press(true)));
    assert.deepEqual([prompts, asked.length], [0, 1]);
    await assert.rejects(press(false), /asked/);
    assert.deepEqual([prompts, asked.length], [1, 1], "what was ready is used");
    // Once only, not for another program, and not for long.
    await assert.rejects(press(false), /asked/);
    assert.equal(asked.length, 2);
    await press(true);
    now += 31_000;
    await assert.rejects(press(false), /asked/);
    assert.equal(asked.length, 4);
  }
  looks = 0;
  await stop(true);
  assert.ok(!(await stop(true, address(6))));
  await assert.rejects(stop(false), /asked/);
  assert.deepEqual([looks, asked.map(({ args }) => args[0]).slice(-3)], [3, ["stop", "stop", "stop"]]);
});

test("a stop that the session sent back doesn't pass for one that worked", async () => {
  const { flyby } = keyed();
  const me = new Owner(flyby, { home, app: toBase58(address(1)) });
  const { ReceiveEvent } = flyby_engine.v0_1;
  mock.method(ReceiveEvent, "filter", ({ topics }: { topics: { arrival: bigint } }) => topics.arrival);
  mock.method(ReceiveEvent, "decode", (engine_app: ContractAddress) => ({ fields: { engine_app } }));
  let perMinute = 5n;
  mock.method(me, "look", async () => ({ over: false, programs: [{ agent: address(5), per_minute: perMinute }] }));
  /** Whom each record went to: the port has those that went back. */
  const went: Record<string, ContractAddress> = { 11: address(1), 12: address(6) };
  Object.assign(flyby.client, { getEvents: async ({ filters: [arrival] }: { filters: [bigint] }) => ({ events: went[String(arrival)] ? [{ event: went[String(arrival)] }] : [] }) });
  assert.equal(await me.stopped(4n, address(5), 12n), "refused");
  const waits = me.stopped(4n, address(5), 11n);
  setTimeout(() => { perMinute = 0n; }, 50);
  assert.equal(await waits, "stopped", "one that arrived is waited for");
  assert.equal(await me.stopped(4n, address(5), 12n), "stopped", "an earlier one had worked");
});

test("of a budget kept here and one that an old tab still kept as before, the later one is shown", () => {
  localStorage.setItem(place + mine, JSON.stringify({ id: "9", session: "4", keys: [[...address(7)]] }));
  const { me } = owner();
  localStorage.setItem(place, JSON.stringify({ id: "10", session: "5", keys: [[...address(7)]] }));
  assert.equal(me.place!.id, 10n);
  localStorage.setItem(place, JSON.stringify({ id: "2", session: "1", keys: [[...address(7)]] }));
  assert.equal(me.place!.id, 10n);
  assert.equal(localStorage.getItem(place), null);
});

test("a budget waits only until its first money, also once all of that is spent", () => {
  assert.deepEqual([[0n, 0n], [5n, 0n], [0n, 5n]].map(([left, spent]) => isWaiting({ left: left!, spent: spent! })), [true, false, false]);
});

/** Stellar with an owner's budgets, the newest last, each with the program that spends it. */
const stellar = (...budgets: { over?: boolean; operator?: number; session?: bigint; agents?: Uint8Array[] }[]) => ({
  budgets: async () => ({ result: BigInt(budgets.length) }),
  budget: async ({ id }: { id: bigint }) => ({ result: { unwrap: () => ({ over: false, operator: 1, session: 70n + id, programs: (budgets[Number(id)]!.agents ?? [address(7)]).map((agent) => ({ agent })), ...budgets[Number(id)] }) } }),
}) as unknown as NonNullable<Parameters<Owner["find"]>[1]>;

test("a budget that another browser opened is found on Stellar while it runs, and never takes the place of its own key", async () => {
  const none = [stellar(), stellar({ over: true }, { over: true }), stellar({ operator: 2 })];
  for (const home of none) assert.equal(await owner().me.find(passkey, home), false);
  assert.equal(localStorage.getItem(place + mine), null);
  const { me } = owner();
  // The newest that runs, though a later one is over.
  assert.equal(await me.find(passkey, stellar({}, {}, { over: true })), true);
  assert.deepEqual(me.place, { id: 1n, session: 71n, keys: undefined, owner: passkey });
  await assert.rejects(me.programs(71n), /isn't in this browser/);
  // One lost answer doesn't keep a program from starting.
  let looked = 0;
  mock.method(console, "warn", () => {});
  mock.method(me, "look", async () => {
    if (!looked++) throw new TypeError("Failed to fetch");
    return { over: false, programs: [{ agent: address(7) }] };
  });
  await assert.rejects(me.programs(71n), /isn't in this browser/);
  assert.equal(looked, 2);
  delete (me as Partial<Owner>).look;
  localStorage.setItem(place + mine, JSON.stringify({ id: "1", session: "71", keys: [[...address(7)]], owner: passkey }));
  await me.find(passkey, stellar({}, {}));
  assert.ok(me.place!.keys);
  // That one is over on the session, which Stellar doesn't know yet, and the one before runs on.
  ended = [71n];
  await me.find(passkey, stellar({}, {}));
  assert.deepEqual([me.place!.id, me.place!.keys], [0n, undefined]);
  // However many newer ones are over.
  await me.find(passkey, stellar({}, {}, {}, ...Array(12).fill({ over: true })));
  assert.equal(me.place!.id, 2n);
  ended = [];
  // Each owner counts from one.
  const another = Keypair.random().publicKey();
  await me.find(another, stellar({}, { session: 80n }));
  assert.deepEqual([me.place!.session, me.place!.owner], [80n, another]);
});

test("a look before each budget stays short: it asks for none that is known to be over, nor for any too old to run", async () => {
  const { me } = owner(), budgets: { over?: boolean }[] = Array(30).fill({ over: true }), home = stellar(...budgets), asked: bigint[] = [];
  const { budget } = home;
  let fails = true;
  Object.assign(home, { budgets: async () => ({ result: BigInt(budgets.length) }), budget: async (it: { owner: string; id: bigint }) => {
    asked.push(it.id);
    if (it.id === 22n && fails) throw new Error("Stellar is busy");
    return budget(it);
  } });
  const day = 86_400_000;
  // Those before number 12 can't run any more.
  ends = { 82: Date.now() - 3 * day - 1000, 83: Date.now() - 3 * day + 60_000 };
  await assert.rejects(me.find(passkey, home), /busy/);
  [fails, asked.length] = [false, 0];
  assert.equal(await me.find(passkey, home), false);
  assert.deepEqual([asked.length, asked.at(-1)], [20, 10n]);
  asked.length = 0;
  assert.equal(await me.find(passkey, home), false);
  assert.deepEqual(asked, []);
  budgets.push({});
  Object.assign(home, { budget });
  assert.equal(await me.find(passkey, stellar(...budgets)), true);
  assert.equal(me.place!.id, 30n);
  ends = {};
  localStorage.removeItem(place + mine);
});

test("a budget that another tab opens while this one asks Stellar keeps its key", async () => {
  const { me } = owner();
  localStorage.removeItem(place + mine);
  const home = stellar({}, {});
  const { budget } = home;
  Object.assign(home, { budget: async (asked: { owner: string; id: bigint }) => {
    localStorage.setItem(place + mine, JSON.stringify({ id: "1", session: "71", keys: [[...address(7)]], owner: passkey }));
    return budget(asked);
  } });
  await me.find(passkey, home);
  assert.deepEqual(me.place!.keys, [address(7)]);
});

/** Stellar answers a call to `open` with number 0, and says of that budget what is given. `meanwhile` runs before it says so. */
function opening(me: Owner, asked: { args: unknown[] }[], meanwhile: (agent: Uint8Array) => Promise<void>, operator = 1) {
  const key = Keypair.random(), account = key.publicKey();
  const map = (all: Record<string, xdr.ScVal>) => xdr.ScVal.scvMap(Object.keys(all).sort().map((name) => new xdr.ScMapEntry({ key: nativeToScVal(name, { type: "symbol" }), val: all[name]! })));
  const written = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: key.xdrAccountId() }));
  const number = nativeToScVal(0n, { type: "u64" });
  mock.method(rpc.Server.prototype, "simulateTransaction", async ({ operations: [call] }: Transaction) => {
    const { func } = call as Operation.InvokeHostFunction;
    assert(func.type === "hostFunctionTypeInvokeContract");
    const { args } = func.invokeContract;
    let retval = number;
    if (args.length > 2) asked.push({ args: args.map((arg) => scValToNative(arg)) });
    else {
      const [, [{ agent, to }], , , from] = asked.at(-1)!.args as [string, [{ agent: Uint8Array; to: Uint8Array }], bigint, bigint, Uint8Array];
      await meanwhile(agent);
      const bytes = (it: Uint8Array) => nativeToScVal(Buffer.from(it), { type: "bytes" });
      retval = map({
        programs: xdr.ScVal.scvVec([map({ agent: bytes(agent), to: bytes(to), per_minute: nativeToScVal(5n, { type: "i128" }) })]), from: bytes(from), operator: nativeToScVal(operator, { type: "u32" }), over: nativeToScVal(false), owner: nativeToScVal(account, { type: "address" }),
        session: nativeToScVal(70n, { type: "u64" }), spent: nativeToScVal(null), time: nativeToScVal(40n, { type: "u64" }),
        total: nativeToScVal(9n, { type: "i128" }), opened: nativeToScVal(1n, { type: "u64" }),
      });
    }
    return { _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "1", transactionData: new SorobanDataBuilder().setReadWrite([written]), result: { auth: [], retval } };
  });
  mock.method(rpc.Server.prototype, "sendTransaction", async () => ({ status: "PENDING", hash: "aa" }));
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: "SUCCESS", returnValue: number }));
  return { account, done: me.open({ address: account, how: "wallet", signer: async () => key } as unknown as SignedIn, limits) };
}

test("a second tab that finds a budget before the one that opens it has kept it takes nothing from it", async () => {
  localStorage.removeItem(place + mine);
  const { me, asked } = owner();
  const { me: tab } = owner();
  let found: Uint8Array[] | undefined;
  const { account, done } = opening(me, asked, async (agent) => {
    await tab.find(account, stellar({ agents: [agent] }));
    found = tab.place!.keys;
  });
  await done;
  assert.ok(found, "the other tab has the key");
  assert.deepEqual(me.place!.keys, found);
  // Another budget in its place leaves its key where it is found again.
  const agent = found[0] as ContractAddress, agents = [agent];
  running = { 70: agent };
  assert.deepEqual((await me.programs(70n)).map(({ address }) => address), agents);
  await me.find(account, stellar({ agents }, {}));
  assert.deepEqual([me.place!.id, me.place!.keys], [1n, undefined]);
  // One tab still spends the first, whichever this browser now has as the last.
  assert.deepEqual((await me.programs(70n)).map(({ address }) => address), agents);
  ended = [71n];
  await me.find(account, stellar({ agents }, {}));
  assert.deepEqual([me.place!.id, me.place!.keys], [0n, found]);
  ended = [];
  await me.find(account, stellar({ agents, over: true }));
  assert.equal(localStorage.getItem(`budget-program-${toBase58(agent)}`), null);
});

test("a budget that Stellar gave to another session gets no number to put money in", async () => {
  localStorage.removeItem(place + mine);
  const { me, asked } = owner();
  const { done } = opening(me, asked, async () => {}, 2);
  await assert.rejects(done, /another session, so this page puts no money in/);
  assert.equal(me.place, undefined);
  // Nor one that an older page kept.
  const account = Keypair.random().publicKey(), kept = { id: 0n, session: 7n, owner: account };
  await assert.rejects(me.check(kept, stellar({ operator: 9 })), /another session, so this page puts no money in/);
  await me.check(kept, stellar({}));
});

test("a page that was reloaded while it opened a budget still has the key of its program", async () => {
  localStorage.removeItem(place + mine);
  const { me, asked } = owner();
  const key = Keypair.random(), account = key.publicKey();
  const who = { address: account, how: "wallet", signer: async () => key } as unknown as SignedIn;
  mock.method(rpc.Server.prototype, "simulateTransaction", async ({ operations: [call] }: Transaction) => {
    const { func } = call as Operation.InvokeHostFunction;
    assert(func.type === "hostFunctionTypeInvokeContract");
    asked.push({ source: "", args: func.invokeContract.args.map((arg) => scValToNative(arg)) });
    return { _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "1", transactionData: new SorobanDataBuilder(), result: { auth: [], retval: nativeToScVal(0n, { type: "u64" }) } };
  });
  // It is signed and sent, and the page is gone before Stellar answers.
  mock.method(rpc.Server.prototype, "sendTransaction", async () => { throw new TypeError("Failed to fetch"); });
  await assert.rejects(me.open(who, limits));
  const agent = Uint8Array.from((asked[0]!.args[1] as { agent: Uint8Array }[])[0]!.agent);
  const { me: again } = owner();
  await again.find(account, stellar({ agents: [agent] }));
  assert.equal(again.place!.id, 0n);
  assert.ok(again.place!.keys, "its key");
  assert.equal(localStorage.getItem(`budget-program-${toBase58(agent as ContractAddress)}`), null, "kept once");
});

test("the rest is seen to arrive also if the session tells of the end a moment late, or does not answer at first", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { flyby } = session();
  const asked: unknown[] = [], paid: unknown[] = [];
  const pages = [() => { throw new Error("busy"); }, () => ({ events: [] }), () => ({ events: [{ transactionHash: "end" }] })];
  Object.assign(flyby, { paidOut: async (_: unknown, receipt: unknown) => void paid.push(receipt) });
  Object.assign(flyby.client, {
    getEvents: async ({ start }: { start: unknown }) => (asked.push(start), pages[asked.length - 1]!()),
    getTransactionReceipt: async ({ transactionHash }: { transactionHash: string }) => transactionHash,
  });
  const done = new Owner(flyby, { home, app: toBase58(address(1)) }).returned(5n, { over_in: 9n });
  for (let i = 0; i < 2; i++) {
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
  }
  assert.equal(await done, true);
  assert.deepEqual(paid, ["end"]);
  // However much came after it.
  assert.deepEqual(asked, Array(3).fill({ order: "ascending", anchor: { kind: "atHeight", blockHeight: 9n } }));
});

test("a budget that ended before the oldest block there is isn't waited for", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { flyby } = session();
  let asked = 0;
  Object.assign(flyby.client, { getEvents: async () => {
    asked++;
    throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 10n } } } as never);
  } });
  assert.deepEqual([await new Owner(flyby, { home, app: toBase58(address(1)) }).returned(5n, { over_in: 9n }), asked], ["too old", 1]);
});

test("if the session no longer tells how it ended, the wait for the rest ends too", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { flyby } = session();
  let [seen, receipt, asked]: [boolean | "too old" | undefined, object | null, number] = [undefined, null, 0];
  Object.assign(flyby, { paidOut: async () => {
    asked++;
    throw new Error("Stellar does not show the cash-out yet");
  } });
  Object.assign(flyby.client, { getEvents: async () => ({ events: [{ transactionHash: "end" }] }), getTransactionReceipt: async () => receipt });
  void new Owner(flyby, { home, app: toBase58(address(1)) }).returned(5n, { over_in: 9n }).then((is) => { seen = is; });
  for (let i = 0; i < 60; i++) {
    assert.equal(seen, undefined);
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
  }
  await new Promise(setImmediate);
  assert.deepEqual([seen, asked], [false, 0]);
  // That waits for ten minutes itself, which is enough.
  receipt = {};
  assert.equal(await new Owner(flyby, { home, app: toBase58(address(1)) }).returned(5n, { over_in: 9n }), false);
  assert.equal(asked, 1);
});

test("a budget of several programs gives this browser those that it has the keys of, and Stellar what each paid in the order of their keys", async () => {
  localStorage.removeItem(place + mine);
  const { me } = owner(), account = Keypair.random().publicKey(), [one, two] = [address(21), address(22)];
  for (const key of [one!, two!]) localStorage.setItem(`budget-program-${toBase58(key)}`, JSON.stringify([...key]));
  // Found once more, it still has them.
  for (const _ of [1, 2]) {
    await me.find(account, stellar({ agents: [two!, address(5), one!] }));
    assert.deepEqual(me.place!.keys, [two, one]);
  }
  running = { 70: two! };
  assert.deepEqual((await me.programs(70n)).map(({ address }) => address), [two], "only those that the budget names");
  running = {};
  const written = paid([{ agent: address(9), to: address(6), spent: 3n }, { agent: address(4), to: address(6), spent: 0n }, { agent: address(2), to: address(6), spent: (1n << 64n) + 5n }]);
  const amount = (high: number, low: number) => [...new Uint8Array(7), high, ...new Uint8Array(7), low];
  assert.deepEqual([...written], [...address(2), ...address(6), ...amount(1, 5), ...address(9), ...address(6), ...amount(0, 3)]);
  assert.equal(paid([]).length, 0);
});

test("whoever closes a budget on a new device first gets what the call costs, and one whose faucet is empty still tries", async (t) => {
  const { flyby } = session(), did: string[] = [];
  const me = new Owner(flyby, { home, app: toBase58(address(1)) });
  t.mock.method(console, "warn", () => {});
  Object.assign(me, { call: async () => void did.push("close") });
  Object.assign(flyby, { faucet: async () => void did.push("faucet") });
  await me.close(7n);
  Object.assign(flyby, { faucet: async () => { throw new Error("Too many faucet requests"); } });
  await me.close(7n);
  assert.deepEqual(did, ["faucet", "close", "close"]);
});

test("a browser asks Stellar about what was spent, in the bytes that the session sends", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { me } = owner();
  t.mock.method(me, "look", async () => ({ programs: [{ agent: address(7), to: address(6), spent: (3n << 64n) + 10n }] }));
  const asked: { key: Uint8Array; old: Uint8Array; new: Uint8Array }[] = [];
  let said: boolean | undefined;
  await inBrowser(async () => {
    void me.broke({ id: 1n, session: 2n, owner: passkey }, {
      budget: async () => ({ result: { unwrap: () => ({ over: false }) } }),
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
  assert.deepEqual(state, Uint8Array.from([...address(7), ...address(6), ...new Uint8Array(7), 3, ...new Uint8Array(7), 10]));
});
