import assert from "node:assert/strict";
import { test } from "node:test";
import { all, Buyer } from "./buyer.ts";
import type { Sold } from "./shop.ts";

const sold = (...seconds: number[]): Sold => ({
  first: Math.min(...seconds), last: Math.max(...seconds), low: 100, high: 102.5, count: seconds.length, paid: "0", block: "0",
  bought: seconds.map((second, i) => ({ order: String(i + 1), second, low: 100 + i, high: 100 + i })),
});

test("a program gets the shop's answer to each order once, and in the end all that it bought", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let [has, asked]: [Sold | undefined, number] = [undefined, 0];
  const buyer = new Buyer(async () => (asked++, has), (text) => said.push(text));
  await buyer.look();
  assert.equal(asked, 0);
  buyer.paid(7n, 1n);
  buyer.paid(7n, 2n);
  await buyer.look();
  assert.deepEqual(said, []);
  has = sold(60, 59);
  await buyer.look();
  assert.deepEqual(said.splice(0), ["Budget 7: got 00:01:00 UTC, $100.00, for order 1", "Budget 7: got 00:00:59 UTC, $101.00, for order 2"]);
  await buyer.look();
  assert.deepEqual([said, asked], [[], 2], "nothing is asked for while all is there");
  buyer.done(7n);
  await buyer.look();
  await buyer.look();
  assert.deepEqual(said, ["Budget 7: all it bought is Bitcoin's price in 2 seconds between 00:00:59 and 00:01:00 UTC, from $100.00 to $102.50"]);
});

test("a shop that never answers is waited for a while, and that is said", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  const buyer = new Buyer(async () => undefined, (text) => said.push(text));
  buyer.paid(7n, 1n);
  buyer.done(7n);
  await buyer.look();
  assert.deepEqual(said, []);
  t.mock.timers.tick(16_000);
  await buyer.look();
  assert.deepEqual(said, ["Budget 7: no answer from the shop to 1 of its orders"]);
});

test("a single second is told as one", () => {
  assert.equal(all({ ...sold(60), high: 100 }), "1 second, 00:01:00 UTC, $100.00");
});
