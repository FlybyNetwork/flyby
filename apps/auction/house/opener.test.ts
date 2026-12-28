import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, TOKEN } from "@flyby/sdk";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { Auction, auction as names } from "../src/auction.ts";
import { copyFor, sealOf } from "../src/seal.ts";
import { startOpener } from "./opener.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const [APP, REPLACED] = [address(7), address(6)];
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
  const now = { reader: undefined as Uint8Array | undefined, isOld: false, isStrange: false, isBroken: false, stuck: undefined as bigint | undefined, take: undefined as (() => void) | undefined, between: undefined as (() => void) | undefined };
  const { sale, bidders, bidOf, readWith, open, openAll, settle } = Auction.v0_1;
  t.mock.method(names.v0_1.BidEvent, "filter", (of: object) => of);
  t.mock.method(names.v0_1.BidEvent, "decode", (event: unknown) => event);
  const view = (method: object, give: (args: { auction: bigint; page: bigint; bidder: Uint8Array }) => unknown) =>
    t.mock.method(method as typeof sale, "view", (async ({ args }: { args: Parameters<typeof give>[0] }) => ({ value: give(args) })) as never);
  const looked: bigint[] = [];
  view(sale, ({ auction }) => {
    looked.push(auction);
    if (now.isStrange) throw new ThruputError("contractDecodeFailed", "Failed to decode", {} as never);
    return { ...sales.get(auction) };
  });
  view(bidders, ({ auction, page }) => {
    if (now.isOld) throw new ThruputError("contractViewFailed", "Contract view aborted", {} as never);
    return sales.get(auction)?.bidders.slice(Number(page) * 30, Number(page) * 30 + 30) ?? [];
  });
  view(bidOf, ({ auction, bidder }) => sales.get(auction)!.sealed.get(String(bidder)));
  for (const [name, method] of Object.entries({ readWith, open, openAll, settle })) t.mock.method(method, "invocation", (at: Uint8Array, _gas: unknown, args: unknown) => ({ at, name, args }));
  type Call = { at: Uint8Array; name: string; args: { key: Uint8Array; auction: bigint; bids?: Opened[] } & Opened };
  const executeAndWait = async ({ invocation: { at, name, args: { key, auction, bids: all, ...one } } }: { invocation: Call }) => {
    if (name === "readWith") {
      if (now.isStrange) throw new Error("There is no such call");
      now.reader = key;
      calls.push(name);
      return { receipt: { success: true, events: [] } };
    }
    const bids = all ?? (name === "open" ? [one] : []);
    if (now.stuck === auction) return new Promise(() => {});
    if (now.isBroken) throw new Error("No answer");
    const lot = sales.get(auction)!;
    if (name === "openAll" && BigInt(Date.now() + ahead) * 1_000_000n >= lot.closes) throw new Error("WrongTime");
    calls.push([...(at[0] === APP[0] ? [] : ["replaced"]), name, auction, ...bids.map(({ bidder, amount }) => `${bidder[0]}:${amount / TOKEN}`)].join(" "));
    if (name === "open" && !lot.sealed.has(String(one.bidder))) throw new Error("NoBid");
    for (const { bidder } of bids) lot.sealed.delete(String(bidder));
    if (name === "settle" || !lot.sealed.size) lot.over = true;
    return { receipt: { success: true, events: [] } };
  };
  const flyby = {
    client: {
      getChainTip: async () => ({ blockHeight: height() }),
      getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: BigInt(START - 1) * 1_000_000n + blockHeight * 1_000_000n }),
      // It looks through a thousand events for a page, and gives two of those that fit. Later pages know of no event that came since.
      getEvents: async ({ filters: [{ topics }], start, cursor }: { filters: [{ topics: { auction?: bigint } }]; start?: { anchor: { blockHeight: bigint } }; cursor?: string }) => {
        const latestIndexedBlockHeight = height();
        const [from, end] = cursor ? cursor.split(" ").map(Number) as [number, number]
          : [events.findIndex(({ blockHeight }) => blockHeight >= start!.anchor.blockHeight), events.length];
        const seen = from < 0 ? [] : events.slice(from, Math.min(end, from + 1000));
        const fits = seen.filter(({ event }) => event && (topics.auction ?? event.topics.auction) === event.topics.auction);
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
  const start = async (contracts = [APP]) => {
    const stop = await startOpener(flyby, contracts.map((app) => toBase58(app)), { account: {}, executeAndWait } as never, file, (event) => said.push(event as typeof said[0]));
    t.after(stop);
    // It says for whom to seal.
    await stop.act();
    return stop;
  };
  async function bid(bidder: number, amount: number, copy?: Uint8Array, auction = 4n, app = APP) {
    const secret = { amount: BigInt(amount) * TOKEN, salt };
    const lot = sales.get(auction)!;
    const [seal, given] = [await sealOf(auction, address(bidder), secret), copy ?? copyFor(now.reader ?? nacl.randomBytes(32), secret)];
    lot.bidders.push(address(bidder));
    lot.sealed.set(String(address(bidder)), { seal, copy: given });
    t.mock.timers.setTime(Date.now() + 1);
    events.push({ blockHeight: height(), event: { address: app, topics: { auction }, fields: { bidder: address(bidder), seal, copy: given } } });
    now.take!();
  }
  return { start, bid, calls, said, events, height, looked, sale: sales.get(4n)!, now, to: (ms: number) => t.mock.timers.setTime(START + ms), setAhead: (ms: number) => { ahead = ms; }, saved: () => JSON.parse(readFileSync(file, "utf8")) };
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
  assert.deepEqual(calls, ["readWith"]);
  to(10_002);
  await twice(act);
  assert.deepEqual(calls.slice(1), ["openAll 4 21:5 22:9 23:2 24:7 25:3"]);
});

test("a lot with more bidders than fit in one answer is opened whole", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  for (let i = 0; i < 100; i++) await bid(21 + i, 1 + (i % 10));
  await twice(act);
  to(10_100);
  await act();
  assert.equal(calls.at(-1)!.split(" ").length, 2 + 100);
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
  assert.deepEqual(calls, ["readWith"]);
  to(11_600);
  await act();
  assert.deepEqual(calls.slice(1), ["openAll 4 21:5 22:0 23:0 24:0 25:0"]);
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
  assert.deepEqual(calls.slice(1), ["openAll 4 22:9"]);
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
  assert.deepEqual(calls.slice(1), ["openAll 5 22:9"]);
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
  assert.deepEqual(calls, ["readWith", "readWith", "openAll 4 21:5 22:9"]);
});

test("a sale that lost its timer is ended, once it can be", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  await bid(21, 5);
  to(29_000);
  await twice(act);
  assert.deepEqual(calls.filter((call) => call !== "readWith"), []);
  to(31_000);
  await twice(act);
  assert.deepEqual(calls.filter((call) => call !== "readWith"), ["settle 4"]);
});

test("it says again and again that it is there, and keeps the session awake while bids open", async (t) => {
  const { start, bid, calls, to } = session(t);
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
  to(46_000);
  await act();
  assert.equal(calls.filter((call) => call === "readWith").length, 2);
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

test("on a contract from before it opens each bid by itself, the highest first and none twice", async (t) => {
  const { start, bid, calls, to, now, sale } = session(t);
  now.isOld = true;
  const { act } = await start();
  for (const [bidder, amount] of [[21, 5], [22, 9], [23, 2]] as const) await bid(bidder, amount);
  await bid(24, 7, new Uint8Array(96));
  await twice(act);
  // Its own page was first.
  sale.sealed.delete(String(address(23)));
  to(10_100);
  await act();
  to(12_000);
  await act();
  assert.deepEqual(calls.slice(1), ["open 4 22:9", "open 4 21:5", "open 4 23:2"]);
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
  assert.deepEqual(calls.filter((call) => call !== "readWith"), []);
  assert.equal(isDue(), true);
  to(3_610_100);
  await act();
  assert.deepEqual(calls.filter((call) => call !== "readWith"), ["openAll 4 21:5"]);
});

test("bids on a contract that was replaced are opened there", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start([APP, REPLACED]);
  await bid(21, 5, undefined, 4n, REPLACED);
  await bid(22, 9, undefined, 5n);
  await twice(act);
  to(10_100);
  await act();
  assert.deepEqual(calls.filter((call) => call !== "readWith").toSorted(), ["openAll 5 22:9", "replaced openAll 4 21:5"]);
});

test("what a contract from before never answers is asked for slowly", async (t) => {
  const { start, bid, said, to, now } = session(t);
  now.isStrange = true;
  const { act } = await start();
  await bid(21, 5);
  for (let s = 1; s <= 300; s++) {
    to(s * 1000);
    await act();
  }
  assert.ok(said.length > 4 && said.length < 25, `${said.length} lines in five minutes`);
});
