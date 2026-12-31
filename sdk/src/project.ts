// What new.ts and create.ts both have to know. create.ts is in the packed SDK, without the repository.

import { type ChildProcess, spawn, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What its app is called until it has a name. */
export const NAME = "yourapp";
export const FILE = "flyby-sdk.tgz";
/** Always the newest. Lock files hold what a file contains, so a project names the one with its commit, which never changes. */
export const SDK = `https://flyby.network/${FILE}`;
export const fileOf = (rev: string) => FILE.replace(".", `-${rev.slice(0, 8)}.`);
export const REPOSITORY = "https://github.com/FlybyNetwork/flyby";

/** Files with keys in this repository, by name: most have an address in it, of 32 letters and digits or more. The last one is an
 * operator's, and the three before it are what our programs called theirs before. .gitignore, .dockerignore and apps/preview.ts have these too, as they can't read them here. */
const KEYS = [`*-${"[A-Za-z0-9]".repeat(32)}*.json*`, "key.json*", "keys.json*", "*.key", "*.pem", "*.crt", ".env*", "keeper.json*", "host.json*", "site.json*", "owner.json*"];
export const isKey = (file: string) => KEYS.some((name) => new RegExp(`^${name.replaceAll(".", "\\.").replaceAll("*", ".*")}$`, "i").test(file));

/** What a project's git leaves out. */
export const IGNORED = ["node_modules/", "dist/", "target/", "test_snapshots/", ".tools/", ".env", ".env.*", "# Keys", "data/", "apps/*/public/app.json", "apps/*/public/alive.json", "apps/*/public/app-kept.json", "apps/*/public/*.new"];

/** From here on the process stays to tidy up when somebody stops it. What it returns runs a command and gives what that wrote to a pipe,
 * or throws if it failed or was stopped, with what it wrote to `stderr`. In a terminal the command gets the signal by itself too. */
export function outlast() {
  let child: ChildProcess | undefined, isStopped = false;
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, (signal) => {
    isStopped = true;
    child?.kill(signal);
  });
  return async (command: string, args: string[], options: SpawnOptions) => {
    // One that came between two commands, or while files were copied, is heard only now.
    await new Promise((done) => setImmediate(done));
    if (isStopped) throw new Error("Stopped");
    child = spawn(command, args, options);
    const said = { stdout: "", stderr: "" };
    for (const from of ["stdout", "stderr"] as const) child[from]?.setEncoding("utf8").on("data", (text: string) => { said[from] += text; });
    const [code] = await once(child, "close");
    if (code !== 0 || isStopped) throw Object.assign(new Error(`${command} failed`), { stderr: said.stderr });
    return said.stdout;
  };
}

/** Words of Rust, its own crates, folders that cargo builds in or contracts/sources.sh leaves out, and commands of ours. */
const WORDS = `abstract as async await become box break const continue crate do dyn else enum extern false final fn for gen if impl in let loop
macro match mod move mut override priv pub ref return self static struct super trait true try type typeof union unsafe unsized use virtual
where while yield alloc core std test tests testapp build deps examples incremental link new`.split(/\s+/);

/** Why no app in `root` can be called that. Its name goes to a package for npm, to two crates, to a folder and, next to the files of `from`, to a file. */
export function whyNotCalled(name: string, root: string, from = NAME) {
  if (!/^[a-z][a-z0-9]*$/.test(name)) return "Give it a name in small letters and digits, such as garden";
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  const names = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([, found]) => found!);
  const taken = [
    ...WORDS,
    ...IGNORED.map((path) => path.replace(/\/$/, "")),
    // An app that is gone leaves a link to nothing among the clients.
    ...[".", "stellar", "../dist/bindings/stellar"].flatMap((dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((file) => existsSync(join(root, dir, file))) : [])),
    ...readdirSync(join(root, "apps", from, "src")).map((file) => file.split(".")[0]),
    ...["package.json", `apps/${from}/package.json`].flatMap((file) => names(read(file), /"(?:@flyby\/)?([a-z]+)": "/g)),
    ...names(read("engine/Cargo.lock"), /^name = "(.+)"\nversion = .+\nsource/gm),
    ...names(read("stellar/Cargo.toml"), /^flyby-(\w+) = /gm),
  ];
  if (taken.includes(name)) return `"${name}" is the name of something in the project already. Choose another one`;
}
