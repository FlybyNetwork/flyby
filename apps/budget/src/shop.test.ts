import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { address } from "../../pretend.ts";
import { budget } from "./budget.ts";
import { newest, PRICE, Shop } from "./shop.ts";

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
  const made = new Shop({ client: { getEvents } } as unknown as Flyby, toBase58(address(1)), address(2));
  return { session, shop: made, take: () => made.take().map(({ budget, order }) => `${budget}/${order}`) };
}

test("two budgets may use the same order number, and each payment is answered once", async () => {
  const { shop: at, take } = shop([[5n, 1n, 1n], [6n, 2n, 1n], [6n, 2n, 1n], [7n, 2n, 2n, PRICE - 1n]]);
  await at.look(8);
  assert.deepEqual(take(), ["1/1", "2/1"]);
  await at.look(8);
  assert.deepEqual(take(), []);
});

test("a shop that starts again answers only the newest few, as it kept the price of no others", async () => {
  const payments = Array.from({ length: 30 }, (_, i): Paid => [BigInt(i), 1n, BigInt(i)]);
  const { shop: at, take } = shop(payments);
  await at.look(8);
  assert.deepEqual(take(), payments.slice(-8).map(([, budget, order]) => `${budget}/${order}`));
});

test("the history is read once, also by a shop that was never paid", async () => {
  const payments: Paid[] = [];
  const { session, shop: at, take } = shop(payments);
  await at.look(8);
  assert.equal(session.blocks, 1000n);
  session.height = 1010n;
  // One in the last block that was read already, and one after it.
  payments.push([1000n, 1n, 1n], [1005n, 1n, 2n]);
  await at.look(8);
  assert.equal(session.blocks, 1010n);
  assert.deepEqual(take(), ["1/1", "1/2"]);
});

test("what is shown keeps the price it was bought at, however often the page is opened again", () => {
  const orders = Array.from({ length: 40 }, (_, i) => `${i < 20 ? 2 : 1}/${1000 + i}`);
  let kept: Record<string, string> = {};
  // A page opened again is given old orders too, and answers those it has forgotten at the price of now.
  for (const price of ["bought", "second", "third"]) {
    const answers = { ...kept };
    for (const order of orders) {
      answers[order] ??= price;
      kept = newest(answers, 16);
    }
  }
  assert.deepEqual(Object.keys(kept), orders.slice(-16));
  assert.deepEqual([...new Set(Object.values(kept))], ["bought"]);
});
