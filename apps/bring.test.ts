import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { bringUp, ended, few, holder, tell, untilDone, untilReady, waysOf } from "./bring.ts";

const children: ChildProcess[] = [];
after(() => children.forEach((child) => child.kill()));
/** Runs a program of one line, waiting for one with old contracts half a second. */
const program = (line: string, stop: () => void, again = false, isStopping = () => false) => (old = false) => untilReady("part", {
  spawn: () => {
    const child = spawn(process.execPath, ["-e", line], { stdio: ["ignore", "pipe", "ignore"] });
    children.push(child);
    return child;
  },
  ready: '"kind":"ready"', again, old, patience: 500, pause: 50, isStopping, stop,
});
const READY = `console.log('{"kind":"ready"}');`;
const quiet = (t: TestContext) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
};

test("the programs of two apps with old contracts run, and neither one's end nor the other's silence holds up the rest", { timeout: 20_000 }, async (t) => {
  quiet(t);
  const did: string[] = [];
  const said: string[] = [];
  const app = (name: string, old: boolean, line: string) => bringUp(name, {
    setUp: async () => did.push(`${name} setup`),
    isOld: () => old,
    program: (old) => (did.push(`${name} program`), program(line, () => did.push(`${name} stopped everything`))(old)),
    page: async (isOld) => did.push(`${name} page${isOld ? " as it is" : ""}`),
    say: (text) => said.push(text),
    network: "testnet",
  });
  await Promise.all([app("auction", true, "process.exitCode = 1"), app("roulette", true, "setTimeout(() => {}, 60_000)"), app("predict", false, `${READY} setTimeout(() => {}, 60_000)`)]);
  assert.deepEqual(did.sort(), ["auction page as it is", "auction program", "auction setup", "predict page", "predict program", "predict setup", "roulette page as it is", "roulette program", "roulette setup"]);
  assert.equal(said.length, 2);
  for (const [i, name] of ["auction", "roulette"].entries()) assert.match(said[i]!, new RegExp(`^${name}: .*apps/${name} && node deploy.ts --dir data/testnet --replace`));
});

/** Tells whether everything was stopped, and whether the contracts are old. */
async function ran(line: string, again = false) {
  let isOver = false;
  return new Promise<string>((done) => {
    program(line, () => done("all stopped"), again, () => isOver)().then((old) => {
      isOver = true;
      done(old ? "goes on, old" : "goes on");
    });
  });
}

test("a program that stops ends everything, unless it said that its contracts are old", { timeout: 20_000 }, async (t) => {
  quiet(t);
  const old = `console.log('{"kind":"old contract"}');`;
  assert.equal(await ran(READY), "goes on");
  assert.equal(await ran(old + READY), "goes on, old");
  assert.equal(await ran("process.exitCode = 1"), "all stopped");
  assert.equal(await ran(`${old} process.exitCode = 1`), "goes on, old");
  assert.equal(await ran(`${old} process.exitCode = 1`, true), "goes on, old");
  assert.equal(await ran(`${old} setTimeout(() => {}, 60_000)`), "goes on, old");
});

/** A program that fails the first `times`, and what it says and does. */
function failing(t: TestContext, times: number, line = "") {
  t.mock.method(console, "log", () => {});
  const said = t.mock.method(console, "error", () => {});
  let runs = 0;
  const spawned = () => {
    const child = spawn(process.execPath, ["-e", ++runs > times ? line : "process.exitCode = 1"], { stdio: ["ignore", "pipe", "ignore"] });
    children.push(child);
    return child;
  };
  return { spawn: spawned, pause: 20, isStopping: () => false, runs: () => runs, said: () => said.mock.calls.map(({ arguments: [text] }) => text) };
}

test("a setup or a program that fails is named and tried again before anything stops", { timeout: 20_000 }, async (t) => {
  const setUp = failing(t, 2);
  await untilDone("budget setup", { ...setUp, again: () => false, stop: () => assert.fail("stopped") });
  assert.deepEqual([setUp.runs(), setUp.said()], [3, Array(2).fill("budget setup failed (1). Trying again")]);
  const house = failing(t, 2, `${READY} setTimeout(() => {}, 60_000)`);
  let isOver = false;
  assert.equal(await untilReady("auction", { ...house, ready: '"kind":"ready"', again: false, isStopping: () => isOver, stop: () => assert.fail("stopped") }), false);
  // It is stopped with the rest of the test.
  isOver = true;
  assert.deepEqual([house.runs(), house.said()], [3, Array(2).fill("auction stopped (1). Trying again")]);
});

test("one that fails three times stops everything, unless the rest goes on without it", { timeout: 20_000 }, async (t) => {
  const setUp = failing(t, 9);
  await new Promise<void>((stop) => void untilDone("budget setup", { ...setUp, again: () => false, stop }));
  assert.deepEqual([setUp.runs(), setUp.said().at(-1)], [3, "budget setup failed (1)"]);
  const live = failing(t, 4);
  await untilDone("budget setup", { ...live, again: () => true, stop: () => assert.fail("stopped") });
  assert.equal(live.runs(), 5);
  // Once it was ready, a program that stops is no setup that failed.
  const ready = failing(t, 0, READY);
  await new Promise<void>((stop) => void untilReady("auction", { ...ready, ready: '"kind":"ready"', again: false, stop }));
  assert.equal(ready.runs(), 1);
});

test("only a few come up at a time, in their order, and one that fails keeps no place", async () => {
  const inTurn = few(2);
  const did: string[] = [];
  const ends = new Map<string, () => void>();
  const all = ["a", "b", "c", "d"].map((name) => inTurn(() => new Promise<void>((done, fail) => {
    did.push(name);
    ends.set(name, name === "b" ? () => fail(new Error("no")) : done);
  })).catch(() => did.push(`${name} failed`)));
  const turn = () => new Promise(setImmediate);
  await turn();
  assert.deepEqual(did, ["a", "b"]);
  ends.get("b")!();
  await turn();
  assert.deepEqual(did, ["a", "b", "c", "b failed"]);
  ends.get("a")!();
  await turn();
  ends.get("c")!();
  ends.get("d")!();
  await Promise.all(all);
  assert.deepEqual(did, ["a", "b", "c", "b failed", "d"]);
});

test("a page that stays up is told that its contracts are old, and one without the file gets none", (t) => {
  const [dir, served] = [0, 1].map(() => mkdtempSync(join(tmpdir(), "bring-"))) as [string, string];
  t.after(() => [dir, served].forEach((folder) => rmSync(folder, { recursive: true })));
  const file = join(dir, "app.json");
  writeFileSync(file, '{"app":"a","old":true}');
  tell(served, file);
  assert.deepEqual(readdirSync(served), []);
  writeFileSync(join(served, "app.json"), '{"app":"a"}');
  tell(served, file);
  assert.deepEqual(readdirSync(served), ["app.json"]);
  assert.equal(readFileSync(join(served, "app.json"), "utf8"), '{"app":"a","old":true}');
});

test("an app with older contracts keeps the ways out that were listed for them", () => {
  const its = { app: "a", waysOut: ["new"] };
  assert.deepEqual(waysOf({ a: ["had"] }, its, true), ["had"]);
  assert.deepEqual(waysOf({ a: ["had"] }, its, false), ["new"]);
  assert.deepEqual(waysOf({ b: ["had"] }, its, true), ["new"]);
  assert.deepEqual(waysOf({}, { app: "a" }, false), []);
});

test("a stop waits for an engine that is still ending, and names one that does not end", { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-ended-"));
  const file = join(dir, "pid");
  try {
    assert.equal(await ended(file), undefined, "none ran");
    const engine = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
    children.push(engine);
    writeFileSync(file, `${engine.pid}\n`);
    assert.equal(await ended(file, 300), engine.pid);
    const gone = ended(file, 10_000);
    setTimeout(() => engine.kill(), 300);
    assert.equal(await gone, undefined);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a start beside another says which session runs there, and nothing about a program that is not one", async () => {
  let answer = JSON.stringify({ hub: "CHUB", network: { passphrase: "Test SDF Network ; September 2015" } });
  const server = createServer((_, res) => res.end(answer)).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal(await holder(at), "a session on testnet whose hub is CHUB");
  answer = "hello";
  assert.equal(await holder(at), undefined);
  await new Promise((done) => server.close(done));
  assert.equal(await holder(at), undefined);
});
