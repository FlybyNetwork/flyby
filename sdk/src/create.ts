#!/usr/bin/env node
// Makes a project with a working counter in a new folder: npx https://flyby.network/flyby-sdk.tgz <name>
// The project is in the packed SDK, where sdk/pack.ts puts it.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** What the app is called until it has a name. */
export const NAME = "yourapp";
export const SDK = "https://flyby.network/flyby-sdk.tgz";

const IGNORED = ["node_modules/", "dist/", "target/", "test_snapshots/", ".tools/", ".env", ".env.*", "# Keys", "data/", "apps/*/public/app.json"];

/** `sdk` is where to install the SDK from. */
function create(name = "", sdk = SDK) {
  if (!/^[a-z][a-z0-9]*$/.test(name)) fail("Give it a name in small letters and digits, such as garden");
  // Its Stellar package is flyby-<name>, and its bindings go to src/<name>.ts.
  if (["stellar", "hub"].includes(name) || existsSync(join(import.meta.dirname, "../template/apps", NAME, "src", `${name}.ts`))) fail(`"${name}" is taken. Choose another name`);
  if (existsSync(name)) fail(`There is a ${name} here already`);

  const install = (...what: string[]) =>
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel", "error", ...what], { cwd: name, stdio: ["ignore", "ignore", "inherit"] });
  console.log("Getting its packages, which takes a minute");
  mkdirSync(name);
  writeFileSync(join(name, "package.json"), "{}");
  install(sdk);
  // From the SDK as it is now: npx goes on with the one it got the first time.
  cpSync(join(name, "node_modules/@flyby/sdk/template"), name, { recursive: true });
  renameSync(join(name, "apps", NAME), join(name, "apps", name));
  for (const file of readdirSync(name, { recursive: true, encoding: "utf8" })) {
    const path = join(name, file);
    if (file.startsWith("node_modules") || !statSync(path).isFile()) continue;
    const text = readFileSync(path, "utf8");
    if (text.includes(NAME) || text.includes(SDK)) writeFileSync(path, text.replaceAll(NAME, name).replaceAll(SDK, sdk));
  }
  // npm leaves links and .gitignore out of what it packs.
  for (const side of ["engine", "stellar"]) symlinkSync("../apps", join(name, side, "apps"));
  writeFileSync(join(name, ".gitignore"), `${IGNORED.join("\n")}\n`);
  // With git, `npm run dev` can tell whether the contracts were changed after they were built.
  if (spawnSync("git", ["rev-parse", "--git-dir"], { cwd: name }).status) spawnSync("git", ["init", "-q"], { cwd: name });
  install();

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

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

if (import.meta.main) create(...process.argv.slice(2));
