import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { THRUPUT } from "./version.ts";

const FROM = "https://github.com/FlybyNetwork/flyby/releases/download/engine-flyby.3/";
/** The finished builds of Thruput's engine with our patches, by system. engine-patches has the patches and how each is built. */
export const BUILDS: Record<string, { file: string; sha256: string; mb: number }> = {
  "linux-x64": { file: "flyby-engine-linux-x86-64.tgz", sha256: "8384e0c671a1f04a547f85fc942993bf84653159b4adf81e697817c9a8956c8a", mb: 28 },
  "darwin-arm64": { file: "flyby-engine-macos-arm64.tgz", sha256: "f404fd1c71bc98dc61bffaefa93f03f3f17a40cfeae32cc1fd2c0a7bdc52b916", mb: 26 },
};
/** Without a byte for this long, a download is given up. */
const QUIET_MS = 15_000;

/** Which build runs here. A Node for Intel on a Mac with an Apple chip gets the chip's. It needs macOS 26, whose kernel is 25, and the one for
 * Linux glibc 2.39. */
export function system() {
  if (process.platform === "darwin") return parseInt(release()) >= 25 ? "darwin-arm64" : "";
  if (process.platform !== "linux") return "";
  const { glibcVersionRuntime: glibc = "0.0" } = (process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header;
  return Number(glibc.split(".")[1]) >= 39 ? `linux-${process.arch}` : "";
}

/** Where it's put, by its hash, so another one never mixes with it. */
export const folderIn = (tools: string, build = BUILDS[system()]) => (build ? join(tools, `engine-${build.sha256.slice(0, 12)}`) : undefined);

const LIST = "files.txt";
/** Each file of a build with its hash, to see that none is lost or changed. */
export const listOf = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name !== LIST && statSync(join(dir, name)).isFile()).sort()
    .map((name) => `${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}  ${name}\n`).join("");
/** Has the kernel's version once a whole build didn't run here, or it would be fetched again at every start. */
const markOf = (dir: string) => `${dir}.fails`;
const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** What a command says. It's in a group of its own, as a Ctrl-C is for this program to hear, and it ends with this program. Once `signal` stops it, it has ended when this throws. */
export async function ask(command: string, args: string[], { cwd, input, signal }: { cwd?: string; input?: Uint8Array; signal?: AbortSignal } = {}) {
  const child = spawn(command, args, { cwd, signal, killSignal: "SIGKILL", detached: true, stdio: "pipe" });
  const ended = new Promise((done) => child.once("exit", done));
  const end = () => void child.kill("SIGKILL");
  // Before those who clear its folder.
  process.prependOnceListener("exit", end);
  // It may end before it has read all.
  child.stdin.on("error", () => {}).end(input);
  try {
    const [said, wrong, [code, by]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
    if (code !== 0) throw new Error(wrong.trim() || `it ended with ${code ?? by}`);
    return said;
  } catch (e) {
    if (signal?.aborted && child.pid) await ended;
    throw e;
  } finally {
    process.off("exit", end);
  }
}

/** The folders where a command is looked for. */
export const onPath = () => (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => resolve(dir));

/** Says of an engine's program that is there that it doesn't start, and why. */
export class Stuck extends Error {}
/** What an engine's program says of its version. Asked twice if need be, as a full computer may end one that is sound. */
export const versionOf = (file: string, cwd?: string, signal?: AbortSignal) => ask(file, ["--version"], { cwd, signal }).catch(() => ask(file, ["--version"], { cwd, signal })).catch((e) => {
  const isThere = e.code !== "ENOENT" || ["/", ...onPath()].some((dir) => existsSync(resolve(dir, file)));
  throw isThere ? new Stuck(`${file} doesn't start: ${e.code === "ENOENT" ? "its loader or a library is missing" : e.message}`) : e;
});
/** The same, or nothing if it isn't there or doesn't start. `stuck` gets the reason then. */
export const saysOf = async (file: string, stuck: string[]) => existsSync(file) ? (await versionOf(file).catch((e) => void stuck.push(e.message)))?.trim() ?? "" : "";

/** Whether all files of the build in this folder are there, and it runs here. `stuck` gets the reason if one doesn't start. */
export async function works(dir: string, stuck: string[] = []) {
  try {
    const has = new Set(listOf(dir).trimEnd().split("\n"));
    if (!readFileSync(join(dir, LIST), "utf8").trimEnd().split("\n").every((one) => has.has(one))) return false;
    await versionOf(join(dir, "hog-devnode"));
    return (await versionOf(join(dir, "thruput"))).includes(` ${THRUPUT} `);
  } catch (e) {
    if (e instanceof Stuck) stuck.push(e.message);
    return false;
  }
}

/** Whether `ourBuild` has something to give, or to try. */
export const hasBuild = (tools: string, dir = folderIn(tools)) => !!dir && !read(markOf(dir))?.startsWith(release());

/** The archive of a build, once it's proven to be the file that this repository names. */
export async function fetched({ file, sha256 }: (typeof BUILDS)[string], { from = FROM, quietMs = QUIET_MS, signal }: { from?: string; quietMs?: number; signal?: AbortSignal } = {}) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), quietMs);
  try {
    const answer = await fetch(from + file, { signal: signal ? AbortSignal.any([stop.signal, signal]) : stop.signal });
    if (!answer.ok) throw new Error(`${answer.status}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of answer.body!) {
      timer.refresh();
      chunks.push(chunk);
    }
    const archive = Buffer.concat(chunks);
    const got = createHash("sha256").update(archive).digest("hex");
    if (got !== sha256) throw new Error(`it isn't the file that this repository names: its SHA-256 is ${got}`);
    return archive;
  } catch (e) {
    throw stop.signal.aborted ? new Error("no answer") : e;
  } finally {
    clearTimeout(timer);
  }
}

/** The folder with our build of the engine, fetched once, and again if it's damaged. Nothing if there is none for this system or it can't be had. */
export async function ourBuild(tools: string, say: (text: string) => void, { from = FROM, build = BUILDS[system()], quietMs = QUIET_MS, signal }: { from?: string; build?: (typeof BUILDS)[string]; quietMs?: number; signal?: AbortSignal } = {}) {
  if (!build) return void say("There's no build of the engine with our patches for this system. Going on with Thruput's release.");
  const { mb } = build;
  const dir = folderIn(tools, build)!;
  if (await works(dir)) return dir;
  const mark = markOf(dir);
  const fails = () => void say(`Our build of the engine doesn't run on this computer${read(mark)!.slice(release().length)}. Going on without it. To try it once more, delete ${mark}`);
  if (read(mark)?.startsWith(release())) return fails();
  const drop = () => rmSync(dir, { recursive: true, force: true });
  say(`Fetching Thruput's engine with our patches (${mb} MB, once). They're in engine-patches. \`npm start -- --release\` takes Thruput's own release.`);
  let part: string | undefined;
  let runs = false;
  const stuck: string[] = [];
  const clear = () => part && rmSync(part, { recursive: true, force: true });
  process.once("exit", clear);
  try {
    const archive = await fetched(build, { from, quietMs, signal });
    mkdirSync(tools, { recursive: true });
    part = mkdtempSync(`${dir}.`);
    await ask("tar", ["-xzf", "-"], { cwd: part, input: archive, signal });
    writeFileSync(join(part, LIST), listOf(part));
    // Asked of these files, as another start may put its own there at any moment.
    runs = await works(part, stuck);
    if (runs && !(await works(dir))) {
      drop();
      renameSync(part, dir);
    }
  } catch (e) {
    signal?.throwIfAborted();
    if (await works(dir)) return dir;
    say(`It can't be fetched (${(e as Error).message}). Going on without it.`);
    return;
  } finally {
    process.off("exit", clear);
    clear();
  }
  signal?.throwIfAborted();
  if (runs) return dir;
  drop();
  writeFileSync(mark, release() + stuck.map((one) => `, as its ${one.slice(part!.length + 1)}`).join(""));
  return fails();
}
