import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, opendirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, link, mkdir, readdir, rename, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { TOKEN, connect } from "@flyby/sdk";
import { GAP_MS, HEARTBEAT_MS } from "./pace.ts";
import { buildOf, type Engine, findEngine } from "./install.ts";
import { KEEP_FROM } from "./newest.ts";
import { isAnswered } from "./ports.ts";
import { THRUPUT } from "./version.ts";
import { answered } from "./within.ts";

/** From this build of ours on, the engine also lets old blocks go. */
export const FORGETS = 3;
const NEWEST = "`npm start` without --release fetches it where there is one for the system, and FLYBY_ENGINE can name its folder";
const LET_GO = `This session has let old blocks go, and this engine can't start without them. Flyby's newest build can: ${NEWEST}`;
export const KEEPS_ALL = `This engine keeps all blocks. Flyby's newest build lets old ones go: ${NEWEST}`;
const BEGINS = `Only Flyby's newest build of the engine can begin at a recent state. ${NEWEST}. Or leave out --recent`;
/** From this one on, calls that race in one block come out the same on every engine. */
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
  /** What a new chain's calls are signed for, in base58, so that none of them runs on another. A chain that a session was opened on keeps its own. */
  networkHash?: string;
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
  const engine = await theEngine();
  const build = buildOf(engine);
  const options = { ...given, engine, onDemand: !!build && !!given.blockMs, forgets: build >= FORGETS };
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
  const aside = join(dir, INDEX_ASIDE);
  const start = async () => {
    const node = await launchOwn(options);
    rmSync(aside, { recursive: true, force: true });
    return node;
  };
  let why: unknown;
  try {
    return await start();
  } catch (e) {
    if (!died(e) || options.signal?.aborted) throw e;
    why = e;
    // Its very first start was cut short, and it takes that folder for one that lost its keys.
    // Only while no session was opened on it is there nothing to lose.
    if (/no public bootstrap metadata/.test(String(e))) {
      if (existsSync(join(dir, "session.json"))) throw e;
      dropChain(dir);
      return await launchOwn(options);
    }
    // After a whole day it would only read them back once more.
    if (!strayed(e) && !wasLate(e)) {
      // The first start on the events of a block that never was dies without saying why.
      console.warn("The engine stopped while starting, trying once more:", e);
      try {
        return await start();
      } catch (again) {
        if (!died(again) || options.signal?.aborted) throw again;
        why = again;
      }
    }
  }
  const stray = await strayBlock(options, why);
  // Once in a start, as the engine reads all its blocks back for the answer.
  let hasAsked = isUnrecorded(why);
  if (options.signal?.aborted) throw why;
  // The index is made from the engine's records, so a damaged one is no loss.
  rmSync(aside, { recursive: true, force: true });
  if (existsSync(index)) renameSync(index, aside);
  // Only now, as a start after a kill in between would go on with an index of that block.
  if (stray !== undefined) dropOrphan(dir, stray);
  const tries = existsSync(before) ? [before, undefined] : [undefined];
  for (let i = 0, isAgain = false; i < tries.length; ) {
    const from = tries[i];
    try {
      rmSync(index, { recursive: true, force: true });
      if (from) await copyIndex(from, index);
      else console.warn("The event index has to be made again, which can take hours:", why);
      const node = await start();
      if (!from) rmSync(before, { recursive: true, force: true });
      return node;
    } catch (e) {
      if (options.signal?.aborted) break;
      if (from) console.warn("The engine does not start with the copy of its index either:", e);
      else console.warn("Nor does it without one:", e);
      if (wasLate(e)) break;
      // A damaged index hides such a block until here.
      const stray = hasAsked ? undefined : await strayBlock(options, e);
      hasAsked ||= isUnrecorded(e);
      if (options.signal?.aborted) break;
      if (stray !== undefined) {
        rmSync(index, { recursive: true, force: true });
        if (dropOrphan(dir, stray)) {
          [i, isAgain] = [0, false];
          continue;
        }
      }
      // As above, the first start on that block dies without a reason.
      isAgain = !isAgain && !hasReason(e);
      if (!isAgain) i++;
    }
  }
  // Something else is wrong, and the index may be good.
  rmSync(index, { recursive: true, force: true });
  if (existsSync(aside)) renameSync(aside, index);
  throw why;
}

const READS_BACK_MS = 86_400_000;
const dropChain = (dir: string) => {
  for (const name of ["chain", INDEX_BEFORE, INDEX_NEXT, INDEX_OLD, INDEX_ASIDE]) rmSync(join(dir, name), { recursive: true, force: true });
};

/** The engine makes its folder a moment before it keeps the chain's hash. Cut short between the two, it would give the chain the
 * hash that all chains share. So as long as no session was opened on it, one with another hash than asked for begins again. */
async function launchOwn(options: Parameters<typeof launch>[0]) {
  const { dir, networkHash } = options;
  const node = await launch(options);
  if (!networkHash || existsSync(join(dir, "session.json"))) return node;
  try {
    if (toBase58((await connect(node.url)).network.networkHash) === networkHash) return node;
  } catch (e) {
    await node.stop();
    throw e;
  }
  await node.stop();
  dropChain(dir);
  return await launch(options);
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

/** The block of the state that a folder began at, and the state's hash. */
function begunAt(dir: string) {
  const marker = join(dir, BEGIN_AT);
  const [, block, hash] = /^(\d+) ([0-9a-f]{64})\n$/.exec(existsSync(marker) ? readFileSync(marker, "utf8") : "") ?? [];
  return block && hash ? { block: Number(block), hash } : undefined;
}

/** Lets a new folder begin at a state that another engine wrote down, and starts it. Gives that block and its hash too. */
export async function startAt(options: NodeOptions, state: { name: string; path: string }) {
  const { dir } = options;
  if (!begunAt(dir)) {
    if (!STATE_FILE.test(state.name)) throw new Error(`${state.name} is not a state`);
    await checkForRecent();
    rmSync(join(dir, "chain"), { recursive: true, force: true });
    // It makes the files of its own that a folder needs besides, which are the same for each engine with these accounts.
    await (await launch({ ...options, engine: await theEngine(), blockMs: undefined, onExit: undefined, onDemand: false, forgets: true })).stop();
    for (const name of ["events", "indexer", "ramdb"]) rmSync(join(dir, "chain", name), { recursive: true, force: true });
    await mkdir(join(dir, STATE), { mode: 0o700 });
    await copyFile(state.path, join(dir, STATE, state.name));
    writeFileSync(join(dir, BEGIN_AT), "");
  }
  const node = await startNode(options);
  return { node, begun: begunAt(dir)! };
}

const NOT_STARTED = "The Thruput node did not start";
const LATE = `It did not read its blocks back in ${READS_BACK_MS / 3_600_000} hours`;
const wasLate = (e: unknown) => String(e).includes(LATE);
export const died = (e: unknown) => String(e).includes(NOT_STARTED);
/** How the engine says that its index and its records disagree. */
const strayed = (e: unknown) => /event outbox does not reconcile|conflicts with retained outbox/.test(String(e));
const hasReason = (e: unknown) => /^ *ERROR /m.test(String(e));
/** All its records are in order, but the block of its state is in none of them. */
const isUnrecorded = (e: unknown) => /recovered events file does not append to validated outbox history/.test(String(e));

/** The block of the engine's state, if it was refused because its records don't have that one. If the newest record is of the same
 * height, it is of a block that never was. Only the engine's full log has the height, which is too much of it for a session. */
async function strayBlock(options: Parameters<typeof launch>[0], why: unknown) {
  if (!isUnrecorded(why)) return;
  console.warn("The engine's records lack the block that its state is at. It reads them back once more with its full log, which says what block that is");
  try {
    await (await launchOwn({ ...options, isLoud: true })).stop();
  } catch (e) {
    const at = /recovered hog-devnode database at committed height (\d+)/.exec(String(e))?.[1];
    if (at && isUnrecorded(e)) return BigInt(at);
  }
}

const OUTBOX = "chain/events/indexer-outbox";
/** The engine's index of all events. It keeps up with the blocks, but made anew from its records it gets only about 80 a second. */
const INDEX = "chain/indexer";
const DB = "indexer-db";
/** Copies of it made while the engine runs. A kill can spoil what was indexed last, and
 * with it the newest copy, so the one before that is what a repair starts from. */
const INDEX_BEFORE = "index-before";
const INDEX_NEXT = "index-next";
const INDEX_OLD = "index-old";
const INDEX_ASIDE = "index-aside";
const KEEP_MS = 30_000;
const ASK_MS = 5000;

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
 * right record from the state, which is at `block`, once this one is gone. */
export function dropOrphan(dir: string, block: bigint) {
  const outbox = join(dir, OUTBOX);
  const { last } = records(dir);
  if (!last || BigInt(/\d+/.exec(last)![0]) !== block) return false;
  // The engine writes a record under a second name first, which a kill can leave too.
  for (const file of readdirSync(outbox).filter((f) => f.startsWith(last))) {
    renameSync(join(outbox, file), join(dir, `orphan-${file}`));
  }
  return true;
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

/** Its large files never change once written, so those are linked: its tables, and every log but the newest. The engine
 * starts another log now and then, and keeps the finished ones for hours. */
async function copyIndex(index: string, to: string) {
  const files = async () =>
    (await readdir(join(index, DB))).filter((f) => !/^LO(G|CK)/.test(f)).sort();
  const made = `${to}.new`;
  for (let tries = 10; tries > 0; tries--) {
    await rm(made, { recursive: true, force: true });
    await mkdir(join(made, DB), { recursive: true });
    const names = await files();
    const newest = Math.max(...names.filter((f) => f.endsWith(".log")).map((f) => parseInt(f)));
    const isDone = (name: string) => name.endsWith(".sst") || (name.endsWith(".log") && parseInt(name) < newest);
    try {
      for (const name of names) {
        const [from, at] = [join(index, DB, name), join(made, DB, name)];
        await (isDone(name) ? link(from, at) : copyFile(from, at));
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

/** Another version would only fail at the first contract, once the hub is made and paid for. */
async function theEngine() {
  const stuck: string[] = [], found = await findEngine(false, stuck);
  if (!found) throw new Error(`Flyby needs thruput ${THRUPUT}, and ${stuck.join(", and ") || "there is none here"}. \`npm start\` in the root folder installs it`);
  return found;
}

/** Only a newer build of ours can begin at a recent state. */
export async function checkForRecent() {
  const stuck: string[] = [], engine = await findEngine(false, stuck);
  if (!engine || buildOf(engine) < FORGETS) throw new Error([BEGINS, ...(engine ? [] : stuck)].join(". "));
}

/** Which build of ours the engine in this folder needs, if `asks` for one that lets blocks go or begins at a state, or if it has done that before. */
export const neededIn = (dir: string, asks = false) => (asks || [KEEP_FROM, BEGIN_AT].some((file) => existsSync(join(dir, file))) ? FORGETS : 0);

/** Which build of ours a council needs on this network. With another engine, one call of anybody's could stop every member for good. On a network of your own nobody else calls. */
export const neededBy = (network: string) => (network === "local" ? 0 : REPEATS);
export async function checkForCouncil(network: string) {
  const least = neededBy(network);
  if (!least) return;
  const stuck: string[] = [], engine = await findEngine(false, stuck);
  if (!engine || buildOf(engine) < least) throw new Error(`A session with a council, and each of its members, needs Flyby's build of the engine, flyby.${least} or newer, and ${engine ? `this is ${engine.version}` : stuck.join(", and ") || "there is none here"}. ${NEWEST}: https://flyby.network/docs/operator/#our-engine`);
}
/** Which engine runs here, for the records of what was measured with it. */
export const engine = async () => `Engine: ${(await theEngine()).version}`;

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

async function launch({ engine, dir, operator, port, networkHash, blockMs, onDemand, forgets, stuckMs = 60_000, signal, onExit, isLoud }: NodeOptions & { engine: Engine; onDemand: boolean; forgets: boolean; isLoud?: boolean }) {
  signal?.throwIfAborted();
  const url = `http://127.0.0.1:${port}`;
  await clearPort(dir, port, signal);
  // It may hold the block that a kill undid.
  rmSync(join(dir, INDEX_NEXT), { recursive: true, force: true });
  const isNew = !existsSync(join(dir, "chain"));
  if (isNew) {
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
    join(engine.folder, "thruput"),
    [
      ...["--no-ui", "--non-interactive", "node"],
      ...engine.core,
      // Only this machine's programs may call it, not the pages open in its browser.
      ...["--host", "127.0.0.1", "--port", String(port), "--no-cors"],
      ...["--bootstrap-accounts", accounts],
      ...["--data-dir", join(dir, "chain")],
      ...(networkHash && isNew ? ["--init-network-hash", networkHash] : []),
      ...(onDemand
        ? ["--block-driver", "instant", "--block-min-gap-ms", String(GAP_MS), "--block-heartbeat-ms", String(HEARTBEAT_MS)]
        : blockMs
        ? ["--block-driver", "interval", "--block-interval-ms", String(blockMs)]
        : ["--block-driver", "manual", "--rpc-batch-concurrency", "1"]),
      // All that contracts store at the moment has to fit, or it stops until it is given more.
      ...["--ramdb-bytes", ENGINE_MEMORY],
      // A restart reads the chain's whole history back, which can take many minutes.
      ...["--startup-timeout-secs", String(READS_BACK_MS / 1000)],
    ],
    {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      // The node refuses to share its cache folder with another one.
      env: {
        ...process.env,
        ...(isLoud ? { RUST_LOG: "thruput_node_supervisor=warn,hogd_dev=info" } : {}),
        PATH: `${engine.folder}${delimiter}${process.env.PATH}`,
        XDG_CACHE_HOME: join(dir, "cache"),
      },
    },
  );
  let log = "";
  const keep = (chunk: Buffer) => {
    const all = log + chunk.toString();
    // Its server would wait for open calls to end, and they wait for the dead core.
    if (/hogd-dev exited/.test(all)) setTimeout(() => child.kill("SIGKILL"), 1000).unref();
    log = all.slice(isLoud ? -40_000 : -4000);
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
  const spawned = performance.now(), longest = 10 * stuckMs;
  let [seen, waited, isUp] = [-1n, 0, false];
  // It ends by itself then, unless it hangs.
  const isLate = () => performance.now() - spawned >= READS_BACK_MS;
  while (child.exitCode === null && child.signalCode === null && !signal?.aborted && !isLate()) {
    const asked = performance.now();
    const at = await indexedTo(url);
    // Begun at a state, it can't say what it indexed until it makes a block of its own. So it has to stand at that state's block.
    const begun = at === -1n && last < 0n ? begunAt(dir)?.block : undefined;
    const tip = begun === undefined ? undefined : await tipOf(url);
    if (tip !== begun && tip !== undefined) {
      log += `\nIt stands at block ${tip}, and its folder began at the state of block ${begun}`;
      break;
    }
    // Until it has indexed a block of its own, its last events may be of a block that never was.
    // One that makes none unasked can only be as far as it was.
    if (tip !== undefined || (at !== undefined && at > (blockMs || last < 0n ? last : last - 1n))) {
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
    isUp ||= at !== undefined;
    if (at !== undefined && at > seen) [seen, waited] = [at, 0];
    // A computer that slept meanwhile does not look like an engine that hangs.
    else if (isUp) waited += Math.min(performance.now() - asked, 3 * ASK_MS);
    if (waited > longest) {
      log += `\nIt answered, and then indexed no new block for ${longest / 1000} s`;
      break;
    }
  }
  if (isLate()) log += `\n${LATE}`;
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

const tipOf = (url: string) => answered(connect(url).then((c) => c.getChainTip()), ASK_MS).then((tip) => Number(tip.blockHeight), () => undefined);

/** The last block whose events the engine serves; before the first one, -1, also if it only hears us. Nothing while its port is closed,
 * as it is until all blocks are read back. */
async function indexedTo(url: string) {
  try {
    const client = await answered(connect(url), ASK_MS);
    // It has to be asked about some contract, though none need be there.
    const filters = [{ addresses: [new Uint8Array(32) as ContractAddress] }];
    const start = { order: "ascending", anchor: { kind: "atBeginning" } } as const;
    return (await answered(client.getEvents({ filters, start, limit: 1 }), ASK_MS)).latestIndexedBlockHeight;
  } catch (e) {
    for (let why = e as Error & { code?: string } | undefined; why; why = why.cause as typeof why) if (why.code === "ECONNREFUSED") return;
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
