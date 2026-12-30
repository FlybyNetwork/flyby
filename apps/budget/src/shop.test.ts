import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type Flyby, oldestKept } from "@flyby/sdk";
import { ThruputError, toBase58 } from "@thruputchain/client";
import { address } from "../../pretend.ts";
import { budget } from "./budget.ts";
import { payments, PRICE } from "./shop.ts";
import { since } from "./since.ts";

const { PayEvent } = budget.v0_1;
type Paid = [block: bigint, budget: bigint, order: bigint];
const agent = address(7);

/** A session with these payments, which counts how many blocks of history were asked for. */
function shop(paid: Paid[]) {
  const session = { height: 1000n, blocks: 0n };
  mock.method(PayEvent, "decode", ([, budget, order]: Paid) => ({ topics: { budget }, fields: { agent, order, amount: PRICE } }));
  const getEvents = async ({ start, limit = 100 }: { start: { order: string; anchor: { blockHeight?: bigint } }; limit?: number }) => {
    const from = start.anchor.blockHeight ?? 0n;
    if (limit > 1) session.blocks += session.height - from;
    const found = paid.filter(([block]) => block >= from && block <= session.height);
    if (start.order === "descending") found.reverse();
    return {
      events: found.slice(0, limit).map((event) => ({ event, blockHeight: event[0] })),
      nextCursor: null,
      latestIndexedBlockHeight: session.height,
    };
  };
  const look = payments({ getEvents } as unknown as Flyby["client"], address(1), address(2), 8);
  return { session, look: async () => (await look()).map((paid) => {
    assert.equal(paid.agent, toBase58(agent));
    return `${paid.budget}/${paid.order} in ${paid.block}`;
  }) };
}

test("a shop that starts reads the newest few payments, each with its block", async () => {
  const paid = Array.from({ length: 30 }, (_, i): Paid => [BigInt(i), 1n, BigInt(i)]);
  assert.deepEqual(await shop(paid).look(), paid.slice(-8).map(([block, budget, order]) => `${budget}/${order} in ${block}`));
});

test("the history is read once, also by a shop that was never paid", async () => {
  const paid: Paid[] = [];
  const { session, look } = shop(paid);
  assert.deepEqual(await look(), []);
  assert.equal(session.blocks, 1000n);
  session.height = 1010n;
  // One in the last block that was read already, and one after it.
  paid.push([1000n, 1n, 1n], [1005n, 1n, 2n]);
  assert.deepEqual(await look(), ["1/1 in 1000", "1/2 in 1005"]);
  assert.equal(session.blocks, 1010n);
});

test("what came since is read through every page, and one that fails is asked for again, not all before it", async () => {
  const numbers = Array.from({ length: 131 }, (_, i) => i);
  let [fails, asked] = [false, 0];
  const getEvents = async ({ limit = 50, cursor, start }: { limit?: number; cursor?: string; start?: { order: string } }) => {
    asked++;
    if (limit === 1 || (!cursor && start!.order === "descending")) return { events: [], nextCursor: null, latestIndexedBlockHeight: 5n };
    const from = Number(cursor ?? 0);
    if (from === 100 && (fails = !fails)) throw new Error("busy");
    // More comes while it reads.
    return { events: numbers.slice(from, from + 50).map((event) => ({ event })), nextCursor: from + 50 < 131 ? String(from + 50) : null, latestIndexedBlockHeight: BigInt(9 + from) };
  };
  const starts: unknown[] = [];
  const look = since({ getEvents: async (given: { start?: { anchor: unknown } }) => (given.start && starts.push(given.start.anchor), getEvents(given as never)) } as never, [], (event) => event as unknown as number, {});
  assert.deepEqual(await look(), []);
  asked = 0;
  await assert.rejects(look(), /busy/);
  assert.deepEqual(await look(), numbers);
  assert.equal(asked, 4);
  await assert.rejects(look(), /busy/);
  assert.deepEqual(starts.at(-1), { kind: "atHeight", blockHeight: 9n });
});

test("a new page looks back through so many pages at most, and a program through all in which its budget can have come", async () => {
  /** Its events are one a page, the newest in the last block. */
  const history = (all: number) => {
    const asked: string[] = [];
    const getEvents = async ({ limit, cursor, start }: { limit: number; cursor?: string; start?: { order: string; anchor: { blockHeight?: bigint } } }) => {
      if (limit === 1) return { events: [], nextCursor: null, latestIndexedBlockHeight: BigInt(all) };
      const way = cursor?.[0] ?? (start!.order === "descending" ? "d" : "a");
      const at = cursor ? Number(cursor.slice(1)) : way === "d" ? all : Math.max(1, Number(start!.anchor.blockHeight));
      asked.push(way);
      const next = way === "d" ? at - 1 : at + 1;
      return { events: [{ event: at }], nextCursor: next > 0 && next <= all ? way + next : null, latestIndexedBlockHeight: BigInt(all) };
    };
    return { asked, client: { getEvents } as never };
  };
  const read = (only: (at: number) => boolean) => (event: unknown) => (only(event as number) ? event as number : undefined);
  // Its last purchase is 21 pages back.
  const busy = history(100);
  assert.deepEqual(await since(busy.client, [], read((at) => at === 80), { few: 8, most: 20 })(), []);
  assert.equal(busy.asked.length, 20);
  assert.deepEqual(await since(history(100).client, [], read((at) => at === 81), { few: 8, most: 20 })(), [81]);
  const program = history(100), look = since(program.client, [], read((at) => at % 10 === 0), { blocks: 30n });
  assert.deepEqual(await look(), [70, 80, 90, 100]);
  assert.deepEqual([program.asked.length, new Set(program.asked)], [31, new Set(["a"])]);
  assert.deepEqual(await look(), [100]);
  // A session younger than that is read from its start.
  assert.deepEqual(await since(history(5).client, [], read(() => true), { blocks: 30n })(), [1, 2, 3, 4, 5]);
});

test("if the session no longer knows the place in its history, the look starts over", async () => {
  let isDead = false;
  const getEvents = async ({ limit, cursor }: { limit: number; cursor?: string }) => {
    if (limit === 1) return { events: [], nextCursor: null, latestIndexedBlockHeight: 2n };
    if (cursor && isDead) throw Object.assign(new Error("Invalid cursor"), { context: { kind: "invalidCursor" } });
    if (cursor) throw new Error("busy");
    return { events: [{ event: 1 }], nextCursor: isDead ? null : "page 2", latestIndexedBlockHeight: 2n };
  };
  const look = since({ getEvents } as never, [], (event) => event as unknown as number, {});
  await assert.rejects(look(), /busy/);
  isDead = true;
  await assert.rejects(look(), /Invalid cursor/);
  assert.deepEqual(await look(), [1]);
});

test("a first look back starts over if the session let the block go that it had come to", async () => {
  let isGone = false;
  const getEvents = async ({ limit, cursor }: { limit: number; cursor?: string }) => {
    if (limit === 1) return { events: [], nextCursor: null, latestIndexedBlockHeight: 2n };
    if (cursor && isGone) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 2n } } } as never);
    if (cursor) throw new Error("busy");
    return { events: [{ event: 1 }], nextCursor: isGone ? null : "page 2", latestIndexedBlockHeight: 2n };
  };
  const look = since({ getEvents } as never, [], (event) => event as unknown as number, {});
  await assert.rejects(look(), /busy/);
  isGone = true;
  await assert.rejects(look(), (e) => oldestKept(e) === 2n);
  assert.deepEqual(await look(), [1]);
});

test("a place in the history that the session let go is named, and the look goes on from the oldest there is", async () => {
  let oldest = 0n;
  const getEvents = async ({ limit, start }: { limit: number; start?: { anchor: { blockHeight?: bigint } } }) => {
    if (limit === 1) return { events: [], nextCursor: null, latestIndexedBlockHeight: 900n };
    const from = start?.anchor.blockHeight ?? 0n;
    if (from < oldest) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: oldest } } } as never);
    return { events: [{ event: Number(from) }], nextCursor: null, latestIndexedBlockHeight: 900n };
  };
  const missed: bigint[][] = [];
  const look = since({ getEvents } as never, [], (event) => event as unknown as number, { after: 100n, gone: (...range) => void missed.push(range) });
  oldest = 500n;
  await assert.rejects(look(), (e) => oldestKept(e) === 500n);
  assert.deepEqual(missed, [[100n, 500n]]);
  assert.deepEqual(await look(), [500]);
});

test("a look that goes on from the oldest block there is ends at the newest, so nothing is said to be gone or given twice", async () => {
  let [oldest, latest] = [0n, 300n];
  const getEvents = async ({ limit, start }: { limit: number; start?: { anchor: { blockHeight?: bigint } } }) => {
    if (limit === 1) return { events: [], nextCursor: null, latestIndexedBlockHeight: latest };
    const from = start?.anchor.blockHeight ?? 0n;
    if (from < oldest) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: oldest } } } as never);
    return { events: [100n, 600n, 800n].filter((block) => block >= from).map((block) => ({ event: Number(block) })), nextCursor: null, latestIndexedBlockHeight: latest };
  };
  const missed: bigint[][] = [];
  const look = since({ getEvents: async (asked: never) => {
    const answer = getEvents(asked);
    // The session went on for long after it said how far it is.
    [oldest, latest] = [500n, 900n];
    return answer;
  } } as never, [], (event) => event as unknown as number, { after: 100n, gone: (...range) => void missed.push(range) });
  await assert.rejects(look(), (e) => oldestKept(e) === 500n);
  assert.deepEqual([await look(), look.upTo], [[600, 800], 899n]);
  assert.deepEqual([await look(), missed], [[], [[100n, 500n]]]);
});

test("what a look had read before the session let the rest go is given, and only the blocks after it are named as gone", async () => {
  let oldest = 0n;
  const getEvents = async ({ limit, start, cursor }: { limit: number; start?: { anchor: { blockHeight?: bigint } }; cursor?: string }) => {
    if (limit === 1) return { events: [], nextCursor: null, latestIndexedBlockHeight: 900n };
    const from = cursor ? 300n : start?.anchor.blockHeight ?? 0n;
    if (from < oldest) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: oldest } } } as never);
    if (from > 100n) return { events: [{ event: Number(from), blockHeight: from }], nextCursor: null, latestIndexedBlockHeight: 900n };
    // The rest goes while the first page is read.
    oldest = 500n;
    return { events: [{ event: 100, blockHeight: 100n }, { event: 200, blockHeight: 200n }], nextCursor: "page 2", latestIndexedBlockHeight: 900n };
  };
  const missed: bigint[][] = [];
  const look = since({ getEvents } as never, [], (event) => event as unknown as number, { after: 100n, gone: (...range) => void missed.push(range) });
  await assert.rejects(look(), (e) => oldestKept(e) === 500n);
  assert.deepEqual([await look(), missed], [[100, 200, 500], [[200n, 500n]]]);
});
