import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";

const root = join(import.meta.dirname, "..");
/** Without what a git hook or a shell may set, which would point git at another repository. */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(name)));
const at = mkdtempSync(join(tmpdir(), "flyby-new-"));
after(() => rmSync(at, { recursive: true }));

const make = (folder: string, ...args: string[]) => {
  const { status, stderr } = spawnSync(process.execPath, ["new.ts", "trial", ...args], { cwd: folder, encoding: "utf8", env: { ...process.env, PATH: `${join(at, "bin")}${delimiter}${process.env.PATH}` } });
  assert.equal(status, 0, stderr);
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
});

test("on Windows the command says to go on inside Ubuntu, and makes nothing", () => {
  const isWindows = "data:text/javascript,Object.defineProperty(process, 'platform', { value: 'win32' })";
  const { status, stderr } = spawnSync(process.execPath, ["--import", isWindows, join(root, "sdk/src/create.ts"), "garden"], { cwd: at, encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /^On Windows this runs inside Ubuntu\..* wsl --install in PowerShell/);
  assert(!existsSync(join(at, "garden")));
});

const TEMPLATES = ["dice", "auction", "predict", "budget", "stream"];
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
    make(copied(), ...(from ? ["--from", from] : []));
    has(copied());
    rmSync(join(copied(), "apps/trial"), { recursive: true });
  }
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
