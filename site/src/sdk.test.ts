import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { pack, publicCommit } from "../../sdk/pack.ts";
import { whyNotCalled } from "../../sdk/src/project.ts";
import { snippets } from "./snippets.ts";

const root = join(import.meta.dirname, "../..");
mkdirSync(join(root, ".tools"), { recursive: true });
// Inside the repository, so that its dependencies are found.
const at = mkdtempSync(join(root, ".tools/sdk-test-"));
after(() => rmSync(at, { recursive: true, force: true }));
const sdk = join(at, "node_modules/@flyby/sdk");
mkdirSync(sdk, { recursive: true });
const REV = "0123456789".repeat(4);
const secret = join(root, "apps/starter/.env.sdk-test");
writeFileSync(secret, "KEY=1");
try {
  execFileSync("tar", ["-xz", "--strip-components", "1", "-C", sdk], { input: pack(REV) });
} finally {
  rmSync(secret);
}
const template = join(sdk, "template");
const about = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));

const quickstart = readFileSync(join(root, "site/docs/quickstart/index.html"), "utf8");
const bindings = join(root, "sdk/src/bindings");
const names = [
  "@flyby/sdk",
  ...readdirSync(bindings).filter((file) => file.endsWith(".ts")).map((file) => `@flyby/sdk/bindings/${file}`),
  ...readdirSync(join(bindings, "stellar")).map((name) => `@flyby/sdk/bindings/stellar/${name}/index.js`),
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
  writeFileSync(join(at, "first.ts"), snippets(quickstart).find(({ name }) => name === "first.ts")!.code);
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--target", "es2024", "--module", "nodenext", "--types", "node", join(at, "types.ts"), join(at, "first.ts")], { stdio: "inherit" });
});

test("it names every package it uses, and has its licence", () => {
  assert(existsSync(join(sdk, "LICENSE")) && about.license && about.version && !about.private);
  const files = readdirSync(join(sdk, "dist"), { recursive: true, encoding: "utf8" }).filter((file) => /\.(js|d\.ts)$/.test(file));
  const used = files.flatMap((file) => [...readFileSync(join(sdk, "dist", file), "utf8").matchAll(/\bfrom "((?:@[^/"]+\/)?[^./"][^/"]*)/g)].map(([, name]) => name!));
  assert.deepEqual([...new Set(used)].filter((name) => !isBuiltin(name)).sort(), Object.keys(about.dependencies).sort());
});

test("the quickstart names the versions that the crates need", () => {
  for (const [side, crate] of [["engine", "thruput-sdk"], ["stellar", "soroban-sdk"]] as const) {
    const [, version] = readFileSync(join(root, side, "Cargo.toml"), "utf8").match(new RegExp(`^${crate} = "=(.+)"$`, "m"))!;
    assert(quickstart.includes(`${crate}@=${version}`), `${crate} ${version}`);
  }
  assert(quickstart.includes(`overrides.axios=${JSON.parse(readFileSync(join(root, "package.json"), "utf8")).overrides.axios}\n`));
});

test("the project in it takes every crate of ours from one commit, and nothing private is in it", () => {
  for (const side of ["engine", "stellar"]) {
    const crates = readFileSync(join(template, side, "Cargo.toml"), "utf8").match(/^flyby-.+$/gm)!;
    assert(crates.length > 1 && crates.every((line) => line.endsWith(`, rev = "${REV}" }`)), crates.join("\n"));
    assert.doesNotMatch(readFileSync(join(template, side, "Cargo.lock"), "utf8"), /^name = "flyby-/m);
    assert.match(readFileSync(join(template, side, "Cargo.lock"), "utf8"), /^source = /m);
  }
  const files = readdirSync(sdk, { recursive: true, encoding: "utf8" });
  assert.deepEqual(files.filter((file) => /(^|\/)(\.env|data\/|.*\.(pem|key)$)/.test(file)), []);
});

test("a project can't be called like something in it", () => {
  for (const name of ["sdk", "hub", "stellar", "engine", "dice", "counter", "vite", "typescript", "syn", "main", "trip", "fn", "test", "update", "node_modules", "Garden", ""]) assert(whyNotCalled(name, template), name);
  for (const name of ["garden", "chess", "auctions", "yourapp"]) assert.equal(whyNotCalled(name, template), undefined, name);
});

test("a commit counts only if anybody can get it and it has the same crates, whatever its number", () => {
  const [ours, theirs] = [join(at, "ours"), join(at, "theirs")];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  for (const [repository, readme] of [[ours, "ours"], [theirs, "theirs"]] as const) {
    for (const side of ["engine", "stellar"]) {
      mkdirSync(join(repository, side), { recursive: true });
      writeFileSync(join(repository, side, "Cargo.toml"), side);
    }
    writeFileSync(join(repository, "README"), readme);
    git(repository, "init", "-q", "-b", "main");
    git(repository, "add", ".");
    git(repository, "commit", "-qm", readme);
  }
  assert.equal(publicCommit(theirs, ours), git(theirs, "rev-parse", "HEAD"));
  writeFileSync(join(ours, "engine/Cargo.toml"), "newer");
  assert.throws(() => publicCommit(theirs, ours), /not committed/);
  git(ours, "commit", "-qam", "newer");
  assert.throws(() => publicCommit(theirs, ours), /other crates/);
  assert.throws(() => publicCommit(join(at, "nowhere"), ours));
});

test("the project in it has every file that its code imports", () => {
  const files = readdirSync(template, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
  assert(files.length > 10);
  const missing = files.flatMap((file) =>
    [...readFileSync(join(template, file), "utf8").matchAll(/ from "(\.\.?\/[^"]+)"/g)].map(([, path]) => join(dirname(file), path!)).filter((path) => !existsSync(join(template, path))));
  // This comes from building its contracts.
  assert.deepEqual([...new Set(missing)].sort(), ["apps/yourapp/src/yourapp.ts"]);
});
