import assert from "node:assert/strict";
import { test } from "node:test";
import { type Kept, Life } from "./life.ts";
import { STILL } from "./rules.ts";

const kept: Kept = { life: 4, call: 90, wish: { aim: { x: 5, y: 6 }, splits: 2, shots: 7, leaves: true } };

test("a page opened anew goes on where the last one stopped, and still leaves", async () => {
  const life = new Life();
  assert.ok(await life.take({ seat: 3, life: 4 }, async () => kept));
  assert.deepEqual([life.call, life.wish], [90, kept.wish]);
});

test("whoever put the stake in here begins at nothing, without asking", async () => {
  const life = new Life();
  life.isNew = true;
  life.wish = { ...STILL, aim: { x: 1, y: 2 } };
  assert.ok(await life.take({ seat: 3, life: 4 }, () => assert.fail("asked")));
  assert.deepEqual([life.call, life.wish], [0, { ...STILL, aim: { x: 1, y: 2 } }]);
});

test("an answer about another life is not taken, and a failed one can be asked again", async () => {
  const life = new Life();
  assert.equal(await life.take({ seat: 3, life: 5 }, async () => kept), false);
  await assert.rejects(life.take({ seat: 3, life: 4 }, () => Promise.reject(new Error("no answer"))));
  assert.equal(life.held, undefined);
  assert.ok(await life.take({ seat: 3, life: 4 }, async () => kept));
});

test("a life that ended while nobody heard is known by its seat", async () => {
  const life = new Life(), sitters: ({ life: number } | undefined)[] = [undefined, undefined, undefined, { life: 4 }];
  assert.equal(life.isGone([]), false, "nobody played");
  await life.take({ seat: 3, life: 4 }, async () => kept);
  assert.equal(life.isGone(sitters), false);
  assert.ok(life.isGone([]), "the seat is empty");
  sitters[3] = { life: 5 };
  assert.ok(life.isGone(sitters), "somebody else sits there");
  life.end();
  assert.deepEqual([life.held, life.wish.leaves, life.wish.splits], [undefined, false, 0]);
});

test("a stake that waits is a life too, and its end is known by its seat", () => {
  const life = new Life();
  life.sits = { seat: 2, life: 1 };
  assert.equal(life.isGone([undefined, undefined, { life: 1 }]), false);
  assert.ok(life.isGone([]));
  life.end();
  assert.equal(life.isGone([]), false);
});
