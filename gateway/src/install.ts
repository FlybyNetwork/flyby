import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { THRUPUT } from "./version.ts";

const root = join(import.meta.dirname, "../..");

/** The bytes that are free on a disk. Some can hold only so many files, and a block is two of about 6 KB. */
export const freeOf = ({ bavail, bsize, files, ffree }: { bavail: number; bsize: number; files: number; ffree: number }) => Math.min(bavail * bsize, files ? ffree * 6000 : Infinity);

/** Why the engine can't run on this computer, if it can't. It would be built all the same, for minutes. */
export function unfit({ platform, arch }: { platform: string; arch: string } = process, isApples = () => execFileSync("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === "1") {
  if (platform !== "darwin" || arch !== "x64") return;
  try {
    // A Node for Intel runs on Apple's chips too.
    if (isApples()) return;
  } catch {}
  return "The engine doesn't run on a Mac with an Intel chip";
}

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
  const why = unfit();
  if (why) throw new Error(`${why}. Use Linux or a Mac with an Apple chip.`);
  if (version("cargo") === undefined) throw new Error(`Install Rust first (https://rustup.rs)${instead}.`);
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  return ["cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--root", tools], { env, cwd: root, stdio: "inherit" }] as const;
}

/** Whether it's there already. */
export function isInstalled() {
  try {
    return !installing(() => {});
  } catch {
    return false;
  }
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
  // A group of its own: a Ctrl-C reaches only this program, which then ends cargo's compilers too.
  const cargo = spawn(command, args, { ...options, detached: true });
  const tell = (what: NodeJS.Signals | 0) => {
    try {
      return process.kill(-cargo.pid!, what);
    } catch {
      return false;
    }
  };
  const atOnce = () => void tell("SIGKILL");
  let ending: Promise<void> | undefined;
  const end = () => void (ending = (async () => {
    tell("SIGTERM");
    for (let i = 0; i < 30 && tell(0); i++) await sleep(100);
    atOnce();
  })());
  process.once("exit", atOnce);
  signal.addEventListener("abort", end, { once: true });
  try {
    const [code, by] = await once(cargo, "close");
    await ending;
    signal.throwIfAborted();
    if (by) throw new Error(`The install of Thruput ${THRUPUT} was stopped. The same command begins it again`);
    if (code !== 0) throw new Error(`Thruput ${THRUPUT} couldn't be installed. What cargo says about it is above`);
  } finally {
    process.off("exit", atOnce);
    signal.removeEventListener("abort", end);
  }
}

/** What to say of an import that failed, as it does in a clone without its packages. */
export const importFailed = (e: unknown) => (e as { code?: string }).code === "ERR_MODULE_NOT_FOUND" ? new Error("Its packages are missing. Run `npm ci` in the root folder first") : e;
