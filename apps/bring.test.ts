import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { bringUp, tell, untilReady, waysOf } from "./bring.ts";

const children: ChildProcess[] = [];
after(() => children.forEach((child) => child.kill()));
/** Runs a program of one line, waiting for one with old contracts half a second. */
const program = (line: string, stop: () => void, again = false, isStopping = () => false) => (old = false) => untilReady("part", {
  spawn: () => {
    const child = spawn(process.execPath, ["-e", line], { stdio: ["ignore", "pipe", "ignore"] });
    children.push(child);
    return child;
  },
  ready: '"kind":"ready"', again, old, patience: 500, isStopping, stop,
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
