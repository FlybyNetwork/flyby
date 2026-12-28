import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mock, test } from "node:test";
import { bringUp, untilReady } from "./bring.ts";

test("programs of two apps with old contracts do not run, and everything else goes on", { timeout: 5000 }, async () => {
  const did: string[] = [];
  const said: string[] = [];
  const app = (name: string, old: boolean) => bringUp(name, {
    setUp: async () => did.push(`${name} setup`),
    isOld: () => old,
    // One that does not fit never gets ready.
    program: () => (did.push(`${name} program`), old ? new Promise(() => {}) : Promise.resolve()),
    page: async (isOld) => did.push(`${name} page${isOld ? " as it is" : ""}`),
    say: (text) => said.push(text),
    network: "testnet",
  });
  await Promise.all([app("auction", true), app("roulette", true), app("predict", false)]);
  assert.deepEqual(did.sort(), ["auction page as it is", "auction setup", "predict page", "predict program", "predict setup", "roulette page as it is", "roulette setup"]);
  assert.equal(said.length, 2);
  for (const [i, name] of ["auction", "roulette"].entries()) assert.match(said[i]!, new RegExp(`^${name}: .*apps/${name} && node deploy.ts --dir data/testnet --replace`));
});

/** Runs a program of one line, and tells whether everything was stopped, and whether it said that its contracts are old. */
async function ran(line: string, again = false) {
  let isStopping = false;
  return new Promise<string>((done) => {
    untilReady("part", {
      spawn: () => spawn(process.execPath, ["-e", line], { stdio: ["ignore", "pipe", "ignore"] }),
      ready: '"kind":"ready"', again, isStopping: () => isStopping, stop: () => done("all stopped"),
    }).then((old) => {
      isStopping = true;
      done(old ? "goes on, old" : "goes on");
    });
  });
}

test("a program that stops ends everything, unless it said that its contracts are old", { timeout: 20_000 }, async (t) => {
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
  t.after(() => mock.restoreAll());
  const old = `console.log('{"kind":"old contract"}');`;
  assert.equal(await ran(`console.log('{"kind":"ready"}')`), "goes on");
  assert.equal(await ran(`${old} console.log('{"kind":"ready"}')`), "goes on, old");
  assert.equal(await ran("process.exitCode = 1"), "all stopped");
  assert.equal(await ran(`${old} process.exitCode = 1`), "goes on, old");
  assert.equal(await ran(`${old} process.exitCode = 1`, true), "goes on, old");
});
