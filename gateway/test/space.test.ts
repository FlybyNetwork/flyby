import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bytesOf, mappingsOf, needsRest, pagesIn, roomIn, shortOf, usedOf } from "../src/space.ts";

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

test("a page counts that is in memory or swapped out", () => {
  const page = (top: number) => [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, top];
  assert.equal(pagesIn(Uint8Array.from([0x80, 0x40, 0x3f, 0, 0xc0].flatMap(page))), 3);
});

const MB = 1024 ** 2;
test("what a process uses of a mapping is what Linux itself adds up", { skip: process.platform !== "linux" }, async (t) => {
  // Three of one size, each between guards, so they stay apart. The second is the fullest, and only far from its start.
  const child = spawn(process.execPath, ["-e", `
    const all = [0, 24, 4].map((used) => {
      const memory = new Uint8Array(new WebAssembly.Memory({ initial: 1024, maximum: 1024 }).buffer);
      return used ? memory.fill(1, memory.length - used * ${MB}) : memory;
    });
    console.log("ready");
    setInterval(() => all, 1000);
  `], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  await once(child.stdout, "data");
  const mapping = /^Size: +65536 kB\n(?:(?!Size:).*\n)*?Rss: +(\d+) kB$/gm;
  const sums = [...readFileSync(`/proc/${child.pid}/smaps`, "utf8").matchAll(mapping)].map(([, kb]) => Number(kb) * 1024);
  assert.equal(sums.length, 3);
  assert(Math.max(...sums) >= 24 * MB && Math.max(...sums) < 32 * MB);
  assert.equal(await usedOf(child.pid!, 64 * MB), Math.max(...sums));
  assert.equal(await usedOf(child.pid!, 3 * MB ** 2), undefined);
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

test("a session starts again once its memory has grown, sooner while nobody is there, and never over and over", () => {
  const at = (memory: number | undefined, alone: boolean, fresh: number | undefined = 0.024, stellarAway = false) => needsRest({ memory, fresh, alone, stellarAway });
  assert.deepEqual([at(0.12, true), at(0.13, true)], [false, true]);
  assert.deepEqual([at(0.22, false), at(0.23, false)], [false, true]);
  // Before the session slows down for it, from the fullest start that leaves room for this.
  assert.equal(at(0.34, false, 0.14), true);
  assert.equal(shortOf({ freeGb: 100, memory: 0.34 }).low, undefined);
  // What is stored stays after a start.
  assert.equal(at(0.5, true, 0.5), false);
  assert.equal(at(0.5, true, 0.024, true), false);
  assert.deepEqual([at(undefined, true), needsRest({ memory: 0.5, fresh: undefined, alone: true, stellarAway: false })], [false, false]);
});
