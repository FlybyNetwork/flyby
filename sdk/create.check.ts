// Does what somebody without this repository does: makes a project with npx in an empty folder, follows
// /docs/first-app/ in it, then builds, tests and typechecks it.
// After that it updates the project to a newer SDK with newer crates, and uses both.
// The packed SDK comes from a server here instead of the site, and the Rust crates from the last commit instead of GitHub.
// Usage: npm run check:create [-- --keep]

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { followTutorial } from "../copy.ts";
import { pack, revOf } from "./pack.ts";
import { FILE, fileOf } from "./src/project.ts";

const root = join(import.meta.dirname, "..");
const at = mkdtempSync(join(tmpdir(), "flyby-create-"));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const files = new Map<string, Buffer>();
const release = (file: Buffer) => files.set(FILE, file).set(fileOf(revOf(file)), file);
release(pack(git(root, "rev-parse", "HEAD")));
const server = createServer(({ url }, res) => {
  const file = files.get(basename(url!));
  res.writeHead(file ? 200 : 404).end(file);
}).listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${FILE}`;
git(root, "clone", "-q", "--bare", root, join(at, "flyby"));

const env = {
  ...process.env,
  PATH: `${join(root, ".tools/bin")}:${process.env.PATH}`,
  CARGO_NET_GIT_FETCH_WITH_CLI: "true",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: `url.file://${join(at, "flyby")}.insteadOf`,
  GIT_CONFIG_VALUE_0: "https://github.com/FlybyNetwork/flyby",
};
async function run(folder: string, command: string, ...args: string[]) {
  const [code] = await once(spawn(command, args, { cwd: join(at, folder), env, stdio: ["ignore", "inherit", "inherit"] }), "exit");
  if (code !== 0) throw new Error(`${command} ${args.join(" ")} failed. It is still in ${at}`);
}
/** Packs a next commit in which the SDK and both crates have something new. */
async function newer(): Promise<Buffer<ArrayBuffer>> {
  const next = join(at, "next");
  git(at, "clone", "-q", join(at, "flyby"), next);
  symlinkSync(join(root, "node_modules"), join(next, "node_modules"));
  appendFileSync(join(next, "sdk/src/index.ts"), "export const NEWER = 1;\n");
  for (const crate of ["engine/sdk", "stellar/sdk"]) appendFileSync(join(next, crate, "src/lib.rs"), "\n/// New.\npub const NEWER: u32 = 1;\n");
  git(next, "-c", "user.name=a", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false", "commit", "-qam", "newer");
  git(next, "push", "-q", "origin", "HEAD:refs/heads/next");
  return (await import(join(next, "sdk/pack.ts"))).pack(git(next, "rev-parse", "HEAD"));
}
try {
  await run(".", "npx", "--allow-remote=root", "--yes", url, "garden", url);
  followTutorial(join(at, "garden"));
  await run("garden", "npm", "run", "contracts", "--", "garden");
  await run("garden", "npm", "run", "check");
  await run("garden/engine", "cargo", "test", "-q");
  await run("garden/stellar", "cargo", "test", "-q");
  await run("garden", "npm", "run", "build", "-w", "@flyby/garden");

  // On another computer, once the newest is another one.
  release(await newer());
  for (const file of ["package.json", "package-lock.json", ".npmrc", "apps/garden/package.json"]) cpSync(join(at, "garden", file), join(at, "elsewhere", file), { recursive: true });
  await run("elsewhere", "npm", "ci", "--cache", join(at, "cache"));

  // A second app without the SDK, and features of one's own on a crate.
  mkdirSync(join(at, "garden/apps/bot"));
  writeFileSync(join(at, "garden/apps/bot/package.json"), '{ "name": "bot", "private": true }\n');
  const crates = join(at, "garden/stellar/Cargo.toml");
  writeFileSync(crates, readFileSync(crates, "utf8").replace(/^soroban-sdk = (".+")$/m, 'soroban-sdk = { version = $1, features = ["alloc"] }'));

  await run("garden", "npm", "run", "update");
  if (readFileSync(join(at, "garden/contracts/sources.txt"), "utf8")) throw new Error("After an update the contracts still pass for built");
  if (!readFileSync(crates, "utf8").includes('features = ["alloc"]')) throw new Error("The update took the features away");
  appendFileSync(join(at, "garden/apps/garden/contract/src/lib.rs"), "\nconst _: u32 = flyby_engine::NEWER;\n");
  appendFileSync(join(at, "garden/apps/garden/stellar/src/lib.rs"), "\nconst _: u32 = flyby_stellar::NEWER;\n");
  writeFileSync(join(at, "garden/apps/garden/src/newer.ts"), 'import { NEWER } from "@flyby/sdk";\nconsole.log(NEWER);\n');
  await run("garden", "npm", "run", "contracts");
  await run("garden", "npm", "run", "check");
} finally {
  server.close();
}
if (!process.argv.includes("--keep")) rmSync(at, { recursive: true });
console.log("A project made with npx works.");
