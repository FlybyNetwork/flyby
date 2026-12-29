import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, opendirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, link, mkdir, readdir, rename, rm } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer } from "@thruputchain/client";
import { TOKEN, connect } from "@flyby/sdk";
import { GAP_MS, HEARTBEAT_MS } from "./pace.ts";
import { KEEP_FROM } from "./newest.ts";
import { isAnswered } from "./ports.ts";
import { THRUPUT } from "./version.ts";

/** Where `npm start` installs the version of `thruput` that fits our contracts, unless FLYBY_ENGINE names a folder
 * with our own build of it. */
const TOOLS = process.env.FLYBY_ENGINE ? resolve(process.env.FLYBY_ENGINE) : join(import.meta.dirname, "../../.tools/bin");
/** How our own build names itself. It makes blocks on demand. From the second on what a block does never depends on the
 * order inside it, and from the third on it also lets old blocks go. */
const OURS = /\bflyby\.(\d+)/;
export const FORGETS = 3;
const LET_GO = "This session has let old blocks go, and this engine can't start without them. Name the folder of Flyby's newest build in FLYBY_ENGINE";
export const KEEPS_ALL = "This engine keeps all blocks. To let old ones go, name the folder of Flyby's newest build in FLYBY_ENGINE";

export const BEGINS = "Only Flyby's newest build of the engine can begin at a recent state. Name its folder in FLYBY_ENGINE, or leave out --recent";
/** From this build on, calls that race in one block come out the same on every engine. */
export const REPEATS = 2;

/** What contracts store at the moment has to fit in it. */
export const ENGINE_MEMORY = process.env.ENGINE_MEMORY || "2G";

/** A new engine makes an account with native tokens for the key in this file, as part of its first block. This key is no secret: every
 * new folder begins with it, so that everyone who runs a session's blocks comes to the same state. The session takes the tokens out. */
const FIRST_KEY_FILE = "groundhog-faucet.key";
const FIRST_SEED = createHash("sha256").update("The first account of every Flyby session").digest();
export const FIRST_KEY = Ed25519Signer.fromSeed(FIRST_SEED);
const FIRST_PAIR = Buffer.concat([FIRST_SEED, FIRST_KEY.publicKey.ed25519]);

export interface NodeOptions {
  /** Where the config file and the chain's data live. */
  dir: string;
  /** The public key of the account that starts with everything, in base58. */
  operator: string;
  port: number;
  /** Without it, blocks are made only when asked for. */
  blockMs?: number;
  /** An engine that makes no block for this long hangs, and is ended. */
  stuckMs?: number;
  /** Ends a start that is still under way, and nothing is tried again or repaired then. */
  signal?: AbortSignal;
  /** The node stopped without being asked to. */
  onExit?: (log: string) => void;
}

/** Takes the folder for this process, as opening it stops any engine found there. The
 * system lets go of it when the process ends, however it does. */
export function holdFolder(dir: string, who = "gateway") {
  const lock = new DatabaseSync(join(dir, "lock.db"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    lock.close();
    const BUSY = 5;
    throw (e as { errcode?: number }).errcode === BUSY ? new Error(`Another ${who} is using ${dir}`) : e;
  }
  return () => lock.close();
}

/** Starts a private Thruput node with the operator funded, and waits until it answers. */
export async function startNode(given: NodeOptions) {
  const build = checkEngine();
  const options = { ...given, onDemand: !!build && !!given.blockMs, forgets: build >= FORGETS };
  const { dir } = options;
  // It would say the same as one with an orphan, whose repair takes the newest record away.
  if (!options.forgets && existsSync(join(dir, KEEP_FROM))) throw new Error(LET_GO);
  const index = join(dir, INDEX);
  const before = join(dir, INDEX_BEFORE);
  // Killed while its copies changed places.
  const old = join(dir, INDEX_OLD);
  if (existsSync(old) && !existsSync(before)) renameSync(old, before);
  // Killed in the middle of the repair below.
  if (existsSync(before) && !existsSync(index)) await copyIndex(before, index);
  let why: unknown;
  try {
    return await launch(options);
  } catch (e) {
    if (!died(e) || options.signal?.aborted) throw e;
    why = e;
    // Its very first start was cut short, and it takes that folder for one that lost its keys.
    // Only while no session was opened on it is there nothing to lose.
    if (/no public bootstrap metadata/.test(String(e))) {
      if (existsSync(join(dir, "session.json"))) throw e;
      for (const name of ["chain", INDEX_BEFORE, INDEX_NEXT, INDEX_OLD, INDEX_ASIDE]) rmSync(join(dir, name), { recursive: true, force: true });
      return await launch(options);
    }
    if (!strayed(e)) {
      // The first start on the events of a block that never was dies without saying why.
      console.warn("The engine stopped while starting, trying once more:", e);
      try {
        return await launch(options);
      } catch (again) {
        if (!died(again) || options.signal?.aborted) throw again;
        why = again;
      }
    }
  }
  if (strayed(why)) dropOrphan(dir);
  // The index is made from the engine's records, so a damaged one is no loss.
  const aside = join(dir, INDEX_ASIDE);
  rmSync(aside, { recursive: true, force: true });
  if (existsSync(index)) renameSync(index, aside);
  for (const from of existsSync(before) ? [before, undefined] : [undefined]) {
    try {
      rmSync(index, { recursive: true, force: true });
      if (from) await copyIndex(from, index);
      else console.warn("The event index has to be made again, which can take hours:", why);
      const node = await launch(options);
      for (const old of from ? [aside] : [aside, before]) rmSync(old, { recursive: true, force: true });
      return node;
    } catch (e) {
      if (options.signal?.aborted) break;
      if (from) console.warn("The engine does not start with the copy of its index either:", e);
      else console.warn("Nor does it without one:", e);
    }
  }
  // Something else is wrong, and the index may be good.
  rmSync(index, { recursive: true, force: true });
  if (existsSync(aside)) renameSync(aside, index);
  throw why;
}

/** A folder with this in it goes on from the state in its `ramdb`, whose history is not there. The engine then writes down
 * which block that is and the state's hash. */
const BEGIN_AT = "chain/begin-at-state";
const STATE = "chain/ramdb";
const STATE_FILE = /^0-\d{1,20}\.snap$/;

/** The newest state that the engine wrote down, all of it in one file. */
export async function newestState(dir: string) {
  const names = await readdir(join(dir, STATE)).catch(() => []);
  const end = (name: string) => Number(name.slice(2, -5));
  const name = names.filter((n) => STATE_FILE.test(n)).sort((a, b) => end(a) - end(b)).at(-1);
  return name ? { name, path: join(dir, STATE, name) } : undefined;
}

/** Lets a new folder begin at a state that another engine wrote down, and starts it. Gives that block and its hash too. */
export async function startAt(options: NodeOptions, state: { name: string; path: string }) {
  const { dir } = options;
  const marker = join(dir, BEGIN_AT);
  const begun = () => {
    const [, block, hash] = /^(\d+) ([0-9a-f]{64})\n$/.exec(existsSync(marker) ? readFileSync(marker, "utf8") : "") ?? [];
    return block && hash ? { block: Number(block), hash } : undefined;
  };
  if (!begun()) {
    if (!STATE_FILE.test(state.name)) throw new Error(`${state.name} is not a state`);
    if (checkEngine() < FORGETS) throw new Error(BEGINS);
    rmSync(join(dir, "chain"), { recursive: true, force: true });
    // It makes the files of its own that a folder needs besides, which are the same for each engine with these accounts.
    await (await launch({ ...options, blockMs: undefined, onExit: undefined, onDemand: false, forgets: true })).stop();
    for (const name of ["events", "indexer", "ramdb"]) rmSync(join(dir, "chain", name), { recursive: true, force: true });
    await mkdir(join(dir, STATE), { mode: 0o700 });
    await copyFile(state.path, join(dir, STATE, state.name));
    writeFileSync(marker, "");
  }
  const node = await startNode(options);
  return { node, begun: begun()! };
}

const NOT_STARTED = "The Thruput node did not start";
export const died = (e: unknown) => String(e).includes(NOT_STARTED);
/** How the engine says that its index and its records disagree. */
const strayed = (e: unknown) => /event outbox does not reconcile|conflicts with retained outbox/.test(String(e));

const OUTBOX = "chain/events/indexer-outbox";
/** The engine's index of all events, made from its records at about 80 blocks a second. */
const INDEX = "chain/indexer";
const DB = "indexer-db";
/** Copies of it made while the engine runs. A kill can spoil what was indexed last, and
 * with it the newest copy, so the one before that is what a repair starts from. */
const INDEX_BEFORE = "index-before";
const INDEX_NEXT = "index-next";
const INDEX_OLD = "index-old";
const INDEX_ASIDE = "index-aside";
const KEEP_MS = 30_000;

/** The engine's newest record of a block, and how many it has. */
export function records(dir: string) {
  const outbox = join(dir, OUTBOX);
  let last: string | undefined;
  let count = 0;
  if (!existsSync(outbox)) return { last, count };
  // One at a time: a long session has millions, and all at once they fill gigabytes.
  const names = opendirSync(outbox);
  try {
    for (let entry; (entry = names.readSync()); ) {
      if (!/^committed-\d+\.outbox$/.test(entry.name)) continue;
      count++;
      if (!(last && entry.name < last)) last = entry.name;
    }
  } finally {
    names.closeSync();
  }
  return { last, count };
}

/** The engine saves a block's events and its state side by side. A stop between the two
 * leaves events of a block that never was. The next start indexes them, makes another
 * block in their place and stops, and later starts are refused. The engine writes the
 * right record from the state once this one is gone. */
export function dropOrphan(dir: string) {
  const outbox = join(dir, OUTBOX);
  const { last } = records(dir);
  if (!last) return;
  // The last one went, and the engine made none in its place: it wasn't an orphan that it stopped at.
  const next = `orphan-committed-${String(BigInt(/\d+/.exec(last)![0]) + 1n).padStart(20, "0")}.outbox`;
  if (existsSync(join(dir, next))) return;
  // The engine writes a record under a second name first, which a kill can leave too.
  for (const file of readdirSync(outbox).filter((f) => f.startsWith(last))) {
    renameSync(join(outbox, file), join(dir, `orphan-${file}`));
  }
}

export async function keepIndex(dir: string) {
  const [before, next, old] = [INDEX_BEFORE, INDEX_NEXT, INDEX_OLD].map((name) => join(dir, name));
  await copyIndex(join(dir, INDEX), `${next}.made`);
  await rm(old!, { recursive: true, force: true });
  if (existsSync(next!)) {
    if (existsSync(before!)) await rename(before!, old!);
    await rename(next!, before!);
  }
  await rename(`${next}.made`, next!);
  await rm(old!, { recursive: true, force: true });
}

/** Its large files never change once written, so those are linked. */
async function copyIndex(index: string, to: string) {
  const files = async () =>
    (await readdir(join(index, DB))).filter((f) => !/^LO(G|CK)/.test(f)).sort();
  const made = `${to}.new`;
  for (let tries = 10; tries > 0; tries--) {
    await rm(made, { recursive: true, force: true });
    await mkdir(join(made, DB), { recursive: true });
    const names = await files();
    try {
      for (const name of names) {
        const [from, at] = [join(index, DB, name), join(made, DB, name)];
        await (name.endsWith(".sst") ? link(from, at) : copyFile(from, at));
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      continue;
    }
    // Files that came or went meanwhile may leave a copy that refers to one it lacks.
    if (String(await files()) !== String(names)) continue;
    await rm(to, { recursive: true, force: true });
    return await rename(made, to);
  }
  throw new Error(`${index} never stayed the same for long enough to be copied`);
}

/** Another version would only fail at the first contract, once the hub is made and paid for.
 * Gives the number of our own build, and 0 for any other. */
export function checkEngine(tools = TOOLS, named = !!process.env.FLYBY_ENGINE) {
  // Without this another one on the PATH would run, and nobody would know.
  const lacks = named && ["thruput", "hog-devnode"].find((name) => !existsSync(join(tools, name)));
  if (lacks) throw new Error(`FLYBY_ENGINE names ${tools}, which has no ${lacks} in it`);
  const env = { ...process.env, PATH: `${tools}${delimiter}${process.env.PATH}` };
  const found = execFileSync("thruput", ["--version"], { env, encoding: "utf8" }).trim();
  if (!found.includes(` ${THRUPUT} `)) throw new Error(`Flyby needs thruput ${THRUPUT}, and this is ${found}. \`npm start\` in the root folder installs it`);
  return Number(OURS.exec(found)?.[1] ?? 0);
}

/** With another engine, one call of anybody's could stop every member of a council for good. On a network of your own nobody else calls. */
export function checkForCouncil(network: string) {
  if (network === "local" || (process.env.FLYBY_ENGINE && checkEngine() >= REPEATS)) return;
  throw new Error(`A session with a council, and each of its members, needs Flyby's build of the engine, flyby.${REPEATS} or newer. Get it as in https://flyby.network/docs/operator/#our-engine, and name its folder in FLYBY_ENGINE`);
}

/** Calls `stuck` once the engine has made no block for that long. It counts its own tries,
 * so that a computer that slept does not look like an engine that hangs. */
function watchBlocks(url: string, stuckMs: number, stuck: () => void) {
  const TRIES = 12;
  const every = stuckMs / TRIES;
  let [last, tries, asking] = ["", 0, false];
  const timer = setInterval(async () => {
    if (++tries >= TRIES) {
      clearInterval(timer);
      return stuck();
    }
    if (asking) return;
    asking = true;
    try {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getChainTip" });
      const answer = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(Math.max(every, 5000)) });
      const height = String((await answer.json()).result?.blockHeight);
      if (height !== last) [last, tries] = [height, 0];
    } catch {
    } finally {
      asking = false;
    }
  }, every);
  return () => clearInterval(timer);
}

/** Ends an engine that a kill left in the folder, and throws if somebody else has the port. */
export async function clearPort(dir: string, port: number, signal?: AbortSignal) {
  await stopLeftover(join(dir, "chain"));
  const isTaken = await isAnswered(port, "127.0.0.1", signal);
  signal?.throwIfAborted();
  if (isTaken) throw new Error(`Port ${port} is taken`);
}

async function launch({ dir, operator, port, blockMs, onDemand, forgets, stuckMs = 60_000, signal, onExit }: NodeOptions & { onDemand: boolean; forgets: boolean }) {
  signal?.throwIfAborted();
  const url = `http://127.0.0.1:${port}`;
  await clearPort(dir, port, signal);
  // It may hold the block that a kill undid.
  rmSync(join(dir, INDEX_NEXT), { recursive: true, force: true });
  if (!existsSync(join(dir, "chain"))) {
    const next = join(dir, "chain.next");
    rmSync(next, { recursive: true, force: true });
    mkdirSync(next, { mode: 0o700 });
    writeFileSync(join(next, FIRST_KEY_FILE), FIRST_PAIR, { mode: 0o600 });
    renameSync(next, join(dir, "chain"));
  }
  const { last: name, count } = records(dir);
  const last = BigInt(name?.match(/\d+/)?.[0] ?? -1);
  // Nothing else is said until it is done, which looks like a hang.
  if (count) console.warn(`The engine first reads back its ${count} blocks. After a long session that can take many minutes`);
  const accounts = join(dir, "accounts.json");
  writeFileSync(
    accounts,
    JSON.stringify([
      {
        publicKey: operator,
        initialStorageTokens: String(1_000_000_000n * TOKEN),
      },
    ]),
  );
  const child = spawn(
    "thruput",
    [
      ...["--no-ui", "--non-interactive", "node"],
      // Only this machine's programs may call it, not the pages open in its browser.
      ...["--host", "127.0.0.1", "--port", String(port), "--no-cors"],
      ...["--bootstrap-accounts", accounts],
      ...["--data-dir", join(dir, "chain")],
      ...(onDemand
        ? ["--block-driver", "instant", "--block-min-gap-ms", String(GAP_MS), "--block-heartbeat-ms", String(HEARTBEAT_MS)]
        : blockMs
        ? ["--block-driver", "interval", "--block-interval-ms", String(blockMs)]
        : ["--block-driver", "manual", "--rpc-batch-concurrency", "1"]),
      // All that contracts store at the moment has to fit, or it stops until it is given more.
      ...["--ramdb-bytes", ENGINE_MEMORY],
      // A restart reads the chain's whole history back, which can take many minutes.
      ...["--startup-timeout-secs", "86400"],
    ],
    {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      // The node refuses to share its cache folder with another one.
      env: {
        ...process.env,
        PATH: `${TOOLS}${delimiter}${process.env.PATH}`,
        XDG_CACHE_HOME: join(dir, "cache"),
      },
    },
  );
  let log = "";
  const keep = (chunk: Buffer) => {
    const all = log + chunk.toString();
    // Its server would wait for open calls to end, and they wait for the dead core.
    if (/hogd-dev exited/.test(all)) setTimeout(() => child.kill("SIGKILL"), 1000).unref();
    log = all.slice(-4000);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  let started = false;
  let stopping = false;
  const interrupt = () => void child.kill("SIGINT");
  process.once("exit", interrupt);
  child.once("exit", () => {
    process.off("exit", interrupt);
    if (started && !stopping) onExit?.(log);
  });
  while (child.exitCode === null && child.signalCode === null && !signal?.aborted) {
    // Until it has indexed a block of its own, its last events may be of a block that never was.
    // One that makes none unasked can only be as far as it was.
    if ((await indexedTo(url)) > (blockMs || last < 0n ? last : last - 1n)) {
      started = true;
      let keeping: Promise<void> | undefined;
      /** What the last two copies have at least, older first. */
      let copied: number[] = [];
      const keeper = setInterval(() => {
        keeping ??= indexedTo(url)
          .then((upTo) => keepIndex(dir).then(() => (copied = [...copied, Number(upTo)].slice(-2))))
          .catch((e) => console.warn("The event index was not copied:", e))
          .then(() => (keeping = undefined));
      }, KEEP_MS);
      const unwatch = blockMs ? watchBlocks(url, stuckMs, () => {
        log += `\nNo new block for ${stuckMs / 1000} s`;
        child.kill("SIGKILL");
      }) : () => {};
      child.once("exit", () => {
        clearInterval(keeper);
        unwatch();
      });
      return {
        url,
        onDemand,
        forgets,
        /** Its chain began with `FIRST_KEY`, whose tokens anyone can spend until they are taken. */
        hasFirstKey: readFileSync(join(dir, "chain", FIRST_KEY_FILE)).equals(FIRST_PAIR),
        copied: () => (copied.length > 1 ? copied[0] : undefined),
        stop: async () => {
          stopping = true;
          unwatch();
          clearInterval(keeper);
          await keeping;
          await stop(child);
        },
      };
    }
    await sleep(100);
  }
  await stop(child);
  throw new Error(`${NOT_STARTED}:\n${log}`);
}

/** A gateway that was killed leaves its node running, which holds the port and the data. */
export async function stopLeftover(chain: string) {
  const running = () => {
    try {
      const pattern = `--data-dir ${chain.replace(/[^\w/ -]/g, "\\$&")}( |$)`;
      return execFileSync("pgrep", ["-f", "--", pattern], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map(Number);
    } catch (e) {
      // 1 is none found; anything else, such as no pgrep here, is no answer.
      if ((e as { status?: number | null }).status === 1) return [];
      throw e;
    }
  };
  for (const signal of ["SIGINT", "SIGKILL"] as const) {
    for (const pid of running()) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
    for (let i = 0; i < 100 && running().length > 0; i++) await sleep(100);
  }
}

/** The last block whose events the engine serves; before the first one, none. */
async function indexedTo(url: string) {
  try {
    // It has to be asked about some contract, though none need be there.
    const filters = [{ addresses: [new Uint8Array(32) as ContractAddress] }];
    const start = { order: "ascending", anchor: { kind: "atBeginning" } } as const;
    return (await connect(url).then((c) => c.getEvents({ filters, start, limit: 1 }))).latestIndexedBlockHeight;
  } catch {
    return -1n;
  }
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  child.kill("SIGINT");
  await Promise.race([gone, sleep(5000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
