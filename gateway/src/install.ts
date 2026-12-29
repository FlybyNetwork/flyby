import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { THRUPUT } from "./version.ts";

const root = join(import.meta.dirname, "../..");
const tools = join(root, ".tools");
/** Where everything in this repository looks for the engine first. */
const BIN = join(tools, "bin");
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

const CALLS = '#!/bin/sh\nexec "${0%/*}/';
/** Makes this folder's engine the one that everything in this repository runs. */
export function use(folder: string) {
  mkdirSync(BIN, { recursive: true });
  const [now, kept, mine] = [join(BIN, "thruput"), join(RELEASE, "thruput"), join(BIN, `thruput.${process.pid}`)];
  // One that cargo put there took minutes to build.
  if (existsSync(now) && !existsSync(kept) && !readFileSync(now).subarray(0, CALLS.length).equals(Buffer.from(CALLS))) {
    mkdirSync(RELEASE, { recursive: true });
    renameSync(now, kept);
  }
  // Not a link: on a Mac the engine would look for its other files beside that.
  writeFileSync(mine, `${CALLS}${relative(realpathSync(BIN), realpathSync(folder))}/thruput" "$@"\n`, { mode: 0o755 });
  renameSync(mine, now);
}

const versionOf = (command: string, env = process.env) => {
  try {
    return execFileSync(command, ["--version"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
};

/** What makes an engine that is here, and fits our contracts, the one that runs. Nothing if there is none. With `release` our own build isn't enough. */
function here(release: boolean): (() => void) | undefined {
  const fits = (command: string, path = "") => {
    const found = versionOf(command, { ...process.env, PATH: path });
    return !!found?.includes(` ${THRUPUT} `) && !(release && found.includes("flyby."));
  };
  if (process.env.FLYBY_ENGINE) {
    const named = resolve(process.env.FLYBY_ENGINE);
    if (fits(join(named, "thruput"), process.env.PATH)) return () => {};
    throw new Error(`FLYBY_ENGINE names ${named}, which has no thruput ${THRUPUT}. Build it again from engine-patches, or start without it.`);
  }
  if (fits(join(BIN, "thruput"), process.env.PATH)) return () => {};
  // Whatever is in .tools/bin would stand in its way.
  const others = process.env.PATH?.split(delimiter).filter((dir) => dir !== BIN).join(delimiter);
  if (fits("thruput", others)) return () => rmSync(join(BIN, "thruput"), { force: true });
  if (fits(join(RELEASE, "thruput"), process.env.PATH)) return () => use(RELEASE);
}

/** What installs the engine in .tools, unless one is there. `instead` is another way for somebody without Rust. */
function installing(say: (text: string) => void, { instead = "", release = false } = {}) {
  const take = here(release);
  if (take) return void take();
  const why = unfit();
  if (why) throw new Error(`${why}. Use Linux or a Mac with an Apple chip.`);
  if (versionOf("cargo") === undefined) throw new Error(`Install Rust first (https://rustup.rs)${instead}.`);
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  // Or cargo leaves one that is damaged or older as it is.
  return ["cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--force", "--root", join(RELEASE, "..")], { cwd: root, stdio: "inherit" }] as const;
}

/** Whether it's there already. */
export function isInstalled(release = false) {
  try {
    return !!here(release);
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
