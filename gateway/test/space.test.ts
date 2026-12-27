import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bytesOf, heldBy, mappingsOf, needsRest, pagesIn, roomIn, shortOf, usedOf } from "../src/space.ts";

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

test("a session starts again once its engine has grown, but not with somebody there, without Stellar, or over and over", () => {
  const grown = { held: 2.1e9, fresh: 1.1e9, alone: true, heard: 0 };
  assert.equal(needsRest(grown), true);
  for (const but of [{ held: 2e9 }, { fresh: 2.1e9 }, { alone: false }, { heard: 6 }, { held: undefined }, { fresh: undefined }]) assert.equal(needsRest({ ...grown, ...but }), false, JSON.stringify(but));
});

test("what an engine holds is what Linux says of its process", { skip: process.platform !== "linux" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  assert.equal(await heldBy(dir), undefined);
  mkdirSync(join(dir, "chain"));
  writeFileSync(join(dir, "chain", "hog-devnode.pid"), `${process.pid}\n`);
  const before = (await heldBy(dir))!;
  const more = Buffer.alloc(64 * MB, 1);
  assert(Math.abs((await heldBy(dir))! - before - more.length) < 8 * MB);
});
