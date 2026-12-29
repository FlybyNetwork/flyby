import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Block, MOST_BLOCKS } from "../src/journal.ts";
import { whole } from "../src/member.ts";
import { Packs } from "../src/packs.ts";

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-packs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const block = (height: number, calls: string[] = []): Block => ({ height, time: String(height), txsHash: `t${height}`, eventsHash: `e${height}`, storageHash: `s${height}`, calls });
/** Gives blocks as the journal does: a hundred at once, and one with more than `most` calls alone and in parts. */
const giving = (all: Block[], most = 5, asked: number[] = []) => async (from: number, count: number, call: number) => {
  asked.push(from);
  const some: Block[] = [];
  for (const one of all.filter(({ height }) => height >= from).slice(0, Math.min(count, MOST_BLOCKS))) {
    const start = some.length ? 0 : call;
    const more = one.calls.length > start + most ? start + most : undefined;
    if (more !== undefined && some.length) break;
    some.push({ ...one, calls: one.calls.slice(start, start + most), ...(more !== undefined && { more }) });
    if (more !== undefined) break;
  }
  return some;
};
async function readAll(packs: Packs, from: number, to: number) {
  const read: Block[] = [];
  while (from + read.length < to) {
    const some = await whole(await packs.blocks(from + read.length), (height, call) => packs.blocks(height, call));
    assert(some.length > 0 && some.length <= MOST_BLOCKS, `nothing from block ${from + read.length} on`);
    read.push(...some);
  }
  return read;
}

test("blocks that were packed come back as they were, long ones and those over a folder's end too", async (t) => {
  const FROM = 999_000;
  const all = Array.from({ length: 2600 }, (_, i) => block(FROM + i, i % 700 === 3 ? Array.from({ length: 12 }, (_, n) => `0x${i}${n}`) : i % 3 ? [`0x${i}`] : []));
  const packs = new Packs(folder(t));
  await packs.add(FROM, FROM + all.length, giving(all));
  assert.deepEqual(await readAll(packs, FROM, FROM + all.length), all);
  // From the middle of one that came in parts.
  assert.deepEqual((await packs.blocks(FROM + 3, 7))[0]!.calls, all[3]!.calls.slice(7, 10));
  for (const none of [1, FROM - 1, FROM + all.length]) assert.deepEqual(await packs.blocks(none), []);
});

test("a pack ends once it is large, and nothing is lost there", async (t) => {
  const all = Array.from({ length: 40 }, (_, i) => block(i + 1, [String(i % 10).repeat(300_000)]));
  const dir = folder(t);
  const packs = new Packs(dir);
  // A few at once, or one answer would hold them all.
  await packs.add(1, 41, (from, count, call) => giving(all)(from, Math.min(count, 3), call));
  assert.ok(readdirSync(join(dir, "0000000000")).length > 2);
  assert.deepEqual(await readAll(packs, 1, 41), all);
});

test("packing goes on after a stop, wherever that was, and packs nothing twice", async (t) => {
  const all = Array.from({ length: 3000 }, (_, i) => block(i + 1, [`0x${i}`]));
  const dir = folder(t);
  let left = 14;
  const give = giving(all);
  await assert.rejects(new Packs(dir).add(1, 3001, async (...args) => {
    if (!left--) throw new Error("stopped");
    return give(...args);
  }), /stopped/);
  // Cut off while it was written.
  writeFileSync(join(dir, "0000000000/0000000000001001-00000000.zst.new"), "half");
  const asked: number[] = [];
  const packs = new Packs(dir);
  await packs.add(1, 2501, giving(all, 5, asked));
  assert.equal(asked[0], 1001);
  await packs.add(2501, 3001, give);
  assert.deepEqual(await readAll(packs, 1, 3001), all);
  assert.equal(readdirSync(join(dir, "0000000000")).filter((name) => name.endsWith(".zst")).length, 4);
});

test("a block that isn't there to be packed is said so, and nothing is written", async (t) => {
  const dir = folder(t);
  await assert.rejects(new Packs(dir).add(1, 11, giving([block(1), block(2)])), /Block 3 is not there/);
  assert.deepEqual(readdirSync(dir), []);
});
