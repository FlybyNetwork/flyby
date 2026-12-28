#!/usr/bin/env node
// Makes a project with a working counter in a new folder: npx https://flyby.network/flyby-sdk.tgz <name>
// The project is in the packed SDK, where sdk/pack.ts puts it.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What the app is called until it has a name. */
export const NAME = "yourapp";

const IGNORED = ["node_modules/", "dist/", "target/", "test_snapshots/", ".tools/", ".env", ".env.*", "# Keys", "data/", "apps/*/public/app.json"];

/** `sdk` is the address to install the SDK from, if it is not ours. */
function create(name = "", sdk?: string) {
  const template = join(import.meta.dirname, "../template");
  if (!/^[a-z][a-z0-9]*$/.test(name)) fail("Give it a name in small letters and digits, such as garden");
  // Its Stellar package is flyby-<name>, and its bindings go to src/<name>.ts.
  if (["stellar", "hub"].includes(name) || existsSync(join(template, "apps", NAME, "src", `${name}.ts`))) fail(`"${name}" is taken. Choose another name`);
  if (existsSync(name)) fail(`There is a ${name} here already`);

  cpSync(template, name, { recursive: true });
  renameSync(join(name, "apps", NAME), join(name, "apps", name));
  for (const file of readdirSync(name, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    writeFileSync(path, readFileSync(path, "utf8").replaceAll(NAME, name));
  }
  // npm leaves links and .gitignore out of what it packs.
  for (const side of ["engine", "stellar"]) symlinkSync("../apps", join(name, side, "apps"));
  writeFileSync(join(name, ".gitignore"), `${IGNORED.join("\n")}\n`);
  if (sdk) {
    const path = join(name, "apps", name, "package.json");
    writeFileSync(path, readFileSync(path, "utf8").replace(/(?<="@flyby\/sdk": ")[^"]+/, sdk));
  }
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel", "error"], { cwd: name, stdio: "inherit" });

  console.log(`
Made ${name}. Building its contracts needs Rust with \`rustup target add wasm32v1-none\`, and
\`stellar\` 30 or newer: brew install stellar-cli, or https://developers.stellar.org/docs/tools/cli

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
