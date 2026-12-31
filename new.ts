// Makes a new app in apps/<name>: a contract for each side, a program that deploys them, and a page.
// It starts out as a working counter, or as one of the templates.
// Usage: npm run new -- <name> [--from budget|stream|auction|predict|dice|board]
// With --out <folder> --rev <commit>, sdk/pack.ts has it make a project for sdk/src/create.ts to copy. That one needs nothing else of
// this repository, and takes the crates from the commit on GitHub.

import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { renamed, WITHOUT_WALLET } from "./apps/renamed.ts";
import { THRUPUT } from "./gateway/src/version.ts";
import { FILE, fileOf, isKey, outlast, REPOSITORY, SDK, whyNotCalled } from "./sdk/src/project.ts";

const root = import.meta.dirname;
const SESSION = "https://session.flyby.network";
const TEMPLATES = ["budget", "stream", "auction", "predict", "dice", "board"];
const { values: { from, out, rev }, positionals: [name = ""] } = parseArgs({ allowPositionals: true, options: { from: { type: "string" }, out: { type: "string" }, rev: { type: "string" } } });
const app = join(out ?? root, "apps", name);
if (name && existsSync(app)) fail(`apps/${name} is there already`);
if (from !== undefined && !TEMPLATES.includes(from)) fail(`There is no template "${from}". There are ${TEMPLATES.join(", ")}`);
const why = whyNotCalled(name, root, from ?? "starter");
if (why) fail(why);

const copy = (from: string, to: string) =>
  cpSync(join(root, from), join(app, to), {
    recursive: true,
    filter: (path) => !["node_modules", "data", "dist", "public", "test_snapshots", "README.md"].includes(basename(path)) && !isKey(basename(path)),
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
/** The end of the counter's tests, which an app of its own doesn't need. */
const cut = (tests: string) => /\n\/\/ From here on it is about the port and the token alone\.[^]*$/.exec(readFileSync(tests, "utf8"))![0];

const run = outlast();
try {
  if (from) template(from);
  else counter();
  // deploy.ts imports what the contracts' build makes, so it couldn't say this itself.
  change("package.json", ['"dev": "', '"dev": "test -e ../../contracts/engine/${PWD##*/}.rv32a || { echo Build the contracts first: npm run contracts -- ${PWD##*/} >&2; exit 1; } && ']);
} catch (e) {
  // It wasn't there when this began, and would be in the way of the next try.
  rmSync(app, { recursive: true, force: true });
  throw e;
}
if (out) {
  own(out);
  process.exit();
}
try {
  await run("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", "--loglevel", "error"], { cwd: root, stdio: "inherit" });
} catch {
  rmSync(app, { recursive: true });
  fail(`npm install failed, so apps/${name} was taken away again. Run the same command once more when that's solved`);
}

const stellar = `curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="${join(root, ".tools/bin")}"`;
console.log(`
Made apps/${name}. Building it needs \`rustup target add wasm32v1-none\` and
\`stellar\` 30 or newer: ${stellar}
Next, with \`npm start\` running in another terminal:

  npm run contracts -- ${name}       builds its contracts, and again after you change them
  npm run dev -w @flyby/${name}      deploys them and has its page at http://localhost:5180
                             It prints another port if that one is taken: open that at localhost
                             too, as passkeys don't work at 127.0.0.1
${from === "predict" ? `  npm run house -w @flyby/${name}    fills its bank, or it takes no bets. In one more terminal once the page
                             is up, and again after you change the contract\n` : ""}
  apps/${name}/stellar     the contract that owns the records
  apps/${name}/contract    the contract that changes them on the session
${from ? "" : `  apps/${name}/stellar/src/record.rs   what a record is, for both and the page\n`}  apps/${name}/src         the page`);

function counter() {
  copy("apps/starter", ".");
  copy("stellar/counter", "stellar");
  copy("engine/counter", "contract");
  change("package.json", ["@flyby/starter", `@flyby/${name}`]);
  change("stellar/Cargo.toml", ["flyby-counter", `flyby-${name}`]);
  change("contract/Cargo.toml", ["flyby-counter", name], ["flyby_counter", name]);
  change("contract/src/main.rs", ["flyby_counter", name]);
  change("contract/src/lib.rs", ["`stellar/counter`", `\`apps/${name}/stellar\``], ["../../../stellar/counter/src/record.rs", "../../stellar/src/record.rs"]);
  change("contract/tests/session.rs", ["flyby_counter", name], [cut(join(app, "contract/tests/session.rs")), ""]);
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

/** Adds the files that an app here shares with the others, and takes the rest from where anybody can get it. */
function own(out: string) {
  const files = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => join(app, file));
  for (const file of files) {
    for (const [, path] of readFileSync(file, "utf8").matchAll(/ from "(\.\.?\/[^"]+\.ts)"/g)) {
      const at = join(dirname(file), path!);
      const ours = join(root, relative(out, at));
      // What is in neither is made with the contracts. The wallets bring some hundred packages, and a counter needs none.
      if (existsSync(at) || !existsSync(ours) || path === "./wallet.ts") continue;
      cpSync(ours, at);
      files.push(at);
    }
  }
  change("../why.ts", ...WITHOUT_WALLET);
  // A project's keys are in its data folders only, and its other files can have any name but keys.json.
  change("../preview.ts", [`, \`*-\${"[A-Za-z0-9]".repeat(32)}*.json*\`, "{key,keys,keeper,host,site,owner}.json*"`, `, "**/keys.json"`], [" Their files stay in here by name too, if the folder was moved.", ""]);
  const both = ["Cargo.toml", "Cargo.lock"].flatMap((file) => [`engine/${file}`, `stellar/${file}`]);
  for (const file of [...both, "engine/.cargo", "engine/rust-toolchain.toml", "engine/thruput.toml", "contracts/build.sh", "contracts/sources.sh", "tsconfig.json"]) cpSync(join(root, file), join(out, file), { recursive: true });
  // What we ask of our own code would stop someone who is still trying things out.
  change("../../tsconfig.json", [`    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "noImplicitOverride": true,
`, ""]);
  writeFileSync(join(out, "contracts/sources.txt"), "");
  for (const file of ["setup.ts", "build.ts", "version.ts"]) cpSync(join(root, "gateway/src", file), join(out, "contracts/setup", file));
  // One that its page opens copies of has to be the very file whose hash is in its code, and another build could make another.
  const deploys = readFileSync(join(app, "deploy.ts"), "utf8");
  for (const file of readdirSync(join(root, "contracts/stellar"))) {
    if (deploys.includes(`"${file.replace(".wasm", "")}"`)) cpSync(join(root, "contracts/stellar", file), join(out, "contracts/stellar", file));
  }
  for (const side of ["engine", "stellar"]) {
    const path = join(out, side, "Cargo.toml");
    writeFileSync(path, readFileSync(path, "utf8")
      .replace(/^exclude = .*\n/m, "")
      .replace(/^members = .*$/m, `members = ["apps/*/${side === "engine" ? "contract" : "stellar"}"]`)
      .replaceAll(/\{ path = "\w+" \}/g, `{ git = "${REPOSITORY}", rev = "${rev}" }`));
    // Without our own crates, which come from GitHub or stay here.
    const lock = join(out, side, "Cargo.lock");
    writeFileSync(lock, readFileSync(lock, "utf8").replace(/\[\[package\]\]\nname = .+\nversion = .+\n(?!source)(?:dependencies = \[[^\]]*\]\n)?\n?/g, ""));
  }
  // None of the contracts that it names is there, whichever they are.
  const build = join(out, "contracts/build.sh");
  writeFileSync(build, readFileSync(build, "utf8").replace(/^  (engine|stellar)="[a-z][a-z ]*"$/gm, '  $1=""'));
  change("../../contracts/build.sh",
    [`$(sed -n 's/^export const THRUPUT = "\\(.*\\)";/\\1/p' gateway/src/version.ts)`, THRUPUT],
    ["cargo install thruput --version $version --locked --force --root .tools", "npm run setup"],
    ['if [ $# -eq 0 ]; then cp "$on_stellar/wasm32v1-none/release/flyby_probe.wasm" contracts/stellar/; fi\n', ""],
    ["sdk/src/bindings/tmp", "contracts/tmp"],
    ["sdk/src/bindings/stellar/$name", "apps/$name/src/bindings"],
    ["\nnow=$(sh", "npx --no-install flyby link\n\nnow=$(sh"],
    ["Next, with npm start running in another terminal:", "Next:"],
    ["Built every contract", "Built. Next: npm run dev"],
  );
  change("../launch.ts",
    // From the same places as the page, such as an .env file.
    ['import { parseArgs } from "node:util";\n', 'import { parseArgs } from "node:util";\nimport { loadEnv } from "vite";\n'],
    ['default: "http://127.0.0.1:8787"', `default: loadEnv("development", process.cwd(), "VITE_").VITE_GATEWAY ?? "${SESSION}"`],
    ["Start one in another terminal and leave it running: npm start", "npm run dev uses ours, unless VITE_GATEWAY names another"],
  );
  // An install can leave the app's own client out: without scripts, or before the app's folder is there.
  change("package.json", ["node deploy.ts", "flyby link && node deploy.ts"], ['"build": "', '"build": "flyby link && ']);
  // Also in a build, which would look for a session on each visitor's computer.
  change("../gateway.ts", ['"http://127.0.0.1:8787"', `"${SESSION}"`]);
  const { type, engines, overrides, devDependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const scripts = {
    setup: "node contracts/setup/setup.ts",
    contracts: "sh contracts/build.sh",
    new: "flyby new",
    dev: `npm run dev -w @flyby/${name}`,
    check: "flyby link && tsc",
    postinstall: "flyby link",
  };
  writeFileSync(join(out, "package.json"), `${JSON.stringify({ name, private: true, type, engines, workspaces: ["apps/*"], scripts, dependencies: { "@flyby/sdk": SDK.replace(FILE, fileOf(rev!)) }, overrides: { axios: overrides.axios }, devDependencies }, null, 2)}\n`);
}

function template(from: string) {
  copy(`apps/${from}`, ".");
  rmSync(join(app, "src", `${from}.ts`));
  // Its address is its own, and no app of ours comes after it.
  change("vite.config.ts", [`VITE_${from.toUpperCase()}`, "VITE_ADDRESS"]);
  for (const file of readdirSync(app, { recursive: true, encoding: "utf8" })) {
    if (!/\.(ts|rs|toml|json|html)$/.test(file)) continue;
    const text = readFileSync(join(app, file), "utf8");
    writeFileSync(join(app, file), renamed(text, from, name));
  }
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
