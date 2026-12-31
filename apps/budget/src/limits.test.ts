import assert from "node:assert/strict";
import { test } from "node:test";
import { ready } from "./limits.ts";
import { PRICE } from "./shop.ts";

/** One whose limit is `buys` purchases a minute, and is whole again so many milliseconds from the start. */
const program = (full_at: number, buys = 1) => ({ per_minute: BigInt(buys) * PRICE, full_at: BigInt(full_at) * 1_000_000n });

test("purchases are counted whole for each program, not from parts of several limits", () => {
  // Each paid its one purchase, 10 ms apart.
  const budget = { programs: [program(60_000), program(60_010)], left: 3n * PRICE };
  assert.deepEqual([36_000, 59_999, 60_000, 60_009, 60_010].map((now) => ready(budget, now)), [
    { count: 0, next: 24_000 }, { count: 0, next: 1 }, { count: 1, next: 10 }, { count: 1, next: 1 }, { count: 2, next: undefined },
  ]);
});

test("what is left caps the purchases of all together, and a stopped program makes none", () => {
  const last = { programs: [program(60_000), program(60_010)], left: PRICE };
  assert.deepEqual([36_000, 60_000, 60_010].map((now) => ready(last, now)), [{ count: 0, next: 24_000 }, { count: 1, next: undefined }, { count: 1, next: undefined }]);
  const stopped = { programs: [program(60_000, 0), program(60_010)], left: PRICE };
  assert.deepEqual([36_000, 60_000, 60_010].map((now) => ready(stopped, now)), [{ count: 0, next: 24_010 }, { count: 0, next: 10 }, { count: 1, next: undefined }]);
  assert.deepEqual(ready({ ...last, left: PRICE - 1n }, 60_010), { count: 0, next: undefined });
  assert.deepEqual(ready({ programs: [program(0, 0)], left: PRICE }, 60_010), { count: 0, next: undefined });
});

test("a limit comes back purchase by purchase, and what doesn't make a whole one is not counted", () => {
  // The contract rounds up what a purchase takes to come back, so seven of them take a few nanoseconds more than a minute.
  assert.deepEqual(ready({ programs: [program(0, 7)], left: 100n * PRICE }, 0), { count: 7, next: undefined });
  assert.deepEqual(ready({ programs: [program(60_000, 4)], left: 100n * PRICE }, 29_999), { count: 1, next: 1 });
  assert.deepEqual(ready({ programs: [program(60_000, 4)], left: 100n * PRICE }, 30_000), { count: 2, next: 15_000 });
  const half = { per_minute: PRICE + PRICE / 2n, full_at: 0n };
  assert.deepEqual(ready({ programs: [half, half], left: 100n * PRICE }, 0), { count: 2, next: undefined });
});
