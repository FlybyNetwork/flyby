import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isBuiltin } from "node:module";
import type { AddressInfo } from "node:net";
import { basename, dirname, join, relative } from "node:path";
import { text } from "node:stream/consumers";
import { after, test, type TestContext } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { MADE } from "../../apps/own.ts";
import { THRUPUT } from "../../gateway/src/version.ts";
import { cratesOf, isOurs, pack, PARTS, publicCommit, release, revOf } from "../../sdk/pack.ts";
import { FILE, fileOf, NAME, whyNotCalled } from "../../sdk/src/project.ts";
import { until } from "../../sdk/src/index.ts";
import { createServer as createVite } from "vite";
import { snippets } from "./snippets.ts";

const root = join(import.meta.dirname, "../..");
mkdirSync(join(root, ".tools"), { recursive: true });
// Inside the repository, so that its dependencies are found.
const at = mkdtempSync(join(root, ".tools/sdk-test-"));
after(() => rmSync(at, { recursive: true, force: true }));
const sdk = join(at, "node_modules/@flyby/sdk");
mkdirSync(sdk, { recursive: true });
const REV = "0123456789".repeat(4);
let packed: Buffer;
const secret = join(root, "apps/starter/.env.sdk-test");
writeFileSync(secret, "KEY=1");
/** As if a folder with keys was moved. */
const moved = join(root, "apps/starter/before-sdk-test"), held = `app-${"1".repeat(43)}.json`;
const spoiled = [held, "keys.json", ".env", "server.pem", "server.crt"].map((name) => join(root, "engine/.cargo", name));
// A run that was stopped may have left these.
for (const left of [moved, ...spoiled]) rmSync(left, { recursive: true, force: true });
mkdirSync(moved, { recursive: true });
for (const name of [held, "keys.json.new"]) writeFileSync(join(moved, name), "{}");
try {
  packed = pack(REV);
  execFileSync("tar", ["-xz", "--strip-components", "1", "-C", sdk], { input: packed });
} finally {
  rmSync(secret);
  rmSync(moved, { recursive: true });
}
const template = join(sdk, "template");
const about = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));

const quickstart = readFileSync(join(root, "site/docs/quickstart/index.html"), "utf8");
const bindings = join(root, "sdk/src/bindings");
const names = [
  "@flyby/sdk",
  ...readdirSync(bindings).filter((file) => file.endsWith(".ts")).map((file) => `@flyby/sdk/bindings/${file}`),
  // `offer` is for a reader of /docs/from-soroban/ to make, and `board` to copy.
  ...readdirSync(join(bindings, "stellar")).filter((name) => !["offer", "board", ...MADE].includes(name)).map((name) => `@flyby/sdk/bindings/stellar/${name}/index.js`),
];

test("the packed SDK exports what the repository's does", async () => {
  assert(names.length > 10);
  writeFileSync(join(at, "all.mjs"), `const all = {};
for (const name of ${JSON.stringify(names)}) all[name] = Object.keys(await import(name));
console.log(JSON.stringify(all));`);
  const packed = JSON.parse(execFileSync(process.execPath, [join(at, "all.mjs")], { encoding: "utf8" }));
  for (const name of names) assert.deepEqual(packed[name], Object.keys(await import(name)), name);
});

test("and its types, for a project with settings of its own", () => {
  writeFileSync(join(at, "types.ts"), `${names.map((name, i) => `import * as m${i} from "${name}";`).join("\n")}
export const all = [${names.map((_, i) => `m${i}`).join(", ")}];
// @ts-expect-error: it would be fine if this were an \`any\`
export const status: number = (await m0.openFlyby("")).status.hub;`);
  writeFileSync(join(at, "first.mts"), snippets(quickstart).find(({ name }) => name === "first.mts")!.code);
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--target", "es2024", "--module", "nodenext", "--types", "node", join(at, "types.ts"), join(at, "first.mts")], { stdio: "inherit" });
});

test("it names every package it uses, and has its licence", () => {
  assert(existsSync(join(sdk, "LICENSE")) && about.license && about.version && !about.private);
  const files = readdirSync(join(sdk, "dist"), { recursive: true, encoding: "utf8" }).filter((file) => /\.(js|d\.ts)$/.test(file));
  const used = files.flatMap((file) => [...readFileSync(join(sdk, "dist", file), "utf8").matchAll(/\b(?:from |import\()"((?:@[^/"]+\/)?[^./"][^/"]*)/g)].map(([, name]) => name!));
  assert.deepEqual([...new Set(used)].filter((name) => !isBuiltin(name)).sort(), Object.keys(about.dependencies).sort());
});

test("the quickstart names the versions that the crates need", () => {
  for (const [side, crate] of [["engine", "thruput-sdk"], ["stellar", "soroban-sdk"]] as const) {
    const [, version] = readFileSync(join(root, side, "Cargo.toml"), "utf8").match(new RegExp(`^${crate} = "=(.+)"$`, "m"))!;
    assert(quickstart.includes(`${crate}@=${version}`), `${crate} ${version}`);
  }
  assert(quickstart.includes(`overrides.axios=${JSON.parse(readFileSync(join(root, "package.json"), "utf8")).overrides.axios}<`));
});

const ours = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).overrides;
const LEFT_OUT = ["@hot-wallet/sdk", "@reown/appkit", "@walletconnect/sign-client"];

test("what package.json replaces is replaced in the lock file too, wherever it's asked for", () => {
  const packages: Record<string, { name?: string; version: string }> = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages;
  const locked = (asked: string) => [...new Set(Object.entries(packages).filter(([at]) => at.endsWith(`node_modules/${asked}`)).map(([, { name = asked, version }]) => `${name}@${version}`))];
  const why = "npm 11's update brings back what we leave out: see SECURITY.md";
  for (const name of LEFT_OUT) assert.deepEqual(locked(name), ["fs@0.0.1-security"], `${name}. ${why}`);
  assert.deepEqual(locked("axios"), [`axios@${ours.axios}`], why);
  assert(!locked("semver").includes("semver@7.7.1"), why);
});

test("the project in it takes every crate of ours from one commit, and nothing private is in it", () => {
  for (const side of ["engine", "stellar"]) {
    const crates = readFileSync(join(template, side, "Cargo.toml"), "utf8").match(/^flyby-.+$/gm)!;
    assert(crates.length > 1 && crates.every((line) => line.endsWith(`, rev = "${REV}" }`)), crates.join("\n"));
    assert.doesNotMatch(readFileSync(join(template, side, "Cargo.lock"), "utf8"), /^name = "flyby-/m);
    assert.match(readFileSync(join(template, side, "Cargo.lock"), "utf8"), /^source = /m);
    assert.doesNotMatch(readFileSync(join(template, side, "Cargo.toml"), "utf8"), /^exclude/m);
  }
  const { dependencies, overrides } = JSON.parse(readFileSync(join(template, "package.json"), "utf8"));
  assert.equal(dependencies["@flyby/sdk"], "https://flyby.network/flyby-sdk-01234567.tgz");
  // Only this repository leaves out wallets. A project may want them.
  for (const name of LEFT_OUT) assert.equal(ours[name], "npm:fs@0.0.1-security", name);
  assert.deepEqual(overrides, { axios: ours.axios });
  const files = readdirSync(sdk, { recursive: true, encoding: "utf8" });
  assert.deepEqual(files.filter((file) => /(^|\/)(\.env|data\/|.*\.(pem|key)$)/.test(file)), []);
});

test("its page goes to the public session, built or not, unless told another", () => {
  const read = (file: string) => readFileSync(join(template, "apps/yourapp", file), "utf8");
  assert.match(read("../gateway.ts"), /VITE_GATEWAY \?\? "https:\/\/session\.flyby\.network"/);
  // So a counter from the repository can be copied into a project.
  assert.equal(read("src/main.ts"), readFileSync(join(root, "apps/starter/src/main.ts"), "utf8"));
  for (const file of readdirSync(join(template, "apps/yourapp/src"))) assert.doesNotMatch(read(`src/${file}`), /127\.0\.0\.1/, file);
});

test("its contract has the counter's own tests, and none that are about the port or the token alone", () => {
  const tests = readFileSync(join(template, "apps/yourapp/contract/tests/session.rs"), "utf8");
  assert.deepEqual([...tests.matchAll(/#\[test\]\nfn (\w+)/g)].map(([, name]) => name), [
    "a_record_runs_commits_and_goes_home",
    "a_count_at_its_limit_stays_there_and_still_goes_home",
    "an_increment_cannot_be_lost_to_a_release_in_its_block",
    "an_increment_in_the_block_of_a_commit_is_not_left_out_of_it",
    "two_commits_in_a_block_cannot_share_a_number",
    "only_the_right_caller_gets_through",
    "only_the_services_call_back",
  ]);
});

test("files with keys are not in a new project, and one that gets there anyway stops the packing", () => {
  assert(existsSync(join(template, "apps/yourapp/deploy.ts")) && !existsSync(join(template, "apps/yourapp/before-sdk-test")));
  assert.doesNotMatch(readFileSync(join(template, "apps/preview.ts"), "utf8"), /keeper|A-Za-z0-9|by name/);
  assert.match(readFileSync(join(template, "apps/preview.ts"), "utf8"), /\/data\/\*\*`, "\*\*\/keys\.json"\] \} \};/);
  // This folder is copied whole.
  for (const key of spoiled) {
    writeFileSync(key, "made up");
    try {
      assert.throws(() => pack(REV), (e: Error) => e.message.includes(`${basename(key)} may hold keys, so nothing was packed`));
    } finally {
      rmSync(key);
    }
  }
});

test("a project can't be called like something in it", () => {
  for (const name of ["sdk", "hub", "stellar", "engine", "dice", "counter", "vite", "typescript", "syn", "main", "trip", "fn", "test", "link", "new", "data", "dist", "target", "tests", "node_modules", "Garden", ""]) assert(whyNotCalled(name, template), name);
  for (const name of ["garden", "chess", "auctions", "yourapp"]) assert.equal(whyNotCalled(name, template), undefined, name);
});

test("an app that was built and is gone leaves its name free", () => {
  const root = join(at, "used");
  cpSync(template, root, { recursive: true });
  appendFileSync(join(root, "engine/Cargo.lock"), '\n[[package]]\nname = "garden"\nversion = "0.1.0"\ndependencies = [\n "syn",\n]\n');
  assert.equal(whyNotCalled("garden", root), undefined);
  assert(whyNotCalled("syn", root));
});

test("in a project the app's own client is where the SDK's are", () => {
  const project = join(at, "project");
  cpSync(template, project, { recursive: true });
  cpSync(sdk, join(project, "node_modules/@flyby/sdk"), { recursive: true });
  const command = join(project, "node_modules/@flyby/sdk/dist/create.js");
  // As the app's scripts do, from its folder.
  const link = () => spawnSync(process.execPath, [command, "link"], { cwd: existsSync(join(project, "apps")) ? join(project, "apps/yourapp") : project, encoding: "utf8" });
  const quiet = { status: 0, stderr: "" };
  const look = ({ status, stderr }: { status: number | null; stderr: string }) => ({ status, stderr });
  assert.deepEqual(look(link()), quiet);
  assert.deepEqual(look(link()), quiet);
  // Building the contracts makes them, and links again.
  mkdirSync(join(project, "apps/yourapp/src/bindings"));
  writeFileSync(join(project, "apps/yourapp/src/bindings/index.js"), "export const own = 1;");
  assert.deepEqual(look(link()), quiet);
  assert.match(readFileSync(join(project, "node_modules/@flyby/sdk/dist/bindings/stellar/yourapp/index.js"), "utf8"), /own/);
  rmSync(join(project, "apps"), { recursive: true });
  assert.deepEqual(look(link()), quiet, "in an image that has no apps yet");
});

test("npm run dev says when the contracts have yet to be built", () => {
  const { status, stderr } = spawnSync("npm", ["run", "dev"], { cwd: join(template, "apps/yourapp"), encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /^Build the contracts first: npm run contracts -- yourapp$/m);
});

test("a project in any folder serves its page, and not its own data", async () => {
  const project = join(at, "data/a (b) [c] {d,e} +f! *");
  const app = join(project, "apps/yourapp");
  cpSync(template, project, { recursive: true });
  mkdirSync(join(app, "data/dev"), { recursive: true });
  writeFileSync(join(app, "data/dev/app.json"), "{}");
  const vite = await createVite({ root: app, configFile: join(app, "vite.config.ts"), logLevel: "silent", server: { port: 0, host: "127.0.0.1" }, optimizeDeps: { noDiscovery: true } });
  try {
    await vite.listen();
    const url = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
    const status = async (path: string) => (await fetch(url + path, { headers: { accept: "*/*" } })).status;
    const by = (path: string) => `/@fs${encodeURI(join(project, path))}`;
    for (const path of ["/", "/src/style.css", by("apps/buttons.ts")]) assert.equal(await status(path), 200, path);
    for (const path of ["/data/dev/app.json", "/data/dev/app.json?raw", by("apps/yourapp/data/dev/app.json")]) assert.equal(await status(path), 403, path);
  } finally {
    await vite.close();
  }
});

test("commands that start together all find the client, also in packages of somebody else's", async () => {
  const project = join(at, "together");
  const clients = join(project, "node_modules/@flyby/sdk/dist/bindings/stellar");
  cpSync(sdk, join(project, "node_modules/@flyby/sdk"), { recursive: true });
  for (const name of ["garden", "orchard"]) mkdirSync(join(project, "apps", name, "stellar"), { recursive: true });
  const link = async () => {
    const child = spawn(process.execPath, [join(project, "node_modules/@flyby/sdk/dist/create.js"), "link"], { cwd: project, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr.on("data", (chunk) => (said += chunk));
    return [(await once(child, "close"))[0], said];
  };
  for (let i = 0; i < 5; i++) {
    for (const name of ["garden", "orchard"]) rmSync(join(clients, name), { force: true });
    // The second time the links are there already.
    for (let j = 0; j < 2; j++) for (const one of await Promise.all(Array.from({ length: 6 }, link))) assert.deepEqual(one, [0, ""]);
  }
  chmodSync(clients, 0o555);
  assert.deepEqual(await link(), [0, ""]);
  chmodSync(clients, 0o755);
});

const tools = join(at, "tools");
mkdirSync(tools);
const tool = (name: string, text: string) => writeFileSync(join(tools, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
/** Installs the packed SDK alone, and from nowhere. */
const NPM = `case $1 in prefix) pwd ;; install) [ -e node_modules ] || { mkdir -p node_modules/@flyby; cp -R "${sdk}" node_modules/@flyby/sdk; } ;; esac`;
const withTools = { ...process.env, PATH: `${tools}:${process.env.PATH}` };

test("a project takes another app, and keeps nothing of one that failed", () => {
  const outer = join(at, "outer");
  mkdirSync(outer);
  execFileSync("git", ["init", "-q"], { cwd: outer });
  writeFileSync(join(outer, ".gitignore"), "*\n");
  tool("npm", NPM);
  execFileSync(process.execPath, [join(sdk, "dist/create.js"), "garden"], { cwd: outer, env: withTools, stdio: "ignore" });
  const project = join(outer, "garden");
  assert(existsSync(join(project, ".git")), "the outer git ignores its contracts");
  const add = (...words: string[]) => {
    const { status, stderr } = spawnSync(process.execPath, [join(project, "node_modules/@flyby/sdk/dist/create.js"), "new", ...words], { cwd: join(project, "apps/garden"), env: withTools, encoding: "utf8" });
    return [status, stderr];
  };
  tool("npm", "exit 1");
  const clients = join(project, "node_modules/@flyby/sdk/dist/bindings/stellar");
  assert.deepEqual(add("orchard"), [1, "apps/orchard couldn't be made, and nothing of it is left. You can try again\n"]);
  assert.deepEqual(readdirSync(join(project, "apps")).filter((file) => !file.endsWith(".ts")), ["garden"]);
  symlinkSync("../../../../../../apps/orchard/src/bindings", join(clients, "orchard"));
  tool("npm", NPM);
  assert.deepEqual(add("orchard"), [0, ""]);
  const files = readdirSync(join(project, "apps/orchard"), { recursive: true, encoding: "utf8" });
  assert.deepEqual(files.sort(), readdirSync(join(project, "apps/garden"), { recursive: true, encoding: "utf8" }).sort());
  for (const file of files.filter((file) => /\.\w+$/.test(file))) assert.doesNotMatch(readFileSync(join(project, "apps/orchard", file), "utf8"), /garden|yourapp/, file);
  appendFileSync(join(project, "engine/Cargo.lock"), '\n[[package]]\nname = "rand"\nversion = "0.9.0"\nsource = "registry"\n');
  for (const [words, why] of [[["orchard"], /There is an app called orchard/], [["hub"], /name of something/], [["rand"], /a crate called rand/], [[], /Give it a name/], [["field", "--from", "dice"], /only a name: .*\/docs\/templates\/\n$/]] as const) {
    const [status, said] = add(...words);
    assert.equal(status, 1);
    assert.match(String(said), why);
  }
});

/** A project whose setup fetches this archive from a server here, with a rustc that only says where it is, and a cargo that says what it was asked and makes a compiler of a line. */
async function toSetUp(t: TestContext, name: string, says: string, { sha256 = "", hasBuild = true } = {}) {
  const project = join(at, name), tools = join(at, `${name}-tools`), packed = join(at, `${name}-packed`), src = join(tools, "lib/rustlib/src/rust/library");
  cpSync(template, project, { recursive: true });
  for (const dir of [src, packed]) mkdirSync(dir, { recursive: true });
  for (const file of ["LICENSE", "THIRD-PARTY.txt"]) writeFileSync(join(packed, file), "");
  writeFileSync(join(packed, "thruput"), `#!/bin/sh\n${says}\n`, { mode: 0o755 });
  const archive = execFileSync("tar", ["-czf", "-", "-C", packed, "."]);
  let asked = 0, isStalled = false;
  const server = createServer((_, res) => (asked++, isStalled ? res.write("x") : res.end(archive))).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const file = join(project, "contracts/setup/build.ts"), code = readFileSync(file, "utf8");
  const build = `{ file: "e.tgz", sha256: "${sha256 || createHash("sha256").update(archive).digest("hex")}", mb: 1 }`;
  const made = code.replace(/^const FROM = .*$/m, `const FROM = "http://127.0.0.1:${(server.address() as AddressInfo).port}/";`)
    .replace(/^(export const BUILDS.*= \{)\n[^]*?^\};$/m, `$1 ${hasBuild ? `here: ${build}` : ""} };`).replace(/^(export function system\(\) \{)$/m, '$1\n  if (1 < 2) return "here";');
  assert(!made.includes("github.com/FlybyNetwork"));
  writeFileSync(file, made);
  writeFileSync(join(tools, "cargo"), `#!/bin/sh
[ "$1" = --version ] && exit
echo "cargo $*"
while [ "$1" != --root ]; do shift; done
mkdir -p "$2/bin"
printf '#!/bin/sh\\necho "thruput ${THRUPUT} (test)"\\n' > "$2/bin/thruput"
chmod +x "$2/bin/thruput"
`, { mode: 0o755 });
  // As with rustup, the folder's file decides which Rust it is.
  writeFileSync(join(tools, "rustc"), `#!/bin/sh\n[ -f rust-toolchain.toml ] && echo "${tools}"\n`, { mode: 0o755 });
  writeFileSync(join(src, "Cargo.lock"), "");
  const setUp = async (...args: string[]) => {
    const child = spawn("sh", ["-c", `${JSON.parse(readFileSync(join(project, "package.json"), "utf8")).scripts.setup} "$@"`, "sh", ...args], { cwd: project, env: { PATH: `${tools}:${dirname(process.execPath)}:/usr/bin:/bin` } });
    const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
    return { status, stdout, stderr };
  };
  return { project, tools, src, setUp, asked: () => asked, stall: (on = true) => { isStalled = on; } };
}
const DONE = "Done, and your PATH can stay as it is. Next: npm run contracts\n";

test("setting up fetches the compiler once, and builds it instead if asked to", async (t) => {
  const { project, setUp, asked } = await toSetUp(t, "fetched", `echo "thruput ${THRUPUT} (test) flyby.3"`);
  const first = await setUp();
  assert.deepEqual(first, { status: 0, stdout: `Fetching the session's compiler (1 MB, once). \`npm run setup -- --compile\` builds it instead.\n${DONE}`, stderr: "" });
  assert.deepEqual(readdirSync(join(project, ".tools")).sort(), ["LICENSE", "THIRD-PARTY.txt", "bin"]);
  assert.match(execFileSync(join(project, ".tools/bin/thruput"), { encoding: "utf8" }), /flyby\.3/);
  assert.deepEqual(await setUp(), { status: 0, stdout: DONE, stderr: "" });
  assert.equal(asked(), 1);
  const part = `${realpathSync(project)}/.tools/part-\\w{6}`;
  assert.match((await setUp("--compile")).stdout, new RegExp(`^cargo install thruput --version ${THRUPUT} --locked --root ${part} --target-dir ${part}/target\n${DONE}$`));
  // That one is Thruput's own, and stays.
  for (const args of [[], ["--compile"]]) assert.equal((await setUp(...args)).stdout, DONE);
  assert.equal(asked(), 1);
});

test("a compiler that can't be fetched, isn't the right file or doesn't run here is built, after one line on why", async (t) => {
  const right = `echo "thruput ${THRUPUT} (test) flyby.3"`;
  for (const [name, says, options, why] of [
    ["strange", `touch ran; ${right}`, { sha256: "0".repeat(64) }, "it isn't the file that this repository names: its SHA-256 is [0-9a-f]{64}"],
    ["too-new", "echo \"$0: /lib/libc.so.6: version 'GLIBC_2.39' not found\" >&2; exit 1", {}, "thruput doesn't start: thruput: /lib/libc.so.6: version 'GLIBC_2.39' not found"],
    ["hollow", right, { tar: "exit 0" }, "spawn thruput ENOENT"],
    ["unlike", "echo thruput 0.48.0 flyby.1", {}, "it's thruput 0.48.0 flyby.1"],
    ["nowhere", right, { hasBuild: false }, "there's none for this system"],
    ["killed", right, { tar: "kill -9 $$" }, "it ended with SIGKILL"],
  ] as [name: string, says: string, options: { sha256?: string; hasBuild?: boolean; tar?: string }, why: string][]) {
    const { project, tools, setUp } = await toSetUp(t, name, says, options);
    if (options.tar) writeFileSync(join(tools, "tar"), `#!/bin/sh\n${options.tar}\n`, { mode: 0o755 });
    const { status, stdout, stderr } = await setUp();
    assert.deepEqual([status, stderr], [0, ""], name);
    assert.match(stdout, new RegExp(`^(Fetching .+\n)?The finished compiler can't be used here \\(${why}\\), so cargo builds it\\. That takes some minutes\\.\ncargo install thruput .+\n${DONE}$`), name);
    assert.deepEqual(readdirSync(join(project, ".tools")), ["bin"], name);
  }
});

test("setting up twice at once fetches the compiler for both, and a stop leaves nothing", async (t) => {
  const { project, tools, setUp, asked, stall } = await toSetUp(t, "twice", `sleep 0.5; echo "thruput ${THRUPUT} (test) flyby.3"`);
  for (const { status, stdout } of await Promise.all([setUp(), setUp()])) {
    assert.equal(status, 0);
    assert.doesNotMatch(stdout, /cargo/);
  }
  assert.deepEqual(readdirSync(join(project, ".tools")).sort(), ["LICENSE", "THIRD-PARTY.txt", "bin"]);
  const start = (...options: string[]) => spawn(process.execPath, [...options, "contracts/setup/setup.ts"], { cwd: project, env: { PATH: `${tools}:/usr/bin:/bin` } });
  // A stop of one leaves the other's folder alone.
  writeFileSync(join(tools, "tar"), `#!/bin/sh\nwhile [ ! -f "${tools}/go" ] && [ "$n" != 300 ]; do n=$((n + 1)); sleep 0.1; done\nPATH=/usr/bin:/bin exec tar "$@"\n`, { mode: 0o755 });
  rmSync(join(project, ".tools"), { recursive: true });
  const parts = () => existsSync(join(project, ".tools")) ? readdirSync(join(project, ".tools")).filter((name) => name.startsWith("part-")) : [];
  const [stopped, other] = [start(), start()], [stops, ends, says] = [once(stopped, "close"), once(other, "close"), text(other.stdout)];
  await until(20, async () => parts().length === 2);
  stopped.kill("SIGINT");
  assert.deepEqual(await stops, [1, null]);
  assert.equal(parts().length, 1);
  writeFileSync(join(tools, "go"), "");
  assert.deepEqual(await ends, [0, null]);
  assert.doesNotMatch(await says, /cargo/);
  assert.deepEqual(readdirSync(join(project, ".tools")).sort(), ["LICENSE", "THIRD-PARTY.txt", "bin"]);
  // It writes for as long as nobody stops it, within reason.
  writeFileSync(join(tools, "tar"), "#!/bin/sh\nwhile [ \"$n\" != 50000 ]; do n=$((n + 1)); : > $n; done\n", { mode: 0o755 });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) {
    rmSync(join(project, ".tools"), { recursive: true });
    const child = start(), ended = once(child, "close");
    await until(20, async () => existsSync(join(project, ".tools")) && readdirSync(join(project, ".tools"), { recursive: true }).length > 100);
    child.kill(signal);
    assert.deepEqual(await ended, [1, null]);
    assert.deepEqual(readdirSync(join(project, ".tools")), ["bin"], signal);
  }
  rmSync(join(tools, "tar"));
  // One that comes while the folder is cleared.
  const late = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const { rmSync } = fs; fs.rmSync = (...all) => { process.kill(process.pid, "SIGINT"); rmSync(...all); }; syncBuiltinESMExports();`;
  const lateStart = () => start("--import", `data:text/javascript,${encodeURIComponent(late)}`);
  assert.deepEqual(await once(lateStart(), "close"), [1, null]);
  // Nor does cargo build then, if the compiler is no good.
  writeFileSync(join(tools, "tar"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(tools, "cargo"), readFileSync(join(tools, "cargo"), "utf8").replace("mkdir", "sleep 1\nmkdir"));
  rmSync(join(project, ".tools"), { recursive: true });
  const none = lateStart();
  assert.deepEqual([await once(none, "close"), existsSync(join(project, ".tools/bin/thruput"))], [[1, null], false]);
  // Nor if the folder can't be cleared.
  const stuck = start("--import", `data:text/javascript,${encodeURIComponent(late.replace("rmSync(...all)", 'throw new Error("EBUSY")'))}`);
  assert.deepEqual(await once(stuck, "close"), [1, null]);
  assert(!existsSync(join(project, ".tools/bin/thruput")));
  rmSync(join(tools, "tar"));
  // One during the download, and one while the compiler is asked for its version.
  writeFileSync(join(tools, "slow"), '#!/bin/sh\n: > "$0.asked"\nexec sleep 60\n', { mode: 0o755 });
  writeFileSync(join(tools, "tar"), `#!/bin/sh\nexec cp "${tools}/slow" thruput\n`, { mode: 0o755 });
  const files = () => existsSync(join(project, ".tools")) ? readdirSync(join(project, ".tools"), { recursive: true, encoding: "utf8" }) : [];
  for (const isDownloading of [false, true]) {
    if (isDownloading) stall();
    rmSync(join(project, ".tools"), { recursive: true });
    const before = asked(), child = start(), ended = once(child, "close");
    await until(20, async () => isDownloading ? asked() > before : files().some((file) => file.endsWith(".asked")));
    const at = Date.now();
    child.kill("SIGINT");
    assert.deepEqual(await ended, [1, null]);
    assert.ok(Date.now() - at < 10_000, "it waited");
    assert.deepEqual(readdirSync(join(project, ".tools")), ["bin"]);
  }
  rmSync(join(tools, "tar"));
  stall(false);
  // While cargo builds or rustup fetches the nightly, a stop ends that too.
  writeFileSync(join(tools, "rustc"), "#!/bin/sh\nkill -INT $PPID\n", { mode: 0o755 });
  const child = start(), said = text(child.stderr);
  assert.deepEqual([await once(child, "close"), await said], [[1, null], ""]);
});

const cargo = spawnSync("sh", ["-c", "command -v cargo"], { encoding: "utf8" }).stdout.trim();
test("a stop while cargo builds ends what it started too, and leaves nothing of the build", { skip: !cargo && "needs Rust" }, async (t) => {
  const { project, tools } = await toSetUp(t, "halted", "", { hasBuild: false });
  const [crate, temporary, ticks] = ["crate", "temporary", "ticks"].map((name) => join(project, name)) as [string, string, string];
  for (const dir of [join(crate, "src"), temporary]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(crate, "Cargo.toml"), '[package]\nname = "thruput"\nversion = "1.0.0"\nedition = "2021"\n[workspace]\n');
  writeFileSync(join(crate, "Cargo.lock"), 'version = 4\n[[package]]\nname = "thruput"\nversion = "1.0.0"\n');
  writeFileSync(join(crate, "src/main.rs"), "fn main() {}\n");
  writeFileSync(join(crate, "build.rs"), `fn main() { for n in 0..600 { std::fs::write(${JSON.stringify(ticks)}, format!("{} {n}", std::process::id())).unwrap(); std::thread::sleep(std::time::Duration::from_millis(100)); } }\n`);
  // The real one, for a crate that takes a minute.
  writeFileSync(join(tools, "cargo"), `#!/bin/sh\n[ "$1" = --version ] && exit\nshift 4\nPATH="${dirname(cargo)}:/usr/bin:/bin" exec "${cargo}" install --path "${crate}" "$@"\n`, { mode: 0o755 });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) {
    const child = spawn(process.execPath, ["contracts/setup/setup.ts", "--compile"], { cwd: project, env: { PATH: `${tools}:/usr/bin:/bin`, HOME: process.env.HOME, TMPDIR: temporary } });
    const ended = once(child, "close"), said = text(child.stderr);
    let pid = 0;
    await Promise.race([until(50, async () => (pid = Number(readFileSync(ticks, "utf8").split(" ")[0])) > 0), ended.then(async () => assert.fail(await said))]);
    child.kill(signal);
    assert.deepEqual(await ended, [1, null]);
    // Its build ends with it, though the system may take a moment to say so.
    const at = Date.now();
    await until(20, async () => spawnSync("ps", ["-p", String(pid)]).status === 1);
    assert(Date.now() - at < 10_000, "it went on");
    assert.deepEqual([readdirSync(join(project, ".tools")), readdirSync(temporary)], [["bin"], []], signal);
    rmSync(ticks);
  }
});

test("setting up is done only once the compiler runs", async (t) => {
  const { tools, setUp } = await toSetUp(t, "undone", "", { hasBuild: false });
  for (const [makes, why] of [["", ""], ["while [ \"$1\" != --root ]; do shift; done; mkdir -p \"$2/bin\"; printf '#!/bin/sh\\necho no library >&2; exit 1\\n' > \"$2/bin/thruput\"; chmod +x \"$2/bin/thruput\"", ": .+/thruput doesn't start: no library"]]) {
    writeFileSync(join(tools, "cargo"), `#!/bin/sh\n[ "$1" = --version ] && exit\n${makes}\nexit 0\n`, { mode: 0o755 });
    const { status, stdout, stderr } = await setUp();
    assert.equal(status, 1);
    assert.doesNotMatch(stdout, /Done/);
    assert.match(stderr, new RegExp(`^The compiler isn't ready${why}\\. Run npm run setup again\\.\n$`));
  }
});

test("setting up names the way to a Rust that lacks the part for the contracts, which rustup doesn't always notice", async (t) => {
  const { src, setUp } = await toSetUp(t, "partless", `echo "thruput ${THRUPUT} (test) flyby.3"`);
  rmSync(join(src, "Cargo.lock"));
  const without = await setUp();
  assert.equal(without.status, 1);
  assert.doesNotMatch(without.stdout, /Done/);
  assert.match(without.stderr, /^ {2}rustup toolchain uninstall (nightly-[\d-]+); rustup toolchain install \1 --component rust-src --target riscv32im-unknown-none-elf$/m);
  writeFileSync(join(src, "Cargo.lock"), "");
  assert.deepEqual(await setUp(), { status: 0, stdout: DONE, stderr: "" });
});

test("setting up says what comes next, and an old stellar how to get a new one that is found first", () => {
  const project = join(at, "tooled");
  cpSync(template, project, { recursive: true });
  const own = join(project, ".tools/bin");
  const early = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: { ...withTools, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.deepEqual([early.status, early.stderr], [1, `This needs version ${THRUPUT} of the session engine: npm run setup\n`]);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "thruput"), "#!/bin/sh\necho 'cannot open libssl.so.3' >&2; exit 127\n", { mode: 0o755 });
  for (const FLYBY_ENGINE of ["", own]) {
    const { status, stderr } = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: { ...withTools, PATH: "/usr/bin:/bin", FLYBY_ENGINE }, encoding: "utf8" });
    const then = FLYBY_ENGINE ? "" : early.stderr;
    assert.deepEqual([status, stderr], [1, `${join(realpathSync(own), "thruput")} doesn't start: cannot open libssl.so.3\n${then}`]);
  }
  chmodSync(join(own, "thruput"), 0o644);
  for (const FLYBY_ENGINE of ["", own]) {
    const { stderr } = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: { ...withTools, PATH: "/usr/bin:/bin", FLYBY_ENGINE }, encoding: "utf8" });
    assert(stderr.startsWith(`${join(realpathSync(own), "thruput")} doesn't start: it isn't allowed to run. chmod +x changes that\n`), stderr);
  }
  const other = join(at, "other");
  mkdirSync(other);
  renameSync(join(own, "thruput"), join(other, "thruput"));
  const { stderr: elsewhere } = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: { ...withTools, PATH: `${other}:/usr/bin:/bin` }, encoding: "utf8" });
  assert(elsewhere.startsWith(`${join(other, "thruput")} doesn't start: it isn't allowed to run. chmod +x changes that\n`), elsewhere);
  writeFileSync(join(own, "thruput"), `#!/bin/sh\necho "thruput ${THRUPUT} (test)"\n`, { mode: 0o755 });
  tool("stellar", "echo stellar 28.1.0");
  // The new one counts also with an engine from the folder of the old one, as cargo puts both into one.
  tool("thruput", `[ "$1" = build ] && echo "$0" >> "${project}/built"; echo "thruput ${THRUPUT} (test)"`);
  tool("cargo", `echo '{"target_directory":"${project}/target"}'`);
  writeFileSync(join(own, "stellar"), "#!/bin/sh\n[ \"$1\" = contract ] || echo stellar 30.1.0\n", { mode: 0o755 });
  // Its folder may be given from the project's own.
  const both = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: { ...withTools, CDPATH: ".", FLYBY_ENGINE: relative(realpathSync(project), realpathSync(tools)) }, encoding: "utf8" });
  assert.doesNotMatch(both.stderr, /has to be version 30/);
  // It has built nothing, so the script ends there.
  assert.equal(readFileSync(join(project, "built"), "utf8"), `${realpathSync(tools)}/thruput\n`, both.stderr);
  const wrong = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: { ...withTools, FLYBY_ENGINE: "elsewhere" }, encoding: "utf8" });
  assert.match(wrong.stderr, /^FLYBY_ENGINE names elsewhere, which has no thruput/);
  rmSync(join(own, "stellar"));
  for (const one of ["thruput", "cargo"]) rmSync(join(tools, one));
  const { status, stderr } = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: withTools, encoding: "utf8" });
  tool("stellar", "echo 'stellar: cannot open shared object file: libdbus-1.so.3' >&2; exit 127");
  const stuck = spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: withTools, encoding: "utf8" });
  assert.deepEqual([stuck.status, stuck.stderr], [1, `${join(tools, "stellar")} doesn't start: stellar: cannot open shared object file: libdbus-1.so.3\nIf that is libdbus, on Ubuntu or Debian: sudo apt install libdbus-1-3\n`]);
  tool("stellar", "exit 3");
  assert.match(spawnSync("sh", ["contracts/build.sh"], { cwd: project, env: withTools, encoding: "utf8" }).stderr, /tools\/stellar doesn't start: it ended with 3\n/);
  rmSync(join(tools, "stellar"));
  assert.equal(status, 1);
  assert(stderr.includes(`this one is 28, at ${join(tools, "stellar")}. `) && stderr.trimEnd().endsWith(`| sh -s -- --dir="${realpathSync(project)}/.tools/bin"`), stderr);
});

test("a stop while the files are copied ends it, and leaves nothing", { timeout: 30_000 }, async () => {
  const folder = join(at, "stopped");
  mkdirSync(folder);
  tool("npm", NPM);
  // Its first call comes right after the copying. Ctrl-C reaches the whole group.
  tool("git", "kill -INT 0; sleep 1");
  const child = spawn(process.execPath, [join(sdk, "dist/create.js"), "garden"], { cwd: folder, detached: true, stdio: ["ignore", "ignore", "pipe"], env: withTools });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  assert.deepEqual(await once(child, "close"), [1, null]);
  assert.match(said, /nothing of it is left/);
  assert.deepEqual(readdirSync(folder), []);
});

test("an old Node is told so, and npx makes no project called link", () => {
  const folder = join(at, "old");
  mkdirSync(folder);
  const create = join(sdk, "dist/create.js");
  // As in Node 18, which has neither.
  const old = join(folder, "create.mjs");
  writeFileSync(old, readFileSync(create, "utf8").replaceAll("import.meta.dirname", "undefined").replaceAll("process.features.typescript", "undefined").replace('"./project.js"', JSON.stringify(join(sdk, "dist/project.js"))));
  const make = (file: string, name: string, env = {}) => {
    const { status, stderr } = spawnSync(process.execPath, [file, name], { cwd: folder, env: { ...process.env, ...env }, encoding: "utf8" });
    return [status, stderr];
  };
  assert.deepEqual(make(old, "garden"), [1, `This needs Node 22.18 or newer, and here is ${process.version}. Nothing was changed\n`]);
  const cache = join(folder, "cache");
  cpSync(sdk, join(cache, "node_modules/@flyby/sdk"), { recursive: true });
  const [status, said] = make(join(cache, "node_modules/@flyby/sdk/dist/create.js"), "link", { npm_command: "exec" });
  assert.equal(status, 1);
  assert.match(String(said), /"link" is the name of something/);
});

test("an app that has the name of a client of the SDK's is told so", () => {
  const project = join(at, "clash");
  cpSync(sdk, join(project, "node_modules/@flyby/sdk"), { recursive: true });
  mkdirSync(join(project, "apps/dice/stellar"), { recursive: true });
  const { status, stderr } = spawnSync(process.execPath, [join(project, "node_modules/@flyby/sdk/dist/create.js"), "link"], { cwd: project, encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /apps\/dice .* another name/);
});

test("nothing is made in a folder where its contracts couldn't build, nor from another package", () => {
  const make = (cwd: string, ...args: string[]) => {
    const { status, stderr } = spawnSync(process.execPath, [join(sdk, "dist/create.js"), ...args], { cwd, encoding: "utf8" });
    assert.equal(status, 1);
    return stderr;
  };
  for (const name of ["a [b]", "a *b", "a ?b", "a:b", 'a "b', "a \\b"]) {
    mkdirSync(join(at, name));
    assert.match(make(join(at, name), "garden"), /^Cargo can't build in a folder with/, name);
    assert.deepEqual(readdirSync(join(at, name)), []);
  }
  const empty = join(at, "empty");
  mkdirSync(empty);
  // Root can write in any folder, but nobody makes one where a link to nowhere is.
  symlinkSync("nowhere", join(empty, "garden"));
  assert.equal(make(empty, "garden"), "You can't make a folder here. Go to one that is yours\n");
  unlinkSync(join(empty, "garden"));
  for (const words of [["is-odd"], ["--from", "dice"], ["flyby-sdk.tgz"], ["https://example.com/other.tgz"], ["https://flyby.network/flyby-sdk.tgz", "is-odd"]]) assert.match(make(empty, "garden", ...words), /^It takes only a name: npx .* git clone https:\/\/github\.com\/FlybyNetwork\/flyby and read https:\/\/flyby\.network\/docs\/templates\/\n$/, words.join(" "));
  assert.deepEqual(readdirSync(empty), []);
});

test("no project is made inside another one, and nothing of it is left there", () => {
  const parent = join(at, "parent");
  mkdirSync(parent);
  writeFileSync(join(parent, "package.json"), '{ "workspaces": ["*"] }');
  const { status, stderr } = spawnSync(process.execPath, [join(sdk, "dist/create.js"), "garden"], { cwd: parent, encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /part of another npm project/);
  assert.deepEqual(readdirSync(parent), ["package.json"]);
});

test("a packed file is told from another checkout's, whatever commit it names", () => {
  assert(isOurs(packed));
  assert.equal(revOf(packed), REV);
  // The crates aren't in it, so it says which they were.
  assert.equal(about.crates, cratesOf(root));
  const crates = join(at, "crates");
  for (const side of ["engine", "stellar"]) cpSync(join(root, side), join(crates, side), { recursive: true, filter: (path) => !["target", "apps", "test_snapshots"].includes(basename(path)) });
  assert.equal(cratesOf(crates), about.crates);
  appendFileSync(join(crates, "stellar/sdk/src/lib.rs"), "\n");
  assert.notEqual(cratesOf(crates), about.crates);
  const other = gunzipSync(packed).toString("latin1").replace("export async function openFlyby", "export async function openFlybe");
  assert(!isOurs(gzipSync(Buffer.from(other, "latin1"))));
});

test("a released file keeps its bytes, and other contents never take its place", async () => {
  let answer: [status: number, body?: Buffer] = [404];
  const server = createServer((_, res) => void res.writeHead(answer[0]).end(answer[1])).listen(0, "127.0.0.1");
  await once(server, "listening");
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${FILE}`;
  const made = (folder: string) => [fileOf(REV), FILE].map((file) => readFileSync(join(at, folder, file)));
  const again = gzipSync(gunzipSync(packed), { level: 1 });
  const other = gzipSync(Buffer.from(gunzipSync(packed).toString("latin1").replace("openFlyby", "openFlybe"), "latin1"));
  assert(!again.equals(packed));
  try {
    await release(packed, join(at, "first"), site);
    assert.deepEqual(made("first"), [packed, packed]);
    await release(again, join(at, "first"), site);
    assert.deepEqual(made("first"), [packed, packed], "from the folder");
    await assert.rejects(release(other, join(at, "first"), site), /other contents/);
    assert.deepEqual(made("first"), [packed, packed]);
    answer = [200, again];
    await release(packed, join(at, "second"), site);
    assert.deepEqual(made("second"), [again, again], "from the site");
    await assert.rejects(release(other, join(at, "third"), site), /other contents/);
    answer = [502];
    await assert.rejects(release(packed, join(at, "third"), site), /answers 502/);
    assert(!existsSync(join(at, "third")));
  } finally {
    server.close();
  }
});

test("a commit counts only if anybody can get it and it has all that the file is made of, whatever its number", () => {
  const [ours, theirs] = [join(at, "ours"), join(at, "theirs")];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const parts = ["apps/launch.ts", ...PARTS.map((part) => (statSync(join(root, part)).isDirectory() ? `${part}/file` : part))];
  for (const [repository, readme] of [[ours, "ours"], [theirs, "theirs"]] as const) {
    for (const file of parts) {
      mkdirSync(dirname(join(repository, file)), { recursive: true });
      writeFileSync(join(repository, file), file);
    }
    writeFileSync(join(repository, "README"), readme);
    git(repository, "init", "-q", "-b", "main");
    git(repository, "add", ".");
    git(repository, "commit", "-qm", readme);
  }
  assert.equal(publicCommit(theirs, ours), git(theirs, "rev-parse", "HEAD"));
  for (const file of parts) {
    writeFileSync(join(ours, file), "newer");
    assert.throws(() => publicCommit(theirs, ours), /not committed/, file);
    git(ours, "commit", "-qam", "newer");
    assert.throws(() => publicCommit(theirs, ours), /differs from this checkout/, file);
    git(ours, "reset", "-q", "--hard", "HEAD~1");
  }
  assert.throws(() => publicCommit(join(at, "nowhere"), ours));
});

test("a commit is asked for all that the project in it is made of", () => {
  const parts = join(at, "parts"), made = join(at, "from-parts");
  const apps = readdirSync(join(root, "apps"), { withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => `apps/${name}`);
  for (const part of [...PARTS, ...apps]) cpSync(join(root, part), join(parts, part), { recursive: true, filter: (path) => !["node_modules", "target", "data", "dist"].includes(basename(path)) });
  execFileSync(process.execPath, [join(parts, "new.ts"), NAME, "--out", made, "--rev", REV]);
  const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => statSync(join(dir, file)).isFile()).sort();
  assert.deepEqual(files(made), files(template));
  for (const file of files(made)) assert.equal(readFileSync(join(made, file), "utf8"), readFileSync(join(template, file), "utf8"), file);
});

test("the project in it has every file that its code imports", () => {
  const files = readdirSync(template, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
  assert(files.length > 10);
  const missing = files.flatMap((file) =>
    [...readFileSync(join(template, file), "utf8").matchAll(/ from "(\.\.?\/[^"]+)"/g)].map(([, path]) => join(dirname(file), path!)).filter((path) => !existsSync(join(template, path))));
  // This comes from building its contracts.
  assert.deepEqual([...new Set(missing)].sort(), ["apps/yourapp/src/yourapp.ts"]);
});
