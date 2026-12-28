import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { bytes32, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { Auction, auction as names } from "../src/auction.ts";
import { copyFor, sealOf } from "../src/seal.ts";
import { startOpener } from "./opener.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = address(7);
const START = 1_800_000_000_000;
const salt = new Uint8Array(32).fill(3);
type Opened = { bidder: Uint8Array; amount: bigint; salt: Uint8Array };

/** A session of ours with auctions 4 and 5, that take bids of up to 10 for ten seconds. A block is a millisecond. */
function session(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START });
  /** How far the session's clock is ahead of the computer's. */
  let ahead = 0;
  const height = () => BigInt(Date.now() + ahead - START + 1);
  const sales = new Map([4n, 5n].map((id) => [id, {
    top: 10n * TOKEN, ends: BigInt(START + 10_000) * 1_000_000n, closes: BigInt(START + 25_000) * 1_000_000n, over: false,
    bidders: [] as ContractAddress[], sealed: new Map<string, { seal: Uint8Array; copy: Uint8Array }>(),
  }]));
  const events: { blockHeight: bigint; event?: { address: Uint8Array; topics: { auction: bigint }; fields: object } }[] = [];
  const calls: string[] = [];
  /** When it said that it is there, or that it stops. */
  const signs: [here: boolean, ms: number][] = [];
  const now = { reader: undefined as Uint8Array | undefined, isBroken: false, isAlone: false, isDeaf: false, lost: undefined as number | undefined, onOpened: undefined as (() => void) | undefined, most: 0, onSale: undefined as (() => void) | undefined, onBid: undefined as (() => void) | undefined, stuck: undefined as bigint | undefined, take: undefined as (() => void) | undefined, between: undefined as (() => void) | undefined };
  const { sale, bidders, bidOf, readWith, open, openAll, settle } = Auction.v0_1;
  t.mock.method(names.v0_1.BidEvent, "filter", (of: object) => of);
  t.mock.method(names.v0_1.BidEvent, "decode", (event: unknown) => event);
  let asked = 0;
  const view = (method: object, give: (args: { auction: bigint; page: bigint; bidder: Uint8Array }) => unknown) =>
    t.mock.method(method as typeof sale, "view", (async ({ args }: { args: Parameters<typeof give>[0] }) => {
      now.most = Math.max(now.most, ++asked);
      await turn();
      if (now.lost && args.bidder?.[0] === now.lost) await new Promise(() => reads.push(now.lost!));
      asked--;
      return { value: give(args) };
    }) as never);
  const looked: bigint[] = [];
  /** Whose bids were asked for. */
  const reads: number[] = [];
  view(sale, ({ auction }) => {
    looked.push(auction);
    now.onSale?.();
    return { ...sales.get(auction) };
  });
  view(bidders, ({ auction, page }) => {
    return sales.get(auction)?.bidders.slice(Number(page) * 30, Number(page) * 30 + 30) ?? [];
  });
  view(bidOf, ({ auction, bidder }) => {
    now.onBid?.();
    reads.push(bidder[0]!);
    return sales.get(auction)!.sealed.get(String(bidder));
  });
  for (const [name, method] of Object.entries({ readWith, open, openAll, settle })) t.mock.method(method, "invocation", (at: Uint8Array, _gas: unknown, args: unknown) => ({ at, name, args }));
  type Call = { at: Uint8Array; name: string; args: { key: Uint8Array; here?: boolean; auction: bigint; bids?: Opened[] } & Opened };
  const executeAndWait = async ({ invocation: { at, name, args: { key, here, auction, bids: all, ...one } } }: { invocation: Call }) => {
    if (name === "readWith") {
      if (now.isDeaf) return new Promise(() => {});
      now.reader = key;
      // The last one is quicker.
      if (here) for (let i = 0; i < 5; i++) await turn();
      signs.push([here!, Date.now() - START]);
      return { receipt: { success: true, events: [] } };
    }
    const bids = all ?? (name === "open" ? [one] : []);
    if (now.stuck === auction) return new Promise(() => {});
    if (now.isBroken) throw new Error("No answer");
    const lot = sales.get(auction)!;
    if (name === "openAll" && BigInt(Date.now() + ahead) * 1_000_000n >= lot.closes) throw new Error("WrongTime");
    calls.push([name, auction, ...bids.map(({ bidder, amount }) => `${bidder[0]}:${amount / TOKEN}`)].join(" "));
    if (name === "open" && !lot.sealed.has(String(one.bidder))) throw new Error("NoBid");
    for (const { bidder } of bids) lot.sealed.delete(String(bidder));
    if (name === "settle" || !lot.sealed.size) lot.over = true;
    now.onOpened?.();
    return { receipt: { success: true, events: [] } };
  };
  const flyby = {
    client: {
      getChainTip: async () => ({ blockHeight: height() }),
      getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: BigInt(START - 1) * 1_000_000n + blockHeight * 1_000_000n }),
      // It looks through a thousand events for a page, and gives two of those that fit. Later pages know of no event that came since.
      getEvents: async ({ start, cursor }: { start?: { anchor: { blockHeight: bigint } }; cursor?: string }) => {
        const latestIndexedBlockHeight = height();
        const [from, end] = cursor ? cursor.split(" ").map(Number) as [number, number]
          : [events.findIndex(({ blockHeight }) => blockHeight >= start!.anchor.blockHeight), events.length];
        const seen = from < 0 ? [] : events.slice(from, Math.min(end, from + 1000));
        const fits = seen.filter(({ event }) => event);
        const next = fits.length > 2 ? events.indexOf(fits[2]!) : from + 1000;
        now.between?.();
        return { events: fits.slice(0, 2), nextCursor: from >= 0 && next < end ? `${next} ${end}` : null, latestIndexedBlockHeight };
      },
    },
    follow: ({ take }: { take: () => void }) => {
      now.take = take;
      return () => {};
    },
  } as unknown as Flyby;
  const file = join(mkdtempSync(join(tmpdir(), "opener-")), "opener.json");
  const said: { kind: string; job?: string; unread?: number }[] = [];
  const start = async () => {
    const stop = await startOpener(flyby, toBase58(APP), { account: {}, executeAndWait } as never, file, (event) => said.push(event as typeof said[0]), () => now.isAlone);
    t.after(stop);
    // It says for whom to seal.
    await stop.act();
    return stop;
  };
  async function bid(bidder: number, amount: number, copy?: Uint8Array, auction = 4n) {
    const secret = { amount: BigInt(amount) * TOKEN, salt };
    const lot = sales.get(auction)!;
    const [seal, given] = [await sealOf(auction, address(bidder), secret), copy ?? copyFor(now.reader ?? nacl.randomBytes(32), secret)];
    lot.bidders.push(address(bidder));
    lot.sealed.set(String(address(bidder)), { seal, copy: given });
    t.mock.timers.setTime(Date.now() + 1);
    events.push({ blockHeight: height(), event: { address: APP, topics: { auction }, fields: { bidder: address(bidder), seal, copy: given } } });
    now.take!();
  }
  return { start, bid, calls, signs, reads, said, events, height, looked, sale: sales.get(4n)!, now, to: (ms: number) => t.mock.timers.setTime(START + ms), setAhead: (ms: number) => { ahead = ms; }, sales, file, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}
/** Finds the lots first, and then looks at them. */
const twice = async (act: () => Promise<void>) => { await act(); await act(); };

test("all bids open at the end and not before, in one call, however many pages they fill", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  for (const [bidder, amount] of [[21, 5], [22, 9], [23, 2], [24, 7], [25, 3]] as const) await bid(bidder, amount);
  await twice(act);
  to(9_999);
  await twice(act);
  assert.deepEqual(calls, []);
  to(10_002);
  await twice(act);
  assert.deepEqual(calls, ["openAll 4 21:5 22:9 23:2 24:7 25:3"]);
});

test("a full lot is opened in two calls, what goes back first, and the gateway is not asked too much at once", async (t) => {
  const { start, bid, calls, said, to, now } = session(t);
  const { act } = await start();
  for (let i = 0; i < 150; i++) await bid(21 + i, 1 + (i % 10), i === 140 ? new Uint8Array(96) : undefined);
  await twice(act);
  to(11_600);
  now.isBroken = true;
  await act();
  assert.equal(calls.length, 0, "a call that failed is made again");
  now.isBroken = false;
  to(12_200);
  await act();
  const [first, second] = calls.map((call) => call.split(" ").slice(2));
  assert.deepEqual([first!.length, second!.length, first![0]], [75, 75, "161:0"]);
  assert.equal(new Set([...first!, ...second!]).size, 150);
  assert.ok(now.most <= 50, `${now.most} questions at once`);
  assert.ok(said.every(({ job }) => job === "lot 4" || job === undefined));
});

test("a call of so many bids is one that the gateway and the SDK send again at once", () => {
  const bids = Array.from({ length: 75 }, () => ({ bidder: address(255), amount: 2n ** 64n - 1n, salt: bytes32(new Uint8Array(32).fill(255)) }));
  const { calldata } = Auction.v0_1.openAll.invocation(APP, gas(), { auction: 2n ** 64n - 1n, bids });
  // Around it are a signature and some addresses. It goes out as hex, of which the gateway keeps 16,384.
  assert.ok(2 * (calldata.length + 500) < 16_384, `${calldata.length} bytes`);
});

test("the time is read before the sale, whose end can move on in between", async (t) => {
  const { start, bid, calls, sale, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await twice(act);
  to(9_990);
  // The session's clock goes on while the sale is read.
  now.onSale = () => to(10_050);
  await act();
  assert.deepEqual(calls, []);
  assert.equal(sale.over, false);
});

test("nothing is opened once the time for it is over, also if the reading took long", async (t) => {
  const { start, bid, calls, said, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await twice(act);
  to(24_990);
  now.onBid = () => to(25_010);
  await act();
  now.onBid = undefined;
  to(26_000);
  await act();
  assert.deepEqual(calls, []);
  assert.ok(said.every(({ kind }) => kind !== "retrying"));
});

test("a bid that its copy does not open goes back in the same call, however often it is sealed again", async (t) => {
  const { start, bid, calls, said, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9, new Uint8Array(96));
  await bid(23, 2, copyFor(now.reader!, { amount: 3n * TOKEN, salt }));
  await bid(24, 11);
  await bid(25, 1, new Uint8Array());
  await twice(act);
  // Its page may be the only one who can open it, so it has a moment before anyone sees the others.
  to(11_400);
  await act();
  assert.deepEqual(calls, []);
  to(11_600);
  await act();
  const [back, opened] = [String(calls[0]).split(" ").slice(2, 6), String(calls[0]).split(" ").slice(6)];
  assert.deepEqual([calls.length, back.toSorted(), opened], [1, ["22:0", "23:0", "24:0", "25:0"], ["21:5"]]);
  assert.equal(said.at(-1)!.unread, 4);
});

test("a bid that a page opened first is left out, and a call that failed is made again", async (t) => {
  const { start, bid, calls, said, sale, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9);
  await twice(act);
  sale.sealed.delete(String(address(21)));
  to(10_002);
  now.isBroken = true;
  await act();
  assert.ok(said.some(({ kind, job }) => kind === "retrying" && job === "lot 4"));
  now.isBroken = false;
  to(10_600);
  await act();
  assert.deepEqual(calls, ["openAll 4 22:9"]);
});

test("a lot whose call has no answer keeps no other waiting", async (t) => {
  const { start, bid, calls, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9, undefined, 5n);
  await twice(act);
  now.stuck = 4n;
  to(10_002);
  void act();
  for (let i = 0; i < 50; i++) await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls, ["openAll 5 22:9"]);
});

test("after a restart it has the same key, and still opens what was sealed before", async (t) => {
  const { start, bid, calls, to, saved } = session(t);
  const first = await start();
  await bid(21, 5);
  await twice(first.act);
  first();
  const { key } = saved();
  await bid(22, 9);
  to(12_000);
  const { act } = await start();
  await twice(act);
  assert.equal(saved().key, key);
  assert.deepEqual(calls, ["openAll 4 21:5 22:9"]);
});

test("a contract that took the place of another is read from the first block, as bids came before the restart", async (t) => {
  const { start, bid, calls, to, file, saved, height } = session(t);
  (await start())();
  await bid(21, 5);
  to(5_000);
  writeFileSync(file, JSON.stringify({ ...saved(), app: "another", since: String(height()) }));
  const { act } = await start();
  await twice(act);
  to(10_100);
  await act();
  assert.deepEqual(calls, ["openAll 4 21:5"]);
  assert.equal(saved().app, toBase58(APP));
});

test("hundreds of old lots are looked at a few at a time, the newest first", async (t) => {
  const { start, bid, sales, events, looked, now, to, height } = session(t);
  for (let id = 100n; id < 300n; id++) {
    sales.set(id, { ...sales.get(5n)!, over: true });
    events.push({ blockHeight: height(), event: { address: APP, topics: { auction: id }, fields: {} } });
  }
  const { act } = await start();
  await bid(21, 5);
  await twice(act);
  assert.equal(looked[0], 299n);
  for (let i = 0; i < 20; i++) {
    to(100 * i + 100);
    await act();
  }
  assert.equal(new Set(looked).size, 201);
  assert.ok(now.most <= 30, `${now.most} questions at once`);
});

test("a sale that lost its timer is ended, once it can be", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  await bid(21, 5);
  to(29_000);
  await twice(act);
  assert.deepEqual(calls, []);
  to(31_000);
  await twice(act);
  assert.deepEqual(calls, ["settle 4"]);
});

test("it says every ten seconds that it is there while somebody is, and that it stops", async (t) => {
  const { start, signs, to, now } = session(t);
  now.isAlone = true;
  // A page has to know its key, also if nobody is there yet.
  const { act, leave } = await start();
  for (const ms of [30_000, 60_000]) {
    to(ms);
    await act();
  }
  assert.deepEqual(signs, [[true, 0]]);
  now.isAlone = false;
  for (const ms of [60_100, 65_000, 70_100, 80_100]) {
    to(ms);
    await act();
  }
  assert.deepEqual(signs.splice(0), [[true, 0], [true, 60_100], [true, 70_100], [true, 80_100]]);
  // One still on its way must not come after the last.
  to(90_100);
  const signing = act();
  await leave();
  await signing;
  assert.deepEqual(signs, [[true, 90_100], [false, 90_100]]);
});

test("it stops also if the session does not take its last sign", async (t) => {
  const { start, now } = session(t);
  const { leave } = await start();
  now.isDeaf = true;
  const at = performance.now();
  await leave();
  assert.ok(performance.now() - at < 4000);
});

test("the session is kept awake while bids open", async (t) => {
  const { start, bid, to } = session(t);
  const { act, isDue } = await start();
  await bid(21, 5);
  await twice(act);
  assert.equal(isDue(), false);
  to(5_500);
  assert.equal(isDue(), true);
  to(10_002);
  await twice(act);
  to(11_500);
  await act();
  assert.equal(isDue(), false);
});

test("one read without an answer starts nothing over, and holds up the others only until time is short", async (t) => {
  const { start, bid, calls, to, now, reads } = session(t);
  const { act } = await start();
  for (const [bidder, amount] of [[21, 5], [22, 9], [23, 2]] as const) await bid(bidder, amount);
  await twice(act);
  now.lost = 22;
  to(10_100);
  await act();
  assert.deepEqual([calls, reads.toSorted()], [[], [21, 22, 23]]);
  reads.length = 0;
  to(17_600);
  await act();
  assert.deepEqual([calls.splice(0), reads.splice(0)], [["openAll 4 21:5 23:2"], [22]]);
  now.lost = undefined;
  to(18_200);
  await act();
  assert.deepEqual([calls, reads.toSorted()], [["openAll 4 22:9"], [21, 22, 23]]);
});

test("bids that are sealed again, as the engine crashed and lost its last block, are opened again", async (t) => {
  const { start, bid, calls, sale, to } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9);
  await twice(act);
  const sealed = new Map(sale.sealed);
  to(10_100);
  await act();
  Object.assign(sale, { sealed, over: false });
  to(11_200);
  await act();
  assert.deepEqual(calls, Array(2).fill("openAll 4 21:5 22:9"));
  assert.equal(sale.over, true);
});

test("if the second call of a full lot fails, only that one is made again", async (t) => {
  const { start, bid, calls, sale, to, now } = session(t);
  const { act } = await start();
  for (let i = 0; i < 150; i++) await bid(21 + i, 1 + (i % 10));
  await twice(act);
  to(10_100);
  now.onOpened = () => { now.isBroken = true; };
  await act();
  assert.deepEqual([calls.length, sale.sealed.size, sale.over], [1, 75, false]);
  Object.assign(now, { onOpened: undefined, isBroken: false });
  to(10_700);
  await act();
  const [first, second] = calls.map((call) => call.split(" ").slice(2));
  assert.equal(calls.length, 2);
  assert.equal(new Set([...first!, ...second!]).size, 150);
  assert.equal(sale.over, true);
});

test("a bid is found behind a thousand events of others, and one that comes while it reads", async (t) => {
  const { start, bid, calls, events, height, now, looked, to } = session(t);
  const { act } = await start();
  for (let i = 0; i < 2500; i++) events.push({ blockHeight: height() });
  await bid(21, 5);
  to(50);
  now.between = () => {
    now.between = undefined;
    to(60);
    events.push({ ...events.at(-1)!, blockHeight: height(), event: { ...events.at(-1)!.event!, topics: { auction: 5n } } });
    to(70);
  };
  await twice(act);
  assert.equal(now.between, undefined);
  now.take!();
  await twice(act);
  to(10_100);
  await act();
  assert.ok(calls.includes("openAll 4 21:5"));
  assert.ok(looked.includes(5n));
});

test("it goes by the session's clock, however wrong the computer's is", async (t) => {
  const { start, bid, calls, to, setAhead } = session(t);
  setAhead(-3_600_000);
  const { act, isDue } = await start();
  to(3_600_000);
  await bid(21, 5);
  await twice(act);
  to(3_609_900);
  await act();
  assert.deepEqual(calls, []);
  assert.equal(isDue(), true);
  to(3_610_100);
  await act();
  assert.deepEqual(calls, ["openAll 4 21:5"]);
});
