import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as turn, setTimeout as sleep } from "node:timers/promises";
import { bytes32, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { Auction, auction as names } from "../src/auction.ts";
import { session as pretended } from "../../pretend.ts";
import { Bidder, OPENING_MS } from "../src/bidder.ts";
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
  /** How far the computer's clock was set back. */
  let back = 0;
  t.mock.method(performance, "now", () => Date.now() + back - START);
  /** How far the session's clock is ahead of the computer's. */
  let ahead = 0;
  const height = () => BigInt(Date.now() + back + ahead - START + 1);
  const sales = new Map([4n, 5n].map((id) => [id, {
    least: TOKEN / 2n, top: 10n * TOKEN, ends: BigInt(START + 10_000) * 1_000_000n, closes: BigInt(START + 10_000 + OPENING_MS) * 1_000_000n, over: false,
    bidders: [] as ContractAddress[], sealed: new Map<string, { seal: Uint8Array; copy: Uint8Array }>(),
  }]));
  const events: { blockHeight: bigint; event?: { address: Uint8Array; topics: { auction: bigint }; fields: object } }[] = [];
  const calls: string[] = [];
  /** When it said that it is there, or that it stops. */
  const signs: [here: boolean, ms: number][] = [];
  const now = { reader: undefined as Uint8Array | undefined, isBroken: false, noPage: undefined as number | undefined, isAlone: false, isDeaf: false, isSilent: false, hearsNothing: false, alives: 0, behind: 0n, lost: undefined as number | undefined, onOpened: undefined as (() => void) | undefined, most: 0, onSale: undefined as (() => void) | undefined, onBid: undefined as (() => void) | undefined, stuck: undefined as bigint | undefined, take: undefined as (() => void) | undefined, between: undefined as (() => void) | undefined };
  const { sale, bidders, bidOf, reader, readWith, open, openAll, settle } = Auction.v0_1;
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
  /** From which blocks events were asked for. */
  const starts: bigint[] = [];
  /** Whose bids were asked for. */
  const reads: number[] = [];
  let signed = 0n;
  view(reader, () => now.reader && { key: now.reader, at: signed });
  view(sale, ({ auction }) => {
    looked.push(auction);
    now.onSale?.();
    return { ...sales.get(auction) };
  });
  view(bidders, ({ auction, page }) => {
    if (Number(page) === now.noPage) throw new Error("No answer");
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
      signed = here ? BigInt(Date.now()) * 1_000_000n : 0n;
      return { receipt: { success: true, events: [] } };
    }
    const bids = all ?? (name === "open" ? [one] : []);
    if (now.stuck === auction) return new Promise(() => {});
    if (now.isBroken) throw new Error("No answer");
    const lot = sales.get(auction)!;
    if (name === "openAll" && BigInt(Date.now() + back + ahead) * 1_000_000n >= lot.closes) throw new Error("WrongTime");
    const each = bids.map(({ bidder, amount }) => `${bidder[0]}:${amount / TOKEN}`);
    calls.push([name, auction, ...each].join(" "));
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
        if (start) starts.push(start.anchor.blockHeight);
        if (now.hearsNothing) return new Promise(() => {});
        const latestIndexedBlockHeight = height() - now.behind;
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
  /** Its jobs that go wrong. */
  const wrong = new Set<string>();
  const jobs = { went: (job: string, well: boolean) => void (well ? wrong.delete(job) : wrong.add(job)), over: (job: string) => void wrong.delete(job), alive: () => void now.alives++ };
  const start = async () => {
    const stop = await startOpener(flyby, toBase58(APP), { account: {}, executeAndWait } as never, file, (event) => said.push(event as typeof said[0]), () => now.isAlone, jobs);
    t.after(stop);
    // It says for whom to seal, once it knows what there is.
    await twice(stop.act);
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
    if (!now.isSilent) now.take!();
  }
  return { client: flyby.client, executeAndWait, start, bid, calls, signs, starts, reads, said, wrong, events, height, looked, sale: sales.get(4n)!, now, to: (ms: number) => t.mock.timers.setTime(START + ms), setAhead: (ms: number) => { ahead = ms; }, setBack: (ms: number) => { back += ms; t.mock.timers.setTime(Date.now() - ms); }, sales, file, saved: () => JSON.parse(readFileSync(file, "utf8")) };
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

test("bids are opened in the order they came, also if one is read late", async (t) => {
  const { start, bid, calls, to, now } = session(t);
  const { act } = await start();
  for (const bidder of [23, 21, 22]) await bid(bidder, 10);
  await twice(act);
  let asked = 0;
  now.onBid = () => {
    if (!asked++) throw new Error("No answer");
  };
  to(10_050);
  await act();
  to(10_200);
  await act();
  assert.deepEqual(calls, ["openAll 4 23:10 21:10 22:10"]);
});

test("a full lot is opened in two calls, what goes back in one before, and the gateway is not asked too much at once", async (t) => {
  const { start, bid, calls, said, to, now } = session(t);
  const { act } = await start();
  for (let i = 0; i < 150; i++) await bid(21 + i, 1 + (i % 10), i === 140 ? new Uint8Array(96) : undefined);
  await twice(act);
  to(10_050);
  await act();
  to(11_600);
  now.isBroken = true;
  await act();
  assert.equal(calls.length, 0, "a call that failed is made again");
  now.isBroken = false;
  to(12_200);
  await act();
  const [back, first, second] = calls.map((call) => call.split(" ").slice(2));
  // On its own, or whoever sealed it could read the others beside it and open it first.
  assert.deepEqual(back, ["161:0"]);
  assert.deepEqual([first!.length, second!.length], [75, 74]);
  assert.equal(new Set([...back!, ...first!, ...second!]).size, 150);
  assert.ok(now.most <= 50, `${now.most} questions at once`);
  assert.ok(said.every(({ job }) => job === "lot 4" || job === undefined));
});

test("four full lots that end together ask the gateway no more at once than one does", async (t) => {
  const { start, bid, calls, to, now, sales } = session(t);
  const { act } = await start();
  for (const id of [6n, 7n]) sales.set(id, { ...sales.get(4n)!, bidders: [], sealed: new Map() });
  for (let i = 0; i < 150; i++) for (const id of [4n, 5n, 6n, 7n]) await bid(21 + i, 1 + (i % 10), undefined, id);
  await twice(act);
  now.most = 0;
  to(10_050);
  await act();
  assert.equal(calls.length, 8);
  assert.ok([...sales.values()].every(({ over }) => over));
  assert.ok(now.most > 10 && now.most <= 30, `${now.most} questions at once`);
});

test("a page of bidders that cannot be read holds up the others only until time is short", async (t) => {
  const { start, bid, calls, to, now, sale } = session(t);
  const { act } = await start();
  for (let i = 0; i < 70; i++) await bid(21 + i, 1 + (i % 10));
  await twice(act);
  now.noPage = 1;
  for (const ms of [10_050, 12_000, 13_800]) {
    to(ms);
    await act();
  }
  assert.equal(calls.length, 0);
  to(14_100);
  await act();
  assert.deepEqual(calls.map((call) => call.split(" ").length), [2 + 40]);
  assert.equal(sale.over, false);
  now.noPage = undefined;
  to(18_200);
  await act();
  assert.deepEqual([calls.map((call) => call.split(" ").length), sale.over], [[2 + 40, 2 + 30], true]);
});

test("a page has its moment to open a bid also if the session was away at the end", async (t) => {
  const { start, bid, calls, to, sale } = session(t);
  const { act } = await start();
  await bid(22, 9, new Uint8Array(96));
  await twice(act);
  // The contract makes up for lost time.
  sale.closes += 4_000_000_000n;
  to(14_000);
  await act();
  to(15_400);
  await act();
  assert.deepEqual(calls, []);
  to(15_600);
  await act();
  assert.deepEqual(calls, ["openAll 4 22:0"]);
});

for (const [when, back, tick, opens] of [
  ["before the timer has run", 16_000, Infinity, 17_500],
  ["with the timer a moment behind", 16_000, 16_200, 17_500],
  ["with the timer seconds behind", 16_000, 20_000, 17_500],
  ["with less than that left", 36_000, Infinity, 37_100],
  ["with hardly any time left", 39_000, Infinity, 39_000],
] as const) {
  test(`after an outage a page has its moment to open a bid, ${when}`, async (t) => {
    const { start, bid, calls, to, sale } = session(t);
    const { act } = await start();
    await bid(21, 5);
    await bid(22, 9, new Uint8Array(96));
    await twice(act);
    for (let ms: number = back; ms < 40_000 && !sale.over; ms += 100) {
      to(ms);
      if (ms === tick) sale.closes = BigInt(START + tick + OPENING_MS) * 1_000_000n;
      await act();
      assert.equal(calls.length, ms < opens ? 0 : 2, `at ${ms}`);
    }
    assert.deepEqual(calls, ["openAll 4 22:0", "openAll 4 21:5"]);
  });
}

test("a page of bidders that cannot be read after an outage holds up the others for a moment", async (t) => {
  const { start, bid, calls, to, now } = session(t);
  const { act } = await start();
  for (let i = 0; i < 40; i++) await bid(21 + i, 5);
  await twice(act);
  now.noPage = 1;
  to(16_000);
  await act();
  to(17_400);
  await act();
  assert.equal(calls.length, 0);
  to(17_600);
  await act();
  assert.equal(calls.length, 1);
});

test("many pages have longer to open their bids, as a lot opens one a block for them", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  for (let i = 0; i < 100; i++) await bid(21 + i, 9, new Uint8Array(96));
  await twice(act);
  for (const ms of [10_050, 11_050, 12_050, 13_050, 13_900]) {
    to(ms);
    await act();
  }
  assert.equal(calls.length, 0);
  to(14_100);
  await act();
  assert.equal(calls.length, 2);
});

for (const [when, ends, back, closes, tick] of [
  ["with the session there all the time", 10_000, 10_000, 40_000, Infinity],
  ["with the session away from 40 minutes before the end", 2_410_000, 2_470_000, 2_500_000, Infinity],
  ["with the session back and its timer gone", 10_000, 16_000, 40_000, Infinity],
  ["with the timer a moment behind", 10_000, 16_000, 40_000, 16_200],
  ["with the timer seconds behind", 10_000, 16_000, 40_000, 20_000],
] as const) {
  test(`a page tells no bid while someone can still choose which of theirs to open, ${when}`, async (t) => {
    const { start, bid, calls, to, now, sale, client, executeAndWait } = session(t);
    const { act } = await start();
    const { flyby } = pretended();
    const wallet = () => ({ account: { address: address(250) }, executeAndWait });
    const page = new Bidder({ ...flyby, client: { ...flyby.client, ...client }, wallet } as unknown as Flyby, { home: "CHOME", app: toBase58(APP) });
    t.mock.method(page, "secret", async () => ({ amount: 5n * TOKEN, salt, key: now.reader }));
    for (let i = 0; i < 100; i++) await bid(21 + i, 9, new Uint8Array(96));
    await bid(250, 5);
    await twice(act);
    to(9_900);
    await act();
    [sale.ends, sale.closes] = [ends, closes].map((ms) => BigInt(START + ms) * 1_000_000n) as [bigint, bigint];
    let next: bigint | undefined = 0n;
    for (let ms: number = back; ms < back + 8_000 && !sale.over; ms += 100) {
      to(ms);
      if (ms === tick) sale.closes = BigInt(START + tick + OPENING_MS) * 1_000_000n;
      if (next !== undefined && BigInt(START + ms) * 1_000_000n >= next) next = await page.tend(4n);
      await act();
    }
    const first = calls.findIndex((call) => call.includes("250:5"));
    assert.equal(calls.slice(0, first + 1).join(" ").match(/:0/g)?.length, 100, calls.map((call) => call.slice(0, 40)).join(", "));
    assert.ok(sale.over);
  });
}

for (const [when, isNew, tick] of [
  ["with its timer gone", false, Infinity],
  ["with the timer a moment behind", false, 16_400],
  ["with the timer seconds behind", false, 20_000],
  ["with our program started again and the timer gone", true, Infinity],
  ["with our program started again and the timer a moment behind", true, 16_400],
] as const) {
  test(`both sides wait again if the session goes away after they saw the end, ${when}`, async (t) => {
    const { start, bid, calls, to, now, sale, client, executeAndWait } = session(t);
    let opener = await start();
    const { flyby } = pretended();
    const wallet = () => ({ account: { address: address(250) }, executeAndWait });
    const page = new Bidder({ ...flyby, client: { ...flyby.client, ...client }, wallet } as unknown as Flyby, { home: "CHOME", app: toBase58(APP) });
    t.mock.method(page, "secret", async () => ({ amount: 5n * TOKEN, salt, key: now.reader }));
    for (let i = 0; i < 10; i++) await bid(21 + i, 9, new Uint8Array(96));
    await bid(250, 5);
    await twice(opener.act);
    let next: bigint | undefined = 0n;
    const both = async (ms: number) => {
      to(ms);
      if (next !== undefined && BigInt(START + ms) * 1_000_000n >= next) next = await page.tend(4n);
      await opener.act();
    };
    for (let ms = 10_050; ms <= 11_100; ms += 50) await both(ms);
    assert.equal(calls.length, 0);
    if (isNew) opener();
    to(16_000);
    if (isNew) opener = await start();
    let first = 0;
    for (let ms = 16_000; ms < 26_000 && !sale.over; ms += 100) {
      if (ms === tick) sale.closes = BigInt(START + tick + OPENING_MS) * 1_000_000n;
      await both(ms);
      if (calls.length) first ||= ms;
    }
    // A page whose bid only it can open has a second and a half for that, and nobody hears of a bid before all others are open or back.
    assert.ok(first >= 17_500, `the first at ${first}`);
    const told = calls.findIndex((call) => call.includes("250:5"));
    assert.equal(calls.slice(0, told + 1).join(" ").match(/:0/g)?.length, 10, calls.join(", "));
    assert.ok(sale.over);
  });
}

test("a bid that goes back does not wait for its page once time is short", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  await bid(22, 9, new Uint8Array(96));
  await twice(act);
  to(37_100);
  await act();
  assert.deepEqual(calls, ["openAll 4 22:0"]);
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
  to(39_990);
  now.onBid = () => to(40_010);
  await act();
  now.onBid = undefined;
  to(41_000);
  await act();
  assert.deepEqual(calls, []);
  assert.ok(said.every(({ kind }) => kind !== "retrying"));
});

test("a bid that its copy does not open goes back before any other opens, and so does one that is too low or too high", async (t) => {
  const { start, bid, calls, said, sale, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9, new Uint8Array(96));
  await bid(23, 2, copyFor(now.reader!, { amount: 3n * TOKEN, salt }));
  await bid(24, 11);
  await bid(25, 1, new Uint8Array());
  sale.least = 2n * TOKEN;
  await bid(26, 2);
  await bid(27, 1);
  await twice(act);
  // Its page may be the only one who can open it, so it has a moment before anyone sees the others.
  to(10_050);
  await act();
  to(11_400);
  await act();
  assert.deepEqual(calls, []);
  to(11_800);
  await act();
  const [back, opened] = calls.map((call) => String(call).split(" ").slice(2));
  assert.deepEqual([calls.length, back!.toSorted(), opened], [2, ["22:0", "23:0", "24:0", "25:0", "27:0"], ["21:5", "26:2"]]);
  assert.deepEqual(said.slice(-2).map(({ unread }) => unread), [5, 0]);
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

test("with hundreds of open lots those that end come first", async (t) => {
  const { start, bid, calls, sales, sale, to, looked } = session(t);
  const { act } = await start();
  await bid(21, 5);
  // They end in an hour, but for some that end just after the first.
  for (let id = 100n; id < 400n; id++) {
    const ends = sale.ends + (id < 200n ? 40_000_000n : 3_600_000_000_000n);
    sales.set(id, { ...sale, ends, closes: ends + BigInt(OPENING_MS) * 1_000_000n, bidders: [], sealed: new Map() });
    await bid(22, 5, undefined, id);
  }
  for (let ms = 400; ms < 9_900; ms += 100) {
    to(ms);
    await act();
  }
  assert.ok(looked.length <= 2 * 301, `${looked.length} looks in ten seconds`);
  looked.length = 0;
  to(10_050);
  await act();
  assert.ok(calls.includes("openAll 4 21:5"), "the oldest");
  assert.ok(looked.every((id) => id < 200n));
  for (let ms = 10_150; ms < 11_000; ms += 100) {
    to(ms);
    await act();
  }
  assert.deepEqual([calls.length, new Set(calls).size], [101, 101]);
});

test("a sale that lost its timer is ended, once it can be", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  await bid(21, 5);
  to(44_000);
  await twice(act);
  assert.deepEqual(calls, []);
  to(46_000);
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
    await twice(act);
  }
  assert.deepEqual(signs, [[true, 0]]);
  now.isAlone = false;
  for (const ms of [60_100, 65_000, 70_100, 75_000, 80_100, 85_000]) {
    to(ms);
    await twice(act);
  }
  assert.deepEqual(signs.splice(0), [[true, 0], [true, 60_100], [true, 70_100], [true, 80_100]]);
  // One still on its way must not come after the last.
  to(90_100);
  const signing = act();
  await leave();
  await signing;
  assert.deepEqual(signs, [[true, 90_100], [false, 90_100]]);
});

test("a lot is found also if nothing comes over the stream, and without an answer it does not say that it is there", async (t) => {
  t.mock.timers.reset();
  const { start, bid, calls, signs, said, wrong, to, now } = session(t);
  const { act } = await start();
  now.isSilent = true;
  await bid(21, 5);
  for (const ms of [3_100, 6_200, 9_300]) {
    to(ms);
    await twice(act);
  }
  to(10_100);
  await twice(act);
  assert.deepEqual(calls, ["openAll 4 21:5"]);
  signs.length = 0;
  now.hearsNothing = true;
  for (const ms of [13_300, 16_000]) {
    to(ms);
    await act();
  }
  assert.deepEqual([...wrong], ["hear"]);
  assert.equal(said.at(-1)!.job, "hear", "an answer that takes too long is asked for again");
  signs.length = 0;
  for (const ms of [20_500, 25_000, 40_000]) {
    to(ms);
    await act();
  }
  assert.deepEqual(signs, []);
  // An answer that knows nothing of the last seconds is worth no more.
  [now.hearsNothing, now.behind] = [false, 1000n];
  to(45_000);
  await twice(act);
  assert.deepEqual(signs, []);
  now.behind = 0n;
  to(50_000);
  await twice(act);
  assert.deepEqual(signs, [[true, 50_000]]);
  assert.deepEqual([...wrong], []);
});

test("it isn't seen to be alive before it heard of the bids once", async (t) => {
  const { start, now } = session(t);
  now.hearsNothing = true;
  const first = start();
  for (let i = 0; i < 5; i++) {
    for (let n = 0; n < 50; n++) await new Promise(setImmediate);
    t.mock.timers.tick(100);
  }
  assert.equal(now.alives, 0);
  now.hearsNothing = false;
  t.mock.timers.tick(20_000);
  const { act } = await first;
  await twice(act);
  assert(now.alives > 0);
});

test("after a page without an answer it reads on, and not from the start again", async (t) => {
  const { start, bid, starts, events, height, now, to } = session(t);
  const { act } = await start();
  for (const bidder of [21, 22, 23]) await bid(bidder, 5);
  const second = events[1]!.blockHeight;
  now.between = () => { now.hearsNothing = true; };
  await act();
  [now.between, now.hearsNothing] = [undefined, false];
  to(1_700);
  await act();
  assert.deepEqual(starts.slice(-1), [second]);
  to(4_800);
  await act();
  assert.ok(starts.at(-1)! > second && starts.at(-1)! < height());
});

test("who watches a lot with their bid is told that it is there, also while the session rests", async (t) => {
  const { start, bid, signs, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await twice(act);
  now.isAlone = true;
  signs.length = 0;
  for (const ms of [4_000, 8_000]) {
    to(ms);
    await twice(act);
  }
  to(10_050);
  await twice(act);
  assert.deepEqual(signs, [[true, 10_050]]);
  // Once that lot is over, there is nobody to tell.
  for (const ms of [11_100, 12_200, 13_300, 25_000, 40_000]) {
    to(ms);
    await twice(act);
  }
  assert.equal(signs.length, 1);
});

test("bids open in time also if the computer's clock is set back", async (t) => {
  const { start, bid, calls, to, setBack } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await twice(act);
  to(9_000);
  await act();
  setBack(60_000);
  to(10_100 - 60_000);
  await act();
  assert.deepEqual(calls, ["openAll 4 21:5"]);
});

test("a lot that was seen to be over is opened again, if the engine crashed and lost that", async (t) => {
  const { start, bid, calls, sale, to } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await twice(act);
  const sealed = new Map(sale.sealed);
  to(10_100);
  // A page opened it.
  sale.sealed.clear();
  sale.over = true;
  await act();
  Object.assign(sale, { sealed, over: false });
  to(11_200);
  await act();
  assert.deepEqual(calls, ["openAll 4 21:5"]);
});

test("if it stops between the two calls of a full lot, it makes the second one too", async (t) => {
  const { client, start, bid, calls, to, now } = session(t);
  const opener = await start();
  for (let i = 0; i < 100; i++) await bid(21 + i, 5);
  await twice(opener.act);
  let left: Promise<void> | undefined;
  const { getChainTip } = client;
  now.onOpened = () => {
    // Its last sign is there long before the time that it asks for next.
    t.mock.method(client, "getChainTip", (async () => (await sleep(50), getChainTip())) as never);
    left ??= opener.leave();
  };
  to(10_050);
  void opener.act();
  while (!left) await turn();
  await left;
  assert.equal(calls.length, 2);
});

test("it stops also if the session does not take its last sign", async (t) => {
  const { start, now } = session(t);
  const { leave } = await start();
  now.isDeaf = true;
  const at = process.hrtime.bigint();
  await leave();
  assert.ok(process.hrtime.bigint() - at < 4_000_000_000n);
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
  for (const ms of [11_500, 12_600]) {
    to(ms);
    await act();
  }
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
  to(12_000);
  await act();
  reads.length = 0;
  to(14_100);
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
