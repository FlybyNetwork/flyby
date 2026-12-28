// Makes a new app in apps/<name>: a contract for each side, a program that deploys them, and a page.
// It starts out as a working counter, or as one of the templates.
// Usage: npm run new -- <name> [--from dice|auction|predict|budget|stream]

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

const root = import.meta.dirname;
const TEMPLATES = ["dice", "auction", "predict", "budget", "stream"];
const { values: { from }, positionals: [name = ""] } = parseArgs({ allowPositionals: true, options: { from: { type: "string" } } });
const app = join(root, "apps", name);
if (!/^[a-z][a-z0-9]*$/.test(name)) fail("Give it a name in small letters and digits: npm run new -- garden");
if (existsSync(app)) fail(`apps/${name} is there already`);
// Its Stellar package is flyby-<name>, and the kit in stellar/sdk is flyby-stellar.
if (name === "stellar" || existsSync(join(root, "stellar", name))) fail(`"${name}" is one of Flyby's own contracts. Choose another name`);
if (from !== undefined && !TEMPLATES.includes(from)) fail(`There is no template "${from}". There are ${TEMPLATES.join(", ")}`);
// The contract's bindings go to src/<name>.ts.
if (existsSync(join(root, "apps", from ?? "starter", "src", `${name}.ts`))) fail(`"${name}" is the name of one of its files. Choose another name`);

const copy = (from: string, to: string) =>
  cpSync(join(root, from), join(app, to), {
    recursive: true,
    filter: (path) => !["node_modules", "data", "dist", "public", "test_snapshots"].includes(basename(path)),
  });
const change = (file: string, ...changes: [from: string, to: string][]) => {
  const path = join(app, file);
  let text = readFileSync(path, "utf8");
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
    text = text.replaceAll(from, to);
  }
  writeFileSync(path, text);
};

if (from) template(from);
else counter();
execFileSync("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", "--loglevel", "error"], { cwd: root, stdio: "inherit" });

console.log(`
Made apps/${name}. Building it needs \`rustup target add wasm32v1-none\` and
\`stellar\` 30 or newer: brew install stellar-cli, or https://developers.stellar.org/docs/tools/cli. Next, with \`npm start\` running in another terminal:

  npm run contracts -- ${name}       builds its contracts, and again after you change them
  npm run dev -w @flyby/${name}      deploys them and opens its page

  apps/${name}/stellar     the contract that owns the records
  apps/${name}/contract    the contract that changes them on the session
  apps/${name}/src         the page`);

function counter() {
  copy("apps/starter", ".");
  copy("stellar/counter", "stellar");
  copy("engine/counter", "contract");
  change("package.json", ["@flyby/starter", `@flyby/${name}`]);
  change("stellar/Cargo.toml", ["flyby-counter", `flyby-${name}`]);
  change("contract/Cargo.toml", ["flyby-counter", name], ["flyby_counter", name]);
  change("contract/src/main.rs", ["flyby_counter", name]);
  change("contract/src/lib.rs", ["`stellar/counter`", `\`apps/${name}/stellar\``]);
  change("contract/tests/session.rs", ["flyby_counter", name]);
  change("deploy.ts",
    ["@flyby/sdk/bindings/flyby_counter.ts", `./src/${name}.ts`],
    ["bindings/stellar/counter/", `bindings/stellar/${name}/`],
    ["flyby_counter.rv32a", `${name}.rv32a`],
    ["flyby_counter", `flyby_${name}`],
  );
  change("src/trip.ts",
    ["@flyby/sdk/bindings/flyby_counter.ts", `./${name}.ts`],
    ["bindings/stellar/counter/", `bindings/stellar/${name}/`],
  );
}

function template(from: string) {
  copy(`apps/${from}`, ".");
  rmSync(join(app, "src", `${from}.ts`));
  // Its address is its own, and no app of ours comes after it.
  change("vite.config.ts", [`VITE_${from.toUpperCase()}`, "VITE_ADDRESS"]);
  // Where the template's name stands for the package, and not for a word in its code.
  const names = new RegExp(
    [
      `(?<=@flyby/|flyby[-_]|apps/|bindings/stellar/|\\./|\\./src/|extern crate |name = "|name: "|app: "|\\btype |, |\\{ )${from}(?=["/]|\\.ts"|;| \\} from)`,
      `\\b${from}(?=\\.rv32a|::|\\.v0_1| = \\{ path)`,
      `(?<=\\{ type |import type \\{ )${from}(?=,| as )`,
      `(?<=import \\{ [^}]*, )${from}(?= as )`,
      // Where its page keeps the players' keys, which have to be each account's own.
      `(?<=")${from}(?=-test-keys?")`,
    ].join("|"),
    "g",
  );
  for (const file of readdirSync(app, { recursive: true, encoding: "utf8" })) {
    if (!/\.(ts|rs|toml|json|html)$/.test(file)) continue;
    const text = readFileSync(join(app, file), "utf8");
    writeFileSync(join(app, file), text.replace(names, name));
  }
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
