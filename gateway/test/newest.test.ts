import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type NewestOptions, startNewest } from "../src/newest.ts";

/** 24 parts of 20 ms. */
const HOURS = 0.48 / 3600;

function session(t: TestContext, own: Partial<NewestOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-newest-"));
  mkdirSync(join(dir, "chain/events"), { recursive: true });
  const world = { tip: 0, unread: Infinity, copied: Infinity as number | undefined, forgotten: [] as [number, number][], packed: [] as [number, number][], errors: [] as unknown[] };
  const options: NewestOptions = {
    dir, hours: HOURS, tip: async () => (world.tip += 10), unread: () => world.unread, copied: () => world.copied,
    count: async (height) => height, pack: async (from, to) => void world.packed.push([from, to]),
    forget: async (from, to) => {
      assert.equal(world.packed.at(-1)?.[1], to, "it was packed first");
      world.forgotten.push([from, to]);
    },
    onError: (e) => world.errors.push(e), ...own,
  };
  const file = join(dir, "chain/events/keep-from");
  const open: ReturnType<typeof startNewest>[] = [];
  t.after(async () => {
    for (const one of open) await one.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, world, start: (more: Partial<NewestOptions> = {}) => (open.push(startNewest({ ...options, ...more })), open.at(-1)!), keepFrom: () => (existsSync(file) ? Number(readFileSync(file, "utf8")) : 0) };
}
async function until(holds: () => boolean, what: string) {
  for (const end = Date.now() + 10_000; !holds(); await sleep(5)) assert(Date.now() < end, what);
}

test("a session keeps the blocks that it made in the last hours it ran, also over a stop", async (t) => {
  const { world, start, keepFrom } = session(t);
  let newest = start();
  await until(() => world.tip >= 150, "it never looked");
  await newest.stop();
  assert.deepEqual([newest.oldest(), keepFrom()], [1, 0]);
  assert(newest.goesIn() > HOURS / 24 && newest.goesIn() <= HOURS * 10 / 24, `${newest.goesIn() / HOURS}`);
  newest = start();
  await until(() => newest.oldest() > 50, "nothing went");
  await newest.stop();
  // Each look saw ten more, and the last 24 looks are kept.
  assert.deepEqual([newest.oldest(), keepFrom()], [world.tip - 240, world.tip - 240]);
  assert.deepEqual(world.forgotten.map(([from]) => from), [1, ...world.forgotten.slice(0, -1).map(([, to]) => to)]);
  // Switched off, what is gone stays gone.
  assert(newest.goesIn() <= HOURS / 24);
  const off = start({ hours: 0 });
  assert.equal(off.goesIn(), Infinity);
  assert.equal(off.oldest(), newest.oldest());
  assert.deepEqual(world.errors, []);
});

test("what players won is counted to the end before anything goes", async (t) => {
  const { world, start, keepFrom } = session(t);
  let counted = 0, isStuck = false;
  const newest = start({
    // It comes 7 blocks further each time.
    count: async (height) => (await sleep(1), (counted = isStuck ? counted : Math.min(height, counted + 7))),
    pack: async (from, to) => {
      assert.equal(counted, to - 1);
      world.packed.push([from, to]);
    },
  });
  await until(() => keepFrom() > 50, "nothing went");
  isStuck = true;
  await sleep(50);
  const gone = keepFrom();
  await sleep(200);
  assert.deepEqual([keepFrom(), world.packed.at(-1)![1]], [gone, gone], "nothing more goes while the count stands still");
  await newest.stop();
  assert.deepEqual([newest.oldest(), world.errors], [gone, []]);
});

test("one that lost its notes still knows which blocks are gone", async (t) => {
  const { world, start, keepFrom, dir } = session(t);
  const newest = start();
  await until(() => newest.oldest() > 50, "nothing went");
  await newest.stop();
  rmSync(join(dir, "newest.json"));
  const gone = keepFrom();
  world.packed.length = 0;
  const later = start();
  assert.equal(later.oldest(), gone);
  await until(() => later.oldest() > gone, "nothing went later");
  assert.equal(world.packed[0]![0], gone);
});

test("with more hours than before nothing goes that is younger than that", async (t) => {
  const { world, start } = session(t);
  let newest = start();
  await until(() => newest.oldest() > 50, "nothing went");
  await newest.stop();
  const [before, raised] = [newest.oldest(), world.tip];
  newest = start({ hours: HOURS * 2 });
  await until(() => newest.oldest() > before, "nothing went later");
  await newest.stop();
  assert.ok(newest.oldest() >= raised, `${newest.oldest()} went, and at ${raised} there were more hours`);
  assert.ok(world.tip >= raised + 240, `after ${world.tip - raised} blocks`);
});

test("with more hours blocks that were due and still held back stay too", async (t) => {
  const { world, start } = session(t);
  world.copied = undefined;
  let newest = start();
  await until(() => world.tip > 400, "it never looked");
  await newest.stop();
  assert.equal(newest.oldest(), 1);
  const raised = world.tip;
  world.copied = Infinity;
  newest = start({ hours: HOURS * 2 });
  await until(() => newest.oldest() > 1, "nothing went");
  await newest.stop();
  assert.ok(newest.oldest() >= raised, `${newest.oldest()} went, and at ${raised} there were more hours`);
});

test("the time before a stop counts, and parts can be longer than a timer", async (t) => {
  const { world, start } = session(t, { lookMs: 10 });
  // Parts of 400 ms, and it never runs that long.
  for (let i = 0; i < 100 && !world.tip; i++) {
    const newest = start({ hours: HOURS * 20 });
    await sleep(100);
    await newest.stop();
  }
  assert.equal(world.tip, 10);
  const newest = start({ hours: 17_520 });
  await sleep(200);
  await newest.stop();
  assert.equal(world.tip, 10);
});

test("no block goes that the session has still to read, or that a copy of the index needs", async (t) => {
  const { world, start, keepFrom } = session(t);
  Object.assign(world, { unread: 33, copied: undefined });
  const newest = start();
  await until(() => world.tip > 300, "it never looked");
  assert.equal(newest.oldest(), 1);
  world.copied = 21;
  await until(() => keepFrom() === 21, "not up to the copy");
  world.copied = 1000;
  await until(() => keepFrom() === 33, "not up to what is unread");
  await sleep(100);
  assert.equal(newest.oldest(), 33);
});

test("one stopped in the middle gives none of the blocks that began to go, and goes on with them", async (t) => {
  const { world, start, keepFrom } = session(t);
  const stuck = start({ forget: async () => { throw new Error("The disk is full"); } });
  await until(() => world.errors.length > 0, "nothing was to go");
  await stuck.stop();
  assert.equal(keepFrom(), 0);
  assert.ok(stuck.oldest() > 1);
  const newest = start();
  assert.equal(newest.oldest(), stuck.oldest());
  await until(() => keepFrom() >= stuck.oldest(), "it did not go on");
  assert.equal(world.forgotten[0]![0], 1);
});

test("what failed is tried again at the next look and not a whole part later", async (t) => {
  // Parts of 400 ms, looked at every 10.
  const { world, start, keepFrom, dir } = session(t, { hours: HOURS * 20, lookMs: 10 });
  writeFileSync(join(dir, "newest.json"), JSON.stringify({ oldest: 1, marks: Array.from({ length: 24 }, (_, i) => 100 + i), due: 1, partMs: (HOURS * 20 * 3_600_000) / 24, ran: 395 }));
  world.tip = 200;
  const failed: number[] = [];
  const pack: NewestOptions["pack"] = async (from, to) => {
    if (failed.push(world.tip) < 5) throw new Error("The engine is busy");
    world.packed.push([from, to]);
  };
  const newest = start({ pack });
  await until(() => keepFrom() > 1, "it was not tried again");
  await newest.stop();
  assert.deepEqual(failed, Array(5).fill(210), "within the same part");
  assert.equal(newest.oldest(), 100);
});

test("a block that could not be put elsewhere stays, and is tried again", async (t) => {
  const { world, start, keepFrom } = session(t);
  let isFull = true;
  const pack: NewestOptions["pack"] = async (from, to) => {
    if (isFull) throw new Error("The disk is full");
    world.packed.push([from, to]);
  };
  const newest = start({ pack });
  await until(() => world.errors.length > 2, "nothing was to go");
  assert.deepEqual([newest.oldest(), keepFrom(), world.forgotten], [1, 0, []]);
  isFull = false;
  await until(() => keepFrom() > 1, "it was not tried again");
  assert.deepEqual([world.packed[0]![0], world.forgotten[0]![0]], [1, 1]);
});
