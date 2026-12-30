import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, BUILDS, folderIn, hasBuild, ourBuild } from "../src/build.ts";
import { THRUPUT } from "../src/version.ts";

/** A server with an archive whose thruput says this version, and a folder to put it in. */
async function release(t: TestContext, version = THRUPUT, first = "") {
  const dir = mkdtempSync(join(tmpdir(), "flyby-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [tools, packed] = [join(dir, "tools"), join(dir, "packed")];
  mkdirSync(packed);
  for (const name of ["thruput", "hog-devnode"]) writeFileSync(join(packed, name), `#!/bin/sh\n${first}\necho "${name} ${version} (test)"\n`, { mode: 0o755 });
  mkdirSync(join(packed, "contracts"));
  writeFileSync(join(packed, "contracts/first.rv32a"), "code");
  execFileSync("tar", ["-czf", join(dir, "engine.tgz"), "-C", packed, "."]);
  const archive = readFileSync(join(dir, "engine.tgz"));
  const build = { file: "engine.tgz", sha256: createHash("sha256").update(archive).digest("hex"), mb: 1 };
  let asked = 0;
  let answer: (response: ServerResponse) => void = (response) => void response.end(archive);
  const server = createServer((_, response) => (asked++, answer(response)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const from = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const get = async (other = {}, quietMs?: number) => {
    const said: string[] = [];
    return { at: await ourBuild(tools, (text) => said.push(text), { from, build: { ...build, ...other }, quietMs }), said: said.join("\n") };
  };
  return { tools, archive, get, asked: () => asked, serve: (next: typeof answer) => (answer = next) };
}
const isEmpty = (dir: string) => !existsSync(dir) || !readdirSync(dir).length;

test("our build is fetched once, and says what it is and how to do without", async (t) => {
  const { tools, get, asked } = await release(t);
  const { at, said } = await get();
  assert.match(said, /^Fetching Thruput's engine with our patches \(1 MB, once\).*engine-patches.*`npm start -- --release` takes Thruput's own release\.$/);
  assert.deepEqual(readdirSync(tools), [at!.slice(tools.length + 1)]);
  assert.deepEqual(readdirSync(at!).sort(), ["contracts", "files.txt", "hog-devnode", "thruput"]);
  // Something else in there is no damage.
  writeFileSync(join(at!, ".DS_Store"), "");
  assert.deepEqual(await get(), { at, said: "" });
  assert.equal(asked(), 1);
});

test("a file that the repository doesn't name is neither unpacked nor kept", async (t) => {
  const { tools, get } = await release(t);
  const { at, said } = await get({ sha256: "0".repeat(64) });
  assert.equal(at, undefined);
  assert.match(said, /isn't the file that this repository names: its SHA-256 is [0-9a-f]{64}\)\. Going on without it\.$/);
  assert.ok(isEmpty(tools));
});

test("without the file, or with half of it, Thruput's release is used, and the next start tries again", async (t) => {
  const { tools, archive, get, serve } = await release(t);
  for (const [answer, why, quietMs] of [
    [(r) => void r.writeHead(404).end(), /can't be fetched \(404\)/],
    [() => {}, /can't be fetched \(no answer\)/, 300],
    [(r) => void r.write(archive.subarray(0, 100)), /can't be fetched \(no answer\)/, 300],
    [(r) => void r.end(archive.subarray(0, 100)), /isn't the file/],
  ] as [(r: ServerResponse) => void, RegExp, number?][]) {
    serve(answer);
    const { at, said } = await get({}, quietMs);
    assert.equal(at, undefined);
    assert.match(said, why);
    assert.match(said, /Going on without it\.$/);
    assert.ok(isEmpty(tools));
  }
  serve((r) => void r.end(archive));
  assert.ok((await get()).at);
});

test("a build that doesn't run here, or is of another version, isn't used, and is fetched once", async (t) => {
  const { tools, get, asked } = await release(t, "0.1.0");
  const { at, said } = await get();
  assert.equal(at, undefined);
  const why = /^Our build of the engine doesn't run on this computer(, as its thruput doesn't start: cannot open it)?\. Going on without it\. To try it once more, delete (.*)$/m;
  assert.match(said, why);
  const again = await get();
  assert.deepEqual([again.at, asked(), why.exec(again.said)?.[0]], [undefined, 1, again.said]);
  const [, , mark] = why.exec(said)!;
  assert.deepEqual([hasBuild(tools, mark!.replace(/\.fails$/, "")), hasBuild(tools, "elsewhere"), hasBuild(tools, undefined)], [false, true, hasBuild(tools)]);
  // Another version of the system may run it.
  writeFileSync(mark!, "1.0.0");
  await get();
  assert.equal(asked(), 2);
  const stuck = await release(t, THRUPUT, 'case "$0" in *thruput) echo "cannot open it" >&2; exit 127;; esac');
  for (const _ of ["at first", "again"]) assert.ok(why.exec((await stuck.get()).said)?.[1]);
});

test("a build with a run that was killed is used all the same, also later", async (t) => {
  const { get, asked } = await release(t, THRUPUT, '[ -e "$0.ran" ] || { : > "$0.ran"; kill -KILL $$; }');
  const { at, said } = await get();
  assert.ok(at, said);
  for (const name of ["thruput", "hog-devnode"]) rmSync(join(at, `${name}.ran`));
  assert.deepEqual([await get(), asked()], [{ at, said: "" }, 1]);
});

test("a damaged build is fetched again", async (t) => {
  const { tools, get, asked, serve } = await release(t);
  const { at } = await get();
  for (const damage of [() => writeFileSync(join(at!, "hog-devnode"), ""), () => writeFileSync(join(at!, "contracts/first.rv32a"), "edoc"), () => (writeFileSync(join(at!, "files.txt"), ""), writeFileSync(join(at!, "contracts/first.rv32a"), "")), () => rmSync(join(at!, "thruput")), () => rmSync(join(at!, "contracts/first.rv32a")), () => rmSync(join(at!, "files.txt"))]) {
    damage();
    assert.equal((await get()).at, at);
    assert.ok(existsSync(join(at!, "contracts/first.rv32a")));
  }
  assert.equal(asked(), 7);
  assert.equal(readdirSync(tools).length, 1);
  // What is there stays until there is something better.
  rmSync(join(at!, "hog-devnode"));
  serve((r) => void r.writeHead(404).end());
  assert.equal((await get()).at, undefined);
  assert.ok(existsSync(join(at!, "thruput")));
});

test("a slow download goes on for as long as something comes", async (t) => {
  const { archive, get, serve } = await release(t);
  serve(async (r) => {
    const size = Math.ceil(archive.length / 8);
    for (let i = 0; i < 8; i++) {
      r.write(archive.subarray(i * size, (i + 1) * size));
      await sleep(250);
    }
    r.end();
  });
  assert.ok((await get({}, 1000)).at);
});

test("two starts at once both get it", async (t) => {
  const { tools, archive, get, serve } = await release(t);
  const waiting: ServerResponse[] = [];
  serve((r) => {
    if (waiting.push(r) === 2) for (const one of waiting) one.end(archive);
  });
  const [one, two] = await Promise.all([get(), get()]);
  assert.ok(one.at);
  assert.equal(two.at, one.at);
  assert.equal(readdirSync(tools).length, 1);
});

test("a system without a build is told so, and an older macOS fetches nothing", async (t) => {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  t.after(() => Object.defineProperty(process, "platform", real));
  const is = (value: string) => Object.defineProperty(process, "platform", { ...real, value });
  let kernel = "24.6.0";
  t.mock.method(os, "release", () => kernel);
  syncBuiltinESMExports();
  is("darwin");
  const older = folderIn("tools");
  kernel = "25.0.0";
  const newer = folderIn("tools");
  t.mock.restoreAll();
  syncBuiltinESMExports();
  assert.deepEqual([older, newer], [undefined, `tools/engine-${BUILDS["darwin-arm64"]!.sha256.slice(0, 12)}`]);
  is("freebsd");
  const said: string[] = [];
  assert.equal(await ourBuild("nowhere", (text) => said.push(text)), undefined);
  assert.deepEqual(said, ["There's no build of the engine with our patches for this system. Going on with Thruput's release."]);
});

test("a command that is stopped has ended by the time that is told", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-ask-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stop = new AbortController();
  const asked = ask("sh", ["-c", "echo $$ > pid.new; mv pid.new pid; exec sleep 60"], { cwd: dir, signal: stop.signal });
  while (!existsSync(join(dir, "pid"))) await new Promise((done) => setTimeout(done, 20));
  stop.abort();
  await assert.rejects(asked, { name: "AbortError" });
  assert.throws(() => process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0), { code: "ESRCH" });
});

test("the page for operators names the same files and hashes", () => {
  const page = readFileSync(new URL("../../site/docs/operator/index.html", import.meta.url), "utf8");
  for (const { file, sha256 } of Object.values(BUILDS)) assert.ok(page.includes(`${sha256}  ${file}`), file);
});
