import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { folderIn, ourBuild, saysOf, Stuck, versionOf, works } from "./build.ts";
import { CORE, THRUPUT } from "./version.ts";

const root = join(import.meta.dirname, "../..");
export const tools = join(root, ".tools");
/** Where cargo puts Thruput's release for us. */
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

/** An engine that fits our contracts. */
export interface Engine {
  folder: string;
  /** What it and its core, hog-devnode, say of themselves. */
  version: string;
  /** Which core it has to run. Left to itself it takes one from the PATH, which can be a patched one. */
  core: string[];
}
/** The number that a build with our patches has in its name, and 0 for any other engine. All of ours make blocks on demand. */
export const buildOf = ({ version }: Engine) => Number(/\bflyby\.(\d+)/.exec(version)?.[1] ?? 0);

/** The engine in this folder. With `release` it's none with patches, or with a core of its own, which could have some. */
async function engineIn(folder: string, release: boolean, stuck: string[]): Promise<Engine | undefined> {
  const [file, own] = [join(folder, "thruput"), join(folder, "hog-devnode")];
  const [found, hasCore] = [await saysOf(file, stuck), existsSync(own)];
  if (!found.includes(` ${THRUPUT} `) || (release && hasCore)) return;
  const core = hasCore ? await saysOf(own, stuck) : `hog-devnode ${CORE}`;
  const engine = { folder, version: `${found} with ${core}`, core: hasCore ? ["--hog-devnode-binary", realpathSync(own)] : ["--hog-devnode-version", CORE] };
  return core.includes(` ${CORE}`) && (hasCore || !buildOf(engine)) ? engine : undefined;
}

/** The engine that everything in this repository runs, if there is one: the one that FLYBY_ENGINE names, our build, or another one. With `release`
 * it's Thruput's own. What's in .tools/bin or on the PATH is somebody else's, and is never changed. */
export async function findEngine(release = false, stuck: string[] = []) {
  if (process.env.FLYBY_ENGINE) {
    const named = resolve(process.env.FLYBY_ENGINE);
    const found = await engineIn(named, release, stuck);
    if (found) return found;
    if (stuck.length) throw new Error(`FLYBY_ENGINE names ${named}, but ${stuck.join(", and ")}`);
    throw new Error(`FLYBY_ENGINE names ${named}, which has no thruput ${THRUPUT}, or not the hog-devnode that belongs to it. Build it again from engine-patches, or start without it.`);
  }
  const ours = folderIn(tools);
  const others = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => resolve(dir));
  for (const folder of new Set([...(!release && ours && (await works(ours, stuck)) ? [ours] : []), join(tools, "bin"), ...others, RELEASE])) {
    const found = await engineIn(folder, release, stuck);
    if (found) return found;
  }
}

/** For `npm run contracts`: prints the folder of the engine that is there, and of each that doesn't start why. */
export async function tellEngine() {
  const stuck: string[] = [];
  try {
    const found = await findEngine(false, stuck);
    if (!found) stuck.forEach((one) => console.error(one));
    console.log(found?.folder ?? "");
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}

/** Which engine it is, where it's from, and how to get another. */
export const about = (engine: Engine, { release = false, named = false } = {}) => `The engine is ${engine.version}, from ${engine.folder}. ${
  named ? "FLYBY_ENGINE names it. Without that, `npm start` takes the build with our patches, if there is one for this system."
  : buildOf(engine) ? "It has our patches. `npm start -- --release` takes Thruput's own release."
  : release ? "`npm start` without --release takes the build with our patches, if there is one for this system."
  : "It's Thruput's release. FLYBY_ENGINE names another one."}`;

/** The same, installed if there is none: our build if `fetches`, and otherwise the release, by cargo. `instead` is another way for somebody without Rust.
 * One older than `least` of our builds is taken only if that can't be fetched. `signal` ends it. */
export async function getEngine(say: (text: string) => void, { release = false, fetches = false, least = 0, instead = "", signal }: { release?: boolean; fetches?: boolean; least?: number; instead?: string; signal?: AbortSignal } = {}) {
  signal?.throwIfAborted();
  const ours = folderIn(tools), stuck: string[] = [];
  const found = await findEngine(release, stuck);
  if (!release && !process.env.FLYBY_ENGINE && ours && existsSync(ours) && !stuck.some((one) => one.startsWith(ours)) && !(await works(ours))) say(`The engine in ${ours} lacks some of its files, or they were changed, so it isn't used. \`npm start\` alone fetches it again.`);
  for (const one of stuck) say(one);
  if (found && (buildOf(found) >= least || process.env.FLYBY_ENGINE)) return found;
  const why = unfit();
  if (why) throw new Error(`${why}. Use Linux or a Mac with an Apple chip.`);
  if (fetches && (await ourBuild(tools, say, { signal }))) return (await findEngine())!;
  if (found) return found;
  await versionOf("cargo").catch((e) => {
    throw e instanceof Stuck ? e : new Error(`Install Rust first (https://rustup.rs)${instead}.`);
  });
  signal?.throwIfAborted();
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  // A group of its own: a Ctrl-C reaches only this program, which then ends cargo's compilers too. Without --force cargo leaves one that is damaged or older as it is.
  const cargo = spawn("cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--force", "--root", join(RELEASE, "..")], { cwd: root, stdio: "inherit", detached: true });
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
  signal?.addEventListener("abort", end, { once: true });
  try {
    const [code, by] = await once(cargo, "close");
    await ending;
    signal?.throwIfAborted();
    if (by) throw new Error(`The install of Thruput ${THRUPUT} was stopped. The same command begins it again`);
    const still: string[] = [];
    const made = code === 0 && (await findEngine(release, still));
    const why = still.find((one) => one.startsWith(RELEASE));
    if (!made && why) throw new Error(`Thruput ${THRUPUT} is installed, but ${why}`);
    if (!made) throw new Error(`Thruput ${THRUPUT} couldn't be installed. What cargo says about it is above`);
    return made;
  } finally {
    process.off("exit", atOnce);
    signal?.removeEventListener("abort", end);
  }
}

/** The same for a program that also runs without `npm start`, which has said already which engine it is. */
export async function installUntil(signal: AbortSignal, say: (text: string) => void, least = 0) {
  const engine = await getEngine(say, { fetches: true, least, signal });
  if (!process.env.FLYBY_ENGINE_SAID) say(about(engine, { named: !!process.env.FLYBY_ENGINE }));
}

/** What to say of an import that failed, as it does in a clone without its packages. */
export const importFailed = (e: unknown) => (e as { code?: string }).code === "ERR_MODULE_NOT_FOUND" ? new Error("Its packages are missing. Run `npm ci` in the root folder first") : e;
