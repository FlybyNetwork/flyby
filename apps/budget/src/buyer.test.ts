import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { all, Buyer } from "./buyer.ts";
import { MOST_OPEN, PRICE, type Sign, type Sold } from "./shop.ts";

const sold = (...seconds: number[]): Sold => ({
  first: Math.min(...seconds), last: Math.max(...seconds), low: 100, high: 102.5, count: seconds.length, paid: "0", block: "0",
  bought: seconds.map((second, i) => ({ by: "me", order: String(i + 1), second, low: 100 + i, high: 100 + i })),
});

const pay = (buyer: Buyer, budget: bigint, order: bigint) => {
  buyer.paying(budget, order);
  buyer.sent(budget, order, true);
};

test("a program gets the shop's answer to each order once, and in the end all that it bought", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let [has, asked]: [Sold | undefined, number] = [undefined, 0];
  const buyer = new Buyer("me", async () => (asked++, has), async () => undefined, async () => undefined, (text) => said.push(text));
  await buyer.look();
  assert.equal(asked, 0);
  said.length = 0;
  pay(buyer, 7n, 1n);
  pay(buyer, 7n, 2n);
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
  const buyer = new Buyer("me", async () => undefined, async () => undefined, async () => undefined, (text) => said.push(text));
  pay(buyer, 7n, 1n);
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
  const buyer = new Buyer("me", async () => has, async () => sign, async () => undefined, (text) => said.push(text));
  buyer.found(7n, "shop", 0n);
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
    pay(buyer, 7n, order);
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
  const buyer = new Buyer("me", async () => undefined, async () => ({ app: "", address: "shop", at: Date.now() }), async () => undefined, (text) => said.push(text));
  buyer.found(7n, "shop", 0n);
  const lines: [number, string][] = [];
  for (let second = 0; second < 60; second++) {
    await buyer.look();
    lines.push(...said.splice(0).map((text) => [second, text] as [number, string]));
    if (second % 2 === 0 && buyer.may(7n)) pay(buyer, 7n, BigInt(second));
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(lines, [
    [0, "The shop is open."], [16, "Budget 7: no answer from the shop to 8 of its orders"],
    [19, "Budget 7: no answer from the shop to 10 of its orders. Your program pays nothing more until they come"],
  ]);
});

/** The shop's file once it has answered these orders. */
const answers = (...orders: number[]): Sold => ({ ...sold(...orders.map((_, i) => 60 + i)), paid: String(PRICE * BigInt(orders.length)), bought: orders.map((order, i) => ({ by: "me", order: String(order), second: 60 + i, low: 100, high: 100 })) });

test("the answer to a payment that nobody confirmed is told too, and one that never landed is not waited for", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let [has, spent, asked]: [Sold | undefined, bigint, number] = [undefined, 0n, 0];
  const buyer = new Buyer("me", async () => has, async () => ({ app: "", address: "shop", at: Date.now() }), async () => (asked++, spent), (text) => said.push(text));
  buyer.found(7n, "shop", 0n);
  await buyer.look();
  said.length = 0;
  for (let order = 1n; order <= MOST_OPEN; order++) {
    buyer.paying(7n, order);
    buyer.sent(7n, order, order === 2n ? false : undefined);
  }
  assert.equal(buyer.may(7n), true, "one was refused");
  buyer.paying(7n, 11n);
  buyer.sent(7n, 11n, undefined);
  assert.equal(buyer.may(7n), false, "each of the others may have been paid");
  // Three of them were. The shop has answered one, and then all.
  spent = 3n * PRICE;
  has = answers(1);
  await buyer.look();
  assert.deepEqual([said.splice(0), buyer.may(7n), asked], [["Budget 7: got 00:01:00 UTC, $100.00, for order 1"], true, 0]);
  t.mock.timers.tick(6000);
  await buyer.look();
  assert.deepEqual([said.splice(0), buyer.may(7n)], [[], true]);
  has = answers(1, 5, 11);
  await buyer.look();
  assert.equal(said.splice(0).length, 2);
  t.mock.timers.tick(20_000);
  await buyer.look();
  assert.deepEqual([said, asked], [[], 2], "nothing is waited for any more");
});

/** A program whose payments all went without an answer, of a budget that others pay from too. */
async function unanswered(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const now = { spent: 0n, paid: 0n };
  const buyer = new Buyer("me", async () => ({ ...answers(), paid: String(now.paid) }), async () => ({ app: "", address: "shop", at: Date.now() }), async () => now.spent, () => {});
  buyer.found(7n, "shop", 0n);
  await buyer.look();
  for (let order = 1n; order <= MOST_OPEN; order++) {
    buyer.paying(7n, order);
    buyer.sent(7n, order, undefined);
  }
  return { buyer, now };
}

test("payments that never landed are not waited for while the budget's other programs go on paying", async (t) => {
  const { buyer, now } = await unanswered(t);
  const may: boolean[] = [];
  for (let second = 1; second <= 10; second++) {
    // The shop is always one payment behind.
    now.spent += 5n * PRICE;
    now.paid = now.spent - PRICE;
    t.mock.timers.tick(1000);
    await buyer.look();
    may.push(buyer.may(7n));
  }
  assert.deepEqual(may, [false, false, false, false, false, false, true, true, true, true]);
});

test("a payment that may have landed is waited for until the shop has answered all that was spent by then", async (t) => {
  const { buyer, now } = await unanswered(t);
  now.spent = 20n * PRICE;
  t.mock.timers.tick(6000);
  const may = async (spent: bigint, paid: bigint) => {
    [now.spent, now.paid] = [spent * PRICE, paid * PRICE];
    t.mock.timers.tick(1000);
    await buyer.look();
    return buyer.may(7n);
  };
  assert.deepEqual([await may(20n, 10n), await may(30n, 19n), await may(40n, 20n)], [false, false, true]);
});

test("payments that never landed are not waited for after the session lost what was spent", async (t) => {
  const { buyer, now } = await unanswered(t);
  [now.spent, now.paid] = [20n * PRICE, 10n * PRICE];
  t.mock.timers.tick(6000);
  await buyer.look();
  assert.equal(buyer.may(7n), false);
  now.spent = 10n * PRICE;
  await buyer.look();
  assert.equal(buyer.may(7n), true);
});

test("a budget that gets more once it has run out is not told of as done", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let has: Sold | undefined;
  const buyer = new Buyer("me", async () => has, async () => undefined, async () => undefined, (text) => said.push(text));
  pay(buyer, 7n, 1n);
  buyer.done(7n);
  pay(buyer, 7n, 2n);
  has = answers(1, 2);
  await buyer.look();
  assert.deepEqual(said.splice(0).slice(1).map((line) => line.slice(-7)), ["order 1", "order 2"]);
  buyer.done(7n);
  await buyer.look();
  assert.match(said.join(), /^Budget 7: all it bought is Bitcoin's price in 2 seconds/);
});

test("a program that was started again pays no more until the shop has answered what came before", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let has: Sold | undefined;
  const buyer = new Buyer("me", async () => has, async () => ({ app: "", address: "shop", at: Date.now() }), async () => undefined, (text) => said.push(text));
  const spent = BigInt(MOST_OPEN + 2) * PRICE;
  buyer.found(7n, "shop", spent);
  await buyer.look();
  assert.equal(buyer.may(7n), false);
  said.length = 0;
  t.mock.timers.tick(61_000);
  await buyer.look();
  assert.deepEqual(said.splice(0).filter((line) => line.startsWith("Budget")), [`Budget 7: no answer from the shop to ${MOST_OPEN + 2} of its orders. Your program pays nothing more until they come`]);
  // All but nine.
  has = { ...answers(1), paid: String(3n * PRICE) };
  await buyer.look();
  assert.equal(buyer.may(7n), true);
  pay(buyer, 7n, 100n);
  assert.equal(buyer.may(7n), false, "those before and the new one");
  has = { ...answers(100), paid: String(spent + PRICE) };
  await buyer.look();
  for (let order = 101n; order < 100n + BigInt(MOST_OPEN); order++) pay(buyer, 7n, order);
  assert.equal(buyer.may(7n), true, "none of those before is missing");
});

test("more money in a budget is not for a shop that has not answered what it was paid", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const buyer = new Buyer("me", async () => undefined, async () => ({ app: "", address: "shop", at: Date.now() }), async () => undefined, () => {});
  const spent = BigInt(MOST_OPEN) * PRICE;
  for (const wait of [1000, 20_000]) {
    buyer.found(7n, "shop", 0n);
    for (let order = 1n; order <= MOST_OPEN; order++) pay(buyer, 7n, order);
    buyer.done(7n);
    t.mock.timers.tick(wait);
    await buyer.look();
    buyer.found(7n, "shop", spent);
    t.mock.timers.tick(20_000);
    await buyer.look();
    assert.equal(buyer.may(7n), false, `after ${wait} ms`);
  }
});

test("a shop that can't be asked any more is closed after a while, and its missing answers are told", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const said: string[] = [];
  let [isGone, at]: [boolean, number] = [false, Date.now()];
  const read = async <T>(value: T) => { if (isGone) throw new Error("refused"); return value; };
  const buyer = new Buyer("me", () => read(undefined), () => read({ app: "", address: "shop", at }), () => read(0n), (text) => said.push(text));
  buyer.found(7n, "shop", 0n);
  await buyer.look();
  pay(buyer, 7n, 1n);
  pay(buyer, 8n, 1n);
  buyer.done(8n);
  assert.deepEqual([said.splice(0), buyer.may(7n)], [["The shop is open."], true]);
  isGone = true;
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(10_000);
    await assert.rejects(buyer.look(), /refused/);
  }
  assert.equal(buyer.may(7n), false);
  assert.deepEqual(said.splice(0), [
    "Budget 7: no answer from the shop to 1 of its orders", "Budget 8: no answer from the shop to 1 of its orders",
    "The shop is closed right now. Your program pays nothing until it's back.",
  ]);
  buyer.found(9n, "shop", 0n);
  assert.equal(buyer.may(9n), false, "a budget that comes now");
  // One that starts says 0 before it answers.
  [isGone, at] = [false, 0];
  t.mock.timers.tick(10_000);
  await buyer.look();
  assert.deepEqual([said.splice(0), buyer.may(7n)], [[], false]);
  t.mock.timers.tick(10_000);
  at = Date.now();
  await buyer.look();
  assert.deepEqual([said, buyer.may(7n)], [["The shop is open."], true]);
});

test("the answers to a budget's other programs are not taken for its own, also with the same numbers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const said: string[] = [];
  let has = answers(1);
  has.bought[0]!.by = "another";
  const buyer = new Buyer("me", async () => has, async () => undefined, async () => undefined, (text) => said.push(text));
  pay(buyer, 7n, 1n);
  await buyer.look();
  assert.deepEqual(said.splice(0), ["The shop is closed right now. Your program pays nothing until it's back."]);
  has = { ...answers(1, 1), bought: [...has.bought, ...answers(1).bought] };
  await buyer.look();
  assert.deepEqual(said, ["Budget 7: got 00:01:00 UTC, $100.00, for order 1"]);
});
