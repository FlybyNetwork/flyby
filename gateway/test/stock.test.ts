import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startStock } from "../src/stock.ts";

test("a failed read does not leave the faucet empty, and one order is made at a time", async (t) => {
  let reads = 0;
  let held = 0n;
  let orders = 0;
  const errors: unknown[] = [];
  const stock = startStock({
    held: async () => {
      if (!reads++) throw new Error("a block landed meanwhile");
      return held;
    },
    order: async () => {
      orders++;
      setTimeout(() => (held = 100n), 60);
    },
    low: 50n,
    roundMs: 5,
    lostMs: 2000,
    onError: (e) => errors.push(e),
  });
  t.after(stock.stop);
  await stock.ready();
  assert.equal(held, 100n);
  assert.equal(orders, 1);
  assert.equal(errors.length, 1);
  held = 10n;
  await sleep(50);
  assert.equal(orders, 1, "the last order may still be on its way");
});

test("an order that never arrives is made again", async (t) => {
  let orders = 0;
  const stock = startStock({
    held: async () => (orders > 1 ? 100n : 0n),
    order: async () => {
      if (!orders++) throw new Error("no answer");
    },
    low: 50n,
    roundMs: 5,
    lostMs: 100,
    onError: () => {},
  });
  t.after(stock.stop);
  await sleep(200);
  assert.equal(orders, 2);
});

test("an order that Stellar was too busy for is made again soon, and one that may still arrive is not", async (t) => {
  const orders = async (why: string) => {
    let made = 0;
    const stock = startStock({
      held: async () => 0n,
      order: async () => {
        made++;
        throw new Error(why);
      },
      low: 50n,
      roundMs: 5,
      busyMs: 20,
      lostMs: 60_000,
      onError: () => {},
    });
    t.after(stock.stop);
    await sleep(200);
    return made;
  };
  assert((await orders('Sending the transaction to the network failed!\n{ "status": "TRY_AGAIN_LATER" }')) > 2);
  assert.equal(await orders("no answer"), 1);
});
