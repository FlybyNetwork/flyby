import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { bytesOf, mappingsOf, roomIn, shortOf, usedOf } from "../src/space.ts";

/** As Linux writes it. */
const maps = `73b0b8800000-73b104800000 rw-p 00000000 00:00 0
73b219400000-73b419400000 rw-p 00000000 00:00 0
73b500000000-73b500001000 rw-p 00000000 00:00 0                          [heap]
`;

test("the engine's memory is the mapping of the size it was given", () => {
  assert.deepEqual(mappingsOf(maps, 8 * 1024 ** 3), [0x73b219400000]);
  assert.deepEqual(mappingsOf(maps, 4 * 1024 ** 3), []);
  assert.deepEqual(mappingsOf(maps + maps.replaceAll("73b", "72b"), 8 * 1024 ** 3), [0x73b219400000, 0x72b219400000]);
});

test("what a process uses of a mapping is what Linux itself adds up", { skip: process.platform !== "linux" }, async (t) => {
  const child = spawn("sleep", ["60"]);
  t.after(() => child.kill());
  await sleep(500);
  const smaps = readFileSync(`/proc/${child.pid}/smaps`, "utf8");
  const sums = new Map<number, number>();
  for (const [, size, rest] of smaps.matchAll(/rw-p .*\nSize: +(\d+) kB\n((?:[A-Z].*\n)*)/g)) {
    const kb = (name: string) => Number(new RegExp(`^${name}: +(\\d+) kB`, "m").exec(rest!)?.[1] ?? 0);
    sums.set(Number(size) * 1024, Math.max(sums.get(Number(size) * 1024) ?? 0, (kb("Rss") + kb("Swap")) * 1024));
  }
  assert(sums.size > 1);
  for (const [size, used] of sums) {
    // Others that may only be read can have the same size.
    if (mappingsOf(readFileSync(`/proc/${child.pid}/maps`, "utf8"), size).length > 1) continue;
    assert.equal(await usedOf(child.pid!, size), used, `${size} bytes`);
  }
  assert.equal(await usedOf(child.pid!, 3 * 1024 ** 4), undefined);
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
