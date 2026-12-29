import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { THRUPUT } from "./version.ts";

const FROM = "https://github.com/FlybyNetwork/flyby/releases/download/engine-flyby.1/";
/** The finished builds of Thruput's engine with our patches, by system. engine-patches has the patches and how each is built. */
export const BUILDS: Record<string, { file: string; sha256: string; mb: number }> = {
  "linux-x64": { file: "flyby-engine-linux-x86-64.tgz", sha256: "d8cab0b97e33dab606e63a7a8b0e4c090c3f6cd1d3e378711903f3702874b39e", mb: 28 },
  "darwin-arm64": { file: "flyby-engine-macos-arm64.tgz", sha256: "09974a0334e56a30d5deb674fbe3664cf25336f9830177a527c631549cc71c89", mb: 26 },
};
/** Without a byte for this long, a download is given up. */
const QUIET_MS = 15_000;

/** Which build runs here. A Node for Intel on a Mac with an Apple chip gets the chip's. It needs macOS 26, whose kernel is 25, and the one for
 * Linux glibc 2.39. */
function system() {
  if (process.platform === "darwin") return parseInt(release()) >= 25 ? "darwin-arm64" : "";
  if (process.platform !== "linux") return "";
  const { glibcVersionRuntime: glibc = "0.0" } = (process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header;
  return Number(glibc.split(".")[1]) >= 39 ? `linux-${process.arch}` : "";
}

/** Where it's put, by its hash, so another one never mixes with it. */
export const folderIn = (tools: string, build = BUILDS[system()]) => (build ? join(tools, `engine-${build.sha256.slice(0, 12)}`) : undefined);

const LIST = "files.txt";
/** Each file of a build with its size, to see that none is lost. */
export const listOf = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name !== LIST && statSync(join(dir, name)).isFile()).sort().map((name) => `${statSync(join(dir, name)).size} ${name}\n`).join("");
/** Whether a file of the build in this folder is lost. */
export function isDamaged(dir: string) {
  const [list, has] = [read(join(dir, LIST)), existsSync(dir) ? new Set(listOf(dir).split("\n")) : undefined];
  return !!list && !!has && !list.trimEnd().split("\n").every((one) => has.has(one));
}
/** Has the kernel's version once a whole build didn't run here, or it would be fetched again at every start. */
const markOf = (dir: string) => `${dir}.fails`;
const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** Whether `ourBuild` has something to give, or to try. */
export const hasBuild = (tools: string, dir = folderIn(tools)) => !!dir && read(markOf(dir)) !== release();

/** The folder with our build of the engine, fetched once, and again if it's damaged. Nothing if there is none for this system or it can't be had. */
export async function ourBuild(tools: string, say: (text: string) => void, { from = FROM, build = BUILDS[system()], quietMs = QUIET_MS, signal }: { from?: string; build?: (typeof BUILDS)[string]; quietMs?: number; signal?: AbortSignal } = {}) {
  if (!build) return void say("There's no build of the engine with our patches for this system. Going on with Thruput's release.");
  const { file, sha256, mb } = build;
  const dir = folderIn(tools, build)!;
  const works = () => {
    try {
      if (!read(join(dir, LIST)) || isDamaged(dir)) return false;
      const version = (name: string) => execFileSync(join(dir, name), ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      version("hog-devnode");
      return version("thruput").includes(` ${THRUPUT} `);
    } catch {
      return false;
    }
  };
  if (works()) return dir;
  const mark = markOf(dir);
  const fails = () => void say(`Our build of the engine doesn't run on this computer. Going on without it. To try it once more, delete ${mark}`);
  if (read(mark) === release()) return fails();
  const drop = () => rmSync(dir, { recursive: true, force: true });
  say(`Fetching Thruput's engine with our patches (${mb} MB, once). They're in engine-patches. \`npm start -- --release\` takes Thruput's own release.`);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error("no answer")), quietMs);
  let part: string | undefined;
  try {
    const answer = await fetch(from + file, { signal: signal ? AbortSignal.any([stop.signal, signal]) : stop.signal });
    if (!answer.ok) throw new Error(`${answer.status}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of answer.body!) {
      timer.refresh();
      chunks.push(chunk);
    }
    const archive = Buffer.concat(chunks);
    // Before anything of it is unpacked or run.
    const got = createHash("sha256").update(archive).digest("hex");
    if (got !== sha256) throw new Error(`it isn't the file that this repository names: its SHA-256 is ${got}`);
    mkdirSync(tools, { recursive: true });
    part = mkdtempSync(`${dir}.`);
    execFileSync("tar", ["-xzf", "-"], { cwd: part, input: archive });
    writeFileSync(join(part, LIST), listOf(part));
    // Another start may have put it there meanwhile.
    if (!works()) {
      drop();
      renameSync(part, dir);
    }
  } catch (e) {
    signal?.throwIfAborted();
    say(`It can't be fetched (${stop.signal.aborted ? "no answer" : (e as Error).message}). Going on without it.`);
    return;
  } finally {
    clearTimeout(timer);
    if (part) rmSync(part, { recursive: true, force: true });
  }
  if (works()) return dir;
  drop();
  writeFileSync(mark, release());
  return fails();
}
