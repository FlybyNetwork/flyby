// What `npm run member` does beside the member itself, without an engine or a Stellar network.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Seen } from "../src/member.ts";
import { CORE, THRUPUT } from "../src/version.ts";

const root = join(import.meta.dirname, "../..");
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-main-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Minutes and hours pass in tenths of a second, and the disk has as many bytes free as the file `room` says. */
const QUICK = `import fs from "node:fs";
import timers from "node:timers/promises";
import { syncBuiltinESMExports } from "node:module";
const [statfs, sleep, every] = [fs.statfsSync, timers.setTimeout, setInterval];
fs.statfsSync = (path) => ({ ...statfs(path), bsize: 1, bavail: Number(fs.readFileSync(process.env.ROOM, "utf8")) });
timers.setTimeout = (ms, ...more) => sleep(ms >= 60_000 ? 100 : ms, ...more);
globalThis.setInterval = (step, ms, ...more) => every(step, ms >= 60_000 ? 100 : ms, ...more);
syncBuiltinESMExports();
`;

test("a member stops on a full disk, waits for room however long, and goes on", { timeout: 60_000 }, async (t) => {
  const dir = folder(t);
  const [quick, room] = [join(dir, "quick.mjs"), join(dir, "room")];
  writeFileSync(quick, QUICK);
  writeFileSync(room, "9e9");
  // It asks for an engine before anything, and here none has to run.
  for (const [name, version] of [["thruput", `${THRUPUT} (test) flyby.99`], ["hog-devnode", CORE]]) writeFileSync(join(dir, name!), `#!/bin/sh\necho "${name} ${version}"\n`, { mode: 0o755 });
  const said: string[] = [];
  const session = createServer(async (request, response) => {
    if (request.method !== "POST") return void response.writeHead(503).end();
    said.push(JSON.parse(JSON.parse(await new Response(request as never).text()).said).why ?? "");
    await sleep(100);
    response.end('{"start":"","ask":[]}');
  }).listen(0, "127.0.0.1");
  await once(session, "listening");
  t.after(() => (session.close(), session.closeAllConnections()));
  const child = spawn(process.execPath, ["--import", quick, join(root, "gateway/src/member-main.ts"), "--json", "--session", `http://127.0.0.1:${(session.address() as AddressInfo).port}/`, "--dir", join(dir, "member"), "--port", "0"],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ROOM: room, FLYBY_ENGINE: dir } });
  t.after(() => child.kill("SIGKILL"));
  const ended = once(child, "exit");
  const kinds: string[] = [];
  createInterface(child.stdout).on("line", (line) => kinds.push(/"kind":"(\w+)"/.exec(line)![1]!));
  let errors = "";
  child.stderr.on("data", (some) => (errors += some));
  const until = async (kind: string) => {
    kinds.length = 0;
    while (!kinds.includes(kind)) {
      assert.equal(child.exitCode, null, errors);
      await sleep(20);
    }
  };
  await until("progress");
  writeFileSync(room, "0.9e9");
  await until("full");
  // Its folder is looked at too meanwhile, every six hours.
  await sleep(1000);
  await until("full");
  assert(said.some((why) => /disk is nearly full, with 0\.9 GB free/.test(why)), "it tells the session why");
  assert(!kinds.includes("progress"));
  writeFileSync(room, "9e9");
  await until("progress");
  writeFileSync(room, "0.9e9");
  await until("full");
  child.kill("SIGTERM");
  assert.deepEqual(await ended, [0, null]);
});

test("a member takes the line of live/member.sh, whose own options come first and give way to those of whoever runs it", { timeout: 60_000 }, async (t) => {
  const dir = folder(t);
  const session = createServer((_, response) => void response.writeHead(503).end()).listen(0, "127.0.0.1");
  await once(session, "listening");
  t.after(() => (session.close(), session.closeAllConnections()));
  const own = JSON.parse(/^ENTRYPOINT (\[.*\])$/m.exec(readFileSync(join(root, "live/member.Dockerfile"), "utf8"))![1]!) as string[];
  const [, line] = /^docker run -d .* "\$IMAGE" (.*) > \/dev\/null$/m.exec(readFileSync(join(root, "live/member.sh"), "utf8"))!;
  // What follows sh -s -- there. Nothing answers at the address in SESSION.
  const more = ["--by", "A friend", "--keep-hours=", "--session", `http://127.0.0.1:${(session.address() as AddressInfo).port}`, "--network", "local", "--dir", join(dir, "member"), "--port", "0"];
  const given = execFileSync("sh", ["-c", `printf '%s\\n' ${line}`, "sh", ...more], { encoding: "utf8", env: { ...process.env, SESSION: "http://127.0.0.1:9" } }).trimEnd().split("\n");
  assert.deepEqual(given, ["--session", "http://127.0.0.1:9", "--keep-hours", "24", ...more]);
  for (const [name, version] of [["thruput", `${THRUPUT} (test) flyby.99`], ["hog-devnode", CORE]]) writeFileSync(join(dir, name!), `#!/bin/sh\necho "${name} ${version}"\n`, { mode: 0o755 });
  const child = spawn(process.execPath, [...own.slice(1), ...given], { cwd: root, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, FLYBY_ENGINE: dir } });
  t.after(() => child.kill("SIGKILL"));
  let errors = "";
  child.stderr.on("data", (some) => (errors += some));
  const asked = await Promise.race([once(session, "request").then(() => true), once(child, "exit").then(() => false)]);
  assert(asked, errors);
  assert(existsSync(join(dir, "member/key.json")));
});

/** Only by its version Thruput's release, so that no engine that this computer has is found. */
const stock = mkdtempSync(join(tmpdir(), "flyby-stock-"));
process.once("exit", () => rmSync(stock, { recursive: true, force: true }));
writeFileSync(join(stock, "thruput"), `#!/bin/sh\necho "thruput ${THRUPUT} (commit 0)"\n`, { mode: 0o755 });
const ask = async (script: string, ...args: string[]) => {
  const env = { ...process.env, FLYBY_ENGINE: stock };
  const child = spawn(process.execPath, [join(root, "gateway/src", script), ...args], { stdio: ["ignore", "pipe", "pipe"], env });
  const [[code], out, err] = await Promise.all([once(child, "exit"), ...[child.stdout, child.stderr].map(async (stream) => (await stream.toArray()).join(""))]);
  return { code, out: out as string, err: err as string };
};

test("a member shows what it didn't sign, goes back to its session by itself, and takes no password for its Stellar server", { timeout: 60_000 }, async (t) => {
  const dir = folder(t);
  const seen = new Seen(join(dir, "seen.db"));
  seen.end({ header: "h", body: "b" }, "refused", "No such cash-out");
  seen.close();
  const { code, out } = await ask("member-main.ts", "--dir", dir, "--refused");
  assert.equal(code, 0);
  assert.partialDeepStrictEqual(JSON.parse(out), { is: "refused", why: "No such cash-out", header: "h", body: "b" });
  const old = new DatabaseSync(join(dir, "seen.db"));
  old.exec("DROP TABLE asked");
  old.close();
  assert.deepEqual(await ask("member-main.ts", "--dir", dir, "--refused"), { code: 0, out: "", err: "" });
  writeFileSync(join(dir, "refused.jsonl"), `${JSON.stringify({ at: "then", why: "No such commit", header: "h", body: "b" })}\n`);
  assert.deepEqual(JSON.parse((await ask("member-main.ts", "--dir", dir, "--refused")).out), { is: "refused", at: "then", why: "No such commit", header: "h", body: "b" });
  // A stop in the middle of a line hides none of the others.
  const [first, last] = ["first", "last"].map((body) => JSON.stringify({ at: "then", why: "No such commit", header: "h", body }));
  writeFileSync(join(dir, "refused.jsonl"), `${first}\n${first!.slice(0, 30)}\n${last}\n`);
  const torn = await ask("member-main.ts", "--dir", dir, "--refused");
  assert.deepEqual([torn.code, torn.out.trim().split("\n").map((line) => JSON.parse(line).body)], [0, ["first", "last"]]);
  assert.match(torn.err, /^Line 2 of .*refused\.jsonl isn't whole/);
  const other = folder(t);
  assert.match((await ask("member-main.ts", "--dir", other)).err, /Name the session to watch over/);
  const { code: failed, err } = await ask("member-main.ts", "--dir", other, "--session", "http://127.0.0.1:9", "--rpc", "https://me:SECRET@rpc.example");
  assert.equal(failed, 1);
  assert.match(err, /takes no name or password/);
  // Without --session it calls the one in its folder. That folder has no key any more, so it ends there.
  writeFileSync(join(other, "session.json"), JSON.stringify({ address: "http://127.0.0.1:9/" }));
  assert.match((await ask("member-main.ts", "--dir", other)).err, /key\.json is missing/);
});

test("a change that needs our engine is refused before anything goes to Stellar", { timeout: 60_000 }, async (t) => {
  const dir = folder(t);
  for (const args of [["propose", "--add", "GA"], ["finish"]]) {
    const { code, err } = await ask("change-main.ts", ...args, "--dir", dir);
    assert.equal(code, 1);
    assert.match(err, /needs Flyby's build of the engine/);
  }
});

test("a member goes on in the folder that it had below gateway, and makes no new key beside it", { timeout: 60_000 }, async (t) => {
  const dir = folder(t);
  for (const path of ["gateway/src", "apps/ending.ts", "contracts/engine", "package.json"]) cpSync(join(root, path), join(dir, path), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  const key = async (...args: string[]) => {
    const child = spawn(process.execPath, ["gateway/src/member-main.ts", "--key", ...args], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    const [out, err] = await Promise.all([child.stdout, child.stderr].map(async (stream) => (await stream.toArray()).join("")));
    return { key: out!.trim(), err: err! };
  };
  const old = await key("--dir", "gateway/data/member");
  assert.match(old.key, /^G[A-Z2-7]{55}$/);
  const again = await key();
  assert.equal(again.key, old.key);
  assert.match(again.err, /gateway\/data\/member/);
  assert(!existsSync(join(dir, "data/member")));
  // One that is there goes before it.
  const other = await key("--dir", "data/member");
  assert.notEqual(other.key, old.key);
  assert.deepEqual(await key(), { key: other.key, err: "" });
});
