// Starts everything: Stellar if it is local, a Flyby session, its page, and the apps.
// Usage: npm start [-- --network testnet|local] [--host 0.0.0.0] [--hub C...] [--council 2] [--live] [--closing] [--cap XLM=5000000] [--take-over <number>] [--apps holdfast,tapline]
// --council runs that many members beside it, who check every block and sign too. A session keeps its own.
// --closing takes no more deposits, for good, before a session is ended.
// --apps starts only those, for a session in another region. `site` is one of them.
// --live builds the pages for the names in VITE_* into dist/, for a web server to serve.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { bringFirst, bringUp, ended, few, holder, ranBy, tell, untilDone, untilReady, waysOf } from "./apps/bring.ts";
import { ORPHANED } from "./apps/orphaned.ts";
import { THRUPUT } from "./gateway/src/version.ts";

const root = import.meta.dirname;
const tools = join(root, ".tools");
// What this starts runs in other folders.
if (process.env.FLYBY_ENGINE) process.env.FLYBY_ENGINE = resolve(process.env.FLYBY_ENGINE);
process.env.PATH = [process.env.FLYBY_ENGINE, join(tools, "bin"), process.env.PATH].filter(Boolean).join(delimiter);

const { values } = parseArgs({
  options: {
    network: { type: "string", default: "testnet" },
    host: { type: "string", default: "127.0.0.1" },
    hub: { type: "string" },
    council: { type: "string", default: "" },
    live: { type: "boolean", default: false },
    closing: { type: "boolean", default: false },
    cap: { type: "string", multiple: true, default: [] },
    "take-over": { type: "string" },
    apps: { type: "string" },
  },
});
const { network, host, hub, live } = values;
/** The apps that a deploy.ts sets up. Their contracts run by themselves, so once they are deployed only their pages are left, and a computer to play with in some of them. */
const templates = { dice: "5176", auction: "5177", predict: "5178", budget: "5179", stream: "5171", roulette: "5182", coinflip: "5183" };
/** Where each page is while it is not `live`. */
const ports = { site: "5172", tapline: "5173", engulf: "5184", exchange: "5175", ...templates, holdfast: "5181" };
const wanted = values.apps?.split(",") ?? Object.keys(ports);
for (const name of wanted) if (!(name in ports)) throw new Error(`There is no app ${name}. There are ${Object.keys(ports).join(", ")}`);
const session = join(root, `gateway/data/${network}/session.json`);
const saved: { url: string }[] = existsSync(session) ? JSON.parse(readFileSync(session, "utf8")).council?.members ?? [] : [];
const portOf = (i: number) => 8790 + 2 * i;
const folderOf = (i: number) => `data/member-${network}-${portOf(i)}`;
const here = (i: number) => `http://127.0.0.1:${portOf(i)}/`;
/** Where a member of ours is found, which visitors' browsers have to reach too. */
const memberAt = (i: number) => (live && process.env.VITE_GATEWAY ? `${process.env.VITE_GATEWAY}/council/${i + 1}/` : here(i));
const council = Number(values.council);
if (!Number.isInteger(council) || council < 0 || council > 5) throw new Error("A council has up to five members here");
// A session keeps its council and where each member is, so members that ran here have to run again.
const ours = ({ url }: { url: string }, i: number) => url === memberAt(i) || url === here(i);
const elsewhere = saved.filter((member, i) => !ours(member, i));
const moved = saved.findIndex((m, i) => !ours(m, i) && m.url.endsWith(`/council/${i + 1}/`) && existsSync(join(root, "gateway", folderOf(i))));
if (moved >= 0) {
  console.error(`Member ${moved + 1} of this session's council ran here as ${saved[moved]!.url}, and is now at ${memberAt(moved)}. The session would look for it at the old address, and nothing would go to Stellar. Change its url in ${session}, or go back to the old address.`);
  process.exit(1);
}
const members = values.council ? Array.from({ length: council }, (_, i) => i) : [...saved.keys()].filter((i) => ours(saved[i]!, i));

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

const children: ChildProcess[] = [];
/** The gateway and the members, which each run an engine. */
const sessions: ChildProcess[] = [];
let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  if (children.length) say("Stopping. This can take half a minute");
  // Looked for now, as an engine cannot be told from another's once what ran it is gone.
  const engines = live ? [] : sessions.flatMap(({ pid, signalCode }) => {
    const its = pid ? ranBy(pid) : [];
    // One that was killed could not end its engine.
    try {
      if (its.length && signalCode !== null) process.kill(-pid!, "SIGINT");
    } catch {}
    return its;
  });
  // In reverse, so nothing loses what it depends on.
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const gone = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await Promise.race([gone, sleep(25_000)]);
  }
  // An engine ends some seconds after the program that ran it. A server starts again sooner without the wait.
  if (children.length && !live) {
    const left = await ended(engines);
    say(left.length ? `The engine is still ending, as process ${left.join(" and ")}. The next start ends it` : "Stopped");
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

/** Only the session and the site are needed by the rest. Another part that cannot start is left out, and says why in one line. A server keeps all it says. */
const isNeeded = (name: string) => live || /^(flyby|member|site)\b/.test(name);
/** Says how to see the whole error of a part that is left out. */
const orLeftOut = <T>(part: Promise<T>, cwd: string, args: string[]) => part.catch((e: Error): never => {
  throw new Error(`${e.message}. To see the whole error, run this while the session is up: (cd ${cwd} && node ${args.join(" ")})`);
});

/** Runs a part until it prints a line that has `ready` in it. Gives whether it said that its contracts are older than this code. */
const start = (name: string, cwd: string, args: string[], ready: string, again = false, old = false) => orLeftOut(untilReady(name, {
  spawn: () => {
    const child = spawn(process.execPath, ["--import", ORPHANED, ...args], { cwd: join(root, cwd), stdio: ["pipe", "pipe", isNeeded(name) ? "inherit" : "pipe"], detached: true });
    children.push(child);
    if (cwd === "gateway") sessions.push(child);
    return child;
  },
  // A session that cannot open says why, and would say the same again.
  tries: name === "flyby" ? 1 : undefined,
  ready, again, old, isStopping: () => stopping, stop: isNeeded(name) ? () => void stop(1) : undefined,
}), cwd, args);

/** Once all is up, a part that fails stops nothing. */
let up = false;
/** Runs a part that finishes by itself. If it fails a few times, that is the end of it, unless it is `live`, `aside` or all is up. */
const finish = (name: string, cwd: string, args: string[], aside = false) => orLeftOut(untilDone(name, {
  spawn: () => {
    const child = spawn(process.execPath, args, { cwd: join(root, cwd), stdio: ["inherit", "inherit", isNeeded(name) ? "inherit" : "pipe"] });
    children.push(child);
    const hangs = setTimeout(() => child.kill("SIGKILL"), 900_000);
    return child.once("exit", () => {
      clearTimeout(hangs);
      if (!stopping) children.splice(children.indexOf(child), 1);
    });
  },
  again: () => live || up || aside, isStopping: () => stopping, stop: isNeeded(name) ? () => void stop(1) : undefined,
}), cwd, args);

const isFree = (port: number) => new Promise<boolean>((done) => {
  const probe = createServer().once("error", (e: NodeJS.ErrnoException) => done(e.code !== "EADDRINUSE")).listen(port, host, () => probe.close(() => done(true)));
});
// Before anything starts, as one page without its port would end all of it.
// Not the engine's 8788: one that a killed gateway left behind holds it, and the next gateway stops that.
if (!live) {
  const needs: [string, number][] = [["the session", 8787], ...wanted.map((name): [string, number] => [name, Number(ports[name as keyof typeof ports])])];
  // Asked first, as macOS calls a port free that is taken at another address.
  const runs = await holder("http://127.0.0.1:8787");
  if (runs) {
    console.error(`Flyby runs already, with ${runs}. Stop it first: Ctrl-C where \`npm start\` runs, or \`docker compose down\` in its folder.`);
    process.exit(1);
  }
  for (const [name, port] of needs) {
    if (await isFree(port)) continue;
    console.error(`Port ${port} is in use, and ${name} needs it. Stop what uses it${name in ports && wanted.length > 1 ? `, or start without ${name}: npm start -- --apps ${wanted.filter((w) => w !== name).join()}` : ""}.`);
    process.exit(1);
  }
}

const changed = (file: string) => statSync(join(root, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
if (changed("node_modules/.package-lock.json") < changed("package-lock.json")) show("npm", "ci");
if (!output("thruput", "--version")?.includes(` ${THRUPUT} `)) {
  if (process.env.FLYBY_ENGINE) {
    console.error(`FLYBY_ENGINE names ${process.env.FLYBY_ENGINE}, which has no thruput ${THRUPUT}. Build it again from fast-engine, or start without it.`);
    process.exit(1);
  }
  if (!works("cargo", "--version")) {
    console.error("Install Rust first (https://rustup.rs), or use `docker compose up`.");
    process.exit(1);
  }
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  show("cargo", "install", "thruput", "--version", THRUPUT, "--locked", "--root", tools);
}
if (network === "local" && !works("docker", "start", "flyby-stellar")) {
  if (!works("docker", "info")) {
    console.error("Start Docker first, or leave out `--network local` to use Stellar's testnet.");
    process.exit(1);
  }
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

if (elsewhere.length) {
  say(`This session's council has members that do not run here: ${elsewhere.map((m) => m.url).join(", ")}. Until enough of them answer, nothing goes to Stellar. If one moved, change its url in ${session}`);
}
const node = ["--disable-warning=ExperimentalWarning"];
if (members.length) say(`Starting the members of the council that run here: ${members.length}`);
for (const i of members) {
  const args = ["--session", "http://127.0.0.1:8787", "--network", network, "--dir", folderOf(i), "--host", host, "--port", String(portOf(i))];
  await start(`member ${portOf(i)}`, "gateway", [...node, "src/member-main.ts", ...args], '"kind":"ready"', true);
}
say(`Opening a session on ${network}`);
// Its database of cash-outs is a part of Node that still warns that it is new.
const gateway = [...node, "src/main.ts", "--network", network, "--host", host, ...(hub ? ["--hub", hub] : []), ...(live ? ["--behind-proxy"] : []), ...(values.closing ? ["--closing"] : []), ...values.cap.flatMap((cap) => ["--cap", cap]), ...(values["take-over"] ? ["--take-over", values["take-over"]] : [])];
if (council) gateway.push("--council", members.map((i) => (saved[i] && ours(saved[i], i) ? saved[i].url : memberAt(i))).join());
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
/** A page is made for the contracts in this code. While older ones are in use, the page that is up stays. */
async function page(name: string, cwd: string, port: string, old: boolean) {
  const stays = old && live && existsSync(join(root, "dist", basename(cwd)));
  if (old) {
    say(`${name}: its contracts are from before the ones in this code, and stay in use. ${
      stays ? "So the page that is up stays too, and is not made again" : "The page is made for the new ones, so it may not work"
    }.`);
  }
  if (stays) {
    const file = join(root, cwd, "public/app.json");
    return existsSync(file) ? tell(join(root, "dist", basename(cwd)), file) : undefined;
  }
  if (live) return build(`${name} page`, cwd);
  await start(`${name} page`, cwd, [vite, "--host", host, "--port", port, "--strictPort"], "ready in");
}
/** Whether a setup left contracts in use that are older than this code. */
const isOld = (file: string) => !!JSON.parse(readFileSync(join(root, file), "utf8")).old;
const at = ["--dir", `data/${network}`];
// Only here, as it needs the packages, which this may have had to install.
const titles = new Map(live ? [] : (await import("./apps/preview.ts")).APPS.map(([name, title]) => [name, title]));
const titleOf = (name: string) => titles.get(name) ?? (name === "oracle" ? "The oracle" : "Flyby");
/** What could not be started. */
const missing = new Set<string>();
function leaveOut(name: string, { message }: Error, next: string) {
  missing.add(name);
  console.error(`${titleOf(name)} is left out, and everything else goes on: ${message}. ${next}`);
}
const setUpSite = () => finish("site setup", "site", ["../apps/starter/deploy.ts", "--out", "public/counter.json", ...at]);
const setUpOracle = (quick: boolean) =>
  finish("oracle setup", "site", ["../apps/oracle/deploy.ts", "--out", "public/oracle.json", ...(live ? ["--served", "../dist/site"] : []), ...(quick ? ["--quick"] : []), ...at], !quick);
/** Asks for the prices, which may take minutes, and gets them whatever becomes of the rest. One setup at a time, or two would undo each other's work. */
function keepOracle() {
  const asked = setUpOracle(true).catch((e: Error) => leaveOut("oracle", e, "It is tried again until it works"));
  void asked.then(async () => {
    for (;; await sleep(1_200_000)) {
      await setUpOracle(false);
      if (missing.delete("oracle")) say("The oracle is set up now");
    }
  });
  return asked;
}
/** Lets the players of an app take their money out of it, also while the session is nearly out of room. */
function letOut(file: string, old: boolean) {
  // A market that could not be made.
  if (!existsSync(join(root, file))) return;
  const its = JSON.parse(readFileSync(join(root, file), "utf8")) as { app: string; waysOut?: string[] };
  const list = join(root, "gateway/data", network, "ways-out.json");
  try {
    const listed = existsSync(list) ? JSON.parse(readFileSync(list, "utf8")) : {};
    writeFileSync(`${list}.new`, JSON.stringify({ ...listed, [its.app]: waysOf(listed, its, old) }, null, 2), { flush: true });
    renameSync(`${list}.new`, list);
  } catch (e) {
    // An operator edits it by hand. The session goes on with the last list that could be read.
    say(`${list} cannot be read, so ${file} is not added to it. Mend it: ${e}`);
  }
}
const setUp = (name: string) => finish(`${name} setup`, `apps/${name}`, ["deploy.ts", ...at]);
let auctionRuns = () => {};
const auctionUp = new Promise<void>((done) => { auctionRuns = done; });
// The public gateway serves other apps too, so ours must not take it down, nor each other's pages.
const parts = {
  site: () => Promise.all([setUpSite(), keepOracle()]).then(() => page("flyby", "site", ports.site, isOld("site/public/counter.json"))),
  // A larger pool lasts longer, but takes minutes to fill on a small machine.
  tapline: () => start("tapline", "apps/tapline", ["keeper/main.ts", ...at, ...(live ? ["--pool", "400000"] : [])], '"kind":"ready"', live)
    .then((old) => (["market", "market-xlm"].forEach((name) => letOut(`apps/tapline/public/${name}.json`, old)), page("tapline", "apps/tapline", ports.tapline, old))),
  engulf: () => start("engulf", "apps/engulf", ["host/main.ts", ...at], '"kind":"ready"', live)
    .then((old) => (letOut("apps/engulf/public/game.json", old), page("engulf", "apps/engulf", ports.engulf, old))),
  exchange: () => start("exchange", "apps/exchange", ["maker/main.ts", ...at], '"kind":"ready"', live)
    .then((old) => (letOut("apps/exchange/public/market.json", old), page("exchange", "apps/exchange", ports.exchange, old))),
  holdfast: () => start("holdfast", "apps/holdfast", ["host/main.ts", ...at], '"kind":"ready"', live)
    .then((old) => page("holdfast", "apps/holdfast", ports.holdfast, old)),
  ...(Object.fromEntries(Object.entries(templates).map(([name, port]) => [name, () => bringUp(name, {
    setUp: () => setUp(name).then(() => letOut(`apps/${name}/public/app.json`, isOld(`apps/${name}/public/app.json`))),
    isOld: () => isOld(`apps/${name}/public/app.json`),
    program: ["auction", "predict", "roulette", "coinflip"].includes(name)
      ? (old) => start(name, `apps/${name}`, ["house/main.ts", ...at], '"kind":"ready"', live, old).finally(name === "auction" ? auctionRuns : undefined) : undefined,
    page: (old) => page(name, `apps/${name}`, port, old), say, network,
  })])) as Record<keyof typeof templates, () => Promise<void>>),
};
// A local network's friendbot pays from ten accounts, and hangs when more ask at once. Each app asks it, by itself or through the session.
const inTurn = few(network === "local" ? 5 : Infinity);
const bring = (names: string[]) => names.map((name) => () => inTurn(parts[name as keyof typeof parts]).catch((e: Error) => {
  if (live || name === "site") throw e;
  leaveOut(name, e, "To try it again, stop this and start again");
}));
// Bids on a lot that ended can be opened for 15 seconds, and beside all others its program took 12 to start on a small server.
if (wanted.includes("auction")) await bringFirst(bring(["auction"])[0]!, auctionUp, bring(wanted.filter((name) => name !== "auction")));
else await Promise.all(bring(wanted).map((one) => one()));
say(live ? "Live: the pages are in dist/" : `
${wanted.filter((name) => !missing.has(name)).map((name) => `${titleOf(name).padEnd(12)}http://localhost:${ports[name as keyof typeof ports]}\n`).join("")}${"Gateway".padEnd(12)}http://127.0.0.1:8787${
  missing.size ? `\nLeft out, for the reasons above: ${[...missing].map(titleOf).join(", ")}` : ""}
Ctrl-C stops everything.`);
up = true;
// Run again, a setup pays for more storage.
const often = async (step: () => Promise<unknown>) => {
  for (;;) {
    await sleep(1_200_000);
    await step();
  }
};
// Each by itself, so that one that fails keeps no other waiting.
for (const step of [...(wanted.includes("site") ? [setUpSite] : []), ...Object.keys(templates).filter((name) => wanted.includes(name) && !missing.has(name)).map((name) => () => setUp(name))]) void often(step);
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
