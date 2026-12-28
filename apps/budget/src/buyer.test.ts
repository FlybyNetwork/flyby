import assert from "node:assert/strict";
import { test } from "node:test";
import { all, Buyer } from "./buyer.ts";
import { MOST_OPEN, type Sign, type Sold } from "./shop.ts";

const sold = (...seconds: number[]): Sold => ({
  first: Math.min(...seconds), last: Math.max(...seconds), low: 100, high: 102.5, count: seconds.length, paid: "0", block: "0",
  bought: seconds.map((second, i) => ({ order: String(i + 1), second, low: 100 + i, high: 100 + i })),
});

test("a program gets the shop's answer to each order once, and in the end all that it bought", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let [has, asked]: [Sold | undefined, number] = [undefined, 0];
  const buyer = new Buyer(async () => (asked++, has), async () => undefined, (text) => said.push(text));
  await buyer.look();
  assert.equal(asked, 0);
  said.length = 0;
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
  const buyer = new Buyer(async () => undefined, async () => undefined, (text) => said.push(text));
  buyer.paid(7n, 1n);
  buyer.done(7n);
  await buyer.look();
  said.length = 0;
  t.mock.timers.tick(16_000);
  await buyer.look();
  assert.deepEqual(said, ["Budget 7: no answer from the shop to 1 of its orders"]);
});

test("a single second is told as one", () => {
  assert.equal(all({ ...sold(60), high: 100 }), "1 second, 00:01:00 UTC, $100.00");
});

test("it may pay only while the shop is there and has answered all but a few, and only the shop that is there", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const said: string[] = [];
  let [sign, has]: [Sign | undefined, Sold | undefined] = [undefined, undefined];
  const buyer = new Buyer(async () => has, async () => sign, (text) => said.push(text));
  buyer.found(7n, "shop");
  assert.equal(buyer.may(7n), false);
  // The clock there is an hour behind, so only the next sign of life tells.
  const signs = async (at: number, address = "shop") => {
    sign = { app: "", address, at };
    t.mock.timers.tick(5000);
    await buyer.look();
    return buyer.may(7n);
  };
  assert.deepEqual([await signs(-2_600_000), await signs(-2_600_000), await signs(-2_590_000)], [false, false, true]);
  for (let order = 1n; order <= MOST_OPEN; order++) {
    assert.equal(buyer.may(7n), true);
    buyer.paid(7n, order);
  }
  assert.equal(buyer.may(7n), false);
  t.mock.timers.tick(16_000);
  await buyer.look();
  await buyer.look();
  assert.deepEqual(said.splice(0), [
    "The shop is closed right now. Your program pays nothing until it's back.", "The shop is open.",
    "Budget 7: no answer from the shop to 10 of its orders. Your program pays nothing more until they come",
  ]);
  has = sold(60, 59);
  await buyer.look();
  assert.deepEqual([said.splice(0).length, buyer.may(7n)], [2, true]);
  t.mock.timers.tick(45_000);
  await buyer.look();
  assert.deepEqual([buyer.may(7n), said.splice(0)], [false, [
    "The shop is closed right now. Your program pays nothing until it's back.",
    "Budget 7: no answer from the shop to 8 of its orders",
  ]]);
  assert.equal(await signs(1_000_000, "another"), false);
  assert.deepEqual(said, ["The shop is open.", "Budget 7 pays a shop that isn't there any more, so your program pays nothing from it"]);
});

test("payments that go on don't keep it from saying that the answers are missing, and that it has stopped", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  const buyer = new Buyer(async () => undefined, async () => ({ app: "", address: "shop", at: Date.now() }), (text) => said.push(text));
  buyer.found(7n, "shop");
  const lines: [number, string][] = [];
  for (let second = 0; second < 60; second++) {
    await buyer.look();
    lines.push(...said.splice(0).map((text) => [second, text] as [number, string]));
    if (second % 2 === 0 && buyer.may(7n)) buyer.paid(7n, BigInt(second));
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(lines, [
    [0, "The shop is open."], [16, "Budget 7: no answer from the shop to 8 of its orders"],
    [19, "Budget 7: no answer from the shop to 10 of its orders. Your program pays nothing more until they come"],
  ]);
});
