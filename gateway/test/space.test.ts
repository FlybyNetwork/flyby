import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bytesOf, roomIn, shortOf } from "../src/space.ts";

test("the engine's memory counts as used by its last copy and all changes since", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "chain/ramdb"), { recursive: true });
  for (const [name, mb] of [["0-126029.snap", 100], ["110931.log", 128], ["133103.log", 28]] as const) {
    writeFileSync(join(dir, "chain/ramdb", name), "");
    truncateSync(join(dir, "chain/ramdb", name), mb * 1024 ** 2);
  }
  const room = await roomIn(dir, "1G");
  assert.equal(room.memory, 0.25);
  assert(room.freeGb >= 0);
  assert.equal((await roomIn(dir, "2G")).memory, 0.125);
});

test("a session slows down before it takes no more calls, for its disk and for its memory", () => {
  const at = (freeGb: number, memory: number) => {
    const { low, full } = shortOf({ freeGb, memory });
    return [low !== undefined, full];
  };
  assert.deepEqual(at(500, 0.1), [false, false]);
  assert.deepEqual(at(9, 0.1), [true, false]);
  assert.deepEqual(at(1, 0.1), [true, true]);
  assert.deepEqual(at(500, 0.4), [true, false]);
  assert.deepEqual(at(500, 0.6), [true, true]);
});

test("memory is given as the engine takes it", () => {
  assert.deepEqual(["512M", "4G", "4g", "8589934592"].map(bytesOf), [512 * 1024 ** 2, 4 * 1024 ** 3, 4 * 1024 ** 3, 8 * 1024 ** 3]);
  assert.throws(() => bytesOf("lots"), /ENGINE_MEMORY/);
});
