import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { changed, coreFiles, kept, SCRIPTS, tracesIn } from "../core.ts";
import * as install from "../gateway/src/install.ts";
import { command, notesOf, whyNot } from "../release.ts";

const text = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
// Without what was deleted and not committed yet.
const all = kept().filter((file) => existsSync(new URL(`../${file}`, import.meta.url)));
const about = JSON.parse(text("package.json")) as { version: string };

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
  const tar = (...how: string[]) => (execFileSync("tar", [...how, "-czf", file, "one"], { cwd: at, env: { ...process.env, COPYFILE_DISABLE: "1" } }), tracesIn(file));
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
  writeFileSync(join(at, "one/a.txt"), "crates/serde/src/private/de.rs");
  if (process.platform === "darwin") {
    execFileSync("xattr", ["-w", "user.note", "mine", join(at, "one/a.txt")]);
    assert.match(tar("--format", "pax", ...anybody).join(), /^one\/a\.txt has .*xattr\.user\.note$/);
    assert.deepEqual(tar("--no-xattrs", ...anybody), []);
    execFileSync("xattr", ["-c", join(at, "one/a.txt")]);
  }
  // Names too long for a tar's header, in each of the ways to write them.
  const deep = `one/in/${"d".repeat(60)}/${"e".repeat(60)}`, far = `/opt/${"z".repeat(120)}`;
  mkdirSync(join(at, deep), { recursive: true });
  symlinkSync("../../a.txt", join(at, deep, "near"));
  for (const how of ["ustar", "gnutar", "pax"]) assert.deepEqual(tar("--format", how, ...anybody), [], how);
  symlinkSync(far, join(at, deep, "far"));
  for (const how of ["gnutar", "pax"]) assert.deepEqual(tar("--format", how, ...anybody), [`${deep}/far leads to ${far}`], how);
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
  assert.match((await why("1.2.3", "0".repeat(40)))!, /^Run this in a clone of 0{40}/);
  assert.match((await why())!, /answers 404.*node sdk\/release\.ts .*site\/data on the site's server/);
  assert.deepEqual(asked, [`/flyby-sdk-${rev.slice(0, 8)}.tgz`]);
  status = 503;
  assert.match((await why())!, /answers 503, so nobody knows whether the SDK's file is there\. Try again later$/);
  status = 200;
  assert.equal(await why(), undefined);
  git("tag", "v1.2.3");
  assert.equal(await why(), "There is a tag v1.2.3 already");
  assert.equal(await why("1.2.4"), undefined);
  const paths = ["notes.md", "it's one.tgz"].map((name) => join(at, name));
  const said = execFileSync("sh", ["-c", `gh() { printf '%s\\n' "$@"; }; ${command("1.2.3", rev, paths[0]!, [paths[1]!])}`], { encoding: "utf8" });
  assert.deepEqual(said.trim().split("\n"), ["release", "create", "v1.2.3", "--target", rev, "--title", "Flyby 1.2.3", "--latest", "--notes-file", ...paths]);
});

test("every version is the same, and the changelog has notes on it", () => {
  assert.equal(JSON.parse(text("sdk/package.json")).version, about.version);
  const { version, packages } = JSON.parse(text("package-lock.json"));
  assert.deepEqual([version, packages[""].version, packages.sdk.version], Array(3).fill(about.version), "package-lock.json: run npm install");
  // Not the contracts' crates: theirs is in the names of their interfaces, such as Counter.v0_1, and another one would break apps.
  assert.doesNotMatch(notesOf(about.version), /<|&\w+;|\]\(\//);
  assert.equal(notesOf("1.2.3", '<section id="v1-2-3">\n<h2>1.2.3</h2>\n<p>What&nbsp;is &lt;new&gt;.</p>\n<ul>\n<li><a href="/docs/x/#y"><code>open</code></a> is <a href="https://a.b/">there</a>.</li>\n<li>More.</li>\n</ul>\n</section>\n<section id="old">'),
    "What is <new>.\n\n- [`open`](https://flyby.network/docs/x/#y) is [there](https://a.b/).\n- More.");
  assert.throws(() => notesOf("9.9.9"), /no section on 9\.9\.9/);
});
