import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bytesOf, endsEarly, lasting, mappingsOf, pagesIn, roomIn, shortOf, usedOf, giftsFor } from "../src/space.ts";
import { GIFT } from "../src/server.ts";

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

test("how long the disk lasts is told from its last hour, and only while it fills", () => {
  const [minute, GB] = [60_000, 1e9];
  let after = lasting();
  // Four an hour, looked at each minute.
  const said = Array.from({ length: 61 }, (_, i) => after((30 - i / 15) * GB, i * minute));
  assert.deepEqual([said[0], said[9], said[10], said[60]], [undefined, undefined, 6, 6]);
  // Then it stands still. Within an hour it's forgotten that it ever filled.
  assert.equal(after(26 * GB, 90 * minute), 12);
  assert.equal(after(26 * GB, 121 * minute), undefined);
  after = lasting();
  after(10 * GB, 0);
  assert.equal(after(110 * GB, 30 * minute), undefined, "it got a larger disk");
  after = lasting();
  after(3 * GB, 0);
  assert.equal(after(1 * GB, 30 * minute), 0, "it takes only cash-outs already");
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

test("a session on ext4 is told at its start, and again in good time, that its folder fills up", () => {
  const [ext4, xfs] = [0xef53, 0x58465342];
  const all = (blocks: number) => ({ blocks, goesIn: Infinity });
  assert.match(endsEarly(ext4, all(2))!, /Use XFS/);
  assert.match(endsEarly(ext4, all(5_880_000))!, /Start a new session on XFS soon/);
  assert.match(endsEarly(ext4, all(2_000_000), true)!, /^The member's folder is on ext4\..* It has 2\.0 million\. .*live\/member\.sh/);
  for (const isMember of [false, true]) {
    assert.equal(endsEarly(xfs, all(20_000_000), isMember), undefined);
    // One that lets old blocks go is told if it can have that many before they do. With 12 hours that's 12.5 at first, and half an hour later on.
    for (const [blocks, goesIn] of [[0, 12.5], [2_000_000, 12.5], [4_500_000, 0.5]] as const) assert.equal(endsEarly(ext4, { blocks, goesIn }, isMember), undefined);
    for (const [blocks, goesIn] of [[4_500_000, 12.5], [5_000_000, 12.5], [5_800_000, 12.5], [6_000_000, 0.5]] as const) {
      assert.match(endsEarly(ext4, { blocks, goesIn }, isMember)!, /^The (session|member)'s folder is on ext4.* fewer --keep-hours/);
    }
  }
});

test("an address gets storage tokens for less than a third of the engine's memory", () => {
  assert.deepEqual(["1G", "2G", "4G", "8G", "64G"].map(giftsFor), [15, 30, 60, 120, 120]);
  for (const size of ["2G", "4G", "8G"]) assert((giftsFor(size) * GIFT * 1e6) / bytesOf(size) < 0.3);
});

test("memory is given as the engine takes it", () => {
  assert.deepEqual(["512M", "4G", "4g", "8589934592", "0x100000000", "1GB", "512MiB"].map(bytesOf), [512 * 1024 ** 2, 4 * 1024 ** 3, 4 * 1024 ** 3, 8 * 1024 ** 3, 4 * 1024 ** 3, 1024 ** 3, 512 * 1024 ** 2]);
  assert.throws(() => bytesOf("lots"), /ENGINE_MEMORY/);
});
