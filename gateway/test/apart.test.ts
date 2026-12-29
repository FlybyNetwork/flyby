// Waiting commits that have no room in the file which is rewritten each time. Needs nothing running.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Apart } from "../src/apart.ts";
import type { Queued } from "../src/stellar.ts";

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-apart-"));
  let apart = new Apart(join(dir, "payments.db"));
  t.after(() => (apart.close(), rmSync(dir, { recursive: true })));
  const commit = (delegation: bigint, number = 1n): Queued =>
    ({ app: "a", commits: [{ key: Buffer.from([1]), delegation, number, state: Buffer.alloc(8, 7), release: true }], actions: [] });
  /** What is there after a crash, if the file has these. */
  const after = (...others: Queued[]) => {
    apart.close();
    apart = new Apart(join(dir, "payments.db"));
    return apart.all(others);
  };
  return { commit, after, keep: (...bundles: Queued[]) => apart.keep(bundles) };
}

test("commits come back as they were, and those that are over go once the file is written", (t) => {
  const { commit, after, keep } = world(t);
  const [one, two] = [commit(1n), commit(2n)];
  keep(one, two);
  keep(two);
  assert.deepEqual(after(), [one, two]);
  keep(two)();
  assert.deepEqual(after(), [two]);
});

test("a commit that goes into the file is still here until the file is written, and can come back", (t) => {
  const { commit, after, keep } = world(t);
  const one = commit(1n);
  keep(one)();
  keep();
  assert.deepEqual(after(), [one]);
  keep()();
  assert.deepEqual(after(), []);
  keep(one)();
  assert.deepEqual(after(), [one]);
});

test("a commit is not brought back behind the same or a newer one of its record", (t) => {
  const { commit, after, keep } = world(t);
  const both = { ...commit(1n, 2n), commits: [commit(1n, 2n), commit(3n, 5n)].flatMap((b) => b.commits) };
  keep(commit(1n), both, commit(2n))();
  assert.deepEqual(after(commit(1n, 2n), commit(2n)), [{ ...both, commits: commit(3n, 5n).commits }]);
  // The record's later ones still are.
  assert.deepEqual(after(commit(1n)), [both, commit(2n)]);
});
