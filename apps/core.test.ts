import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { changed, coreFiles, kept, makeCore, SCRIPTS, tracesIn } from "../core.ts";
import * as install from "../gateway/src/install.ts";
import { command, makeRelease, notesOf, whyNot } from "../release.ts";
import { pack } from "../sdk/pack.ts";
import { FILE, fileOf } from "../sdk/src/project.ts";

const text = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
// Without what was deleted and not committed yet.
const all = kept().filter((file) => existsSync(new URL(`../${file}`, import.meta.url)));
const about = JSON.parse(text("package.json")) as { version: string };
/** Why a test is left out that makes the archive. A cargo that is there but fails is no reason. */
const skip = (spawnSync("cargo", ["--version"]).error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && "needs Rust, https://rustup.rs";

test("the core's archive has all that its files import, and nothing of another app", () => {
  const files = coreFiles(all);
  for (const file of ["stellar/hub/src/lib.rs", "engine/port/src/lib.rs", "gateway/src/bridge.ts", "gateway/src/witness-main.ts", "gateway/test/roundtrip.test.ts", "sdk/src/index.ts", "apps/starter/src/main.ts", "LICENSE"]) {
    assert(files.includes(file), file);
  }
  assert.deepEqual(files.filter((file) => /^(site|live|apps\/(?!starter)[^/]+)\//.test(file)), []);
});

test("the archive's commands call what is there, and build contracts with the engine that its setup installs", () => {
  const [, called] = /\bit\.(\w+)\(/.exec(SCRIPTS.setup!)!;
  assert.equal(typeof install[called as keyof typeof install], "function", called);
  assert.equal(SCRIPTS.contracts, JSON.parse(text("package.json")).scripts.contracts);
  const files = coreFiles(all);
  // A project's own commands are in sdk/src/create.ts.
  for (const file of files.filter((file) => /^(gateway\/src|examples)\//.test(file))) {
    for (const [, name] of text(file).matchAll(/`?npm run ([a-z][\w:-]*)/g)) assert(name! in SCRIPTS, `${file} names npm run ${name}`);
    // What isn't here is said to be the repository's.
    const said = changed(file, text(file)).replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    for (const [path] of said.matchAll(/(?<!repository's |[\w./"])(?:(?:apps|evidence|live|site)\/[\w./-]*\w|engine-patches)/g)) assert(files.includes(path), `${file} names ${path}`);
  }
  for (const name of ["setup", "start", "operator", "member"]) assert.equal(SCRIPTS[`pre${name}`], "node old-node.cjs");
  for (const script of Object.values(SCRIPTS)) {
    const [, at = ""] = /^cd (\S+) && /.exec(script) ?? [];
    for (const [file] of script.matchAll(/(?<=[\s"']|\.\/)\w[\w/-]*\.(?:c?js|ts|sh)\b/g)) assert(files.includes(join(at, file)), file);
  }
});

test("a file of the core that comes to need an app, the site or the wallets is named", () => {
  for (const needs of ["../../apps/tapline/src/player.ts", "../../site/src/frame.ts", "../../apps/wallet.ts", "../../start.ts"]) {
    const read = (file: string) => text(file) + (file === "gateway/src/main.ts" ? `import { any } from "${needs}";` : "");
    assert.throws(() => coreFiles(all, read), { message: `gateway/src/main.ts needs ${needs.slice(6)}, which the core's archive doesn't have. See core.ts` });
  }
  // Also a contract that is read by its name.
  for (const [code, contract] of [['engineCode("tapline")', "engine/tapline.rv32a"], ['uploadCode(net, Keypair.random(), "flyby_tapline")', "stellar/flyby_tapline.wasm"]]) {
    const reads = (file: string) => text(file) + (file === "gateway/src/main.ts" ? code : "");
    assert.throws(() => coreFiles(all, reads), { message: `gateway/src/main.ts needs contracts/${contract}, which the core's archive doesn't have. See core.ts` });
  }
  // Also a file that a test reads.
  const reads = (file: string) => text(file) + (file === "gateway/test/line.test.ts" ? 'readFileSync(join(root, "live/member.sh"))' : "");
  assert.throws(() => coreFiles(all, reads), /^Error: gateway\/test\/line\.test\.ts needs live\/member\.sh/);
  // Also through a file that comes along.
  const read = (file: string) => text(file) + (file === "apps/ending.ts" ? 'import "./dice/src/dice.ts";' : "");
  assert.throws(() => coreFiles(all, read), /^Error: apps\/ending\.ts needs apps\/dice\/src\/dice\.ts/);
});

const folder = (t: TestContext) => {
  const at = mkdtempSync(join(tmpdir(), "flyby release-"));
  t.after(() => rmSync(at, { recursive: true, force: true }));
  return at;
};

test("an archive that shows who made it or where, or has a link that leads out of it, is refused", (t) => {
  const at = folder(t), file = join(at, "one.tar.gz"), anybody = ["--owner=0", "--group=0", "--numeric-owner"];
  mkdirSync(join(at, "one/in"), { recursive: true });
  const tar = (...how: string[]) => (execFileSync("tar", [...how, "-czf", file, "one"], { cwd: at, env: { ...process.env, COPYFILE_DISABLE: "1" } }), tracesIn(readFileSync(file)));
  const link = (to: string) => (rmSync(join(at, "one/in"), { recursive: true }), mkdirSync(join(at, "one/in")), symlinkSync(to, join(at, "one/in/link")));
  writeFileSync(join(at, "one/a.txt"), "nothing");
  link("../a.txt");
  assert.deepEqual(tar(...anybody), []);
  if (process.getuid!()) assert.match(tar()[0]!, /^one\/ belongs to /);
  for (const to of [join(at, "one/a.txt"), "../../a.txt"]) {
    link(to);
    assert.deepEqual(tar(...anybody), [`one/in/link leads to ${to}`]);
  }
  link("../a.txt");
  writeFileSync(join(at, "one/a.txt"), `${"x".repeat(2000)} /home/${"somebody"}/code`);
  assert.deepEqual(tar(...anybody), ["one/a.txt names /home/somebody"]);
  for (const path of ["/root/code", "/Volumes/disk", "/private/tmp/work", "/private/var/folders/x", "/var/folders/ab/T", "/tmp/flyby-x/y", "/home/\u00e9lan", "C:\\Users\\somebody", "C:\\\\Users\\\\somebody"]) {
    writeFileSync(join(at, "one/a.txt"), `in ${path}`);
    assert.deepEqual(tar(...anybody), [`one/a.txt names ${path}`]);
  }
  writeFileSync(join(at, "one/a.txt"), "crates/serde/src/private/de.rs, sdk/src/bindings/tmp, contracts/tmp/one");
  assert.deepEqual(tar(...anybody), []);
});

test("the look into an archive reads each kind of tar", () => {
  // By hand, as each system's tar writes other kinds.
  const entry = (name: string, { kind = "0", link = "", body = "", prefix = "", magic = "ustar\0" } = {}) => {
    const head = Buffer.alloc(512), data = Buffer.from(body);
    for (const [at, text] of [[0, name], [124, data.length.toString(8).padStart(11, "0")], [156, kind], [157, link], [257, magic], [345, prefix]] as const) head.write(text, at);
    return Buffer.concat([head, data, Buffer.alloc(-data.length & 511)]);
  };
  const pax = (key: string, value: string) => {
    const rest = ` ${key}=${value}\n`, digits = `${rest.length + 3}`.length;
    return entry("PaxHeader/a", { kind: "x", body: `${rest.length + digits}${rest}` });
  };
  const gnu = (kind: string, value: string) => entry("././@LongLink", { kind, body: `${value}\0`, magic: "ustar  " });
  const look = (...entries: Buffer[]) => tracesIn(gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])));
  const [deep, far] = [`one/in/${"d".repeat(60)}/${"e".repeat(60)}`, `/opt/${"z".repeat(120)}`];
  const near = (name = "cut", more = {}) => entry(name, { kind: "2", link: "../../a.txt", ...more });
  assert.deepEqual(look(near()), ["cut leads to ../../a.txt"]);
  assert.deepEqual(look(near("near", { prefix: deep.slice(0, 150) })), []);
  assert.deepEqual(look(gnu("L", `${deep}/near`), near()), []);
  assert.deepEqual(look(pax("path", `${deep}/near`), near()), []);
  // What was said of one entry isn't true of the next.
  assert.deepEqual(look(pax("path", `${deep}/near`), near(), near()), ["cut leads to ../../a.txt"]);
  for (const long of [gnu("K", far), pax("linkpath", far)]) assert.deepEqual(look(long, entry("one/far", { kind: "2", link: far.slice(0, 100) })), [`one/far leads to ${far}`]);
  assert.deepEqual(look(pax("uname", "somebody"), entry("one/a")), ["one/a belongs to somebody"]);
  assert.deepEqual(look(pax("SCHILY.xattr.user.note", "mine"), entry("one/a")), ["one/a has SCHILY.xattr.user.note"]);
});

test("the real archive and the SDK's file show nothing of this computer, also where it makes them in /tmp", { skip }, (t) => {
  const at = folder(t), before = process.env.TMPDIR;
  t.after(() => (before === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = before)));
  for (const TMPDIR of ["/tmp", at]) {
    process.env.TMPDIR = TMPDIR;
    // It throws if it shows something.
    const core = makeCore("0".repeat(40), join(at, "dist"));
    assert.deepEqual(tracesIn(readFileSync(core), "Made from commit 0"), [`flyby-core-${about.version}/README.md names Made from commit 0`]);
    assert.deepEqual(tracesIn(pack("0".repeat(40))), []);
  }
  assert.throws(() => makeCore("of /home/somebody", join(at, "dist")), /README\.md names \/home\/somebody/);
  assert.deepEqual(readdirSync(join(at, "dist")), []);
});

test("a release waits for the public commit, a free tag and the SDK's file on the site, and its command takes any folder", async (t) => {
  const at = folder(t), git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd: at, encoding: "utf8" }).trim();
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  const rev = git("rev-parse", "HEAD"), asked: string[] = [];
  let status = 404;
  const site = createServer((request, response) => (asked.push(request.url!), response.writeHead(status).end())).listen(0, "127.0.0.1");
  t.after(() => site.close());
  await new Promise((done) => site.once("listening", done));
  const why = (version = "1.2.3", commit = rev) => whyNot(version, commit, at, at, `http://127.0.0.1:${(site.address() as AddressInfo).port}/flyby-sdk.tgz`);
  const PATH = process.env.PATH, bin = join(at, "bin");
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = bin;
  assert.match((await why())!, /^Install Rust first/);
  const kept = join(at, "release");
  mkdirSync(kept);
  writeFileSync(join(kept, "notes.md"), "the last one's");
  await assert.rejects(makeRelease(rev, kept), /ENOENT/);
  assert.deepEqual(readdirSync(kept), ["notes.md"]);
  process.env.PATH = `${bin}:${PATH}`;
  for (const dir of [bin, join(at, "engine"), join(at, "stellar")]) mkdirSync(dir);
  // The engine's contracts have a toolchain of their own.
  writeFileSync(join(bin, "cargo"), "#!/bin/sh\ncase $PWD in */engine) [ -e \"$0.on\" ] ;; esac || { echo no toolchain >&2; exit 1; }\n", { mode: 0o755 });
  assert.equal(await why(), "cargo doesn't start: no toolchain");
  writeFileSync(join(bin, "cargo.on"), "");
  assert.equal(await why(), "This needs the packages first: npm ci");
  mkdirSync(join(at, "node_modules/typescript"), { recursive: true });
  assert.match((await why("1.2.3", "0".repeat(40)))!, /^Run this in a clone of 0{40}/);
  assert.match((await why())!, /answers 404.*node sdk\/release\.ts .*site\/data on the site's server/);
  assert.deepEqual(asked, [`/flyby-sdk-${rev.slice(0, 8)}.tgz`]);
  status = 503;
  assert.match((await why())!, /answers 503, so nobody knows whether the SDK's file is there\. Try again later$/);
  status = 200;
  assert.equal(await why(), undefined);
  assert.match((await whyNot("1.2.3", rev, at, at, "http://127.0.0.1:1/flyby-sdk.tgz"))!, /^http:\/\/127\.0\.0\.1:1\/flyby-sdk-\w{8}\.tgz can't be reached, so .*Try again later$/);
  git("tag", "v1.2.3");
  assert.equal(await why(), "There is a tag v1.2.3 already");
  assert.equal(await why("1.2.4"), undefined);
  const paths = ["notes.md", "it's one.tgz"].map((name) => join(at, name));
  const said = execFileSync("sh", ["-c", `gh() { printf '%s\\n' "$@"; }; ${command("1.2.3", rev, paths[0]!, [paths[1]!])}`], { encoding: "utf8" });
  assert.deepEqual(said.trim().split("\n"), ["release", "create", "v1.2.3", "--target", rev, "--title", "Flyby 1.2.3", "--latest", "--notes-file", ...paths]);
});

test("a release takes the last one's place, with the very file that the site has, and sums that fit", { skip }, async (t) => {
  const rev = "0".repeat(40), to = join(folder(t), "release"), sdk = fileOf(rev), core = `flyby-core-${about.version}.tar.gz`;
  // The same contents in other bytes, as another computer packs them.
  const theirs = gzipSync(gunzipSync(pack(rev)), { level: 1 });
  const site = createServer((request, response) => response.writeHead(request.url === `/${sdk}` ? 200 : 404).end(theirs)).listen(0, "127.0.0.1");
  t.after(() => site.close());
  await new Promise((done) => site.once("listening", done));
  mkdirSync(to);
  writeFileSync(join(to, "old.tgz"), "the last one's");
  const made = await makeRelease(rev, to, `http://127.0.0.1:${(site.address() as AddressInfo).port}/${FILE}`);
  assert.deepEqual(made, { version: about.version, files: [core, sdk, "SHA256SUMS"].map((file) => join(to, file)), notes: join(to, "notes.md") });
  assert.deepEqual([readdirSync(to).sort(), readdirSync(join(to, ".."))], [["SHA256SUMS", core, sdk, "notes.md"], ["release"]]);
  assert(readFileSync(join(to, sdk)).equals(theirs));
  const sums = readFileSync(join(to, "SHA256SUMS"), "utf8"), notes = readFileSync(join(to, "notes.md"), "utf8");
  assert.equal(sums, [core, sdk].map((file) => `${createHash("sha256").update(readFileSync(join(to, file))).digest("hex")}  ${file}\n`).join(""));
  assert(notes.startsWith(notesOf(about.version)) && notes.includes(sums) && notes.endsWith(`Made from commit ${rev}.\n`), notes);
});

test("every version is the same, and the changelog has notes on it", () => {
  assert.equal(JSON.parse(text("sdk/package.json")).version, about.version);
  const { version, packages } = JSON.parse(text("package-lock.json"));
  assert.deepEqual([version, packages[""].version, packages.sdk.version], Array(3).fill(about.version), "package-lock.json: run npm install");
  // Not the contracts' crates: theirs is in the names of their interfaces, such as Counter.v0_1, and another one would break apps.
  assert.doesNotMatch(notesOf(about.version), /<|&\w+;|\]\(\//);
  assert.equal(notesOf("1.2.3", '<section id="v1-2-3">\n<h2>1.2.3</h2>\n<p>What&nbsp;is &lt;new&gt;.</p>\n<ul>\n<li><a href="/docs/x/#y"><code>open</code></a> is <a href="https://a.b/">there</a>.</li>\n<li>More.</li>\n</ul>\n<p>After it:</p>\n<ul>\n<li>Last.</li>\n</ul>\n<details>\n<summary>New (1)</summary>\n<ul>\n<li>Folded.</li>\n</ul>\n</details>\n</section>\n<section id="old">'),
    "What is <new>.\n\n- [`open`](https://flyby.network/docs/x/#y) is [there](https://a.b/).\n- More.\n\nAfter it:\n\n- Last.\n\n### New (1)\n\n- Folded.");
  assert.throws(() => notesOf("9.9.9"), /no section on 9\.9\.9/);
});
