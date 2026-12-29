import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { NETWORKS } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { unfit } from "../src/install.ts";
import { THRUPUT } from "../src/version.ts";
import { registered } from "./registered.ts";

/** Its build.ts names no finished builds, or this one from this address, so that nothing here is really fetched. */
function noBuilds(dir: string, from = "", sha256 = "") {
  const build = readFileSync(new URL("../src/build.ts", import.meta.url), "utf8");
  const made = build.replace(/^const FROM = .*$/m, `const FROM = "${from}";`).replace(/^(export const BUILDS.*= \{)\n[^]*?^\};$/m, sha256 ? `$1 "darwin-arm64": { file: "e.tgz", sha256: "${sha256}", mb: 1 } };\nBUILDS["linux-x64"] = BUILDS["linux-arm64"] = BUILDS["darwin-arm64"]!;` : "$1};");
  assert.ok(!made.includes("github.com/FlybyNetwork"));
  writeFileSync(join(dir, "gateway/src/build.ts"), made);
}

/** A copy of the repository with only these in it, as .tools is looked for beside them. */
function folder(t: TestContext, ...names: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [src, bin] = [join(dir, "gateway/src"), join(dir, "bin")];
  for (const one of [src, bin]) mkdirSync(one, { recursive: true });
  for (const name of ["install.ts", "version.ts", ...names]) cpSync(new URL(`../src/${name}`, import.meta.url), join(src, name));
  noBuilds(dir);
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  return { dir, bin };
}

test("the engine is installed once, and without Rust it says what to do", (t) => {
  const { dir, bin } = folder(t);
  writeFileSync(join(dir, "run.ts"), 'import { installEngine, use } from "./gateway/src/install.ts"; if (process.argv[2] === "use") use(process.argv[3]!); else try { installEngine(console.log, { instead: ", or not", release: process.argv[2] === "release" }); } catch (e) { console.log((e as Error).message); }');
  const run = (FLYBY_ENGINE = "", ...args: string[]) => spawnSync(process.execPath, ["run.ts", ...args], { cwd: dir, encoding: "utf8", env: { PATH: bin, FLYBY_ENGINE } }).stdout;

  assert.equal(run(), "Install Rust first (https://rustup.rs), or not.\n");
  // It is given its folder last, and puts the engine there.
  writeFileSync(join(bin, "cargo"), `#!/bin/sh
[ "$1" = --version ] && exit
echo "cargo $1 $2 $4"
for to; do :; done
/bin/mkdir -p "$to/bin"
printf '#!/bin/sh\\necho "thruput ${THRUPUT} (test)"\\n' > "$to/bin/thruput"
/bin/chmod +x "$to/bin/thruput"
`, { mode: 0o755 });
  assert.match(run("elsewhere"), /^FLYBY_ENGINE names .*elsewhere, which has no thruput/);
  assert.equal(run(), `Installing Thruput ${THRUPUT}. This takes a few minutes, once.\ncargo install thruput ${THRUPUT}\n`);
  assert.equal(run(), "");
  const runs = (env = {}) => spawnSync("thruput", ["--version"], { encoding: "utf8", env: { PATH: `${join(dir, ".tools/bin")}:/usr/bin:/bin`, ...env } }).stdout;
  assert.equal(runs(), `thruput ${THRUPUT} (test)\n`);

  // Our build takes its place for everything that looks there, also from a clone that was moved, and the release takes it again without another install.
  const engine = (folder: string, version: string) => {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, "thruput"), `#!/bin/sh\necho "thruput ${version} $# $2"\n`, { mode: 0o755 });
    return join(dir, folder);
  };
  const ours = engine(".tools/engine-1", `${THRUPUT} (test) flyby.1`);
  run("", "use", ours);
  assert.equal(run(), "");
  assert.match(runs(), / flyby\.1 1 \n$/);
  assert.match(spawnSync(join(dir, ".tools/bin/thruput"), ["a", "b  c"], { encoding: "utf8" }).stdout, / flyby\.1 2 b  c\n$/);
  const moved = `${dir}-moved`;
  t.after(() => rmSync(moved, { recursive: true, force: true }));
  cpSync(dir, moved, { recursive: true });
  rmSync(join(moved, ".tools/engine-1/thruput"));
  assert.equal(spawnSync(join(moved, ".tools/bin/thruput"), { encoding: "utf8" }).stdout, "", "it runs the one of its own clone");
  assert.equal(run("", "release"), "");
  assert.equal(runs(), `thruput ${THRUPUT} (test)\n`);

  // Somebody without Rust keeps the engine that works, also if it was only a question.
  const [cargo, release] = [join(bin, "cargo"), join(dir, ".tools/release")];
  renameSync(cargo, `${cargo}.away`);
  renameSync(release, `${release}.away`);
  run("", "use", ours);
  assert.equal(run("", "release"), "Install Rust first (https://rustup.rs), or not.\n");
  assert.match(runs(), / flyby\.1 /);
  renameSync(`${cargo}.away`, cargo);
  // Whatever we didn't put into .tools/bin is kept, with what it came with, also beside an older release.
  rmSync(`${release}.away`, { recursive: true });
  engine(".tools/release/bin", "0.48.0");
  const inBin = join(dir, ".tools/bin");
  rmSync(join(inBin, "thruput"));
  engine(".tools/bin", `${THRUPUT} (cargo's)`);
  run("", "use", ours);
  assert.match(runs(), / flyby\.1 /);
  assert.equal(run("", "release"), "");
  assert.match(runs(), /\(cargo's\)/);
  rmSync(join(inBin, "thruput"));
  engine(".tools/bin", `${THRUPUT} (their own) flyby.9`);
  writeFileSync(join(inBin, "hog-devnode"), "theirs");
  assert.equal(run("", "release"), "");
  assert.match(runs(), /\(cargo's\)/);
  engine("bin", `${THRUPUT} (on the PATH)`);
  engine(".tools/bin", `${THRUPUT} (another) flyby.8`);
  assert.equal(run("", "release"), "");
  assert.ok(!existsSync(join(inBin, "thruput")), "so that the one on the PATH runs");
  rmSync(join(bin, "thruput"));
  const kept = readdirSync(join(dir, ".tools")).filter((name) => name.startsWith("kept-"));
  assert.equal(kept.length, 3);
  assert.ok(kept.every((name) => new RegExp(`^kept-${THRUPUT}-[0-9a-f]{12}$`).test(name)), String(kept));
  assert.deepEqual(kept.filter((name) => existsSync(join(dir, ".tools", name, "hog-devnode"))).length, 1);
  for (const name of [...kept, "release"]) rmSync(join(dir, ".tools", name), { recursive: true });

  // A build that lacks a file is told of, as it can still say its version.
  engine(".tools/engine-1", `${THRUPUT} (test) flyby.1`);
  run("", "use", ours);
  writeFileSync(join(ours, "files.txt"), "5 contracts/first\n");
  assert.match(run(), /^The engine in .*engine-1 lacks some of its files\. `npm start` alone fetches it again\.\nInstalling Thruput/);
  assert.equal(runs(), `thruput ${THRUPUT} (test)\n`);

  // One that is gone, or of another version, isn't in the way.
  run("", "use", ours);
  rmSync(ours, { recursive: true });
  assert.equal(run(), "");
  assert.equal(runs(), `thruput ${THRUPUT} (test)\n`);
  run("", "use", engine(".tools/engine-0", "0.1.0"));
  assert.equal(run(), "");
  assert.equal(runs(), `thruput ${THRUPUT} (test)\n`);
});

test("a Mac with an Intel chip is told so before anything is built, and no other computer is", () => {
  const mac = { platform: "darwin", arch: "x64" };
  const no = () => { throw new Error("unknown oid"); };
  assert.match(unfit(mac, no)!, /Intel chip/);
  assert.match(unfit(mac, () => false)!, /Intel chip/);
  assert.equal(unfit(mac, () => true), undefined);
  for (const one of [{ platform: "darwin", arch: "arm64" }, { platform: "linux", arch: "x64" }]) assert.equal(unfit(one, no), undefined);
});

/** A cargo that never gets there, with a compiler that only SIGKILL ends if it's `stubborn`. Gives the pids of both once they run. */
function endlessCargo(dir: string, bin: string, stubborn = false) {
  const file = join(dir, "pids");
  writeFileSync(join(bin, "cargo"), `#!/bin/sh
[ "$1" = --version ] && exit
/bin/sh -c '${stubborn ? 'trap "" TERM; ' : ""}echo $$ >> "${file}"; while :; do /bin/sleep 0.1; done' &
echo $$ >> "${file}"
wait
`, { mode: 0o755 });
  return async () => {
    let pids: number[] = [];
    for (let i = 0; pids.length < 2; i++) {
      assert(i < 400, "it was never asked");
      await sleep(50);
      if (existsSync(file)) pids = readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
    }
    rmSync(file);
    return pids;
  };
}

/** The first of two that nobody has, for a program and its engine. Below those the system hands out, which other tests get. */
async function freePorts(): Promise<number> {
  const isFree = (port: number) => new Promise<boolean>((done) => {
    const probe = createSocketServer().once("error", () => done(false)).listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
  const port = randomInt(10_000, 30_000);
  return await isFree(port) && await isFree(port + 1) ? port : freePorts();
}

async function areGone(pids: number[]) {
  const isThere = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  for (let i = 0; pids.some(isThere); i++) {
    assert(i < 40, "something of the install still runs");
    await sleep(50);
  }
}

test("an install that nobody waits for any more leaves nothing behind, and one that fails says so", async (t) => {
  const { dir, bin } = folder(t);
  const asked = endlessCargo(dir, bin, true);
  writeFileSync(join(dir, "run.ts"), `import { installUntil } from "./gateway/src/install.ts";
const stop = new AbortController();
process.on("SIGTERM", () => stop.abort()).on("SIGINT", () => process.exit(3));
await installUntil(process.argv[2] ? AbortSignal.abort() : stop.signal, console.log).then(() => console.log("installed"), (e) => console.log(e.message));`);
  const run = (...args: string[]) => spawnSync(process.execPath, ["run.ts", ...args], { cwd: dir, encoding: "utf8", env: { PATH: bin } }).stdout.split("\n").slice(0, -1);
  assert.deepEqual(run("stopped"), ["This operation was aborted"]);
  // A stop, and an end that waits for nothing.
  for (const [signal, code] of [["SIGTERM", 0], ["SIGINT", 3]] as const) {
    const child = spawn(process.execPath, ["run.ts"], { cwd: dir, stdio: "ignore", env: { PATH: bin } });
    const pids = await asked();
    child.kill(signal);
    assert.deepEqual(await once(child, "exit"), [code, null]);
    await areGone(pids);
  }
  const none = "There's no build of the engine with our patches for this system. Going on with Thruput's release.";
  const begins = `Installing Thruput ${THRUPUT}. This takes a few minutes, once.`;
  const stopped = `The install of Thruput ${THRUPUT} was stopped. The same command begins it again`;
  for (const [how, end] of [["exit 101", `Thruput ${THRUPUT} couldn't be installed. What cargo says about it is above`], ["kill -INT $$", stopped], ["kill -HUP $$", stopped], ["exit 0", "installed"]] as const) {
    writeFileSync(join(bin, "cargo"), `#!/bin/sh\n[ "$1" = --version ] || { /bin/mkdir -p .tools/release/bin; ${how}; }\n`, { mode: 0o755 });
    assert.deepEqual(run(), [none, begins, end]);
  }
});

test("a witness or a member that is stopped during the install says so, and leaves nothing behind", async (t) => {
  const { dir, bin } = folder(t);
  const root = join(import.meta.dirname, "../..");
  for (const path of ["gateway/src", "apps/ending.ts"]) cpSync(join(root, path), join(dir, path), { recursive: true });
  noBuilds(dir);
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  const hub = StrKey.encodeContract(Buffer.alloc(32, 1));
  const none = "11111111111111111111111111111111";
  const status = { network: NETWORKS.testnet, hub, operator: 1, account: none, port: none, tasks: none, random: none, keys: none, tokens: [], block: 5000 };
  const answers = async (answer: (asked: string) => unknown) => {
    const server = createServer(async (request, response) => void response.end(JSON.stringify(await answer(await text(request)))));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  };
  const [session, stellar] = await Promise.all([answers(() => status), answers(registered(hub))]);
  const asked = endlessCargo(dir, bin);
  const witness = [["gateway/src/witness-main.ts", "--to", "4000"], 21, /Installing Thruput .*\n(.*\n)*.*COULDN'T CHECK: It was stopped before block 4,000 was done\. The same command goes on from here\n$/] as const;
  const member = [["gateway/src/member-main.ts", "--network", "testnet"], 0, /"kind":"ready"(.*\n)*.*"kind":"installing".*\n.*"kind":"stopped"}\n$/] as const;
  for (const [[args, ends, says], signal, isAll] of [witness, member].flatMap((one) => [[one, "SIGTERM", false], [one, "SIGINT", true], [one, "SIGHUP", true]] as const)) {
    const child = spawn(process.execPath, [...args, "--session", session, "--dir", "data", "--port", String(await freePorts()), "--rpc", stellar],
      { cwd: dir, detached: true, stdio: ["ignore", "pipe", "ignore"], env: { PATH: `${bin}:/usr/bin:/bin`, FLYBY_ENGINE: "" } });
    t.after(() => child.kill("SIGKILL"));
    const said = text(child.stdout);
    const code = once(child, "exit").then(([code]) => code);
    const pids = await asked();
    // A terminal tells all of them.
    process.kill(isAll ? -child.pid! : child.pid!, signal);
    assert.equal(await Promise.race([code, sleep(10_000, "still running", { ref: false })]), ends);
    assert.match(await said, says);
    await areGone(pids);
  }
});

test("without the packages a witness and a member say what to do", (t) => {
  const { dir } = folder(t, "witness-main.ts", "verdict.ts", "member-main.ts");
  mkdirSync(join(dir, "apps"));
  cpSync(new URL("../../apps/ending.ts", import.meta.url), join(dir, "apps/ending.ts"));
  const { status, stdout } = spawnSync(process.execPath, ["gateway/src/witness-main.ts", "--session", "http://127.0.0.1:1"], { cwd: dir, encoding: "utf8" });
  assert.equal(status, 21);
  assert.match(stdout, /COULDN'T CHECK: Its packages are missing\. Run `npm ci`/);
  const member = spawnSync(process.execPath, ["gateway/src/member-main.ts", "--session", "http://127.0.0.1:1"], { cwd: dir, encoding: "utf8" });
  assert.deepEqual([member.status, member.stderr], [1, "Its packages are missing. Run `npm ci` in the root folder first\n"]);
});

test("without an engine and without Rust a gateway, a member and a witness fetch our build, and a stop ends that", async (t) => {
  const { dir, bin } = folder(t);
  const packed = join(dir, "packed");
  mkdirSync(packed);
  for (const name of ["thruput", "hog-devnode"]) writeFileSync(join(packed, name), `#!/bin/sh\necho "${name} ${THRUPUT} (test) flyby.1"\n`, { mode: 0o755 });
  const archive = spawnSync("tar", ["-czf", "-", "-C", packed, "."]).stdout;
  let isSlow = true;
  const server = createServer((_, response) => void (isSlow ? response.write(archive.subarray(0, 9)) : response.end(archive)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => (server.closeAllConnections(), server.close()));
  noBuilds(dir, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, createHash("sha256").update(archive).digest("hex"));
  writeFileSync(join(dir, "run.ts"), `import { installUntil } from "./gateway/src/install.ts";
const stop = new AbortController();
process.on("SIGTERM", () => stop.abort());
await installUntil(stop.signal, console.log).then(() => console.log("there"), (e) => console.log(e.name));`);
  const run = async (stopped = false) => {
    const child = spawn(process.execPath, ["run.ts"], { cwd: dir, stdio: ["ignore", "pipe", "inherit"], env: { PATH: `${bin}:/usr/bin:/bin` } });
    if (stopped) setTimeout(() => child.kill("SIGTERM"), 1500);
    return text(child.stdout);
  };
  assert.match(await run(true), /^Fetching .*\nAbortError\n$/);
  isSlow = false;
  assert.match(await run(), /^Fetching .*\nthere\n$/);
  assert.equal(await run(), "there\n");
  assert.match(spawnSync(join(dir, ".tools/bin/thruput"), { encoding: "utf8" }).stdout, / flyby\.1\n$/);
});
