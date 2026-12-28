import assert from "node:assert/strict";
import { test } from "node:test";
import { spend } from "./host.ts";

test("the hourly limit holds over a new start of the host, and what was refused does not count", () => {
  const saved = {};
  assert.ok(spend(saved, "given", 40n, 100n, 0));
  spend(saved, "given", 50n, 100n, 1000)!();
  assert.ok(spend(saved, "given", 60n, 100n, 2000));
  const again = JSON.parse(JSON.stringify(saved));
  assert.equal(spend(again, "given", 1n, 100n, 3000), undefined);
  assert.ok(spend(again, "pocketed", 100n, 100n, 3000), "each has its own");
  assert.ok(spend(again, "given", 40n, 100n, 3_600_000), "the first is an hour old");
});
