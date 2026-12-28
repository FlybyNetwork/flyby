import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { Account, Keypair, type Operation, rpc, scValToNative, StrKey, type Transaction } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { isWaiting, Owner } from "./owner.ts";

const [home, passkey] = [StrKey.encodeContract(new Uint8Array(32).fill(3)), StrKey.encodeContract(new Uint8Array(32).fill(4))];
const place = `budget-open-${home}-1`;
const mine = `-${toBase58(address(2))}`;

const limits = { perMinute: 5n, time: 40, to: address(6) };

/** An owner whose calls to Stellar are noted, and go no further. */
function owner() {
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
  assert.deepEqual(args.slice(3, 5), [5n, 40n]);
  const bytes = (i: number) => Uint8Array.from(args[i] as Uint8Array);
  assert.deepEqual([bytes(2), bytes(5)], [address(6), address(2)], "it pays only the shop, and only this player's money starts it");
  // Stellar was not asked to open that one, so the program that is ready stays.
  await assert.rejects(me.open(who, limits), /far enough/);
  assert.deepEqual(asked[1]!.args[1], args[1]);
  await assert.rejects(me.open(who, { ...limits, agent: address(5) }), /far enough/);
  assert.deepEqual(Uint8Array.from(asked[2]!.args[1] as Uint8Array), address(5), "a program that runs elsewhere signs with its own key");
});

test("each player has a budget and a shop of their own, and what is from before there was a sign-in goes on", async () => {
  localStorage.setItem(`${place}-another`, "theirs");
  localStorage.setItem(place, JSON.stringify({ id: "1", session: "2", key: [7] }));
  localStorage.setItem("budget-key-shop", "[8]");
  const { me, asked } = owner();
  const account = Keypair.random().publicKey();
  const who: SignedIn = { address: account, how: "wallet", signer: async () => signer(account) };
  assert.deepEqual(me.place, { id: 1n, session: 2n, key: Uint8Array.of(7), owner: undefined });
  assert.deepEqual(me.shopKey, Uint8Array.of(8));
  await assert.rejects(me.end(who), /far enough/);
  localStorage.setItem(place + mine, JSON.stringify({ id: "3", session: "4", key: [7], owner: account }));
  await assert.rejects(me.end(who), /far enough/);
  assert.deepEqual(asked.map(({ args }) => args), [[asked[0]!.source, 1n], [account, 3n]]);
  assert.notEqual(asked[0]!.source, account);
  assert.equal(asked[1]!.source, account);
  assert.deepEqual([place, "budget-key-shop"].map((key) => localStorage.getItem(key)), [null, null]);
  assert.equal(localStorage.getItem(`${place}-another`), "theirs");
});

test("of a budget kept here and one that an old tab still kept as before, the later one is shown", () => {
  localStorage.setItem(place + mine, JSON.stringify({ id: "9", session: "4", key: [7] }));
  const { me } = owner();
  localStorage.setItem(place, JSON.stringify({ id: "10", session: "5", key: [7] }));
  assert.equal(me.place!.id, 10n);
  localStorage.setItem(place, JSON.stringify({ id: "2", session: "1", key: [7] }));
  assert.equal(me.place!.id, 10n);
  assert.equal(localStorage.getItem(place), null);
});

test("what went into the last one is kept apart for each session, which all count from one", () => {
  const { flyby } = session();
  const next = { ...flyby, status: { ...flyby.status, operator: 2 } } as typeof flyby;
  const contracts = { home, app: toBase58(address(1)) };
  const saved = JSON.stringify({ id: "11", session: "6", key: [7] });
  localStorage.setItem(`${place}-${toBase58(address(2))}`, saved);
  localStorage.setItem(`budget-open-${home}-2-${toBase58(address(2))}`, saved);
  const [me, there] = [new Owner(flyby, contracts), new Owner(next, contracts)];
  assert.equal(me.place!.session, there.place!.session);
  me.put = 5n;
  assert.deepEqual([me.put, there.put], [5n, 0n]);
});

test("a budget waits only until its first money, also once all of that is spent", () => {
  assert.deepEqual([[0n, 0n], [5n, 0n], [0n, 5n]].map(([left, spent]) => isWaiting({ left: left!, spent: spent! })), [true, false, false]);
});

test("a budget that another browser opened is found on Stellar while it runs, and never takes the place of its own key", async () => {
  const { me } = owner();
  const on = (count: bigint, budget: object) => ({
    budgets: async () => ({ result: count }),
    budget: async ({ id }: { id: bigint }) => ({ result: { unwrap: () => ({ over: false, operator: 1, session: 70n + id, ...budget }) } }),
  }) as unknown as NonNullable<Parameters<Owner["find"]>[1]>;
  await me.find(passkey, on(0n, {}));
  await me.find(passkey, on(2n, { over: true }));
  await me.find(passkey, on(2n, { operator: 2 }));
  assert.equal(localStorage.getItem(place + mine), null);
  await me.find(passkey, on(2n, {}));
  assert.deepEqual(me.place, { id: 1n, session: 71n, key: undefined, owner: passkey });
  assert.equal(me.program, undefined);
  localStorage.setItem(place + mine, JSON.stringify({ id: "1", session: "71", key: [7], owner: passkey }));
  await me.find(passkey, on(2n, {}));
  assert.ok(me.place!.key);
  // Each owner counts from one.
  const another = Keypair.random().publicKey();
  await me.find(another, on(2n, { session: 80n }));
  assert.deepEqual([me.place!.session, me.place!.owner], [80n, another]);
});

test("the rest is seen to arrive also if the end shows a moment late, or not on the first page", async () => {
  const { flyby } = session();
  const asked: unknown[] = [], paid: unknown[] = [];
  const pages = [{ events: [] }, { events: [], nextCursor: "older" }, { events: [{ transactionHash: "end" }] }];
  Object.assign(flyby, { paidOut: async (_: unknown, receipt: unknown) => void paid.push(receipt) });
  Object.assign(flyby.client, {
    getEvents: async ({ cursor }: { cursor?: string }) => (asked.push(cursor), { nextCursor: null, ...pages[asked.length - 1] }),
    getTransactionReceipt: async ({ transactionHash }: { transactionHash: string }) => transactionHash,
  });
  await new Owner(flyby, { home, app: toBase58(address(1)) }).returned(5n);
  assert.deepEqual([asked, paid], [[undefined, undefined, "older"], ["end"]]);
});
