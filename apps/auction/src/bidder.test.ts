import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { Keypair, rpc, StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { address, localStorage, session, showTheirs, signer } from "../../pretend.ts";
import { Auction, auction } from "./auction.ts";

/** As the contract: ids count up from nought, and a page is twenty lots at most. */
let count = 0n;
let over: bigint[] = [];
const lot = (id: bigint) => ({ title: `lot ${id}`, over: over.includes(id) });
const answer = <T>(value: T) => ({ result: { unwrap: () => value } });
const seller = Keypair.random();
/** What Stellar's server says that a sale needs approved, and how often somebody approved it. */
let asks: unknown[] = [];
let signed = 0;
const opened: { seller: string }[] = [];
mock.module("@flyby/sdk/bindings/stellar/auction/index.js", {
  namedExports: {
    Client: class {
      lots = async () => ({ result: count });
      open = async (args: { seller: string }) => ({
        built: { operations: [{ func: { type: "hostFunctionTypeInvokeContract" }, auth: asks }], hash: () => Buffer.alloc(32, 3) },
        signed: { signatures: [{ signature: seller.sign(Buffer.alloc(32, 3)) }] },
        sign: async () => void signed++,
        send: async () => (opened.push(args), answer(count)),
      });
      lot = async ({ id }: { id: bigint }) => answer(lot(id));
      page = async ({ from }: { from: bigint }) =>
        answer(Array.from({ length: Math.min(20, Number(count - from)) }, (_, i) => lot(from + BigInt(i))));
    },
  },
});
/** What Stellar says of the account that would get the lot. */
let entries = async (): Promise<object[]> => [];
beforeEach(() => void mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: await entries() })));
const { Bidder } = await import("./bidder.ts");
const { copyFor, readCopy } = await import("./seal.ts");
const { bid, open, reader, settle } = Auction.v0_1;
const reads = nacl.box.keyPair();

const home = StrKey.encodeContract(Buffer.alloc(32, 7));
const app = toBase58(address(1));
const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

test("the list has the newest lots, open ones first, and older ones that this browser has to do with", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  const bidOn = (...ids: number[]) => localStorage.setItem(`auction-lots-${home}-${toBase58(address(2))}`, JSON.stringify(ids.map(String)));
  const shown = async (lots: bigint, pages?: number, linked?: bigint) => {
    count = lots;
    const found = await bidder.lots(pages, linked);
    for (const { id, title } of found.lots) assert.equal(title, `lot ${id}`);
    return [found.lots.map(({ id }) => Number(id)), found.more];
  };
  assert.deepEqual(await shown(0n), [[], false]);
  assert.deepEqual(await shown(20n), [down(19, 0), false]);
  assert.deepEqual(await shown(21n), [down(20, 1), true]);
  assert.deepEqual(await shown(21n, 2), [down(20, 0), false]);
  assert.deepEqual(await shown(21n, 1, 0n), [down(20, 0), true]);
  // A link to a lot that is not there yet.
  assert.deepEqual(await shown(21n, 1, 99n), [down(20, 1), true]);
  bidOn(0, 3, 30);
  assert.deepEqual(await shown(45n), [[...down(44, 25), 3, 0], true]);
  over = [44n, 3n];
  assert.deepEqual(await shown(45n), [[...down(43, 25), 0, 44, 3], true]);
  over = [];
});

test("what a player sells stays on their list, and is sold by whoever signed in", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  count = 7n;
  assert.equal(await bidder.sell(signer(seller.publicKey()), { title: "A postcard", least: 1n, top: 10_000_000n, length: 20_000 }), 7n);
  assert.equal(opened.at(-1)!.seller, seller.publicKey());
  count = 60n;
  assert.equal((await bidder.lots()).lots.at(-1)!.id, 7n);
});

test("a page opens its own bid once the session says that bidding is over, at once if our program cannot", async (t) => {
  const { flyby } = session();
  let now = 0n;
  const ms = 1_000_000n;
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: 5n }),
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => blockHeight === 4n && { blockTimepoint: now },
  });
  const bidder = new Bidder(flyby, { home, app });
  const sent: [name: string, args: { seal?: Uint8Array; copy?: Uint8Array; amount?: bigint; salt?: Uint8Array }][] = [];
  for (const [name, method] of Object.entries({ bid, open, settle })) t.mock.method(method, "invocation", (_app: unknown, _gas: unknown, args: unknown) => [name, args]);
  let there: { key: Uint8Array; at: bigint } | undefined = { key: reads.publicKey, at: 1n };
  t.mock.method(reader, "view", async () => ({ value: there }));
  const waits: (number | undefined)[] = [];
  let isSilent = false;
  const send = async (args: typeof sent[0], _method: unknown, ms?: number) => {
    waits.push(ms);
    sent.push(args);
    if (isSilent) throw new Error("No answer");
  };
  t.mock.method(bidder, "call" as never, async (args: typeof sent[0], ...more: [unknown, number]) => {
    assert.notEqual(args[0], "open");
    await send(args, ...more);
  });
  // Beside a cash-out that has no answer yet, as it cannot wait.
  t.mock.method(bidder, "callNow" as never, send);
  await bidder.bid({ id: 0n, auction: 4n }, 5n);
  const { seal, copy } = sent.pop()![1];
  assert.equal(readCopy(reads, copy!)!.amount, 5n);
  const sale = { ends: 10_000n * ms, closes: 40_000n * ms, over: false };
  const left = { seal: seal! };
  t.mock.method(bidder, "look", async () => ({ sale, bid: left, reader: there }));
  // Everyone can read what is refused, so nothing goes out early.
  now = 9_999n * ms;
  assert.equal(await bidder.tend(4n), 10_000n * ms);
  t.mock.method(bidder, "turn", async () => { throw new Error("The session doesn't answer"); }, { times: 1 });
  t.mock.method(bidder, "look", async () => assert.fail("It asked a session that is away"), { times: 1 });
  await assert.rejects(bidder.tend(4n), /doesn't answer/);
  t.mock.method(bidder, "look", async () => ({ sale, bid: left, reader: there }));
  assert.equal(await bidder.tend(4n), 10_000n * ms);
  now = 10_000n * ms;
  assert.equal(await bidder.tend(4n), 11_000n * ms, "it looks again meanwhile, to know if the session was away");
  now = 15_000n * ms;
  assert.equal(await bidder.tend(4n), 15_500n * ms);
  now = 15_499n * ms;
  await bidder.tend(4n);
  assert.equal(sent.length, 0);
  now = 15_500n * ms;
  assert.ok(await bidder.tend(4n));
  const [name, { amount, salt }] = sent.pop()!;
  assert.deepEqual([name, amount, salt!.length], ["open", 5n, 32]);
  // It lost its key, was not there yet when the bid was sealed, or said that it stops.
  now = 10_000n * ms;
  for (there of [{ key: new Uint8Array(32), at: now }, undefined, { key: reads.publicKey, at: 0n }]) {
    await bidder.tend(4n);
    assert.equal(sent.pop()?.[0], "open");
  }
  // It sees the end late, or the session was away from 40 minutes before it.
  there = { key: reads.publicKey, at: 1n };
  for (const [seen, closes, due] of [[39_000n, 40_000n, 39_000n], [37_500n, 40_000n, 38_500n], [2_470_000n, 2_500_000n, 2_475_500n]] as const) {
    now = 9_999n * ms;
    await bidder.tend(4n);
    [now, sale.closes] = [seen * ms, closes * ms];
    if (due > seen) assert.equal(await bidder.tend(4n), (due < seen + 1000n ? due : seen + 1000n) * ms);
    assert.equal(sent.length, 0);
    now = due * ms;
    await bidder.tend(4n);
    assert.equal(sent.pop()?.[0], "open");
  }
  [sale.closes, there] = [40_000n * ms, undefined];
  // Without an answer it goes again at once, and waits no longer than there is time.
  isSilent = true;
  t.mock.method(console, "warn", () => {});
  for (const [at, most] of [[10_000n, 8000], [35_000n, 5000]] as const) {
    now = at * ms;
    const again = (await bidder.tend(4n))!;
    assert.ok(again >= now && again <= now + 500n * ms);
    assert.equal(waits.pop(), most);
  }
  isSilent = false;
  sent.length = waits.length = 0;
  // A question without an answer is asked again soon.
  const asked = performance.now();
  t.mock.method(bidder, "look", () => new Promise(() => {}), { times: 1 });
  await assert.rejects(bidder.tend(4n), /No answer in time/);
  assert.ok(performance.now() - asked < 2500);
  // Its timer stopped.
  now = 46_000n * ms;
  await bidder.tend(4n);
  assert.deepEqual([sent.splice(0).map(([name]) => name), waits], [["settle"], [3000]]);
  // The session crashes just after the end, and loses it.
  sale.over = true;
  assert.ok(await bidder.tend(4n));
  assert.ok(await bidder.tend(4n), "no block came since");
  [now, sale.over] = [12_000n * ms, false];
  await bidder.tend(4n);
  assert.deepEqual(sent.splice(0).map(([name]) => name), ["open"]);
  sale.over = true;
  assert.ok(await bidder.tend(4n));
  now += ms;
  assert.equal(await bidder.tend(4n), undefined);
  assert.equal(sent.length, 0);
});

test("on a slow line a page still opens its bid, as each question has its own time for an answer", async (t) => {
  const { flyby } = session();
  const slow = <T>(value: T) => new Promise<T>((done) => setTimeout(done, 900, value));
  Object.assign(flyby.client, { getChainTip: () => slow({ blockHeight: 5n }), getBlockByHeight: () => slow({ blockTimepoint: 1n }) });
  const bidder = new Bidder(flyby, { home, app });
  t.mock.method(bidder, "look", () => slow({ sale: { ends: 9n, closes: 20n, over: false } }));
  assert.equal(await bidder.tend(4n), 9n);
});

test("a copy is for its reader alone, and nothing in it can be changed", () => {
  const secret = { amount: (3n << 64n) + 7n, salt: new Uint8Array(32).fill(9) };
  const copy = copyFor(reads.publicKey, secret);
  assert.equal(copy.length, 96);
  assert.deepEqual(readCopy(reads, copy), secret);
  assert.notDeepEqual(copyFor(reads.publicKey, secret), copy);
  assert.equal(readCopy(nacl.box.keyPair(), copy), undefined);
  for (const at of [0, 40, 95]) assert.equal(readCopy(reads, copy.map((byte, i) => (i === at ? byte ^ 1 : byte))), undefined);
  assert.equal(readCopy(reads, new Uint8Array()), undefined);
});

test("the bids of others come without an amount until they are opened, and it shows which ones went back", async (t) => {
  const { flyby } = session();
  const { BidEvent, OpenEvent, RefuseEvent } = auction.v0_1;
  const event = (kind: object, bidder: number, more = {}) => ({ event: { kind, fields: { bidder: address(bidder), ...more } }, blockHeight: 1n });
  for (const kind of [BidEvent, OpenEvent, RefuseEvent]) {
    t.mock.method(kind, "filter", () => ({}));
    t.mock.method(kind, "decode", ((given: { kind: object }) => (given.kind === kind ? given : undefined)) as never);
  }
  // The newest first, and in between a page with none of them, as the session looks through a thousand events for one.
  const pages = [
    [event(OpenEvent, 5, { amount: 31n }), event(RefuseEvent, 2, { kept: 3n }), event(BidEvent, 6, { seal: 6 })],
    [],
    [event(BidEvent, 5, { seal: 5 }), event(BidEvent, 2, { seal: 2 })],
  ];
  let asked = 0;
  Object.assign(flyby.client, { getEvents: async ({ cursor }: { cursor?: string }) => (asked++, { events: pages[Number(cursor ?? 0)], nextCursor: String(Number(cursor ?? 0) + 1) }) });
  const bidders = [2, 5, 6].map(address);
  t.mock.method(Auction.v0_1.bidders, "view", (async ({ args }: { args: { auction: bigint; page: bigint } }) => ({ value: args.auction === 4n ? bidders.slice(Number(args.page) * 30, Number(args.page) * 30 + 30) : [] })) as never);
  const who = (bidder: number) => toBase58(address(bidder));
  const found = await new Bidder(flyby, { home, app }).bids(4n);
  assert.deepEqual(found, [
    { address: who(2), name: "You", isMine: true, seal: 2, amount: undefined, isBack: true, kept: 3n },
    { address: who(5), name: "", isMine: false, seal: 5, amount: 31n, isBack: false, kept: 0n },
    { address: who(6), name: "", isMine: false, seal: 6, amount: undefined, isBack: false, kept: 0n },
  ]);
  assert.equal(asked, 3);
  const named = await new Bidder(flyby, { home, app }).bids(4n, [who(6)]);
  assert.equal(named.find(({ seal }) => Number(seal) === 6)!.name, "Our bot");
  assert.deepEqual(await new Bidder(flyby, { home, app }).bids(9n), []);
  assert.equal(asked, 6);
});

test("the bids of a finished lot are read once, and again only while what became of one is not there yet", async (t) => {
  const { flyby } = session();
  const { BidEvent, OpenEvent, RefuseEvent } = auction.v0_1;
  const event = (kind: object, bidder: number, more = {}) => ({ event: { kind, fields: { bidder: address(bidder), ...more } }, blockHeight: 1n });
  for (const kind of [BidEvent, OpenEvent, RefuseEvent]) {
    t.mock.method(kind, "filter", () => ({}));
    t.mock.method(kind, "decode", ((given: { kind: object }) => (given.kind === kind ? given : undefined)) as never);
  }
  const [sealed, opened, back] = [[event(BidEvent, 6, { seal: 6 }), event(BidEvent, 5, { seal: 5 })], event(OpenEvent, 5, { amount: 31n }), event(RefuseEvent, 6)];
  let [events, asked, over, nextCursor] = [sealed, 0, false, null as string | null];
  // The sale is seen in block 10. The session has let go of its first blocks, as one does that runs for days.
  let [stateBlockHeight, latestIndexedBlockHeight] = [10n, 11n];
  Object.assign(flyby.client, { getEvents: async () => (asked++, { events, nextCursor, oldestIndexedBlockHeight: 7n, latestIndexedBlockHeight }) });
  t.mock.method(Auction.v0_1.bidders, "view", (async () => ({ value: [5, 6].map(address) })) as never);
  t.mock.method(Auction.v0_1.sale, "view", (async () => ({ value: { over }, stateBlockHeight })) as never);
  t.mock.method(Auction.v0_1.bidOf, "view", (async () => ({ value: null })) as never);
  t.mock.method(reader, "view", (async () => ({ value: null })) as never);
  const bidder = new Bidder(flyby, { home, app });
  const times = async (n: number) => {
    asked = 0;
    for (let i = 0; i < n; i++) await bidder.bids(4n);
    return asked;
  };
  await bidder.look(4n);
  events = [opened, back, ...sealed];
  assert.equal(await times(3), 3, "more could still come");
  over = true;
  await bidder.look(4n);
  // The last block that it has can still get more.
  for (latestIndexedBlockHeight of [9n, 10n]) {
    for (events of [[], [sealed[1]!], sealed, [opened, ...sealed]]) assert.equal(await times(2), 2, "the session's list of events is behind");
  }
  // It goes on while the page reads, and what is new isn't on the pages that follow.
  const { getEvents } = flyby.client;
  flyby.client.getEvents = (async ({ cursor }: { cursor?: string }) => (asked++, {
    events: cursor ? [sealed[1]!] : [sealed[0]!], nextCursor: cursor ? null : "more", oldestIndexedBlockHeight: 7n, latestIndexedBlockHeight: cursor ? 12n : 9n,
  })) as never;
  assert.equal(await times(2), 4, "it was behind at the first page");
  flyby.client.getEvents = getEvents;
  // The block in which its end was first seen is what counts, or a list that stays a little behind would never do.
  stateBlockHeight = 20n;
  await bidder.look(4n);
  [events, latestIndexedBlockHeight, stateBlockHeight] = [[opened, back, ...sealed], 11n, 10n];
  assert.equal(await times(3), 1);
  await bidder.look(4n);
  assert.equal(await times(1), 0);
  assert.deepEqual((await bidder.bids(4n, [toBase58(address(6))])).map(({ name, amount, isBack }) => [name, amount, isBack]), [["", 31n, false], ["Our bot", undefined, true]]);
  over = false;
  await bidder.look(4n);
  assert.equal(await times(2), 2, "a crash undid its end");
  over = true;
  // From so long ago that the session no longer gives them: twenty pages, once.
  const later = new Bidder(flyby, { home, app });
  await later.look(4n);
  [events, asked, nextCursor] = [[], 0, "more"];
  for (let i = 0; i < 3; i++) assert.equal((await later.bids(4n)).length, 2);
  assert.equal(asked, 20);
  // One bid is that old, and the end isn't.
  const partly = new Bidder(flyby, { home, app });
  await partly.look(4n);
  [events, asked, nextCursor] = [[opened, back, sealed[0]!], 0, null];
  for (let i = 0; i < 3; i++) await partly.bids(4n);
  assert.equal(asked, 1);
  // Or none of them is there any more.
  const gone = new Bidder(flyby, { home, app });
  await gone.look(4n);
  [events, asked] = [[], 0];
  for (let i = 0; i < 3; i++) await gone.bids(4n);
  assert.equal(asked, 1);
});

test("a lot with several pages of bidders has them all, and those who came later", async (t) => {
  const { flyby } = session();
  Object.assign(flyby.client, { getEvents: async () => ({ events: [], nextCursor: "more" }) });
  const one = (i: number) => new Uint8Array(32).fill(1, 0, 1 + (i % 32)).fill(i, 31) as ReturnType<typeof address>;
  let who = one;
  let count = 0;
  const pages: number[] = [];
  t.mock.method(Auction.v0_1.bidders, "view", (async ({ args: { page } }: { args: { page: bigint } }) => {
    pages.push(Number(page));
    return { value: Array.from({ length: count }, (_, i) => who(i)).slice(Number(page) * 30, Number(page) * 30 + 30) };
  }) as never);
  const bidder = new Bidder(flyby, { home, app });
  for (const [bids, asked] of [[29, [0]], [30, [0, 1]], [31, [0, 1]], [64, [0, 1, 2]], [90, [1, 2, 3]], [150, [2, 3, 4, 5]]] as const) {
    count = bids;
    // Their amounts are too far back to look up, but that they bid is known.
    assert.deepEqual((await bidder.bids(4n)).map(({ address }) => address), Array.from({ length: bids }, (_, i) => toBase58(who(i))));
    assert.deepEqual(pages.splice(0), asked);
  }
  // The engine crashed, and the last bid that it had is now somebody else's.
  who = (i) => i === 149 ? address(99) : one(i);
  assert.equal((await bidder.bids(4n)).at(-1)!.address, toBase58(address(99)));
});

test("nothing is approved if Stellar's server asks for more than the sale", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  asks = [{}, {}];
  const [before, sold] = [signed, opened.length];
  await assert.rejects(bidder.sell(signer(seller.publicKey()), { title: "A postcard", least: 1n, top: 10_000_000n, length: 20_000 }), /nothing was signed/);
  assert.deepEqual([signed, opened.length], [before, sold]);
  asks = [];
});

test("no bid is sealed for a passkey's account before that is shown to be theirs, whatever the page has asked", async (t) => {
  Object.assign(globalThis, { location: { hostname: "localhost" } });
  const bidder = new Bidder(session().flyby, { home, app }), account = StrKey.encodeContract(Buffer.alloc(32, 7));
  const called = t.mock.fn(async () => {});
  t.mock.method(bidder, "call" as never, called);
  t.mock.method(reader, "view", async () => ({ value: undefined }));
  t.mock.getter(bidder, "account", () => account);
  await assert.rejects(bidder.bid({ id: 0n, auction: 77n }, 5n), /couldn't check that this account is yours, so nothing was sent/);
  assert.equal(called.mock.callCount(), 0);
  showTheirs(account);
  await bidder.bid({ id: 0n, auction: 77n }, 5n);
  assert.equal(called.mock.callCount(), 1);
});

test("no bid is sealed for an account that no key can move anything out of, nor before Stellar has said whether it is one", async (t) => {
  const bidder = new Bidder(session().flyby, { home, app }), called = t.mock.fn(async () => {});
  t.mock.method(bidder, "call" as never, called);
  t.mock.method(reader, "view", async () => ({ value: undefined }));
  t.mock.getter(bidder, "account", () => seller.publicKey());
  const nobody = entries;
  entries = async () => [{ val: { type: "account", account: { thresholds: { toBytes: () => [0, 0, 0, 0] }, signers: [] } } }];
  await assert.rejects(bidder.bid({ id: 0n, auction: 78n }, 5n), /account on Stellar is locked: .* Nothing was sent\. Log in with another account to bid\./);
  entries = async () => { throw new Error("503"); };
  await assert.rejects(bidder.bid({ id: 0n, auction: 78n }, 5n), /Stellar didn't answer, so nothing was sent/);
  assert.equal(called.mock.callCount(), 0);
  entries = nobody;
  await bidder.bid({ id: 0n, auction: 78n }, 5n);
  assert.equal(called.mock.callCount(), 1);
});

test("each player has lots and sealed bids of their own, and the first one those from before there was a sign-in", async () => {
  const [lots, bids] = [`auction-lots-${home}`, `auction-bids-${home}-1-4`];
  localStorage.setItem(lots, '["3"]');
  localStorage.setItem(bids, '[{"amount":"5","salt":[]}]');
  localStorage.setItem(`${lots}-${toBase58(address(2))}`, '["2","3"]');
  new Bidder(session().flyby, { home, app });
  assert.equal(localStorage.getItem(bids), null);
  const first = `-${toBase58(address(2))}`;
  assert.equal(localStorage.getItem(bids + first), '[{"amount":"5","salt":[]}]');
  const { flyby } = session();
  const another = new Bidder({ ...flyby, wallet: () => ({ account: { address: address(5) } }) } as never, { home, app });
  mock.method(another, "call" as never, async () => {});
  mock.method(reader, "view", async () => ({ value: undefined }));
  await another.bid({ id: 9n, auction: 4n }, 6n);
  assert.equal(localStorage.getItem(bids + first), '[{"amount":"5","salt":[]}]');
  assert.equal(JSON.parse(localStorage.getItem(`${bids}-${toBase58(address(5))}`)!).length, 1);
  assert.equal(localStorage.getItem(`${lots}-${toBase58(address(5))}`), '["9"]');
  assert.equal(localStorage.getItem(lots + first), '["2","3"]');
});

test("it is kept which of their lots a player saw end, in any order", () => {
  localStorage.setItem(`auction-lots-${home}-${toBase58(address(2))}`, '["2","3"]');
  const bidder = new Bidder(session().flyby, { home, app });
  for (const id of [3n, 3n, 7n]) bidder.see(id);
  const later = new Bidder(session().flyby, { home, app });
  // The shorter one ended first, and somebody else's is of no interest.
  assert.deepEqual([2n, 3n, 7n].map(later.hasSeen), [false, true, false]);
});
