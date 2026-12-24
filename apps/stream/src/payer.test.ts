import assert from "node:assert/strict";
import { test } from "node:test";
import { earned, needed } from "./payer.ts";
import type { stream as types } from "./stream.ts";

const at = (seconds: number) => BigInt(seconds) * 1_000_000_000n;
const stream = { per_second: 5n, since: at(100), ends: at(160), left: 200n, owed: 3n, paid: 10n } as types.v0_1.Stream;

test("a page counts on from the contract's last sum", () => {
  assert.equal(earned(stream, 99_000), 13n);
  assert.equal(earned(stream, 100_000), 13n);
  assert.equal(earned(stream, 102_500), 25n);
  // Not past what is there, nor past the end.
  assert.equal(earned(stream, 150_000), 213n);
  assert.equal(earned({ ...stream, left: 1000n }, 500_000), 313n);
});

test("money added later still covers the signed rate until the end", () => {
  assert.equal(needed(stream, 100_000), 300n);
  assert.equal(needed(stream, 129_500), 155n);
  assert.equal(needed(stream, 170_000), 5n);
});
