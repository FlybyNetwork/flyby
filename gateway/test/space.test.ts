import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesOf, roomIn, shortOf, usedOf } from "../src/space.ts";

/** As Linux writes it, shortened. */
const smaps = `73b0b8800000-73b104800000 rw-p 00000000 00:00 0
Size:            1245184 kB
KernelPageSize:        4 kB
Rss:                 276 kB
Pss:                 276 kB
73b219400000-73b419400000 rw-p 00000000 00:00 0
Size:            8388608 kB
KernelPageSize:        4 kB
Rss:               30304 kB
Pss:               30304 kB
73b500000000-73b500001000 rw-p 00000000 00:00 0
Size:                  4 kB
Rss:                   4 kB
`;

test("the engine's memory is the mapping of the size it was given", () => {
  assert.equal(usedOf(smaps, 8 * 1024 ** 3), 30304 * 1024);
  assert.equal(usedOf(smaps, 4 * 1024 ** 3), undefined);
  assert.equal(usedOf(smaps.replace("Pss:               30304 kB\n", "Pss:               30304 kB\nSwap:               1000 kB\n"), 8 * 1024 ** 3), 31304 * 1024);
  assert.equal(usedOf(smaps + smaps.replace("30304 kB", "44 kB"), 8 * 1024 ** 3), 30304 * 1024);
});

test("without an engine to look at, a session still tells what is left on its disk", async () => {
  const { freeGb, memory } = await roomIn(import.meta.dirname);
  assert(freeGb >= 0);
  assert.equal(memory, undefined);
});

test("a session slows down before it takes only cash-outs, for its disk and for its memory", () => {
  const at = (freeGb: number, memory: number) => {
    const { low, full } = shortOf({ freeGb, memory });
    return [low !== undefined, full];
  };
  assert.deepEqual(at(500, 0.1), [false, false]);
  assert.deepEqual(at(9, 0.1), [true, false]);
  assert.deepEqual(at(1, 0.1), [true, true]);
  assert.deepEqual(at(500, 0.4), [true, false]);
  assert.deepEqual(at(500, 0.6), [true, true]);
  assert.match(shortOf({ freeGb: 5, memory: 0.6 }).low!, /5 GB .* and 60%/);
});

test("memory is given as the engine takes it", () => {
  assert.deepEqual(["512M", "4G", "4g", "8589934592", "0x100000000", "1GB", "512MiB"].map(bytesOf), [512 * 1024 ** 2, 4 * 1024 ** 3, 4 * 1024 ** 3, 8 * 1024 ** 3, 4 * 1024 ** 3, 1024 ** 3, 512 * 1024 ** 2]);
  assert.throws(() => bytesOf("lots"), /ENGINE_MEMORY/);
});
