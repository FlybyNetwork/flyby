// Does what somebody without this repository does: makes a project with npx in an empty folder, follows
// /docs/first-app/ in it, then builds, tests and typechecks it. And /docs/from-soroban/ after that.
// The packed SDK comes from a server here instead of the site, and the Rust crates from the last commit instead of GitHub.
// Usage: npm run check:create [-- --keep]

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { followSoroban, followTutorial } from "../copy.ts";
import { findEngine } from "../gateway/src/install.ts";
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
  FLYBY_ENGINE: (await findEngine())?.folder ?? "",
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
try {
  await run(".", "npx", "--allow-remote=root", "--yes", url, "garden", url);
  // Another app beside it, with a name that the SDK of the session's contracts has too.
  await run("garden", "npm", "run", "new", "--", "event");
  followTutorial(join(at, "garden"));
  await run("garden", "npm", "install");
  await run("garden", "npm", "run", "contracts");
  rmSync(join(at, "garden/contracts/engine"), { recursive: true });
  const { stdout } = spawnSync("npm", ["run", "contracts", "--", "event", "garden"], { cwd: join(at, "garden"), env, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
  if (!stdout.endsWith("Built event. Next: npm run dev -w @flyby/event\nBuilt garden. Next: npm run dev -w @flyby/garden\n")) throw new Error(`The build ended with ${stdout.slice(-300)}`);
  for (const name of ["garden", "event"]) if (!existsSync(join(at, `garden/contracts/engine/${name}.rv32a`))) throw new Error(`${name} is not built`);
  await run("garden", "npm", "run", "check");
  await run("garden/engine", "cargo", "test", "-q");
  await run("garden/stellar", "cargo", "test", "-q");
  await run("garden", "npm", "run", "build", "-w", "@flyby/garden");

  // To a newer version as the quickstart says, with what the tutorial changed.
  const said = readFileSync(join(root, "site/docs/quickstart/index.html"), "utf8").match(/copy all of <code>apps\/garden<\/code> into it except <code>(.+?)<\/code> and <code>(.+?)<\/code>/);
  if (!said) throw new Error("The quickstart no longer says what to copy");
  mkdirSync(join(at, "newer"));
  await run("newer", "npx", "--allow-remote=root", "--yes", url, "garden", url);
  await run("newer/garden", "npm", "run", "new", "--", "event");
  for (const name of ["garden", "event"]) cpSync(join(at, "garden/apps", name), join(at, "newer/garden/apps", name), { recursive: true, filter: (path) => !said.slice(1).includes(basename(path)) });
  const app = join(at, "newer/garden/apps/garden");
  const page = readFileSync(join(app, "index.html"), "utf8");
  for (const [, id] of readFileSync(join(app, "src/main.ts"), "utf8").matchAll(/(?:\$|\bon)\("(\w+)"/g)) if (!page.includes(`id="${id}"`)) throw new Error(`The newer project's page has no ${id}`);
  await run("newer/garden", "npm", "run", "check");
  await run("newer/garden", "npm", "run", "build", "-w", "@flyby/garden");

  // On another computer, once the newest is another file. The project's own stays. An image gets the lists first and the rest later.
  files.delete(FILE);
  for (const file of ["package.json", "package-lock.json", ".npmrc", "apps/garden/package.json", "apps/event/package.json"]) cpSync(join(at, "garden", file), join(at, "elsewhere", file));
  await run("elsewhere", "npm", "ci", "--cache", join(at, "cache"));
  cpSync(join(at, "garden/apps"), join(at, "elsewhere/apps"), { recursive: true, filter: (path) => basename(path) !== "node_modules" });
  await run("elsewhere", "npm", "run", "build", "-w", "@flyby/garden");

  const garden = join(at, "garden");
  await followSoroban(garden, "offer", (command, args, cwd = garden) => run(relative(at, cwd), command, ...args));

  // It deploys to where its page goes.
  writeFileSync(join(at, "garden/apps/garden/.env"), "VITE_GATEWAY=http://127.0.0.1:65500\n");
  const { stderr } = spawnSync("npm", ["run", "dev"], { cwd: join(at, "garden"), env, encoding: "utf8" });
  if (!stderr.includes("No session answers at http://127.0.0.1:65500")) throw new Error(`npm run dev doesn't use the session in .env: ${stderr}`);
} finally {
  server.close();
}
if (!process.argv.includes("--keep")) rmSync(at, { recursive: true });
console.log("A project made with npx works.");
