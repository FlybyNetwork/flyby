import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, type Ed25519Signer, toBase58 } from "@thruputchain/client";
import { TOKEN, connect } from "@flyby/sdk";

/** Where `npm start` installs the version of `thruput` that fits our contracts. */
const TOOLS = join(import.meta.dirname, "../../.tools/bin");

export interface NodeOptions {
  /** Where the config file and the chain's data live. */
  dir: string;
  operator: Ed25519Signer;
  port: number;
  blockMs: number;
  /** The node stopped without being asked to. */
  onExit?: (log: string) => void;
}

/** Starts a private Thruput node with the operator funded, and waits until it answers. */
export async function startNode(options: NodeOptions) {
  const index = join(options.dir, INDEX);
  const before = join(options.dir, INDEX_BEFORE);
  // Killed in the middle of the repair below.
  if (existsSync(before) && !existsSync(index)) renameSync(before, index);
  try {
    return await launch(options);
  } catch (e) {
    if (!strayed(e)) throw e;
  }
  if (existsSync(before)) {
    rmSync(index, { recursive: true, force: true });
    renameSync(before, index);
    dropOrphan(options.dir);
    try {
      return await launch(options);
    } catch (e) {
      if (!strayed(e)) throw e;
      console.warn("The event index has to be made again, which can take hours:", e);
    }
  }
  for (const old of [index, before]) rmSync(old, { recursive: true, force: true });
  dropOrphan(options.dir);
  return await launch(options);
}

/** How the engine says that its index and its records disagree. */
const strayed = (e: unknown) => /event outbox does not reconcile|conflicts with retained outbox/.test(String(e));

const OUTBOX = "chain/events/indexer-outbox";
/** The engine's index of all events, made from its records at about 80 blocks a second. */
const INDEX = "chain/indexer";
/** The index as it was before the last start that did not go well. */
const INDEX_BEFORE = "index-before";
function lastRecord(dir: string) {
  const outbox = join(dir, OUTBOX);
  if (!existsSync(outbox)) return;
  return readdirSync(outbox).filter((f) => f.startsWith("committed-")).sort().at(-1);
}

/** The engine saves a block's events and its state side by side. A kill between the two
 * leaves events of a block that never was. The next start indexes them, makes another
 * block in their place and stops, and later starts are refused. The engine writes the
 * right record from the state once this one is gone. */
function dropOrphan(dir: string) {
  const outbox = join(dir, OUTBOX);
  const last = lastRecord(dir);
  if (last) renameSync(join(outbox, last), join(dir, `orphan-${last}`));
}

/** Its large files never change once written, so those are linked. */
function keepIndex(dir: string) {
  const index = join(dir, INDEX);
  const before = join(dir, INDEX_BEFORE);
  if (existsSync(before) || !existsSync(index)) return;
  const made = `${before}.new`;
  rmSync(made, { recursive: true, force: true });
  mkdirSync(made);
  for (const file of readdirSync(index, { recursive: true, withFileTypes: true })) {
    const from = join(file.parentPath, file.name);
    const to = join(made, relative(index, from));
    if (file.isDirectory()) mkdirSync(to, { recursive: true });
    else if (file.name.endsWith(".sst")) linkSync(from, to);
    else copyFileSync(from, to);
  }
  renameSync(made, before);
}

async function launch({ dir, operator, port, blockMs, onExit }: NodeOptions) {
  const url = `http://127.0.0.1:${port}`;
  await stopLeftover(join(dir, "chain"));
  if (await answers(url)) throw new Error(`Port ${port} is taken`);
  keepIndex(dir);
  const last = BigInt(lastRecord(dir)?.match(/\d+/)?.[0] ?? -1);
  const accounts = join(dir, "accounts.json");
  writeFileSync(
    accounts,
    JSON.stringify([
      {
        publicKey: toBase58(operator.publicKey.ed25519),
        initialStorageTokens: String(1_000_000_000n * TOKEN),
      },
    ]),
  );
  const child = spawn(
    "thruput",
    [
      ...["--no-ui", "--non-interactive", "node"],
      ...["--host", "127.0.0.1", "--port", String(port)],
      ...["--bootstrap-accounts", accounts],
      ...["--data-dir", join(dir, "chain")],
      ...["--block-driver", "interval"],
      ...["--block-interval-ms", String(blockMs)],
      ...["--ramdb-bytes", "2G"],
      // A restart reads the chain's whole history back: about 5 s per 40,000 blocks.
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
  while (child.exitCode === null && child.signalCode === null) {
    // Until it has indexed a block of its own, its last events may be of a block that never was.
    if ((await indexedTo(url)) > last) {
      started = true;
      rmSync(join(dir, INDEX_BEFORE), { recursive: true, force: true });
      return {
        url,
        stop: () => {
          stopping = true;
          return stop(child);
        },
      };
    }
    await sleep(100);
  }
  await stop(child);
  throw new Error(`The Thruput node did not start:\n${log}`);
}

/** A gateway that was killed leaves its node running, which holds the port and the data. */
async function stopLeftover(chain: string) {
  const running = () => {
    try {
      const pattern = `--data-dir ${chain.replace(/[^\w/ -]/g, "\\$&")}( |$)`;
      return execFileSync("pgrep", ["-f", "--", pattern], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map(Number);
    } catch {
      return [];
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
    const start = { order: "ascending", anchor: { kind: "atHeight", blockHeight: 0n } } as const;
    return (await connect(url).then((c) => c.getEvents({ filters, start, limit: 1 }))).latestIndexedBlockHeight;
  } catch {
    return -1n;
  }
}

async function answers(url: string) {
  try {
    await fetch(url, { method: "POST", body: "{}" });
    return true;
  } catch {
    return false;
  }
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  child.kill("SIGINT");
  await Promise.race([gone, sleep(5000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
