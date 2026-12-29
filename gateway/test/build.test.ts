import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BUILDS, ourBuild } from "../src/build.ts";
import { THRUPUT } from "../src/version.ts";

/** A server with an archive whose thruput says this version, and a folder to put it in. */
async function release(t: TestContext, version = THRUPUT) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [tools, packed] = [join(dir, "tools"), join(dir, "packed")];
  mkdirSync(packed);
  for (const name of ["thruput", "hog-devnode"]) writeFileSync(join(packed, name), `#!/bin/sh\necho "${name} ${version} (test)"\n`, { mode: 0o755 });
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
  assert.match(said, /^Fetching Thruput's engine with our patches \(1 MB, once\).*engine-patches.*FLYBY_ENGINE=release takes Thruput's own release\.$/);
  assert.deepEqual(readdirSync(tools), [at!.slice(tools.length + 1)]);
  assert.deepEqual(readdirSync(at!).sort(), ["hog-devnode", "thruput"]);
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

test("a build that doesn't run here, or is of another version, isn't used", async (t) => {
  const { get } = await release(t, "0.1.0");
  const { at, said } = await get();
  assert.equal(at, undefined);
  assert.match(said, /doesn't run on this computer\. Going on without it\.$/);
});

test("a damaged build is fetched again", async (t) => {
  const { tools, get, asked, serve } = await release(t);
  const { at } = await get();
  for (const damage of [() => writeFileSync(join(at!, "hog-devnode"), ""), () => rmSync(join(at!, "thruput"))]) {
    damage();
    assert.equal((await get()).at, at);
    assert.deepEqual(readdirSync(at!).sort(), ["hog-devnode", "thruput"]);
  }
  assert.equal(asked(), 3);
  assert.equal(readdirSync(tools).length, 1);
  // Nothing goes on with half of it.
  rmSync(join(at!, "hog-devnode"));
  serve((r) => void r.writeHead(404).end());
  assert.equal((await get()).at, undefined);
  assert.ok(isEmpty(tools));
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

test("a system without a build is told so", async (t) => {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  t.after(() => Object.defineProperty(process, "platform", real));
  Object.defineProperty(process, "platform", { ...real, value: "freebsd" });
  const said: string[] = [];
  assert.equal(await ourBuild("nowhere", (text) => said.push(text)), undefined);
  assert.deepEqual(said, ["There's no build of the engine with our patches for this system. Going on with Thruput's release."]);
});

test("the page for operators names the same files and hashes", () => {
  const page = readFileSync(new URL("../../site/docs/operator/index.html", import.meta.url), "utf8");
  for (const { file, sha256 } of Object.values(BUILDS)) assert.ok(page.includes(`${sha256}  ${file}`), file);
});
