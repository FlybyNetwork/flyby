// Makes a new app in apps/<name>: a contract for each side, a program that deploys them, and a page.
// It starts out as a working counter. Usage: npm run new -- <name>

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const root = import.meta.dirname;
const name = process.argv[2] ?? "";
const app = join(root, "apps", name);
if (!/^[a-z][a-z0-9]*$/.test(name)) fail("Give it a name in small letters and digits: npm run new -- garden");
if (existsSync(app)) fail(`apps/${name} is there already`);
// Its Stellar package is flyby-<name>, and the kit in stellar/sdk is flyby-stellar.
if (name === "stellar" || existsSync(join(root, "stellar", name))) fail(`"${name}" is one of Flyby's own contracts. Choose another name`);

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
/** Its contracts are built with Flyby's, on the same versions. */
const inWorkspace = (side: string): [string, string] => [
  "publish.workspace = true\n",
  `publish.workspace = true\nworkspace = "../../../${side}"\n`,
];

copy("apps/starter", ".");
copy("stellar/counter", "stellar");
copy("engine/counter", "contract");
change("package.json", ["@flyby/starter", `@flyby/${name}`]);
change("stellar/Cargo.toml", ["flyby-counter", `flyby-${name}`], inWorkspace("stellar"));
change("contract/Cargo.toml", ["flyby-counter", name], ["flyby_counter", name], inWorkspace("engine"));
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
execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel", "error"], { cwd: root, stdio: "inherit" });

console.log(`
Made apps/${name}. Next, with \`npm start\` running in another terminal:

  npm run contracts -- ${name}       builds its contracts, and again after you change them
  npm run dev -w @flyby/${name}      deploys them and opens its page

  apps/${name}/stellar     the contract that owns the records
  apps/${name}/contract    the contract that changes them on the session
  apps/${name}/src         the page`);

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
