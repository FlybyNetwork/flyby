// What waits for Stellar, as it is kept beside the session's file. Needs nothing running.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Queued } from "../src/stellar.ts";
import { fromText } from "../src/text.ts";
import type { Offer } from "../src/bridge.ts";
import { hasAll, type InFile, Waiting } from "../src/waiting.ts";

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-waiting-"));
  const table = join(dir, "payments.db");
  let waiting = new Waiting(table);
  let file: InFile = {};
  t.after(() => (waiting.close(), rmSync(dir, { recursive: true })));
  /** A save as far as it gets: the rows, then the file, then what is over. */
  const save = (bundles: Queued[], steps = 3, offers: Offer[] = []) => {
    const [text, beside] = waiting.write({ progress: { block: 5n } }, { bundles, offers });
    if (!steps) return text;
    const after = beside();
    if (steps > 1) file = fromText(text).progress;
    if (steps > 2) after();
    return text;
  };
  /** What a new start finds. */
  const start = (from = file) => open(from).bundles;
  const open = (from = file) => {
    waiting.close();
    waiting = new Waiting(table);
    file = from;
    assert(hasAll(table, file));
    return waiting.read(file);
  };
  return { dir, table, save, start, open, file: () => file };
}
const commit = (delegation: bigint, number = 1n): Queued =>
  ({ app: "a", commits: [{ key: Buffer.from([1]), delegation, number, state: Buffer.alloc(8, 7), release: true }], actions: [] });
const action = (delegation: bigint, number: bigint): Queued => ({ app: "a", commits: [], actions: [{ delegation, number, contract: "c", data: Buffer.from([2]) }] });

test("what waits comes back in its order, and the file only names it", (t) => {
  const { save, start, file } = world(t);
  const [a, b, c] = [commit(1n), commit(2n), action(1n, 4n)];
  save([a, b, c]);
  // Parts of the first went to the back, and a new one is in the middle.
  const order = [b, commit(3n), c, a];
  save(order);
  assert.deepEqual(start(), order);
  assert.equal(file().bundles, undefined);
  assert.equal(file().waiting!.length, 4);
});

test("wherever a crash comes in a save, the file finds what it names", (t) => {
  const { save, start } = world(t);
  const [old, other] = [commit(1n), action(1n, 4n)];
  // A newer commit takes the old one's place.
  const [before, after] = [[old, other], [commit(1n, 2n), other]];
  for (const [steps, found] of [before, before, after, after].entries()) {
    save(before);
    save(after, steps);
    const back = start();
    assert.deepEqual(back, found, `after ${steps} steps`);
    // It goes on from there.
    save([...back, commit(9n)]);
    assert.deepEqual(start(), [...found, commit(9n)]);
  }
});

test("a save that failed is made again, and one that a newer one replaced leaves nothing out", (t) => {
  const { save, start } = world(t);
  const [a, b] = [commit(1n), commit(2n)];
  save([a, b], 1);
  save([a, b], 1);
  // Named for a save that was never made.
  save([a, b, commit(3n)], 0);
  save([b]);
  save([a, b]);
  assert.deepEqual(start(), [a, b]);
});

test("a folder from an earlier version goes on, also after it had one of these", (t) => {
  const { save, start, file } = world(t);
  const [a, b] = [commit(1n), commit(2n)];
  save([a]);
  assert.deepEqual(start({ bundles: [b] }), [b]);
  save([b]);
  assert.deepEqual([file().waiting!.length, start()], [1, [b]]);
});

const offer = (arrival: bigint): Offer => ({ arrival, app: "a", engineApp: Buffer.alloc(32), key: Buffer.from([1]), state: Buffer.alloc(4096, 1), data: Buffer.alloc(0) });

test("records that wait for their apps are named by the file too, and a save costs little with 100,000 of them", (t) => {
  const { save, open, file, dir } = world(t);
  const offers = Array.from({ length: 100_000 }, (_, i) => offer(BigInt(i)));
  save([commit(1n)], 3, offers);
  const from = performance.now();
  const text = save([commit(2n)], 3, [...offers.slice(1), offer(100_000n)])!;
  t.diagnostic(`${Math.round(performance.now() - from)} ms and ${text.length} characters`);
  assert(text.length < 800_000, `${text.length}`);
  assert(!hasAll(join(dir, "none.db"), file()));
  const { bundles, offers: back } = open();
  assert.deepEqual([bundles, back.length, back[0], back.at(-1)], [[commit(2n)], 100_000, offer(1n), offer(100_000n)]);
  // As an earlier version wrote them.
  assert.deepEqual(open({ bundles: [], offers: [offer(7n)] }), { bundles: [], offers: [offer(7n)] });
});

test("a row's number is never used again, so an older file doesn't name something newer", (t) => {
  const { save, start, table, file } = world(t);
  save([commit(1n)]);
  const old = file();
  save([]);
  start();
  save([commit(2n)]);
  assert.notDeepEqual(file().waiting, old.waiting);
  save([commit(3n)]);
  assert(!hasAll(table, old));
});

test("copies of the file and the table from two moments are not taken for whole", (t) => {
  const { dir, table, save, file } = world(t);
  save([commit(1n)]);
  const copy = join(dir, "copy.db");
  cpSync(table, copy);
  assert(hasAll(copy, file()));
  save([commit(1n), commit(2n)]);
  assert(!hasAll(copy, file()));
  assert(!hasAll(join(dir, "none.db"), file()));
  assert(hasAll(join(dir, "none.db"), {}));
});
