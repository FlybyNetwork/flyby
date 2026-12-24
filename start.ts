// Starts everything: Stellar if it is local, a Flyby session, its page, and the apps.
// Usage: npm start [-- --network testnet|local] [--host 0.0.0.0] [--hub C...] [--council 2] [--live]
// --council runs that many members beside it, who check every block and sign too. A session keeps its own.
// --live builds the pages for the names in VITE_* into dist/, for a web server to serve.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { THRUPUT } from "./gateway/src/version.ts";

const root = import.meta.dirname;
const tools = join(root, ".tools");
process.env.PATH = `${join(tools, "bin")}${delimiter}${process.env.PATH}`;

const { values } = parseArgs({
  options: {
    network: { type: "string", default: "testnet" },
    host: { type: "string", default: "127.0.0.1" },
    hub: { type: "string" },
    council: { type: "string" },
    live: { type: "boolean", default: false },
  },
});
const { network, host, hub, live } = values;
const session = join(root, `gateway/data/${network}/session.json`);
const saved: { url: string }[] = existsSync(session) ? JSON.parse(readFileSync(session, "utf8")).council?.members ?? [] : [];
/** Where a member of ours is found, which visitors' browsers have to reach too. */
const memberAt = (i: number) =>
  live && process.env.VITE_GATEWAY ? `${process.env.VITE_GATEWAY}/council/${i + 1}/` : `http://127.0.0.1:${8790 + 2 * i}/`;
// A session keeps its council, so members that ran here have to run again.
const council = Number(values.council || saved.filter(({ url }, i) => url === memberAt(i)).length);
if (!Number.isInteger(council) || council < 0 || council > 5) throw new Error("A council has up to five members here");

const say = (text: string) => console.log(`\x1b[1m${text}\x1b[0m`);
const output = (command: string, ...args: string[]) => {
  try {
    return execFileSync(command, args, { stdio: ["ignore", "pipe", "ignore"] }).toString();
  } catch {
    return undefined;
  }
};
const works = (command: string, ...args: string[]) => output(command, ...args) !== undefined;
const show = (command: string, ...args: string[]) =>
  execFileSync(command, args, { stdio: "inherit", cwd: root });

/** Stops a part when its input ends, which it does even if we are killed. */
const ORPHANED = `data:text/javascript,${encodeURIComponent(
  'process.stdin.once("end", () => process.kill(process.pid, "SIGTERM")).resume().unref();',
)}`;
const children: ChildProcess[] = [];
let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  // In reverse, so nothing loses what it depends on.
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const gone = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await Promise.race([gone, sleep(25_000)]);
  }
  process.exit(code);
}
// The children get Ctrl-C from the terminal too, so they run in groups of their own.
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));
// A closed terminal can no longer be written to, which must not cut the stop short.
process.on("SIGHUP", () => void stop(0));
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

/**
 * Runs a part and waits until it prints a line that has `ready` in it. If it
 * stops, everything does, unless it is `again`: then only it is started again.
 */
function start(name: string, cwd: string, args: string[], ready: string, again = false) {
  return new Promise<void>((done) => {
    const run = () => {
      const child = spawn(process.execPath, ["--import", ORPHANED, ...args], {
        cwd: join(root, cwd),
        stdio: ["pipe", "pipe", "inherit"],
        detached: true,
      });
      children.push(child);
      child.once("exit", async (code) => {
        if (stopping) return;
        console.error(`${name} stopped (${code})`);
        if (!again) return void stop(1);
        await sleep(5000);
        if (!stopping) run();
      });
      createInterface(child.stdout!).on("line", (line) => {
        console.log(`${name}: ${line}`);
        if (line.includes(ready)) done();
      });
    };
    run();
  });
}

/** Once all is up, a part that fails stops nothing. */
let up = false;
/** Runs a part that finishes by itself. If it fails, everything stops, unless it is `live` or all is up: then it is tried again. */
function finish(name: string, cwd: string, args: string[]) {
  return new Promise<void>((done) => {
    const run = () => {
      const child = spawn(process.execPath, args, { cwd: join(root, cwd), stdio: "inherit" });
      children.push(child);
      const hangs = setTimeout(() => child.kill("SIGKILL"), 900_000);
      child.once("exit", async (code) => {
        clearTimeout(hangs);
        if (!stopping) children.splice(children.indexOf(child), 1);
        if (code === 0) return done();
        if (stopping) return;
        console.error(`${name} failed (${code})`);
        if (!live && !up) return void stop(1);
        await sleep(30_000);
        if (!stopping) run();
      });
    };
    run();
  });
}

const changed = (file: string) => statSync(join(root, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
if (changed("node_modules/.package-lock.json") < changed("package-lock.json")) show("npm", "ci");
if (!output("thruput", "--version")?.includes(` ${THRUPUT} `)) {
  if (!works("cargo", "--version")) {
    console.error("Install Rust first (https://rustup.rs), or use `docker compose up`.");
    process.exit(1);
  }
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  show("cargo", "install", "thruput", "--version", THRUPUT, "--locked", "--root", tools);
}
if (network === "local" && !works("docker", "start", "flyby-stellar")) {
  say("Starting a local Stellar network");
  const image = ["stellar/quickstart:latest", "--local", "--enable", "rpc"];
  show("docker", "run", "-d", "--name", "flyby-stellar", "-p", "127.0.0.1:8400:8000", ...image);
}

if (network === "local") {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" });
  const headers = { "content-type": "application/json" };
  for (let i = 0; ; i++) {
    const answer = await fetch("http://127.0.0.1:8400/rpc", { method: "POST", headers, body })
      .then((r) => r.text())
      .catch(() => "");
    if (answer.includes('"healthy"')) break;
    if (i === 120) throw new Error("The local Stellar network did not start");
    await sleep(1000);
  }
}

const elsewhere = saved.filter(({ url }, i) => url !== memberAt(i));
if (elsewhere.length) {
  say(`This session's council has members that do not run here: ${elsewhere.map((m) => m.url).join(", ")}. Until enough of them answer, nothing goes to Stellar. If one moved, change its url in ${session}`);
}
const node = ["--disable-warning=ExperimentalWarning"];
if (council) say(`Starting a council of ${council}`);
for (let i = 0; i < council; i++) {
  const port = 8790 + 2 * i;
  const dir = `data/member-${network}-${port}`;
  const args = ["--session", "http://127.0.0.1:8787", "--network", network, "--dir", dir, "--host", host, "--port", String(port)];
  await start(`member ${port}`, "gateway", [...node, "src/member-main.ts", ...args], '"kind":"ready"', true);
}
say(`Opening a session on ${network}`);
// Its database of cash-outs is a part of Node that still warns that it is new.
const gateway = [...node, "src/main.ts", "--network", network, "--host", host, ...(hub ? ["--hub", hub] : []), ...(live ? ["--behind-proxy"] : [])];
if (council) gateway.push("--council", Array.from({ length: council }, (_, i) => memberAt(i)).join());
if (live && process.env.VITE_GATEWAY) gateway.push("--url", process.env.VITE_GATEWAY);
await start("flyby", "gateway", gateway, '"kind":"ready"');
const vite = join(root, "node_modules/vite/bin/vite.js");
/** Builds beside the pages being served, which stay up until the new ones take their place. */
async function build(name: string, cwd: string) {
  const served = join(root, "dist", basename(cwd));
  const made = `${served}.new`;
  await finish(name, cwd, [vite, "build", "--logLevel", "warn", "--outDir", made, "--emptyOutDir"]);
  // A page opened before still asks for the old parts it loads later.
  if (existsSync(served)) cpSync(join(served, "assets"), join(made, "assets"), { recursive: true, force: false });
  const old = `${served}.old`;
  rmSync(old, { recursive: true, force: true });
  if (existsSync(served)) renameSync(served, old);
  renameSync(made, served);
  rmSync(old, { recursive: true, force: true });
}
const page = (name: string, cwd: string, port: string) =>
  live
    ? build(`${name} page`, cwd)
    : start(`${name} page`, cwd, [vite, "--host", host, "--port", port, "--strictPort"], "ready in");
const at = ["--dir", `data/${network}`];
/** The apps made from templates. Their contracts run by themselves, so once they are deployed only their pages are left. */
const templates = { dice: "5176", auction: "5177", predict: "5178", budget: "5179", stream: "5171" };
const setUpSite = () => Promise.all([
  finish("site setup", "site", ["../apps/starter/deploy.ts", "--out", "public/counter.json", ...at]),
  finish("oracle setup", "site", ["../apps/oracle/deploy.ts", "--out", "public/oracle.json", ...at]),
]);
const setUp = (name: string) => finish(`${name} setup`, `apps/${name}`, ["deploy.ts", ...at]);
// The public gateway serves other apps too, so ours must not take it down, nor each other's pages.
await Promise.all([
  setUpSite().then(() => page("flyby", "site", "5172")),
  start("tapline", "apps/tapline", ["keeper/main.ts", ...at], '"kind":"ready"', live)
    .then(() => page("tapline", "apps/tapline", "5173")),
  start("overgrow", "apps/overgrow", ["host/main.ts", ...at], '"kind":"ready"', live)
    .then(() => page("overgrow", "apps/overgrow", "5174")),
  start("exchange", "apps/exchange", ["maker/main.ts", ...at], '"kind":"ready"', live)
    .then(() => page("exchange", "apps/exchange", "5175")),
  start("potshot", "apps/potshot", ["host/main.ts", ...at], '"kind":"ready"', live)
    .then(() => page("potshot", "apps/potshot", "5181")),
  ...Object.entries(templates).map(async ([name, port]) => {
    await setUp(name);
    await page(name, `apps/${name}`, port);
  }),
]);
say(live ? "Live: the pages are in dist/" : `
Flyby     http://localhost:5172
Tapline   http://localhost:5173
Overgrow  http://localhost:5174
Exchange  http://localhost:5175
Dice      http://localhost:5176
Auction   http://localhost:5177
Predict   http://localhost:5178
Budget    http://localhost:5179
Stream    http://localhost:5171
Potshot   http://localhost:5181
Gateway   http://127.0.0.1:8787
Ctrl-C stops everything.`);
up = true;
// Run again, a setup pays for more storage, and wakes an oracle that was given up on.
const often = async (step: () => Promise<unknown>) => {
  for (;;) {
    await sleep(1_200_000);
    await step();
  }
};
// Each by itself, so that one that fails keeps no other waiting.
for (const step of [setUpSite, ...Object.keys(templates).map((name) => () => setUp(name))]) void often(step);
if (live) {
  // A session that hangs does not exit, so nothing would start it again.
  let [last, still] = [0, 0];
  for (; still < 6; await sleep(30_000)) {
    const block = await fetch("http://127.0.0.1:8787/status", { signal: AbortSignal.timeout(10_000) })
      .then(async (answer) => (await answer.json() as { block: number }).block)
      .catch(() => last);
    still = block > last ? 0 : still + 1;
    last = Math.max(last, block);
  }
  if (!stopping) console.error("The session has made no block for three minutes");
  void stop(1);
}
