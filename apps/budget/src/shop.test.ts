import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { address } from "../../pretend.ts";
import { budget } from "./budget.ts";
import { newest, PRICE, Shop } from "./shop.ts";
import { since } from "./since.ts";

const { PayEvent } = budget.v0_1;
type Paid = [block: bigint, budget: bigint, order: bigint, amount?: bigint];

/** A session with these payments, which counts how many blocks of history were asked for. */
function shop(payments: Paid[]) {
  const session = { height: 1000n, blocks: 0n };
  mock.method(PayEvent, "decode", ([, budget, order, amount = PRICE]: Paid) => ({ topics: { budget }, fields: { order, amount } }));
  const getEvents = async ({ start, limit = 100 }: { start: { order: string; anchor: { blockHeight?: bigint } }; limit?: number }) => {
    const from = start.anchor.blockHeight ?? 0n;
    if (limit > 1) session.blocks += session.height - from;
    const found = payments.filter(([block]) => block >= from && block <= session.height);
    if (start.order === "descending") found.reverse();
    return {
      events: found.slice(0, limit).map((event) => ({ event, blockHeight: event[0] })),
      nextCursor: null,
      latestIndexedBlockHeight: session.height,
    };
  };
  const made = new Shop({ client: { getEvents } } as unknown as Flyby, toBase58(address(1)), address(2), 8);
  return { session, shop: made, take: () => made.take().map(({ budget, order }) => `${budget}/${order}`) };
}

test("two budgets may use the same order number, and each payment is answered once", async () => {
  const { shop: at, take } = shop([[5n, 1n, 1n], [6n, 2n, 1n], [6n, 2n, 1n], [7n, 2n, 2n, PRICE - 1n]]);
  await at.look();
  assert.deepEqual(take(), ["1/1", "2/1"]);
  await at.look();
  assert.deepEqual(take(), []);
});

test("a shop that starts again answers only the newest few, as it kept the price of no others", async () => {
  const payments = Array.from({ length: 30 }, (_, i): Paid => [BigInt(i), 1n, BigInt(i)]);
  const { shop: at, take } = shop(payments);
  await at.look();
  assert.deepEqual(take(), payments.slice(-8).map(([, budget, order]) => `${budget}/${order}`));
});

test("the history is read once, also by a shop that was never paid", async () => {
  const payments: Paid[] = [];
  const { session, shop: at, take } = shop(payments);
  await at.look();
  assert.equal(session.blocks, 1000n);
  session.height = 1010n;
  // One in the last block that was read already, and one after it.
  payments.push([1000n, 1n, 1n], [1005n, 1n, 2n]);
  await at.look();
  assert.equal(session.blocks, 1010n);
  assert.deepEqual(take(), ["1/1", "1/2"]);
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

test("what is shown keeps the price it was bought at, however often the page is opened again and whatever the numbers are", () => {
  // Those of the page's own program are the time, and another's may start at one again.
  const orders = [...Array.from({ length: 20 }, (_, i) => `1/${1_800_000_000_000 + i}`), ...Array.from({ length: 20 }, (_, i) => `2/${i + 1}`)];
  let answers: Record<string, string> = {};
  for (const order of orders) answers = newest({ ...answers, [order]: "bought" }, 16);
  // A page opened again is given the last eight, and answers those it has forgotten at the price of now.
  for (const price of ["second", "third"]) {
    answers = JSON.parse(JSON.stringify(answers));
    for (const order of orders.slice(-8)) answers[order] ??= price;
    answers = newest(answers, 16);
  }
  assert.deepEqual(Object.keys(answers), orders.slice(-16));
  assert.deepEqual([...new Set(Object.values(answers))], ["bought"]);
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
