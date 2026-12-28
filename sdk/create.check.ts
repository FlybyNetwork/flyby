// Does what somebody without this repository does: makes a project with npx in an empty folder, follows
// /docs/first-app/ in it, then builds, tests and typechecks it.
// The packed SDK comes from a server here instead of the site, and the Rust crates from the last commit instead of GitHub.
// Usage: npm run check:create [-- --keep]

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followTutorial } from "../copy.ts";
import { FILE, pack } from "./pack.ts";

const root = join(import.meta.dirname, "..");
const at = mkdtempSync(join(tmpdir(), "flyby-create-"));
const sdk = pack();
const server = createServer((_, res) => res.end(sdk)).listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${FILE}`;
execFileSync("git", ["clone", "-q", "--bare", root, join(at, "flyby")]);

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
try {
  await run(".", "npx", "--yes", url, "garden", url);
  followTutorial(join(at, "garden"));
  await run("garden", "npm", "run", "contracts", "--", "garden");
  await run("garden", "npm", "run", "check");
  await run("garden/engine", "cargo", "test", "-q");
  await run("garden/stellar", "cargo", "test", "-q");
  await run("garden", "npm", "run", "build", "-w", "@flyby/garden");
} finally {
  server.close();
}
if (!process.argv.includes("--keep")) rmSync(at, { recursive: true });
console.log("A project made with npx works.");
