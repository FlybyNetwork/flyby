import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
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
}

/** Starts a private Thruput node with the operator funded, and waits until it answers. */
export async function startNode({ dir, operator, port, blockMs }: NodeOptions) {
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
      ...["--startup-timeout-secs", "3600"],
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

  const url = `http://127.0.0.1:${port}`;
  while (child.exitCode === null) {
    if (await answers(url)) return { url, child, stop: () => stop(child) };
    await sleep(100);
  }
  await stop(child);
  throw new Error(`The Thruput node did not start:\n${log}`);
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
