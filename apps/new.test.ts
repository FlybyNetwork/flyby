import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
/** Without what a git hook or a shell may set, which would point git at another repository. */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(name)));
const at = mkdtempSync(join(tmpdir(), "flyby-new-"));
after(() => rmSync(at, { recursive: true }));

const make = (folder: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["new.ts", "trial", ...args], { cwd: folder, encoding: "utf8", env: { ...process.env, PATH: `${join(at, "bin")}${delimiter}${process.env.PATH}` } });
  assert.equal(status, 0, stderr);
  return stdout;
};
const has = (folder: string) => {
  for (const file of ["package.json", "deploy.ts", "src/main.ts", "stellar/Cargo.toml", "contract/Cargo.toml"]) assert(existsSync(join(folder, "apps/trial", file)), file);
};

// new.ts replaces text in copies of files that change for reasons of their own, and stops at one that it doesn't find.
test("a new project gets all of its files", () => {
  const out = join(at, "project");
  make(root, "--out", out, "--rev", "0".repeat(40));
  has(out);
  // Its build names none of the contracts here.
  const build = readFileSync(join(out, "contracts/build.sh"), "utf8");
  assert.deepEqual(build.match(/^ +(engine|stellar)=.*$/gm), ['  engine="" apps=$* stellar=""', '  engine=""', '  stellar=""']);
  // What we ask of our own code alone would stop its `npm run check`, so new.ts takes that out.
  assert.deepEqual(JSON.parse(readFileSync(join(out, "tsconfig.json"), "utf8")).compilerOptions, {
    target: "es2024", lib: ["es2024", "dom", "dom.iterable", "dom.asynciterable"], module: "nodenext", types: ["node"], strict: true, noEmit: true,
    noUncheckedIndexedAccess: true, allowImportingTsExtensions: true, erasableSyntaxOnly: false, skipLibCheck: true,
  });
});

test("on Windows the command says to go on inside Ubuntu, and makes nothing", () => {
  const isWindows = "data:text/javascript,Object.defineProperty(process, 'platform', { value: 'win32' })";
  const { status, stderr } = spawnSync(process.execPath, ["--import", isWindows, join(root, "sdk/src/create.ts"), "garden"], { cwd: at, encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /^On Windows this runs inside Ubuntu\..* wsl --install in PowerShell/);
  assert(!existsSync(join(at, "garden")));
});

const TEMPLATES = ["dice", "auction", "predict", "budget", "stream", "board"];
let copy = "";
/** The files that new.ts needs, in a folder of their own. */
const copied = () => {
  if (copy) return copy;
  const to = join(at, "copy");
  const parts = ["new.ts", "package.json", "apps/renamed.ts", "gateway/src/version.ts", "sdk/src", "stellar/counter", "engine/counter", "engine/Cargo.*", "stellar/Cargo.*", ...["starter", ...TEMPLATES].map((app) => `apps/${app}`)];
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...parts], { cwd: root, env, encoding: "utf8" });
  for (const file of files.split("\0").filter(Boolean)) cpSync(join(root, file), join(to, file));
  // An install takes a minute, and none of this needs it.
  mkdirSync(join(at, "bin"));
  writeFileSync(join(at, "bin/npm"), "#!/bin/sh\n", { mode: 0o755 });
  return (copy = to);
};

test("npm run new makes an app from the starter and from every template", () => {
  for (const from of [undefined, ...TEMPLATES]) {
    const said = make(copied(), ...(from ? ["--from", from] : []));
    has(copied());
    // Its bank is empty until this runs, and nothing else starts it.
    assert.equal(/npm run house -w @flyby\/trial +fills its bank/.test(said), from === "predict", said);
    if (from === "predict") assert.match(readFileSync(join(copied(), "apps/trial/src/main.ts"), "utf8"), /: npm run house -w @flyby\/trial"/);
    // Vite names the page by its number, where passkeys are off.
    assert.match(said, /npm run dev -w @flyby\/trial .*\n?.*http:\/\/localhost:5180/);
    rmSync(join(copied(), "apps/trial"), { recursive: true });
  }
});

test("the tests that go through our apps pass over one that somebody made", () => {
  copied();
  // All that is in git, but as in a downloaded archive, without git itself.
  const all = join(at, "all"), files = execFileSync("git", ["ls-files", "-z"], { cwd: root, env, encoding: "utf8" }).split("\0");
  for (const file of files) if (file && existsSync(join(root, file))) cpSync(join(root, file), join(all, file), { recursive: true, verbatimSymlinks: true });
  symlinkSync(join(root, "node_modules"), join(all, "node_modules"));
  make(all);
  cpSync(join(all, "apps/trial"), join(all, "apps/plain"), { recursive: true });
  rmSync(join(all, "apps/trial"), { recursive: true });
  make(all, "--from", "stream");
  const { NODE_TEST_CONTEXT: _, ...clean } = env;
  const { status, stdout } = spawnSync(process.execPath, ["--test", "--test-reporter", "tap", "--experimental-test-module-mocks",
    // These two ask git.
    "--test-skip-pattern", "a file with keys stays out", "--test-skip-pattern", "the image takes along no log",
    ...["lists", "buttons", "keypad", "plain", "pressed", "preview"].map((name) => `apps/${name}.test.ts`)], { cwd: all, env: clean, encoding: "utf8" });
  assert.equal(status, 0, stdout);
  assert(Number(/^# pass (\d+)$/m.exec(stdout)?.[1]) > 20, stdout);
});

test("the lines that the pages count are those that the offer and the counter have", () => {
  const text = (file: string) => readFileSync(join(root, file), "utf8");
  const lines = (...files: string[]) => files.reduce((sum, file) => sum + text(file).split("\n").length - 1, 0);
  const offer = (...files: string[]) => lines(...files.map((file) => `apps/offer/${file}`));
  make(copied());
  const starter = join(copied(), "apps/trial");
  /** Those that differ from what npm run new makes. */
  const written = (...files: string[]) => files.reduce((sum, file) => {
    const made = join(starter, file);
    writeFileSync(made, readFileSync(made, "utf8").replaceAll("trial", "offer"));
    // It ends with 1 when they differ.
    const { status, stdout, stderr } = spawnSync("git", ["diff", "--no-index", "--no-ext-diff", "--diff-algorithm=myers", "--numstat", made, join(root, "apps/offer", file)], { env, encoding: "utf8" });
    assert.equal(status, 1, `${file}: ${stderr}`);
    assert.match(stdout, /^\d+\t/, file);
    return sum + Number(stdout.split("\t")[0]);
  }, 0);
  const contract = "contract/src/lib.rs", tests = "contract/tests/session.rs", page = ["index.html", "src/main.ts", "src/trip.ts", "deploy.ts"];
  const lent = offer("stellar/tests/lent.rs");
  const said: [file: string, words: string[]][] = [
    ["site/use/index.html", [`has ${offer(contract)} lines, and ${written(contract)} of them are new`]],
    ["site/use/index.html", ["five templates</a> bring sign-in"]],
    ["README.md", [`has ${offer(contract)} lines, and ${written(contract)} of them are new`]],
    ["site/docs/from-soroban/index.html", [
      `${offer("stellar/src/lib.rs")} after</td>`, `<td>${offer("stellar/src/record.rs")}</td><td>All</td>`, `<td>${offer(contract)}</td><td>${written(contract)}, and`,
      `<td>${offer(...page)}</td><td>${written(...page)}, as`, `<td>${lent} on Stellar, ${offer(tests)} on the session</td><td>${lent + written(tests)}</td>`,
    ]],
    ["site/docs/if-thruput-changes/index.html", [
      `<td>${lines("stellar/counter/src/lib.rs")}</td><td>${offer("stellar/src/lib.rs")}</td>`, `<td>${lines("stellar/counter/src/record.rs")}</td><td>${offer("stellar/src/record.rs")}</td>`,
      `<td>${lines("stellar/counter/src/test.rs")}</td><td>${offer("stellar/src/test.rs") + lent}</td>`, `<td>${lines("engine/counter/src/lib.rs")}</td><td>${offer(contract)}</td>`,
      `<td>${lines("engine/counter/tests/session.rs")}</td><td>${offer(tests)}</td>`,
    ]],
  ];
  rmSync(starter, { recursive: true });
  const signsIn = (app: string) => readdirSync(join(root, "apps", app, "src")).some((file) => !file.includes(".test.") && file.endsWith(".ts") && text(`apps/${app}/src/${file}`).includes('"../../signin.ts"'));
  assert.equal(TEMPLATES.filter(signsIn).length, 5);
  for (const [file, words] of said) for (const one of words) assert(text(file).includes(one), `${file}: ${one}`);
});

test("an app whose install failed is taken away again, and one that was there before never is", () => {
  const copy = join(at, "copy"), app = join(copy, "apps/trial");
  const run = () => spawnSync(process.execPath, ["new.ts", "trial"], { cwd: copy, encoding: "utf8", env: { ...process.env, PATH: `${join(at, "bin")}${delimiter}${process.env.PATH}` } });
  writeFileSync(join(at, "bin/npm"), "#!/bin/sh\ntest -e apps/trial/package.json && echo no network >&2\nexit 1\n", { mode: 0o755 });
  for (let i = 0; i < 2; i++) {
    const { status, stderr } = run();
    assert.equal(status, 1);
    assert.equal(stderr, "no network\nnpm install failed, so apps/trial was taken away again. Run the same command once more when that's solved\n");
    assert(!existsSync(app));
  }
  assert(existsSync(join(copy, "apps/starter/package.json")));
  mkdirSync(app);
  writeFileSync(join(app, "mine"), "");
  const { status, stderr } = run();
  assert.deepEqual([status, stderr], [1, "apps/trial is there already\n"]);
  assert(existsSync(join(app, "mine")));
});

test("an app that couldn't be copied whole is taken away again", () => {
  const copy = join(at, "copy"), app = join(copy, "apps/trial");
  rmSync(app, { recursive: true, force: true });
  rmSync(join(copy, "engine/counter"), { recursive: true });
  const { status, stderr } = spawnSync(process.execPath, ["new.ts", "trial"], { cwd: copy, encoding: "utf8" });
  cpSync(join(root, "engine/counter"), join(copy, "engine/counter"), { recursive: true });
  assert.equal(status, 1);
  assert.match(stderr, /ENOENT.*engine\/counter/);
  assert(!existsSync(app));
});

test("an app whose install somebody stops is taken away again", async () => {
  const copy = join(at, "copy"), app = join(copy, "apps/trial"), began = join(at, "began");
  // The shell makes the file itself, as it goes on after a Ctrl-C that comes just when a program such as touch ends.
  writeFileSync(join(at, "bin/npm"), `#!/bin/sh\n: > "${began}"\nexec sleep 20\n`, { mode: 0o755 });
  // Ctrl-C in a terminal reaches npm as well, and another program's stop maybe only this one.
  for (const [signal, isForAll] of [["SIGINT", true], ["SIGTERM", true], ["SIGTERM", false]] as const) {
    rmSync(app, { recursive: true, force: true });
    rmSync(began, { force: true });
    const child = spawn(process.execPath, ["new.ts", "trial"], { cwd: copy, detached: true, stdio: "ignore", env: { ...process.env, PATH: `${join(at, "bin")}${delimiter}${process.env.PATH}` } });
    const ends = new Promise((done) => child.once("exit", (...how) => done(how)));
    while (!existsSync(began)) await wait(20);
    assert(existsSync(app));
    const asked = performance.now();
    process.kill(isForAll ? -child.pid! : child.pid!, signal);
    assert.deepEqual(await ends, [1, null]);
    // It didn't wait for the 20 seconds that npm would take here.
    assert(performance.now() - asked < 10_000);
    assert(!existsSync(app));
  }
});

test("a project, and another app in it, whose making somebody stops are taken away again", async () => {
  // As where npm puts the SDK, but beside its TypeScript, which Node doesn't run in node_modules.
  const made = join(at, "made"), sdk = join(made, "a/b/c"), tools = join(at, "tools"), began = join(at, "installs"), garden = join(at, "garden");
  cpSync(join(root, "sdk/src"), join(sdk, "src"), { recursive: true });
  assert.equal(spawnSync(process.execPath, ["new.ts", "yourapp", "--out", join(sdk, "template"), "--rev", "0".repeat(40)], { cwd: root }).status, 0);
  mkdirSync(join(made, "engine"));
  writeFileSync(join(made, "engine/Cargo.lock"), "");
  mkdirSync(tools);
  const create = join(sdk, "src/create.ts");
  // The first install brings the SDK, which then makes the rest with a second one.
  writeFileSync(join(tools, "npm"), `#!/bin/sh
[ "$1" = prefix ] && { pwd; exit; }
if [ -n "$BRINGS" ] && [ ! -e node_modules ]; then
  mkdir -p node_modules/@flyby/sdk/dist
  echo 'await import("${create}");' > node_modules/@flyby/sdk/dist/create.js
  exit
fi
: > "${began}"
exec sleep 20
`, { mode: 0o755 });
  for (const [args, cwd, folder, env] of [
    [["garden"], at, garden, {}],
    [["garden"], at, garden, { BRINGS: "yes" }],
    [["new", "orchard"], at, join(made, "apps/orchard"), {}],
  ] as const) for (const isForAll of [true, false]) {
    rmSync(began, { force: true });
    const child = spawn(process.execPath, [create, ...args], { cwd, detached: true, stdio: "ignore", env: { ...process.env, ...env, PATH: `${tools}${delimiter}${process.env.PATH}` } });
    const ends = new Promise((done) => child.once("exit", (...how) => done(how)));
    while (!existsSync(began)) {
      assert.equal(child.exitCode, null, "it ended by itself");
      await wait(20);
    }
    assert(existsSync(folder));
    const asked = performance.now();
    process.kill(isForAll ? -child.pid! : child.pid!, "SIGTERM");
    assert.deepEqual(await ends, [1, null]);
    assert(performance.now() - asked < 10_000);
    assert(!existsSync(folder));
  }
});
