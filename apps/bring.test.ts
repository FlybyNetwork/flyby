import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { bringFirst, bringUp, ended, few, holder, newApps, publish, ranBy, tell, NotHere, untilDone, untilReady, waysOf } from "./bring.ts";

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
  // One that was made for another contract, until it's made again.
  writeFileSync(file, '{"app":"b","old":true}');
  assert.equal(tell(served, file), false);
  assert.match(readFileSync(join(served, "app.json"), "utf8"), /"a"/);
  assert.equal(tell(served, file, true), true);
  assert.match(readFileSync(join(served, "app.json"), "utf8"), /"b"/);
});

test("what an app writes of its contract reaches the page that is up, but not one for another contract", (t) => {
  const [dir, served] = [0, 1].map(() => mkdtempSync(join(tmpdir(), "bring-"))) as [string, string];
  t.after(() => [dir, served].forEach((folder) => rmSync(folder, { recursive: true })));
  const [file, up] = [dir, served].map((folder) => join(folder, "market.json")) as [string, string];
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  publish(file, { app: "a" });
  publish(file, { app: "a" }, served);
  assert.deepEqual([readdirSync(dir), readdirSync(served)], [["market.json"], []]);
  writeFileSync(up, '{"app":"a"}');
  const its = { app: "a", home: "C" };
  publish(file, its, served);
  assert.deepEqual([read(file), read(up)], [its, its]);
  publish(file, { app: "b" }, served);
  assert.deepEqual([read(file), read(up)], [{ app: "b" }, its]);
});

test("an app with older contracts keeps the ways out that were listed for them", () => {
  const its = { app: "a", waysOut: ["new"] };
  assert.deepEqual(waysOf({ a: ["had"] }, its, true), ["had"]);
  assert.deepEqual(waysOf({ a: ["had"] }, its, false), ["new"]);
  assert.deepEqual(waysOf({ b: ["had"] }, its, true), ["new"]);
  assert.deepEqual(waysOf({}, { app: "a" }, false), []);
});

test("an oracle or an app that fails three times is left out, with its reason in one line", { timeout: 20_000 }, async (t) => {
  const loud = (times: number, line = "") => {
    const part = failing(t, times, line);
    const errors = `throw new TypeError("fetch failed", { cause: new Error("no such host") })`;
    let runs = 0;
    return { ...part, spawn: () => {
      const child = spawn(process.execPath, ["--import", new URL("failed.ts", import.meta.url).href, "-e", ++runs > times ? line : errors], { stdio: ["ignore", "pipe", "pipe"] });
      children.push(child);
      return child;
    } };
  };
  const out = t.mock.method(process.stderr, "write", () => true);
  const reason = "(1): fetch failed (no such host)";
  const setUp = loud(9);
  await assert.rejects(untilDone("dice setup", { ...setUp, again: () => false }), { message: `dice setup failed ${reason}` });
  assert.deepEqual(setUp.said(), Array(2).fill(`dice setup failed ${reason}. Trying again`));
  const house = loud(9);
  await assert.rejects(untilReady("auction", { ...house, ready: '"kind":"ready"', again: false }), { message: `auction stopped ${reason}` });
  assert.equal(out.mock.callCount(), 0, "a trace was printed");
  // What one that works says is not lost.
  await untilDone("dice setup", { ...loud(0, 'console.error("careful")'), again: () => false });
  assert.equal(out.mock.calls.map(({ arguments: [text] }) => text).join(""), "careful\n");
  // Later it is only told of.
  const later = loud(0, `${READY} process.exitCode = 1`);
  assert.equal(await untilReady("auction", { ...later, ready: '"kind":"ready"', again: false }), false);
  while (!later.said().length) await new Promise((next) => setTimeout(next, 20));
  assert.deepEqual(later.said(), ["auction stopped (1). Everything else goes on. Start again to have it back"]);
});

test("one that takes too long is ended and left out, with what it said last", { timeout: 40_000 }, async (t) => {
  const quiet = (line: string) => ({ ...failing(t, 0), limit: 3000, spawn: () => {
    const child = spawn(process.execPath, ["-e", `${line} setTimeout(() => {}, 60_000)`], { stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    return child;
  } });
  const waits = quiet('console.error("Stellar does not answer");');
  await assert.rejects(untilReady("auction", { ...waits, ready: '"kind":"ready"', again: false }), { message: "auction was not ready after 0.05 minutes: Stellar does not answer" });
  await assert.rejects(untilDone("dice setup", { ...quiet(""), again: () => false }), { message: "dice setup was not ready after 0.05 minutes" });
  assert.deepEqual(waits.said(), [], "it was tried again");
  assert.ok(children.slice(-2).every((child) => child.signalCode === "SIGKILL"));
  // One that was ready in time stays.
  await untilReady("auction", { ...quiet(READY), ready: '"kind":"ready"', again: false });
  await new Promise((done) => setTimeout(done, 3300));
  assert.equal(children.at(-1)!.signalCode, null);
});

const noPs = spawnSync("ps", ["-Awwo", "pid=,ppid=,pgid=,args="], { stdio: "ignore" }).status !== 0 && "ps does not work here";
test("a stop knows the engines that it ran, waits for them, and names one that does not end", { timeout: 20_000, skip: noPs }, async () => {
  // As the engine has it: a program in the group of its gateway runs it in a group of its own.
  const run = (code: string, detached: boolean) => `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(code)}], { detached: ${detached}, stdio: "ignore" }); setTimeout(() => {}, 60_000);`;
  const gateway = spawn(process.execPath, ["-e", run(run("setTimeout(() => {}, 60_000)", true), false)], { detached: true, stdio: "ignore" });
  children.push(gateway);
  let its: number[] = [];
  for (const end = Date.now() + 15_000; its.length < 2 && Date.now() < end; await new Promise((next) => setTimeout(next, 20))) its = ranBy(gateway.pid!);
  try {
    assert.ok(its.length >= 2, `only ${its.length} of the two were found`);
    assert.ok(!its.includes(gateway.pid!) && !its.includes(process.pid));
    const gone = new Promise((done) => gateway.once("exit", done));
    gateway.kill("SIGKILL");
    await gone;
    assert.deepEqual(ranBy(gateway.pid!).sort(), its.sort(), "one that was killed");
    assert.deepEqual(await ended(its, 300), its);
    setTimeout(() => its.forEach((pid) => process.kill(pid)), 300);
    assert.deepEqual(await ended(its, 10_000), []);
    assert.deepEqual(ranBy(gateway.pid!), []);
    // One whose runner is gone too is known by its folder, and no other is.
    const chain = `/tmp/a ${process.pid}/chain`;
    const alone = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", "--", "--data-dir", chain], { stdio: "ignore" });
    children.push(alone);
    assert.deepEqual([ranBy(gateway.pid!, chain), ranBy(gateway.pid!, chain.slice(0, -3)), ranBy(gateway.pid!)], [[alone.pid], [], []]);
  } finally {
    for (const pid of ranBy(gateway.pid!)) process.kill(pid, "SIGKILL");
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

test("the others wait for the program of the first, but not for its page, nor for long", async () => {
  const did: string[] = [];
  const others = ["a", "b"].map((name) => async () => void did.push(name));
  let [run, end] = [() => {}, () => {}];
  const up = new Promise<void>((done) => { run = done; });
  const all = bringFirst(() => (did.push("first"), new Promise<void>((done) => { end = done; })), up, others, 60_000);
  const settle = () => new Promise((done) => setTimeout(done, 20));
  await settle();
  assert.deepEqual(did, ["first"]);
  run();
  await settle();
  assert.deepEqual(did, ["first", "a", "b"]);
  let isOver = false;
  void all.then(() => { isOver = true; });
  await settle();
  assert.equal(isOver, false);
  end();
  await all;
  // One that never runs, and one that fails.
  did.length = 0;
  void bringFirst(() => new Promise(() => {}), new Promise(() => {}), others, 50);
  await new Promise((done) => setTimeout(done, 150));
  assert.deepEqual(did, ["a", "b"]);
  await assert.rejects(bringFirst(async () => { throw new Error("no"); }, up, others), /^Error: no$/);
});

test("a setup that leaves an app where it is isn't tried again, whatever runs it", async () => {
  let runs = 0;
  const leaves = { spawn: () => (runs++, spawn(process.execPath, ["-e", "process.exit(3)"], { stdio: ["ignore", "pipe", "pipe"] })), isStopping: () => false };
  for (const again of [() => true, () => false]) await assert.rejects(untilDone("dice setup", { ...leaves, again, stop: () => assert.fail("stopped") }), NotHere);
  assert.equal(runs, 2);
});

test("an app is new once: when its file comes, or has another one", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bring-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const write = (name: string, its: object) => writeFileSync(join(dir, name), JSON.stringify(its));
  const added = newApps(dir, ["a.json", "b.json"]);
  write("a.json", { app: "A" });
  assert.deepEqual([added(), added()], [["a.json"], []]);
  write("a.json", { app: "A", home: "H" });
  write("b.json", { app: "B" });
  assert.deepEqual([added(), added()], [["b.json"], []]);
  write("a.json", { app: "C" });
  assert.deepEqual(added(), ["a.json"]);
});
