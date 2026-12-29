import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { THRUPUT } from "./version.ts";

const root = join(import.meta.dirname, "../..");
const tools = join(root, ".tools");
/** Where cargo puts Thruput's release. */
const RELEASE = join(tools, "release/bin");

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

/** Makes this folder's engine the one that everything in this repository runs, as all of it looks in .tools/bin first. */
export function use(folder: string) {
  const bin = join(tools, "bin");
  mkdirSync(bin, { recursive: true });
  const mine = join(bin, `thruput.${process.pid}`);
  // Not a link: on a Mac the engine would look for its other files beside that.
  writeFileSync(mine, `#!/bin/sh\nexec "\${0%/*}/${relative(realpathSync(bin), realpathSync(folder))}/thruput" "$@"\n`, { mode: 0o755 });
  renameSync(mine, join(bin, "thruput"));
}

/** What installs the engine that fits our contracts in .tools, unless it's there. `instead` is another way for somebody without Rust.
 * With `release` our own build isn't enough. */
function installing(say: (text: string) => void, { instead = "", release = false } = {}) {
  const named = process.env.FLYBY_ENGINE && resolve(process.env.FLYBY_ENGINE);
  const env = { ...process.env, PATH: [named, join(tools, "bin"), process.env.PATH].filter(Boolean).join(delimiter) };
  const version = (command: string) => {
    try {
      return execFileSync(command, ["--version"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return undefined;
    }
  };
  const fits = (command: string) => {
    const found = version(command);
    return !!found?.includes(` ${THRUPUT} `) && !(release && found.includes("flyby."));
  };
  if (fits("thruput")) return;
  if (named) throw new Error(`FLYBY_ENGINE names ${named}, which has no thruput ${THRUPUT}. Build it again from engine-patches, or start without it.`);
  // It would stand in the way of a good one on the PATH.
  rmSync(join(tools, "bin/thruput"), { force: true });
  if (fits("thruput")) return;
  if (fits(join(RELEASE, "thruput"))) return use(RELEASE);
  const why = unfit();
  if (why) throw new Error(`${why}. Use Linux or a Mac with an Apple chip.`);
  if (version("cargo") === undefined) throw new Error(`Install Rust first (https://rustup.rs)${instead}.`);
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  return ["cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--root", join(RELEASE, "..")], { env, cwd: root, stdio: "inherit" }] as const;
}

/** Whether it's there already. */
export function isInstalled(release = false) {
  try {
    return !installing(() => {}, { release });
  } catch {
    return false;
  }
}

/** Installs it if it's missing, and nothing else runs meanwhile. */
export function installEngine(say: (text: string) => void, asked?: { instead?: string; release?: boolean }) {
  const how = installing(say, asked);
  if (!how) return;
  execFileSync(...how);
  use(RELEASE);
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
    use(RELEASE);
  } finally {
    process.off("exit", atOnce);
    signal.removeEventListener("abort", end);
  }
}

/** What to say of an import that failed, as it does in a clone without its packages. */
export const importFailed = (e: unknown) => (e as { code?: string }).code === "ERR_MODULE_NOT_FOUND" ? new Error("Its packages are missing. Run `npm ci` in the root folder first") : e;
