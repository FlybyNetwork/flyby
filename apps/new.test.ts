import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";

const root = join(import.meta.dirname, "..");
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

/** What of the single offer was written on top of the starter. */
const WRITTEN = ["contract/src/lib.rs", "contract/tests/session.rs", "index.html", "src/main.ts", "src/trip.ts", "deploy.ts"];

test("npm run new makes an app from the starter and from every template", () => {
  const copy = join(at, "copy"), templates = ["dice", "auction", "predict", "budget", "stream"];
  const parts = ["new.ts", "package.json", "apps/renamed.ts", "gateway/src/version.ts", "sdk/src", "stellar/counter", "engine/counter", "engine/Cargo.*", "stellar/Cargo.*", ...["starter", ...templates].map((app) => `apps/${app}`)];
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...parts], { cwd: root, encoding: "utf8" });
  for (const file of files.split("\0").filter(Boolean)) cpSync(join(root, file), join(copy, file));
  // An install takes a minute, and none of this needs it.
  mkdirSync(join(at, "bin"));
  writeFileSync(join(at, "bin/npm"), "#!/bin/sh\n", { mode: 0o755 });
  for (const from of [undefined, ...templates]) {
    make(copy, ...(from ? ["--from", from] : []));
    has(copy);
    if (!from) for (const file of WRITTEN) writeFileSync(join(at, file.replaceAll("/", "-")), readFileSync(join(copy, "apps/trial", file), "utf8").replaceAll("trial", "offer"));
    rmSync(join(copy, "apps/trial"), { recursive: true });
  }
});

test("the lines that the pages count are those that the offer and the counter have", () => {
  const text = (file: string) => readFileSync(join(root, file), "utf8");
  const lines = (...files: string[]) => files.reduce((sum, file) => sum + text(file).split("\n").length - 1, 0);
  const offer = (...files: string[]) => lines(...files.map((file) => `apps/offer/${file}`));
  const written = (...files: string[]) => files.reduce((sum, file) => {
    // It ends with 1 when they differ.
    const { stdout } = spawnSync("git", ["diff", "--no-index", "--numstat", join(at, file.replaceAll("/", "-")), join(root, "apps/offer", file)], { encoding: "utf8" });
    return sum + Number(stdout.split("\t")[0]);
  }, 0);
  const [contract, tests, ...page] = WRITTEN as [string, string, ...string[]];
  const code = ["src/main.ts", "src/trip.ts", "deploy.ts"], lent = offer("stellar/tests/lent.rs");
  const said: [file: string, words: string[]][] = [
    ["site/use/index.html", [`has ${offer(contract)} lines, and ${written(contract)} of them are new`]],
    ["README.md", [`has ${offer(contract)} lines, and ${written(contract)} of them are new`]],
    ["site/docs/from-soroban/index.html", [
      `${offer("stellar/src/lib.rs")} after</td>`, `<td>${offer("stellar/src/record.rs")}</td><td>All</td>`, `<td>${offer(contract)}</td><td>${written(contract)}, and`,
      `<td>${offer(...page)}</td><td>${written(...page)}, as`, `<td>${lent} on Stellar, ${offer(tests)} on the session</td><td>${lent + written(tests)}</td>`,
    ]],
    ["site/docs/if-thruput-changes/index.html", [
      `<td>${lines("stellar/counter/src/lib.rs")}</td><td>${offer("stellar/src/lib.rs")}</td>`, `<td>${lines("stellar/counter/src/record.rs")}</td><td>${offer("stellar/src/record.rs")}</td>`,
      `<td>${lines("stellar/counter/src/test.rs")}</td><td>${offer("stellar/src/test.rs") + lent}</td>`, `<td>${lines("engine/counter/src/lib.rs")}</td><td>${offer(contract)}</td>`,
      `<td>${lines("engine/counter/tests/session.rs")}</td><td>${offer(tests)}</td>`, ` of ${lines(...code.map((file) => `apps/starter/${file}`))}</td>`, ` of ${offer(...code)}</td>`,
    ]],
  ];
  for (const [file, words] of said) for (const one of words) assert(text(file).includes(one), `${file}: ${one}`);
});
