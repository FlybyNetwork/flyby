// Starts everything: Stellar if it is local, a Flyby session, its page, and the apps.
// Usage: npm start [-- --network testnet|local] [--host 0.0.0.0] [--hub C...] [--council 2] [--live] [--release] [--closing] [--cap XLM=5000000] [--take-over <number>] [--keep-hours 72] [--apps holdfast,tapline]
// --council runs that many members beside it, who check every block and sign too, or names the keys of members elsewhere: G…,G…,G…
// A session keeps its own.
// --closing takes no more deposits, before a session is ended. That stays until --cap sets a limit again, for each token its own.
// --apps starts only those, for a session in another region. `site` is one of them.
// --release runs Thruput's release of the engine, and not the build with our patches that this would fetch.
// --keep-hours lets a session's blocks go once it has run for that long after them. Without it all are kept, and the disk fills.
// --live builds the pages for the names in VITE_* into dist/, for a web server to serve.

import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { bringFirst, bringUp, ended, few, holder, newApps, NotHere, ranBy, tell, untilDone, untilReady, waysOf } from "./apps/bring.ts";
import { ORPHANED } from "./apps/orphaned.ts";
import { olderMarket } from "./apps/tapline/keeper/older.ts";
import { hasBuild, ourBuild } from "./gateway/src/build.ts";
import { about, findEngine, freeOf, getEngine, tools, unfit } from "./gateway/src/install.ts";
import { checkOptions, handedOn } from "./gateway/src/options.ts";
import { isAnswered } from "./gateway/src/ports.ts";
import { membersHere } from "./live/members.ts";

const root = import.meta.dirname;
// What this starts runs in other folders.
if (process.env.FLYBY_ENGINE) process.env.FLYBY_ENGINE = resolve(process.env.FLYBY_ENGINE);
process.env.PATH = [join(tools, "bin"), process.env.PATH].filter(Boolean).join(delimiter);

const { values, tokens } = parseArgs({
  tokens: true,
  options: {
    network: { type: "string", default: "testnet" },
    host: { type: "string", default: "127.0.0.1" },
    hub: { type: "string" },
    council: { type: "string", default: "" },
    live: { type: "boolean", default: false },
    release: { type: "boolean", default: false },
    closing: { type: "boolean", default: false },
    cap: { type: "string", multiple: true, default: [] },
    "take-over": { type: "string" },
    "keep-hours": { type: "string" },
    "app-fees": { type: "string" },
    "cash-outs": { type: "string" },
    rpc: { type: "string" },
    apps: { type: "string" },
  },
});
// live/compose.yaml always names these two.
checkOptions(tokens, ["cap"], ["council", "keep-hours"]);
handedOn(values);
const { network, host, hub, live } = values;
if (values.release && process.env.FLYBY_ENGINE) {
  console.error(`--release takes Thruput's release, and FLYBY_ENGINE names the engine in ${process.env.FLYBY_ENGINE}. Leave one of them out.`);
  process.exit(1);
}
/** The apps that a deploy.ts sets up. Their contracts run by themselves, so once they are deployed only their pages are left, and a computer to play with in some of them. */
const templates = ["budget", "stream", "auction", "predict", "roulette", "coinflip", "dice"] as const;
/** Where each page is while it is not `live`, in the order people see them. */
const ports = { site: "5172", tapline: "5173", holdfast: "5181", exchange: "5175", budget: "5179", stream: "5171", auction: "5177", predict: "5178", outgrow: "5184", roulette: "5182", coinflip: "5183", dice: "5176" };
const wanted = values.apps?.split(",") ?? Object.keys(ports);
for (const name of wanted) if (!(name in ports)) throw new Error(`There is no app ${name}. There are ${Object.keys(ports).join(", ")}`);
const session = join(root, `gateway/data/${network}/session.json`);
const its = ((): { members: { url?: string; key: string }[]; threshold: number } | undefined => {
  try {
    return existsSync(session) ? JSON.parse(readFileSync(session, "utf8")).council : undefined;
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    console.error(`${session} is not complete, so nobody knows which session this is. Bring back its whole folder as it was when the session last stopped. Delete nothing there.`);
    process.exit(1);
  }
})();
const saved = (its?.members ?? []).flatMap(({ url }) => (url ? { url } : []));
/** These call the gateway by themselves. */
const calling = (its?.members ?? []).filter(({ url }) => !url).length;
const portOf = (i: number) => 8790 + 2 * i;
const folderOf = (i: number) => `data/member-${network}-${portOf(i)}`;
const here = (i: number) => `http://127.0.0.1:${portOf(i)}/`;
const keepHours = values["keep-hours"] ? ["--keep-hours", values["keep-hours"]] : [];
/** Where a member of ours is found, which visitors' browsers have to reach too. */
const memberAt = (i: number) => (live && process.env.VITE_GATEWAY ? `${process.env.VITE_GATEWAY}/council/${i + 1}/` : here(i));
const named = values.council.includes("G") ? values.council : "";
const council = named ? 0 : Number(values.council);
if (!Number.isInteger(council) || council < 0 || council > 5) throw new Error("A council has up to five members here");
// A session keeps its council and where each member is, so members that ran here have to run again.
const { elsewhere, members, moved: away, urls } = membersHere(saved, values.council && !named ? council : undefined, (i) => [memberAt(i), here(i)]);
const moved = away.find((i) => existsSync(join(root, "gateway", folderOf(i))));
if (moved !== undefined) {
  console.error(`Member ${moved + 1} of this session's council ran here as ${elsewhere.find((m) => m.url.endsWith(`/council/${moved + 1}/`))!.url}, and is now at ${memberAt(moved)}. The session would look for it at the old address, and nothing would go to Stellar. Change its url in ${session}, or go back to the old address.`);
  process.exit(1);
}

// Before the gateway runs, as an older one may not go on with what a newer one left.
const older = wanted.includes("tapline") && existsSync(session) && olderMarket(join(root, "apps/tapline/data", network), JSON.parse(readFileSync(session, "utf8")).port);
if (older) {
  console.error(`${older} Until that version runs again, nothing of this session does: its other apps stand still too, and nobody can withdraw.`);
  process.exit(1);
}
const why = process.env.FLYBY_ENGINE ? undefined : unfit();
if (why) {
  console.error(`${why}. Use Docker there, with its Compose and Buildx plugins: \`docker compose up\`.`);
  process.exit(1);
}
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
/** Which app each of them is a part of. */
const partOf = new WeakMap<ChildProcess, string>();
/** By name, the gateway and the members as they run now, and the folder of the engine that each runs. Only one that was ready is sure to have it to itself. */
const sessions = new Map<string, { child: ChildProcess; chain: string; isReady?: boolean }>();
let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  if (children.length) say("Stopping. This can take half a minute");
  // Looked for now, as what tells an engine of ours from another's may be gone later.
  const engines = live ? [] : [...sessions.values()].map(({ child, chain, isReady }) => ({
    pids: child.pid ? ranBy(child.pid, isReady ? chain : undefined) : [],
    // It may have ended without a word to its engine.
    isAlone: child.exitCode !== null || child.signalCode !== null,
  }));
  // In reverse, so nothing loses what it depends on.
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const gone = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await Promise.race([gone, sleep(25_000)]);
  }
  // An engine ends some seconds after the program that ran it. A server starts again sooner without the wait.
  if (children.length && !live) {
    const left = (await Promise.all(engines.map(async ({ pids, isAlone }) => {
      if (!isAlone) return ended(pids);
      const still = await ended(pids, 10_000);
      for (const pid of still) {
        try {
          process.kill(pid, "SIGINT");
        } catch {}
      }
      return ended(still);
    }))).flat();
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

const isCore = (part: string) => /^(flyby|member|site)\b/.test(part);
/** Only the session and the site are needed by the rest. Another part that cannot start is left out, and says why in one line. A server keeps all it says. */
const isNeeded = (part: string) => live || isCore(part);
/** What could not be started. */
const missing = new Set<string>();
/** Apps with a part that stopped after it was ready. */
const lost = new Set<string>();
const appOf = (part: string) => part.split(" ")[0]!;
/** The oracle is tried again by itself. */
const isOver = (part: string) => stopping || (appOf(part) !== "oracle" && missing.has(appOf(part)));
/** How a part is started that may be left out: it says in a line of its own why it failed. */
const NAMED = ["--import", new URL("apps/failed.ts", import.meta.url).href];
/** How long such a part may take, or the list of the pages would not come. */
const LIMIT_MS = 600_000;
/** On a server an app has more to fill, is started again after this, and holds up only the end of the start. */
const LIVE_LIMIT_MS = 3_600_000;
const untilOver = (part: string) => ({
  limit: isCore(part) ? undefined : live ? LIVE_LIMIT_MS : LIMIT_MS, isStopping: () => isOver(part), stop: isNeeded(part) ? () => void stop(1) : undefined,
});
/** Says how to see the whole error of an app that is left out. Not for the oracle, as two setups at once could make two. */
const orLeftOut = <T>(part: Promise<T>, name: string, cwd: string, args: string[]) => part.catch((e: Error): never => {
  throw appOf(name) === "oracle" || e instanceof NotHere ? e : new Error(`${e.message}. To see the whole error, run this while the session is up: (cd ${cwd} && node ${args.join(" ")})`);
});

/** Runs a part until it prints a line that has `ready` in it. Gives whether it said that its contracts are older than this code. */
const start = (name: string, cwd: string, args: string[], ready: string, again = false, old = false, engine?: string) => orLeftOut(untilReady(name, {
  spawn: () => {
    const quiet = isNeeded(name) ? [] : NAMED;
    const child = spawn(process.execPath, ["--import", ORPHANED, ...quiet, ...args], { cwd: join(root, cwd), stdio: ["pipe", "pipe", quiet.length ? "pipe" : "inherit"], detached: true });
    children.push(child);
    partOf.set(child, appOf(name));
    if (engine) {
      const session = { child, chain: join(root, "gateway", engine, "chain"), isReady: false };
      sessions.set(name, session);
      child.stdout!.on("data", (chunk) => (session.isReady ||= String(chunk).includes(ready)));
    }
    return child;
  },
  // A session that cannot open says why, and would say the same again.
  tries: name === "flyby" ? 1 : undefined,
  ready, again, old, lost: () => void (up ? drop(appOf(name)) : lost.add(appOf(name))), ...untilOver(name),
}), name, cwd, args);

/** What the last run of the oracle's setup said is wrong. There is no end of them, so the same is not said twice. */
let ofOracle = "";
const tellOnce = (text: string) => {
  if (text && text !== ofOracle) console.error(text);
  ofOracle = text;
};
/** Once all is up, a part that fails stops nothing. */
let up = false;
/** Runs a part that finishes by itself. If it fails a few times, that is the end of it, unless it is `live`, `aside` or all is up. The list
 * does not wait for the oracle's first setup, whose tries count all the same. */
const finish = (name: string, cwd: string, args: string[], aside = false) => orLeftOut(untilDone(name, {
  spawn: () => {
    const quiet = isNeeded(name) ? [] : NAMED;
    const child = spawn(process.execPath, [...quiet, ...args], { cwd: join(root, cwd), stdio: ["inherit", "inherit", quiet.length ? "pipe" : "inherit"] });
    children.push(child);
    partOf.set(child, appOf(name));
    const hangs = setTimeout(() => child.kill("SIGKILL"), 900_000);
    return child.once("exit", () => {
      clearTimeout(hangs);
      if (!stopping) children.splice(children.indexOf(child), 1);
    });
  },
  again: () => live || aside || (up && appOf(name) !== "oracle"), tell: !live && appOf(name) === "oracle" ? tellOnce : undefined, ...untilOver(name),
}), name, cwd, args);

const isFreeAt = (port: number, at: string) => new Promise<boolean>((done) => {
  const probe = createServer().once("error", (e: NodeJS.ErrnoException) => done(e.code !== "EADDRINUSE")).listen(port, at, () => probe.close(() => done(true)));
});
/** Apps whose port is taken, which are left out. */
const taken: string[] = [];
// Before anything starts. Not the engine's 8788: one that a killed gateway left behind holds it, and the next gateway stops that.
if (!live) {
  // Asked first, as macOS calls a port free that is taken at another address.
  const runs = await holder("http://127.0.0.1:8787");
  if (runs) {
    console.error(`Flyby runs already, with ${runs}. Stop it first: Ctrl-C where \`npm start\` runs, or \`docker compose down\` in its folder.`);
    process.exit(1);
  }
  // A session answers only once it is open. Its folder is held from the start, as gateway/src/node.ts has it.
  const HOLD = 'new (require("node:sqlite").DatabaseSync)(process.argv[1]).exec("BEGIN EXCLUSIVE")';
  const held = [`data/${network}`, ...members.map(folderOf)].map((folder) => join(root, "gateway", folder, "lock.db"));
  if (held.some((lock) => existsSync(lock) && !works(process.execPath, "--disable-warning=ExperimentalWarning", "-e", HOLD, lock))) {
    console.error(`A session on ${network} is opening or ending in this folder already. Wait for it, or stop it first: Ctrl-C where \`npm start\` runs.`);
    process.exit(1);
  }
  for (const [name, port] of [["the session", 8787], ...wanted.map((name) => [name, Number(ports[name as keyof typeof ports])])] as [string, number][]) {
    // The pages are opened at localhost, which is ::1 too. macOS lets one address of a port be taken beside all of them, so a port is asked first.
    const isPage = name in ports;
    if (!(await isAnswered(port, isPage ? "localhost" : "127.0.0.1")) && await isFreeAt(port, host) && (!isPage || await isFreeAt(port, "::1"))) continue;
    if (name in ports && name !== "site") {
      taken.push(name);
      continue;
    }
    console.error(`Port ${port} is in use, and ${name} needs it. Stop what uses it, and start again.`);
    process.exit(1);
  }
}

// Whoever runs a public session picks its engine, so that it doesn't change with what can be fetched that day.
const takesOurs = !values.release && !live && !process.env.FLYBY_ENGINE;
const freeIn = (dir: string) => Math.floor(freeOf(statfsSync(dir)) / 1e9);
// The session goes by the same numbers, but says so only once everything is installed. Its folder can be on a disk of its own.
const freeGb = freeIn(existsSync(join(root, "gateway/data")) ? join(root, "gateway/data") : root);
const needs = (least: number, left: number) => {
  if (left >= least || existsSync(session)) return;
  console.error(`Only ${left} GB of disk are free, and a new session needs ${least} to start. Below 2 GB it takes only withdrawals. Make room, best over 10 GB, and start again.`);
  process.exit(1);
};
/** Packages and engine come to 1 GB, and building the engine takes more for a while. */
const BUILDING = 5;
const isThere = async () => !!(await findEngine(values.release).catch(() => undefined));
if (!(takesOurs && hasBuild(tools)) && !(await isThere())) needs(BUILDING, freeIn(root));
needs(2, existsSync(join(root, "node_modules")) ? freeGb : Math.min(freeGb, freeIn(root)));
if (freeGb < 10) say(`Only ${freeGb} GB of disk are free. Below 10 GB the session runs slowly, and below 2 GB it takes only withdrawals.`);
const changed = (file: string) => statSync(join(root, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
if (changed("node_modules/.package-lock.json") < changed("package-lock.json")) {
  const fetched = () => {
    const { status, signal } = spawnSync("npm", ["ci"], { stdio: "inherit", cwd: root });
    // Whoever ends npm with Ctrl-C wants no second try.
    if (signal || status === 130) process.exit(130);
    return status === 0;
  };
  if (!fetched()) {
    say("The packages couldn't be fetched. Trying once more");
    if (!fetched()) {
      console.error("The packages that Flyby needs couldn't be fetched. What npm says above tells why. Check that this computer is online and reaches registry.npmjs.org, then start again.");
      process.exit(1);
    }
  }
}
if (takesOurs) await ourBuild(tools, say);
if (!(await isThere())) needs(BUILDING, freeIn(root));
try {
  const engine = await getEngine(say, { instead: ", or use `docker compose up`", release: values.release });
  say(about(engine, { release: values.release, named: !!process.env.FLYBY_ENGINE }));
  // All that this starts runs the same one, and doesn't say so again.
  process.env.FLYBY_ENGINE = engine.folder;
  process.env.FLYBY_ENGINE_SAID = "1";
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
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
if (members.length || its) await (await import("./gateway/src/node.ts")).checkForCouncil(network);
if (members.length) say(`Starting the members of the council that run here: ${members.length}`);
/** A session that is set up goes on with as many as have to sign beside the operator. A new one needs all, as each gives it a key. */
const enough = its ? its.threshold - 1 - elsewhere.length - calling : members.length;
const off = new Map<string, Promise<unknown>>();
for (const i of members) {
  const name = `member ${portOf(i)}`;
  const args = ["--session", "http://127.0.0.1:8787", "--network", network, "--dir", folderOf(i), "--host", host, "--port", String(portOf(i)), "--name", `Member ${i + 1}`, "--where", "beside the operator", "--ours", "--json", ...keepHours];
  const ready = start(name, "gateway", [...node, "src/member-main.ts", ...args], '"kind":"ready"', true, false, `${folderOf(i)}/engine`).then(() => off.delete(name));
  off.set(name, ready);
  const { child } = sessions.get(name)!;
  // It is started again by itself, or goes on once its disk has room. The others don't wait for that.
  await Promise.race([ready, new Promise((ends) => child.once("close", ends)), new Promise<void>((full) => child.stdout!.on("data", (said) => String(said).includes('"kind":"full"') && full()))]);
  // It may have been the stop that ended it, which ends this too.
  if (stopping) await new Promise(() => {});
}
if (off.size) {
  const isEnough = () => members.length - off.size >= enough;
  say(`${[...off.keys()].join(" and ")} did not start, for the reason above, and is tried again every few seconds. ${isEnough() ? "The session opens without it, as the others are enough" : "The session waits for it, as the others are not enough"}`);
  // If fewer were asked for than the session has, it says so itself.
  while (off.size && !isEnough()) await Promise.race(off.values());
}
say(`Opening a session on ${network}`);
// Its database of cash-outs is a part of Node that still warns that it is new.
const gateway = [...node, "src/main.ts", "--network", network, "--host", host, ...(hub ? ["--hub", hub] : []), ...(live ? ["--behind-proxy"] : []), ...(values.closing ? ["--closing"] : []), ...values.cap.flatMap((cap) => ["--cap", cap]), ...(["take-over", "app-fees", "cash-outs", "rpc"] as const).flatMap((name) => (values[name] ? [`--${name}`, values[name]] : [])), ...keepHours];
if (council || named) gateway.push("--council", named || urls.join());
if (live && process.env.VITE_GATEWAY) gateway.push("--url", process.env.VITE_GATEWAY);
await start("flyby", "gateway", gateway, '"kind":"ready"', false, false, `data/${network}`);
/** A session that hangs does not exit, so nothing would start it again. */
async function watch() {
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
// Not once all is up, as an app may never be.
if (live) void watch();
if (!live) {
  // The site would give out the oracle of an earlier session until this one's is set up, and an open page keeps it. A hub's address is of one network.
  const file = join(root, "site/public/oracle.json");
  const hubIn = (path: string) => {
    try {
      return (JSON.parse(readFileSync(path, "utf8")) as { hub?: string }).hub;
    } catch {
      return undefined;
    }
  };
  if (hubIn(file) !== (hubIn(session) ?? null)) rmSync(file, { force: true });
}
const vite = join(root, "node_modules/vite/bin/vite.js");
/** Builds beside the pages being served, which stay up until the new ones take their place. */
async function build(name: string, cwd: string) {
  const served = join(root, "dist", basename(cwd));
  const made = `${served}.new`;
  const old = `${served}.old`;
  // A build that was stopped while they changed places.
  if (!existsSync(served) && existsSync(old)) renameSync(old, served);
  await finish(name, cwd, [vite, "build", "--logLevel", "warn", "--outDir", made, "--emptyOutDir"]);
  // A page opened before still asks for the old parts it loads later.
  if (existsSync(served)) cpSync(join(served, "assets"), join(made, "assets"), { recursive: true, force: false });
  // The SDK's files, which sdk/release.ts makes and not this build. The folder data outlives dist.
  for (const from of [served, join(root, cwd, "data")].filter(existsSync)) {
    for (const file of readdirSync(from)) if (/^flyby-sdk.*\.tgz$/.test(file)) cpSync(join(from, file), join(made, file));
  }
  const list = join(root, cwd, "data/friends.json");
  if (existsSync(list)) try {
    const text = readFileSync(list, "utf8");
    const friends = JSON.parse(text);
    if (!Array.isArray(friends) || !friends.every((one) => typeof one === "string")) throw new Error("It has to be a list of texts");
    writeFileSync(join(made, "friends.json"), text);
  } catch (e) {
    // Exchange's operator edits it by hand. Names are no reason to stop the session.
    say(`${list} cannot be used, so the page takes the list in ${cwd}/public. Mend it: ${e}`);
  }
  rmSync(old, { recursive: true, force: true });
  if (existsSync(served)) renameSync(served, old);
  renameSync(made, served);
  rmSync(old, { recursive: true, force: true });
  // What an app wrote down meanwhile went to the pages that were up until now.
  const from = join(root, cwd, "public");
  for (const file of readdirSync(from)) if (file.endsWith(".json") && file !== "friends.json") tell(served, join(from, file), true);
}
/** A page is made for the contracts in this code. While an older one is in use on the session, the page that is up stays. */
async function page(name: string, cwd: string, port: string, old: boolean, script = "deploy.ts", shown = "public/app.json") {
  const served = join(root, "dist", basename(cwd)), file = join(root, cwd, shown);
  const stays = old && live && existsSync(served);
  if (stays && existsSync(file) && !tell(served, file)) {
    return say(`${name}: the page that is up is for another contract than the one in use now, and this code's page wouldn't fit that one either. So it stays as it was. Run node ${script} --out ${shown} ${at.join(" ")} --replace in ${cwd}, or --keep-stellar instead of --replace, and start again.`);
  }
  if (old) {
    say(`${name}: its contracts are from before the ones in this code, and stay in use. ${
      stays ? "So the page that is up stays too, and is not made again" : "The page is made for the new ones, so it may not work"
    }.`);
  }
  if (stays) return;
  if (live) return build(`${name} page`, cwd);
  await start(`${name} page`, cwd, [vite, "--host", host, "--port", port, "--strictPort"], "ready in");
}
/** Whether a setup left contracts in use that are older than this code. */
const isOld = (file: string) => existsSync(join(root, file)) && !!JSON.parse(readFileSync(join(root, file), "utf8")).old;
const at = ["--dir", `data/${network}`];
// Only here, as it needs the packages, which this may have had to install.
const titles = new Map(live ? [] : (await import("./apps/preview.ts")).APPS.map(([name, title]) => [name, title]));
const titleOf = (name: string) => titles.get(name) ?? ({ oracle: "The oracle", site: "Flyby" }[name] ?? name);
/** Ends what runs of an app, which would go on for nothing. */
function drop(name: string) {
  missing.add(name);
  for (const child of children) if (partOf.get(child) === name) child.kill();
}
function leaveOut(name: string, { message }: Error, next: string) {
  if (name === "oracle") missing.add(name);
  else drop(name);
  console.error(`${titleOf(name)} is left out, and everything else goes on: ${message}. ${next}`);
}
const COUNTER = ["../apps/starter/deploy.ts", "public/counter.json"] as const;
// The site comes up on a new session too, whoever left a counter on the one before.
const setUpSite = (isAgain: boolean) => finish("site setup", "site", [COUNTER[0], "--out", COUNTER[1], "--leave-open", ...at], isAgain);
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
/** Run again, a setup pays for more storage. Each by itself from its own first one on, as another app may never be up. Only the first can fail for good. */
const kept = async (name: string, step: (isAgain: boolean) => Promise<unknown>) => {
  await step(false);
  void (async () => {
    for (;;) {
      await sleep(1_200_000);
      if (missing.has(name)) return;
      await step(true).catch((e: Error) => say(e.message));
    }
  })();
};
const setUp = (name: string, isAgain: boolean) => finish(`${name} setup`, `apps/${name}`, ["deploy.ts", ...at], isAgain);
let auctionRuns = () => {};
const auctionUp = new Promise<void>((done) => { auctionRuns = done; });
/** What runs beside the page of a template, by its folder. */
const programs: Record<string, string> = { auction: "house", predict: "house", roulette: "house", coinflip: "house", budget: "shop", dice: "table" };
// The public gateway serves other apps too, so ours must not take it down, nor each other's pages.
const parts = {
  site: () => Promise.all([kept("site", setUpSite).catch((e: Error) => {
    // Only its counter is another session's then.
    if (!(e instanceof NotHere)) throw e;
    say(`The counter on the site is left out: ${e.message}`);
  }), live ? keepOracle() : void keepOracle()]).then(() => page("flyby", "site", ports.site, isOld(`site/${COUNTER[1]}`), ...COUNTER)),
  // So large that a good hour of the players seldom stops the board. It takes minutes to fill.
  tapline: () => start("tapline", "apps/tapline", ["keeper/main.ts", ...at, ...(live ? ["--pool", "2000000", "--served", "../../dist/tapline"] : [])], '"kind":"ready"', live)
    .then((old) => {
      const added = newApps(root, ["market", "market-xlm"].map((name) => `apps/tapline/public/${name}.json`));
      const out = () => added().forEach((file) => letOut(file, old));
      out();
      // A board whose pool takes longer to fill opens later.
      setInterval(out, 10_000).unref();
      return page("tapline", "apps/tapline", ports.tapline, old);
    }),
  outgrow: () => start("outgrow", "apps/outgrow", ["host/main.ts", ...at], '"kind":"ready"', live)
    .then((old) => (letOut("apps/outgrow/public/game.json", old), page("outgrow", "apps/outgrow", ports.outgrow, old))),
  exchange: () => start("exchange", "apps/exchange", [...node, "maker/main.ts", ...at], '"kind":"ready"', live)
    .then((old) => (letOut("apps/exchange/public/market.json", old), page("exchange", "apps/exchange", ports.exchange, old))),
  holdfast: () => start("holdfast", "apps/holdfast", ["host/main.ts", ...at], '"kind":"ready"', live)
    .then((old) => page("holdfast", "apps/holdfast", ports.holdfast, old)),
  ...(Object.fromEntries(templates.map((name) => [name, () => bringUp(name, {
    setUp: () => kept(name, (isAgain) => setUp(name, isAgain)).then(() => letOut(`apps/${name}/public/app.json`, isOld(`apps/${name}/public/app.json`))),
    isOld: () => isOld(`apps/${name}/public/app.json`),
    program: name in programs
      ? (old) => start(name, `apps/${name}`, [`${programs[name]}/main.ts`, ...at], '"kind":"ready"', live, old).finally(name === "auction" ? auctionRuns : undefined) : undefined,
    page: (old) => page(name, `apps/${name}`, ports[name], old), say, network,
  })])) as Record<(typeof templates)[number], () => Promise<void>>),
};
// A local network's friendbot pays from ten accounts, and hangs when more ask at once. Each app asks it, by itself or through the session.
const inTurn = few(network === "local" ? 5 : Infinity);
for (const name of taken) leaveOut(name, new Error(`port ${ports[name as keyof typeof ports]} is in use`), "Stop what uses it, then stop this and start again");
const comes = wanted.filter((name) => !missing.has(name));
// The pages link to nothing that --apps leaves out, unless the environment has an address for it. What was asked for and doesn't come up is a fault.
// Those of a server name each other whatever runs beside them.
const absent = live ? [] : Object.keys(ports).filter((name) => !wanted.includes(name) && !process.env[`VITE_${name.toUpperCase()}`]);
if (absent.length) process.env.VITE_LEFT_OUT = absent.join();
else delete process.env.VITE_LEFT_OUT;
const bring = (names: string[]) => names.map((name) => () => inTurn(parts[name as keyof typeof parts]).catch((e: Error) => {
  if ((live && !(e instanceof NotHere)) || name === "site") throw e;
  leaveOut(name, e, "To try it again, stop this and start again");
}));
// Bids on a lot that ended can be opened for 15 seconds, and beside all others its program took 12 to start on a small server.
if (comes.includes("auction")) await bringFirst(bring(["auction"])[0]!, auctionUp, bring(comes.filter((name) => name !== "auction")));
else await Promise.all(bring(comes).map((one) => one()));
for (const name of comes) if (lost.has(name)) drop(name);
say(live ? "Live: the pages are in dist/" : `
${wanted.filter((name) => !missing.has(name)).map((name) => `${titleOf(name).padEnd(12)}http://localhost:${ports[name as keyof typeof ports]}\n`).join("")}${"Gateway".padEnd(12)}http://127.0.0.1:8787/status${
  missing.size ? `\nLeft out, for the reasons above: ${[...missing].map(titleOf).join(", ")}` : ""}
Ctrl-C stops everything.`);
up = true;
