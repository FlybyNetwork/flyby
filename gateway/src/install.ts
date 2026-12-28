import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { delimiter, join, resolve } from "node:path";
import { THRUPUT } from "./version.ts";

const root = join(import.meta.dirname, "../..");

/** What installs the engine that fits our contracts in .tools, unless it's there. `instead` is another way for somebody without Rust. */
function installing(say: (text: string) => void, instead = "") {
  const tools = join(root, ".tools");
  const named = process.env.FLYBY_ENGINE && resolve(process.env.FLYBY_ENGINE);
  const env = { ...process.env, PATH: [named, join(tools, "bin"), process.env.PATH].filter(Boolean).join(delimiter) };
  const version = (command: string) => {
    try {
      return execFileSync(command, ["--version"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return undefined;
    }
  };
  if (version("thruput")?.includes(` ${THRUPUT} `)) return;
  if (named) throw new Error(`FLYBY_ENGINE names ${named}, which has no thruput ${THRUPUT}. Build it again from engine-patches, or start without it.`);
  if (version("cargo") === undefined) throw new Error(`Install Rust first (https://rustup.rs)${instead}.`);
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  return ["cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--root", tools], { env, cwd: root, stdio: "inherit" }] as const;
}

/** Installs it if it's missing, and nothing else runs meanwhile. */
export function installEngine(say: (text: string) => void, instead?: string) {
  const how = installing(say, instead);
  if (how) execFileSync(...how);
}

/** The same beside everything else, until `signal` ends it. */
export async function installUntil(signal: AbortSignal, say: (text: string) => void) {
  signal.throwIfAborted();
  const how = installing(say);
  if (!how) return;
  const [command, args, options] = how;
  const [code] = await once(spawn(command, args, { ...options, signal }), "close");
  if (code !== 0) throw new Error(`Thruput ${THRUPUT} couldn't be installed. What cargo says about it is above`);
}
