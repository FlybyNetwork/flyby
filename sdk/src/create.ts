#!/usr/bin/env node
// Makes a project with a working counter in a new folder: npx --allow-remote=root https://flyby.network/flyby-sdk.tgz <name>
// With `add` for the name, it installs the SDK in the project that is there.
// In a project, `npm run update` installs the newest SDK, whose `flyby update` then sets the crates and the engine to its own.
// The project is in the packed SDK, where sdk/pack.ts puts it.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { FILE, NAME, SDK, whyNotCalled } from "./project.ts";

const IGNORED = ["node_modules/", "dist/", "target/", "test_snapshots/", ".tools/", ".env", ".env.*", "# Keys", "data/", "apps/*/public/app.json"];
/** The parts of a project that go with the engine and that nobody has to change. */
const PARTS = ["contracts/build.sh", "contracts/sources.sh", "engine/.cargo", "engine/rust-toolchain.toml"];

// Older ones can't run a project's TypeScript, nor all that follows here.
if (!process.features.typescript) fail(`This needs Node 22.18 or newer, and here is ${process.version}. Nothing was changed`);
const template = join(import.meta.dirname, "../template");
const [what = "", ...rest] = process.argv.slice(2);
if (what === "update") update();
else if (what === "link") link();
else if (what === "add") add(rest[0]);
else if (what === "--fill") fill(rest[0]!, rest[1]!);
else create(what, rest[0]);

/** `sdk` is where to install the SDK from. The files that stay are beside it. */
function create(name: string, sdk = SDK) {
  const why = whyNotCalled(name, template) ?? (existsSync(name) && `There is a ${name} here already`);
  if (why) fail(why);
  mkdirSync(name);
  writeFileSync(join(name, "package.json"), "{}");
  // In a folder that belongs to a workspace, npm installs everything for that one.
  const root = execFileSync("npm", ["prefix"], { cwd: name, encoding: "utf8" }).trim();
  if (realpathSync(root) !== realpathSync(name)) {
    rmSync(name, { recursive: true });
    fail(`This folder is part of another npm project, ${root}, and a project can't be made inside one. Go to a folder outside it`);
  }
  // Stays to tidy up when somebody stops it: npm gets the signal too.
  process.on("SIGINT", () => {});
  console.log("Getting its packages, which takes a minute");
  try {
    allow(name);
    install(name, sdk);
    // npx keeps the SDK it got the first time, so the one that was just installed does the rest.
    execFileSync(process.execPath, [join(name, "node_modules/@flyby/sdk/dist/create.js"), "--fill", name, sdk], { stdio: "inherit" });
  } catch {
    rmSync(name, { recursive: true, force: true });
    fail(`The project couldn't be made, and nothing of it is left. You can try again`);
  }
}

/** Makes the project around the SDK that is installed in the folder. */
function fill(name: string, sdk: string) {
  const why = whyNotCalled(name, template);
  if (why) fail(why);
  cpSync(template, name, { recursive: true });
  renameSync(join(name, "apps", NAME), join(name, "apps", name));
  for (const file of readdirSync(name, { recursive: true, encoding: "utf8" })) {
    const path = join(name, file);
    if (file.startsWith("node_modules") || !statSync(path).isFile()) continue;
    const text = readFileSync(path, "utf8");
    const own = text.replaceAll(NAME, name).replaceAll(SDK.slice(0, -4), sdk.slice(0, -4));
    if (own !== text) writeFileSync(path, own);
  }
  // npm leaves links and .gitignore out of what it packs.
  for (const side of ["engine", "stellar"]) symlinkSync("../apps", join(name, side, "apps"));
  writeFileSync(join(name, ".gitignore"), `${IGNORED.join("\n")}\n`);
  // With git, `npm run dev` can tell whether the contracts were changed after they were built.
  if (spawnSync("git", ["rev-parse", "--git-dir"], { cwd: name }).status) spawnSync("git", ["init", "-q"], { cwd: name });
  process.on("SIGINT", () => {});
  try {
    install(name);
  } catch {
    process.exit(1);
  }

  const stellar = process.platform === "darwin" ? "brew install stellar-cli"
    : `curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="${resolve(name, ".tools/bin")}"`;
  console.log(`
Made ${name}. Building its contracts needs Rust with \`rustup target add wasm32v1-none\`, and
\`stellar\` 30 or newer: ${stellar}

  cd ${name}
  npm run setup          once: the session's compiler, which takes some minutes
  npm run contracts      builds them, and again after you change them
  npm run dev            deploys them to our session and Stellar testnet, and serves the page

  apps/${name}/stellar     the contract that owns the records
  apps/${name}/contract    the contract that changes them on the session
  apps/${name}/src         the page`);
}

/** Sets the project in this folder to the engine and the crates that the installed SDK was made with. */
function update() {
  if (!existsSync("engine/Cargo.toml") || !existsSync("contracts/build.sh")) fail("There is no project made with npx in this folder");
  for (const part of PARTS) cpSync(join(template, part), part, { recursive: true });
  for (const side of ["engine", "stellar"]) {
    const file = `${side}/Cargo.toml`;
    let text = readFileSync(file, "utf8");
    const [, crates] = readFileSync(join(template, file), "utf8").match(/^\[workspace\.dependencies\]\n((?:.+\n)+)/m)!;
    for (const [line, crate] of crates!.matchAll(/^(\S+) = .+$/gm)) {
      const has = new RegExp(`^${crate} = .+$`, "m");
      text = has.test(text) ? text.replace(has, line) : text.replace("[workspace.dependencies]\n", (head) => `${head}${line}\n`);
    }
    if (text === readFileSync(file, "utf8")) continue;
    // So that `npm run dev` asks for a build first.
    writeFileSync("contracts/sources.txt", "");
    writeFileSync(file, text);
  }
  const apps = readdirSync("apps").filter((name) => existsSync(join("apps", name, "package.json")));
  for (const [ours, theirs] of [["package.json", "package.json"], ...apps.map((name) => [`apps/${NAME}/package.json`, `apps/${name}/package.json`])]) {
    const now = JSON.parse(readFileSync(join(template, ours!), "utf8"));
    const its = JSON.parse(readFileSync(theirs!, "utf8"));
    const before = JSON.stringify(its);
    if (its.scripts?.setup) its.scripts.setup = now.scripts.setup;
    if (its.overrides) Object.assign(its.overrides, now.overrides);
    for (const list of ["dependencies", "devDependencies"]) {
      for (const name of Object.keys(its[list] ?? {})) if (name !== "@flyby/sdk") its[list][name] = now[list]?.[name] ?? its[list][name];
    }
    const from: string = its.dependencies["@flyby/sdk"];
    if (from.endsWith(`/${FILE}`)) its.dependencies["@flyby/sdk"] = from.replace(FILE, basename(now.dependencies["@flyby/sdk"]));
    if (JSON.stringify(its) !== before) writeFileSync(theirs!, `${JSON.stringify(its, null, 2)}\n`);
  }
  try {
    install(".");
  } catch {
    fail("The files are up to date, but npm couldn't get the packages. Run npm install");
  }
  console.log(`
Now it has the engine and the crates of the SDK that is installed. \`git diff\` shows what changed. Next:

  npm run setup          the session's compiler, if it's a new one
  npm run contracts      builds your contracts again
  npm run dev            deploys them anew. What users left in the old ones stays there

The files right in apps/ are yours and weren't touched. Today's are in node_modules/@flyby/sdk/template/apps.`);
}

/** Installs this SDK in a project of any kind, from the address where it stays. */
function add(sdk = SDK) {
  if (!existsSync("package.json")) fail("There is no package.json in this folder. Make one with npm init -y");
  const { dependencies, overrides } = JSON.parse(readFileSync(join(template, "package.json"), "utf8"));
  execFileSync("npm", ["pkg", "set", ...Object.entries(overrides).map(([name, version]) => `overrides.${name}=${version}`)]);
  allow(".");
  try {
    install(".", sdk.replace(FILE, basename(dependencies["@flyby/sdk"])));
  } catch {
    process.exit(1);
  }
  console.log("Installed @flyby/sdk. To get a newer one, run the same command again.");
}

/** npm 12 installs nothing from an address unless the project says so. */
function allow(folder: string) {
  const file = join(folder, ".npmrc");
  if (!existsSync(file) || !/^allow-remote/m.test(readFileSync(file, "utf8"))) appendFileSync(file, "allow-remote=root\n");
}

/** Puts each app's own client on Stellar beside the SDK's, where the same import finds it as in our repository. A new SDK comes without. */
function link() {
  const at = "node_modules/@flyby/sdk/dist/bindings/stellar";
  for (const name of readdirSync("apps")) {
    const path = join(at, name);
    const there = lstatSync(path, { throwIfNoEntry: false });
    if (!existsSync(join("apps", name, "stellar")) || (there && !there.isSymbolicLink())) continue;
    // rmSync fails on a link to a folder in some versions of Node 24 and 25.
    if (there) unlinkSync(path);
    symlinkSync(relative(at, join("apps", name, "src/bindings")), path);
  }
}

function install(folder: string, ...what: string[]) {
  const { status, stderr } = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel", "error", ...what], { cwd: folder, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  if (status === 0) return;
  // The rest is a trace and advice for npm's own developers.
  const [said] = stderr.split("\n").map((line) => line.replace(/^npm (error|ERR!) /, "")).filter((line) => line && !/^(code|syscall|errno|A complete log) /.test(line));
  if (said) console.error(`npm: ${said}`);
  throw new Error(said);
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
