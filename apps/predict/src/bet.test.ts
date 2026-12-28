import assert from "node:assert/strict";
import { test } from "node:test";
import { due } from "./bet.ts";

test("a stake on an old round pays what that contract pays", () => {
  const closed = (outcome: bigint, up: bigint, down: bigint) => ({ outcome, up, down }) as Parameters<typeof due>[0];
  assert.equal(due(closed(0n, 900n, 1n), [900n, 0n]), 901n);
  assert.equal(due(closed(1n, 900n, 1n), [900n, 0n]), 899n);
  assert.equal(due(closed(1n, 900n, 1n), [0n, 1n]), 2n);
  assert.equal(due(closed(0n, 900n, 1n), [0n, 1n]), 0n);
  assert.equal(due(closed(2n, 900n, 0n), [900n, 0n]), 900n);
});
