import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Ed25519Signer, toBase58 } from "@thruputchain/client";
import { TOKEN } from "@flyby/sdk";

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
  try {
    return await launch(options);
  } catch (e) {
    if (!String(e).includes("event outbox does not reconcile")) throw e;
    dropOrphan(options.dir);
    return await launch(options);
  }
}

/** The engine saves a block's events and its state side by side. A kill between the two
 * leaves events of a block that never was, and after making another in its place the
 * engine refuses to start. It writes the right record from the state once this one is
 * gone. The index is a copy of the records; it goes first, so a repair cut short is
 * simply done again. */
function dropOrphan(dir: string) {
  const outbox = join(dir, "chain/events/indexer-outbox");
  const last = readdirSync(outbox).filter((f) => f.startsWith("committed-")).sort().at(-1);
  rmSync(join(dir, "chain/indexer"), { recursive: true, force: true });
  if (last) renameSync(join(outbox, last), join(dir, `orphan-${last}`));
}

async function launch({ dir, operator, port, blockMs, onExit }: NodeOptions) {
  const url = `http://127.0.0.1:${port}`;
  await stopLeftover(join(dir, "chain"));
  if (await answers(url)) throw new Error(`Port ${port} is taken`);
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
    log = (log + chunk.toString()).slice(-4000);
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
    if (await answers(url)) {
      started = true;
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
