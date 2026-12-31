#!/usr/bin/env node
// Makes a project with a working counter in a new folder: npx --allow-remote=root https://flyby.network/flyby-sdk.tgz <name>
// The project is in the packed SDK, where sdk/pack.ts puts it.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { FILE, IGNORED, NAME, outlast, SDK, whyNotCalled } from "./project.ts";

const TEMPLATES = "To start from a template instead, run git clone https://github.com/FlybyNetwork/flyby and read https://flyby.network/docs/templates/";
const CLIENTS = "node_modules/@flyby/sdk/dist/bindings/stellar";

// Older ones can't run a project's TypeScript, nor all that follows here.
if (!process.features.typescript) fail(`This needs Node 22.18 or newer, and here is ${process.version}. Nothing was changed`);
const template = join(import.meta.dirname, "../template");
/** Where this SDK is installed. */
const PROJECT = join(import.meta.dirname, "../../../..");
const [what = "", ...rest] = process.argv.slice(2);
if (what === "link") link();
else if (what === "new") await add(...rest);
else if (what === "--fill") await fill(rest[0]!, rest[1]!);
else await create(what, ...rest);

/** `sdk` is the address to install the SDK from. The files that stay are beside it. */
async function create(name: string, sdk = SDK, ...more: string[]) {
  if (process.platform === "win32") fail("On Windows this runs inside Ubuntu. If you don't have that, run wsl --install in PowerShell as administrator, and restart if it says so. Then open Ubuntu and go on there: https://flyby.network/docs/quickstart/#what-you-need");
  // npm would take any other word for a package of somebody's.
  if (more.length || !/^https?:\/\//.test(sdk) || !sdk.endsWith(`/${FILE}`)) fail(`It takes only a name: npx --allow-remote=root ${SDK} garden. ${TEMPLATES}`);
  const why = whyNotCalled(name, template)
    || (existsSync(name) && `There is a ${name} here already`)
    // Cargo reads the first three as patterns, and : parts the folders in PATH.
    || (/[*?[:"\\]/.test(process.cwd()) && "Cargo can't build in a folder with *, ?, [, :, \\ or a quote in its path, and this one has that. Go to another folder");
  if (why) fail(why);
  const stop = (why: string) => {
    rmSync(name, { recursive: true, force: true });
    fail(why);
  };
  const run = outlast();
  try {
    mkdirSync(name);
  } catch {
    fail("You can't make a folder here. Go to one that is yours");
  }
  try {
    writeFileSync(join(name, "package.json"), "{}");
    // In a folder that belongs to a workspace, npm installs everything for that one.
    const root = (await run("npm", ["prefix"], { cwd: name, stdio: ["ignore", "pipe", "inherit"] })).trim();
    if (realpathSync(root) !== realpathSync(name)) stop(`This folder is part of another npm project, ${root}, and a project can't be made inside one. Go to a folder outside it`);
    console.log("Getting its packages, which takes a minute. If npm warns that it doesn't know allow-remote, that's fine: npm 12 needs it");
    // npm 12 installs nothing from an address unless the project says so.
    writeFileSync(join(name, ".npmrc"), "allow-remote=root\n");
    await install(run, name, sdk);
    // npx keeps the SDK it got the first time, so the one that was just installed does the rest.
    await run(process.execPath, [join(name, "node_modules/@flyby/sdk/dist/create.js"), "--fill", name, sdk], { stdio: "inherit" });
  } catch {
    stop("The project couldn't be made, and nothing of it is left. You can try again");
  }
}

/** Makes the project around the SDK that is installed in the folder. */
async function fill(name: string, sdk: string) {
  const run = outlast();
  const why = whyNotCalled(name, template);
  if (why) fail(why);
  cpSync(template, name, { recursive: true });
  renameSync(join(name, "apps", NAME), join(name, "apps", name));
  rewrite(name, (text) => text.replaceAll(NAME, name).replaceAll(SDK.slice(0, -4), sdk.slice(0, -4)));
  // npm leaves links and .gitignore out of what it packs.
  for (const side of ["engine", "stellar"]) symlinkSync("../apps", join(name, side, "apps"));
  writeFileSync(join(name, ".gitignore"), `${IGNORED.join("\n")}\n`);
  // With git, `npm run dev` can tell whether the contracts were changed after they were built. One further up may ignore the project.
  const git = (...args: string[]) => spawnSync("git", args, { cwd: name }).status;
  if (git("rev-parse", "--git-dir") || !git("check-ignore", "-q", "package.json")) git("init", "-q");
  try {
    await install(run, name);
  } catch {
    process.exit(1);
  }

  const stellar = `curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="${resolve(name, ".tools/bin")}"`;
  console.log(`
Made ${name}. Building its contracts needs Rust with \`rustup target add wasm32v1-none\`, and
\`stellar\` 30 or newer: ${stellar}

  cd ${name}
  npm run setup          once: gets the session's compiler and its part of Rust
  npm run contracts      builds them, and again after you change them
  npm run dev            deploys them to our session and Stellar testnet, and serves the page

  apps/${name}/stellar     the contract that owns the records
  apps/${name}/contract    the contract that changes them on the session
  apps/${name}/src         the page`);
}

/** Adds another app like the first to the project that this SDK is in: npm run new -- <name> */
async function add(name = "", ...more: string[]) {
  process.chdir(PROJECT);
  const why = whyNotCalled(name, template)
    || (more.length && `It takes only a name: npm run new -- orchard. ${TEMPLATES}`)
    || (!existsSync("engine/Cargo.lock") && "This works only in a project made with npx")
    || (existsSync(join("apps", name)) && `There is an app called ${name} here already`)
    || (new RegExp(`^name = "${name}"\nversion = .+\nsource`, "m").test(readFileSync("engine/Cargo.lock", "utf8")) && `Your contracts use a crate called ${name}. Choose another name`);
  if (why) fail(why);
  const run = outlast();
  const app = join("apps", name);
  try {
    cpSync(join(template, "apps", NAME), app, { recursive: true });
    rewrite(app, (text) => text.replaceAll(NAME, name));
    await install(run, ".");
  } catch {
    rmSync(app, { recursive: true, force: true });
    fail(`apps/${name} couldn't be made, and nothing of it is left. You can try again`);
  }
  console.log(`
Made apps/${name}.

  npm run contracts -- ${name}       builds its contracts, and again after you change them
  npm run dev -w @flyby/${name}      deploys them and serves its page`);
}

function rewrite(folder: string, change: (text: string) => string) {
  for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const path = join(folder, file);
    if (file.startsWith("node_modules") || !statSync(path).isFile()) continue;
    const text = readFileSync(path, "utf8");
    const own = change(text);
    if (own !== text) writeFileSync(path, own);
  }
}

/** Puts each app's own client on Stellar beside the SDK's, where the same import finds it as in our repository. A new SDK comes without. */
function link() {
  // An app's scripts run in the app's folder.
  process.chdir(PROJECT);
  // An image for a server may have only the lists of packages at first.
  if (!existsSync("apps")) return process.env.npm_command === "exec" ? fail(whyNotCalled("link", template)!) : undefined;
  for (const name of readdirSync("apps")) {
    if (!existsSync(join("apps", name, "stellar"))) continue;
    const path = join(CLIENTS, name);
    try {
      symlinkSync(relative(CLIENTS, join("apps", name, "src/bindings")), path);
    } catch (e) {
      // It's there already, or another command made it just now.
      if (!lstatSync(path, { throwIfNoEntry: false })) throw e;
    }
    if (!lstatSync(path).isSymbolicLink()) fail(`apps/${name} needs another name, also in its contracts: the SDK has a contract called ${name}, and the app would get that one's client`);
  }
}

async function install(run: ReturnType<typeof outlast>, folder: string, ...what: string[]) {
  const why = await run("npm", ["install", "--no-audit", "--no-fund", "--loglevel", "error", ...what], { cwd: folder, stdio: ["ignore", "ignore", "pipe"] }).then(() => undefined, (e: { stderr?: string }) => e.stderr ?? "");
  if (why === undefined) return;
  // The rest is a trace and advice for npm's own developers.
  const [said] = why.split("\n").map((line) => line.replace(/^npm (error|ERR!) /, "")).filter((line) => line && !/^(code|syscall|errno|A complete log) /.test(line));
  if (said) console.error(`npm: ${said}`);
  throw new Error(said);
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
