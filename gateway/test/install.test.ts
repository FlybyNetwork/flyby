import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { NETWORKS } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { listOf } from "../src/build.ts";
import { unfit } from "../src/install.ts";
import { CORE, THRUPUT } from "../src/version.ts";
import { registered } from "./registered.ts";

/** Its build.ts names no finished builds, or this one from this address, so that nothing here is really fetched. */
function noBuilds(dir: string, from = "", sha256 = "") {
  const build = readFileSync(new URL("../src/build.ts", import.meta.url), "utf8");
  const made = build.replace(/^const FROM = .*$/m, `const FROM = "${from}";`).replace(/^(export const BUILDS.*= \{)\n[^]*?^\};$/m, sha256 ? `$1 "darwin-arm64": { file: "e.tgz", sha256: "${sha256}", mb: 1 } };\nBUILDS["linux-x64"] = BUILDS["linux-arm64"] = BUILDS["darwin-arm64"]!;` : "$1};")
    // Also where our real builds don't run.
    .replace(/^function system\(\) \{\n[^]*?^\}/m, (real) => (sha256 ? 'const system = () => "darwin-arm64";' : real));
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

/** Puts an engine there that says this version of itself, and one with patches has its core beside it. */
function engine(folder: string, version = `${THRUPUT} (test)`) {
  mkdirSync(folder, { recursive: true });
  if (version.includes("flyby.")) writeFileSync(join(folder, "hog-devnode"), `#!/bin/sh\necho "hog-devnode ${CORE}"\n`, { mode: 0o755 });
  writeFileSync(join(folder, "thruput"), `#!/bin/sh\necho "thruput ${version}"\n`, { mode: 0o755 });
  return folder;
}

test("the engine is installed once, and without Rust it says what to do", (t) => {
  const { dir, bin } = folder(t);
  writeFileSync(join(dir, "run.ts"), 'import { getEngine } from "./gateway/src/install.ts"; await getEngine(console.log, { instead: ", or not" }).then((it) => console.log(it.folder), (e) => console.log(e.message));');
  const run = (FLYBY_ENGINE = "") => spawnSync(process.execPath, ["run.ts"], { cwd: dir, encoding: "utf8", env: { PATH: bin, FLYBY_ENGINE } }).stdout;

  assert.equal(run(), "Install Rust first (https://rustup.rs), or not.\n");
  writeFileSync(join(bin, "cargo"), "#!/no/loader\n", { mode: 0o755 });
  assert.equal(run(), "cargo doesn't start: its loader or a library is missing\n");
  writeFileSync(join(bin, "cargo"), "#!/bin/sh\necho 'rustup could not choose a version of cargo' >&2; exit 1\n", { mode: 0o755 });
  assert.equal(run(), "cargo doesn't start: rustup could not choose a version of cargo\n");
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
  const stuck = engine(join(dir, "stuck"), "0.1.0 flyby.1");
  assert.match(run("stuck"), /^FLYBY_ENGINE names .*stuck, which has no thruput/);
  engine(stuck, `${THRUPUT} (test) flyby.1`);
  for (const name of ["hog-devnode", "thruput"]) {
    writeFileSync(join(stuck, name), "#!/bin/sh\necho 'cannot open libssl.so.3' >&2; exit 127\n");
    assert.match(run("stuck"), new RegExp(`^FLYBY_ENGINE names .*stuck, but .*stuck/${name} doesn't start: cannot open libssl\\.so\\.3\n$`));
  }
  writeFileSync(join(stuck, "thruput"), "#!/lib/no-loader\n");
  assert.match(run("stuck"), /stuck\/thruput doesn't start: its loader or a library is missing\n$/);
  const made = `${join(realpathSync(dir), ".tools/release/bin")}\n`;
  assert.equal(run(), `Installing Thruput ${THRUPUT}. This takes a few minutes, once.\ncargo install thruput ${THRUPUT}\n${made}`);
  assert.equal(run(), made);
});

test("our build runs before any other engine, `--release` takes another, and none that somebody else put there is touched", (t) => {
  const { dir: at, bin } = folder(t), dir = realpathSync(at);
  noBuilds(dir, "http://127.0.0.1:9/", "0".repeat(64));
  writeFileSync(join(dir, "run.ts"), 'import { about, getEngine } from "./gateway/src/install.ts"; const release = process.argv[2] === "release"; await getEngine(console.log, { release }).then((it) => console.log(about(it, { release, named: !!process.env.FLYBY_ENGINE })), (e) => console.log(e.message));');
  const run = (how = "", FLYBY_ENGINE = "") => spawnSync(process.execPath, ["run.ts", how], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, FLYBY_ENGINE } }).stdout;
  const [theirs, onPath, release, ours] = [".tools/bin", "bin", ".tools/release/bin", `.tools/engine-${"0".repeat(12)}`].map((name) => join(dir, name)) as [string, string, string, string];
  const from = (folder: string) => new RegExp(`^The engine is thruput ${THRUPUT.replaceAll(".", "\\.")} .* with hog-devnode ${CORE.replaceAll(".", "\\.")}, from ${folder.replaceAll(".", "\\.")}\\. `);
  const plain = "`npm start` without --release takes the build with our patches", other = "`npm start -- --release` takes Thruput's own release.";

  engine(release);
  assert.match(run(), from(release));
  engine(onPath);
  assert.match(run(), from(onPath));
  // Also one with patches.
  engine(theirs, `${THRUPUT} (theirs) flyby.9`);
  const kept = () => readdirSync(theirs).map((name) => [name, readFileSync(join(theirs, name), "utf8")]);
  const before = kept();
  assert.match(run(), from(theirs));
  assert.match(run("release"), from(onPath));

  engine(ours, `${THRUPUT} (test) flyby.1`);
  writeFileSync(join(ours, "files.txt"), listOf(ours));
  assert.match(run(), from(ours));
  assert.ok(run().endsWith(`${other}\n`));
  assert.match(run("release"), from(onPath));
  assert.ok(run("release").includes(plain));
  assert.match(run("", release), from(release));
  assert.match(run("", release), /FLYBY_ENGINE names it\. Without that/);

  // It can still say its version then.
  rmSync(join(ours, "hog-devnode"));
  const [says, then] = run().split("\n");
  assert.equal(says, `The engine in ${ours} lacks some of its files, or they were changed, so it isn't used. \`npm start\` alone fetches it again.`);
  assert.match(then!, from(theirs));
  // One of another version isn't in the way.
  rmSync(ours, { recursive: true });
  // The release never runs with a core that may have patches: neither one beside it nor one on the PATH.
  engine(theirs);
  assert.match(run("release"), from(onPath));
  const args = 'import { findEngine } from "./gateway/src/install.ts"; console.log((await findEngine(process.argv[1] === "release"))!.core.join(" "));';
  const core = (...how: string[]) => spawnSync(process.execPath, ["--input-type=module-typescript", "-e", args, ...how], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${theirs}` } }).stdout.trim();
  assert.equal(core("release"), `--hog-devnode-version ${CORE}`);
  assert.equal(core(), `--hog-devnode-binary ${join(theirs, "hog-devnode")}`);
  engine(theirs, `${THRUPUT} (theirs) flyby.9`);
  engine(onPath, "0.1.0");
  assert.match(run("release"), from(release));
  assert.deepEqual(kept(), before);
});

test("an engine that is there and doesn't start is named with the reason, wherever it is and whoever looks for one", (t) => {
  const { dir: at, bin } = folder(t), dir = realpathSync(at);
  cpSync(new URL("../src", import.meta.url), join(dir, "gateway/src"), { recursive: true });
  noBuilds(dir, "http://127.0.0.1:9/", "0".repeat(64));
  symlinkSync(new URL("../../node_modules", import.meta.url), join(dir, "node_modules"));
  mkdirSync(join(dir, "contracts"));
  cpSync(new URL("../../contracts/build.sh", import.meta.url), join(dir, "contracts/build.sh"));
  symlinkSync(process.execPath, join(bin, "node"));
  const { contracts } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).scripts;
  const looks = {
    setup: "node -e 'import(\"./gateway/src/install.ts\").then((it) => it.getEngine(console.log)).catch((e) => console.log(e.message))'",
    session: "node -e 'import(\"./gateway/src/node.ts\").then((it) => it.engine()).catch((e) => console.log(e.message))'",
    contracts,
  };
  const places = { "FLYBY_ENGINE": "named", "our build": `.tools/engine-${"0".repeat(12)}`, "somebody's": ".tools/bin", "the PATH": "other", "Thruput's release": ".tools/release/bin" };
  for (const [place, folder] of Object.entries(places)) {
    const [there, ends] = [join(dir, folder), folder === ".tools/release/bin" ? "kill -KILL $$" : "echo cannot open libssl.so.3 >&2; exit 127"];
    engine(there, folder.includes("engine-") ? `${THRUPUT} (test) flyby.1` : undefined);
    writeFileSync(join(there, "thruput"), `#!/bin/sh\n${ends}\n`);
    if (folder.includes("engine-")) writeFileSync(join(there, "files.txt"), listOf(there));
    const why = `${join(there, "thruput")} doesn't start: ${ends.startsWith("kill") ? "it ended with SIGKILL" : "cannot open libssl.so.3"}`;
    for (const [who, command] of Object.entries(looks)) {
      const env = { PATH: `${bin}:${join(dir, "other")}:/usr/bin:/bin`, FLYBY_ENGINE: place === "FLYBY_ENGINE" ? there : "" };
      const { stdout, stderr } = spawnSync("/bin/sh", ["-c", command], { cwd: dir, encoding: "utf8", env });
      assert.equal((stdout + stderr).split(why).length, 2, `${who} on ${place}: ${stdout}${stderr}`);
    }
    rmSync(there, { recursive: true });
  }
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
  const made = "/bin/mkdir -p .tools/release/bin; printf '#!/bin/sh\\necho \"thruput " + THRUPUT + " x\"\\n' > .tools/release/bin/thruput; /bin/chmod +x .tools/release/bin/thruput";
  for (const [how, end] of [["exit 101", `Thruput ${THRUPUT} couldn't be installed. What cargo says about it is above`], ["kill -INT $$", stopped], ["kill -HUP $$", stopped], ["exit 0", `Thruput ${THRUPUT} couldn't be installed. What cargo says about it is above`], [made, "installed"]] as const) {
    writeFileSync(join(bin, "cargo"), `#!/bin/sh\n[ "$1" = --version ] || { ${how}; }\n`, { mode: 0o755 });
    assert.deepEqual(run().filter((line) => !line.startsWith("The engine is ")), [none, begins, end]);
  }
  rmSync(join(dir, ".tools"), { recursive: true });
  writeFileSync(join(bin, "cargo"), `#!/bin/sh\n[ "$1" = --version ] || { ${made.replace(/echo "[^"]*"/, "echo cannot open libssl.so.3 >\&2; exit 127")}; }\n`, { mode: 0o755 });
  assert.deepEqual(run(), [none, begins, `Thruput ${THRUPUT} is installed, but ${join(realpathSync(dir), ".tools/release/bin/thruput")} doesn't start: cannot open libssl.so.3`]);
});

test("a gateway, a witness or a member that is stopped during the install says so, and leaves nothing behind", async (t) => {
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
  const [session, own, stellar] = await Promise.all([answers(() => status), answers(() => ({ ...status, network: NETWORKS.local })), answers(registered(hub))]);
  const asked = endlessCargo(dir, bin);
  const witness = [["gateway/src/witness-main.ts", "--session", session, "--to", "4000"], 21, /Installing Thruput .*\n(.*\n)*.*COULDN'T CHECK: It was stopped before block 4,000 was done\. The same command goes on from here\n$/] as const;
  const member = [["gateway/src/member-main.ts", "--session", own, "--json"], 0, /"kind":"ready"(.*\n)*.*"kind":"installing".*\n.*"kind":"stopped"}\n$/] as const;
  const gateway = [["gateway/src/main.ts", "--network", "testnet"], 0, /"kind":"installing".*\n$/] as const;
  const theirs = ["--session", session, "--rpc", stellar];
  const all = [witness, member].flatMap((one) => [[one, "SIGTERM", false], [one, "SIGINT", true], [one, "SIGHUP", true]] as const);
  for (const [[args, ends, says], signal, isAll] of [...all, [gateway, "SIGTERM", false], [gateway, "SIGINT", true]] as const) {
    const child = spawn(process.execPath, [...args, "--dir", "data", "--port", String(await freePorts()), ...(args === gateway[0] ? [] : theirs)],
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
  const { dir } = folder(t, "witness-main.ts", "verdict.ts", "member-main.ts", "plainly.ts", "node.ts", "pace.ts", "ports.ts", "space.ts", "text.ts");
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
  engine(packed, `${THRUPUT} (test) flyby.1`);
  const archive = spawnSync("tar", ["-czf", "-", "-C", packed, "."]).stdout;
  let isSlow = true;
  const server = createServer((_, response) => void (isSlow ? response.write(archive.subarray(0, 9)) : response.end(archive)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => (server.closeAllConnections(), server.close()));
  noBuilds(dir, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, createHash("sha256").update(archive).digest("hex"));
  writeFileSync(join(dir, "run.ts"), `import { installUntil } from "./gateway/src/install.ts";
const stop = new AbortController();
process.on("SIGTERM", () => stop.abort());
await installUntil(stop.signal, console.log, Number(process.env.LEAST)).then(() => console.log("there"), (e) => console.log(e.name));`);
  const run = async (stopped = false, FLYBY_ENGINE = "", LEAST = "0") => {
    const child = spawn(process.execPath, ["run.ts"], { cwd: dir, stdio: ["ignore", "pipe", "inherit"], env: { PATH: `${bin}:/usr/bin:/bin`, FLYBY_ENGINE, LEAST } });
    if (stopped) setTimeout(() => child.kill("SIGTERM"), 1500);
    return text(child.stdout);
  };
  assert.match(await run(true), /^Fetching .*\nAbortError\n$/);
  isSlow = false;
  // A terminal's Ctrl-C reaches all that belongs to this program, also while the archive is unpacked.
  writeFileSync(join(bin, "tar"), "#!/bin/sh\necho > unpacking\nexec /bin/sleep 30\n", { mode: 0o755 });
  writeFileSync(join(dir, "stop.ts"), 'process.on("SIGINT", () => process.exit(3)); await import("./run.ts");');
  const child = spawn(process.execPath, ["stop.ts"], { cwd: dir, detached: true, stdio: ["ignore", "pipe", "inherit"], env: { PATH: `${bin}:/usr/bin:/bin` } });
  const said = text(child.stdout), tools = join(dir, ".tools");
  while (!(existsSync(tools) && readdirSync(tools).some((name) => existsSync(join(tools, name, "unpacking"))))) await sleep(20);
  process.kill(-child.pid!, "SIGINT");
  assert.deepEqual(await once(child, "exit"), [3, null]);
  assert.match(await said, /^Fetching .*\n$/);
  assert.deepEqual(readdirSync(tools), []);
  rmSync(join(bin, "tar"));
  assert.match(await run(), /^Fetching .*\nThe engine is thruput .* flyby\.1 with hog-devnode .*, from .*engine-.*\nthere\n$/);
  assert.match(await run(), /^The engine is .*\nthere\n$/);
  assert.match(await run(false, packed), /^The engine is thruput .*, from .*packed\. FLYBY_ENGINE names it\. .*\nthere\n$/);
  assert.ok(!existsSync(join(dir, ".tools/bin")));
  // A council needs a build of ours, also where another engine is there already.
  rmSync(tools, { recursive: true });
  engine(join(tools, "bin"));
  assert.match(await run(), /^The engine is .*, from .*\.tools\/bin\. /);
  assert.match(await run(false, "", "1"), /^Fetching .*\nThe engine is thruput .* flyby\.1 with /);
});
