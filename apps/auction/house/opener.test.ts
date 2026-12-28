import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Auction } from "../src/auction.ts";
import { copyFor, sealOf } from "../src/seal.ts";
import { startOpener } from "./opener.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7));
const START = 1_800_000_000_000;
const salt = new Uint8Array(32).fill(3);

/** A session of ours with one auction, 4, that takes bids of up to 10 for ten seconds. A block is a millisecond. */
function session(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: START });
  const height = () => BigInt(Date.now() - START + 1);
  const sale = { top: 10n * TOKEN, ends: BigInt(START + 10_000) * 1_000_000n, closes: BigInt(START + 25_000) * 1_000_000n, over: false };
  const sealed = new Map<string, Uint8Array>();
  const events: { blockHeight: bigint; topics: { auction: bigint }; fields: object }[] = [];
  const calls: string[] = [];
  let [open, most] = [0, 0];
  const now = { reader: undefined as Uint8Array | undefined, behind: 0n, isBroken: false };
  const { sale: saleOf, bidOf, reader, ...rest } = Auction.v0_1;
  t.mock.method(saleOf, "view", async () => ({ value: { ...sale } }));
  t.mock.method(bidOf, "view", async ({ args }: { args: { bidder: Uint8Array } }) => ({ value: sealed.has(String(args.bidder)) ? { seal: sealed.get(String(args.bidder)) } : undefined }));
  t.mock.method(reader, "view", async () => ({ value: now.reader }));
  for (const name of ["readWith", "open", "refuse", "refund", "settle"] as const) {
    t.mock.method(rest[name], "invocation", (_at: unknown, _gas: unknown, args: unknown) => ({ name, args }));
  }
  const executeAndWait = async ({ invocation: { name, args } }: { invocation: { name: string; args: { reader: Uint8Array; bidder: Uint8Array; amount: bigint } } }) => {
    if (name === "readWith") now.reader = args.reader;
    if (now.isBroken || (name === "open" && Date.now() >= START + 25_000)) throw new Error("No answer");
    most = Math.max(most, ++open);
    await undefined;
    open--;
    calls.push([name, args.bidder?.[0], args.amount && args.amount / TOKEN].filter(Boolean).join(" "));
    if (args.bidder && !sealed.delete(String(args.bidder))) throw new Error("NoBid");
    if (name === "settle" || (name !== "readWith" && Date.now() >= START + 10_000 && !sealed.size)) sale.over = true;
    return { receipt: { success: true, events: [] } };
  };
  const flyby = {
    client: {
      getChainTip: async () => ({ blockHeight: height() }),
      getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: BigInt(START - 1) * 1_000_000n + blockHeight * 1_000_000n }),
      getContractEvents: async ({ start, cursor }: { start?: { anchor: { blockHeight: bigint } }; cursor?: string }) => {
        const all = events.filter(({ blockHeight }) => blockHeight >= (start?.anchor.blockHeight ?? BigInt(cursor!)));
        // Two to a page.
        return { events: all.slice(0, 2), nextCursor: all.length > 2 ? String(all[2]!.blockHeight) : null, latestIndexedBlockHeight: height() - now.behind };
      },
    },
    follow: () => () => {},
  } as unknown as Flyby;
  const file = join(mkdtempSync(join(tmpdir(), "opener-")), "opener.json");
  const said: { kind: string }[] = [];
  const start = async () => {
    const stop = await startOpener(flyby, APP, { account: {}, executeAndWait } as never, file, (event) => said.push(event as typeof said[0]));
    t.after(stop);
    return stop;
  };
  async function bid(bidder: number, amount: number, copy?: Uint8Array) {
    const secret = { amount: BigInt(amount) * TOKEN, salt };
    const seal = await sealOf(4n, address(bidder), secret);
    sealed.set(String(address(bidder)), seal);
    t.mock.timers.setTime(Date.now() + 1);
    events.push({ blockHeight: height(), topics: { auction: 4n }, fields: { bidder: address(bidder), seal, copy: copy ?? copyFor(now.reader!, secret) } });
  }
  return { start, bid, calls, most: () => most, said, sale, sealed, now, to: (ms: number) => t.mock.timers.setTime(START + ms), saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("all bids open at the end and not before, at once, however many pages they fill", async (t) => {
  const { start, bid, calls, most, to } = session(t);
  const { act } = await start();
  for (const [bidder, amount] of [[21, 5], [22, 9], [23, 2], [24, 7], [25, 3]] as const) await bid(bidder, amount);
  await act();
  to(9_999);
  await act();
  assert.deepEqual(calls, ["readWith"]);
  to(10_002);
  await act();
  assert.deepEqual(calls.slice(1), ["open 21 5", "open 22 9", "open 23 2", "open 24 7", "open 25 3"]);
  assert.equal(most(), 5);
  await act();
  assert.equal(calls.length, 6);
});

test("a bid that its copy does not open goes back before any other is opened", async (t) => {
  const { start, bid, calls, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9, new Uint8Array(96));
  await bid(23, 2, copyFor(now.reader!, { amount: 3n * TOKEN, salt }));
  await bid(24, 11);
  await bid(25, 1, new Uint8Array());
  to(10_002);
  await act();
  assert.deepEqual(calls.slice(1), ["refuse 22", "refuse 23", "refuse 24", "refuse 25", "open 21 5"]);
});

test("none is opened while there may be bids it has not heard of", async (t) => {
  const { start, bid, calls, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  now.behind = 50n;
  to(10_002);
  await act();
  assert.deepEqual(calls, ["readWith"]);
  now.behind = 0n;
  await act();
  assert.deepEqual(calls.slice(1), ["open 21 5"]);
});

test("after a restart it has the same key, and still opens what was sealed before", async (t) => {
  const { start, bid, calls, to, saved } = session(t);
  const first = await start();
  await bid(21, 5);
  await first.act();
  first();
  const { key } = saved();
  await bid(22, 9);
  to(12_000);
  const { act } = await start();
  await act();
  assert.equal(saved().key, key);
  assert.deepEqual(calls, ["readWith", "open 21 5", "open 22 9"]);
});

test("a page that opened a bid first is no trouble, and a call that failed is made again", async (t) => {
  const { start, bid, calls, said, sealed, to, now } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await bid(22, 9);
  await act();
  sealed.delete(String(address(21)));
  to(10_002);
  now.isBroken = true;
  await act();
  assert.ok(said.some(({ kind }) => kind === "retrying"));
  now.isBroken = false;
  await act();
  assert.deepEqual(calls.slice(1), ["open 21 5", "open 22 9"]);
});

test("what is still sealed when a sale is called off goes back", async (t) => {
  const { start, bid, calls, sale } = session(t);
  const { act } = await start();
  await bid(21, 5);
  await act();
  sale.over = true;
  await act();
  assert.deepEqual(calls.slice(1), ["refund 21"]);
});

test("a sale that lost its timer is ended, and what nobody opened in time goes back", async (t) => {
  const { start, bid, calls, to } = session(t);
  const { act } = await start();
  await bid(21, 5);
  to(29_000);
  await act();
  assert.deepEqual(calls, ["readWith"]);
  to(31_000);
  await act();
  await act();
  assert.deepEqual(calls.slice(1), ["settle", "refund 21"]);
});
