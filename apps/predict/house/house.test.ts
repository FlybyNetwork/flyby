import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { MOST, reply } from "./house.ts";

const NONE = [0n, 0n] as const;

test("it takes the empty side with as much as the other has, once", () => {
  assert.deepEqual(reply([5n * TOKEN, 0n], NONE, MOST), { up: false, amount: 5n * TOKEN });
  assert.deepEqual(reply([0n, 7n * TOKEN], NONE, MOST), { up: true, amount: 7n * TOKEN });
  // Its own stake may be the only one read so far.
  assert.equal(reply([0n, 5n], [0n, 5n], MOST), undefined);
  assert.equal(reply([9n, 5n], [0n, 5n], MOST), undefined);
});

test("it stays out of an empty round and one with two sides, and stakes no more than its most or than it has", () => {
  assert.equal(reply(NONE, NONE, MOST), undefined);
  assert.equal(reply([5n, 1n], NONE, MOST), undefined);
  assert.equal(reply([1000n * TOKEN, 0n], NONE, 1000n * TOKEN)!.amount, MOST);
  assert.equal(reply([1000n * TOKEN, 0n], NONE, 3n * TOKEN)!.amount, 3n * TOKEN);
  // The contract takes no less than a tenth.
  assert.equal(reply([1000n * TOKEN, 0n], NONE, 0n), undefined);
});
