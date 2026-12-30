import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { bothClocks } from "../gateway/test/clocks.ts";
import { signs } from "./alive.ts";

const START = 1_000_000;
function program(t: TestContext, before?: (page: string) => void) {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const set = bothClocks(t);
  const root = mkdtempSync(join(tmpdir(), "alive-"));
  before?.(join(root, "public"));
  const [page, served, said] = [join(root, "public"), join(root, "dist"), [] as object[]];
  const at = (folder = page) => existsSync(join(folder, "alive.json")) && JSON.parse(readFileSync(join(folder, "alive.json"), "utf8")).at;
  return { set, ...signs((event) => said.push(event), page, served), page, served, said, at };
}

test("a program is seen to be alive for as long as its jobs go well, also on the page that is up", (t) => {
  const { went, alive, at, served } = program(t);
  went("bank", true);
  alive();
  assert.equal(at(), START);
  // Its page isn't built yet.
  assert(!existsSync(served));
  mkdirSync(served);
  t.mock.timers.tick(9_000);
  alive();
  assert.equal(at(), START);
  t.mock.timers.tick(1_000);
  alive();
  assert.deepEqual([at(), at(served)], [START + 10_000, START + 10_000]);
});

test("a job that goes wrong is seen however seldom it's tried again, until it goes well, and one that is over no more", (t) => {
  const { went, over, alive, at } = program(t);
  went("bank", true);
  went("settle", true);
  // The bank fails every minute, and the other goes on.
  for (let second = 0; second < 600; second += 5) {
    if (second % 60 === 0) went("bank", false);
    went("settle", true);
    alive();
    t.mock.timers.tick(5_000);
  }
  assert.equal(at(), START);
  went("bank", true);
  alive();
  assert.equal(at(), START + 600_000);
  went("settle", false);
  t.mock.timers.tick(400_000);
  over("settle");
  alive();
  assert.equal(at(), START + 1_000_000);
});

test("where no file is yet, as after an update, it says when the program started, and that no job went well by then", (t) => {
  const { went, alive, page } = program(t);
  const file = () => JSON.parse(readFileSync(join(page, "alive.json"), "utf8"));
  assert.deepEqual(file(), { at: START, starts: true });
  t.mock.timers.tick(20_000);
  went("bank", false);
  alive();
  assert.deepEqual(file(), { at: START, starts: true });
  went("bank", true);
  alive();
  assert.deepEqual(file(), { at: START + 20_000 });
});

test("jobs that fail one after the other, each for a short time, are no trouble together", (t) => {
  const { went, alive, at } = program(t);
  for (const job of ["one", "two"]) went(job, true);
  for (let i = 0; i < 20; i++) {
    went(i % 2 ? "one" : "two", false);
    t.mock.timers.tick(5_000);
    went(i % 2 ? "two" : "one", true);
    t.mock.timers.tick(5_000);
    alive();
  }
  assert(Date.now() - at() <= 20_000);
});

test("a program that starts again and again with a job that never goes well leaves the file as it was", (t) => {
  const { went, alive, at } = program(t, (page) => {
    mkdirSync(page);
    writeFileSync(join(page, "alive.json"), JSON.stringify({ at: 7 }));
  });
  went("bank", false);
  alive();
  assert.equal(at(), 7);
  went("bank", true);
  alive();
  assert.equal(at(), START);
});

test("a file that can't be written stops no program, and is tried again", (t) => {
  const { alive, at, said } = program(t, (page) => writeFileSync(page, ""));
  alive();
  assert.deepEqual(said.map((event) => (event as { job: string }).job), ["alive", "alive"]);
  assert.equal(at(), false);
});

test("a clock that was a day ahead and is set right hides neither a program that works nor a job that fails", (t) => {
  const DAY = 86_400_000, { set, went, alive, at } = program(t);
  set(DAY);
  went("settle", true);
  alive();
  assert.equal(at(), START + DAY);
  went("settle", false);
  set(-DAY);
  t.mock.timers.tick(10_000);
  alive();
  assert.equal(at(), START);
  t.mock.timers.tick(400_000);
  alive();
  assert.equal(at(), START, "since when it fails, by the clock that is right");
  went("settle", true);
  alive();
  t.mock.timers.tick(10_000);
  alive();
  assert.equal(at(), START + 420_000);
});
