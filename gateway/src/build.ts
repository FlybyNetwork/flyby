import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { THRUPUT } from "./version.ts";

const FROM = "https://github.com/FlybyNetwork/flyby/releases/download/engine-flyby.1/";
/** The finished builds of Thruput's engine with our patches, by system. engine-patches has the patches and how each is built. */
export const BUILDS: Record<string, { file: string; sha256: string; mb: number }> = {
  "linux-x64": { file: "flyby-engine-linux-x86-64.tgz", sha256: "d8cab0b97e33dab606e63a7a8b0e4c090c3f6cd1d3e378711903f3702874b39e", mb: 28 },
  "darwin-arm64": { file: "flyby-engine-macos-arm64.tgz", sha256: "09974a0334e56a30d5deb674fbe3664cf25336f9830177a527c631549cc71c89", mb: 26 },
};
/** Without a byte for this long, a download is given up. */
const QUIET_MS = 15_000;

/** Which build runs here. A Node for Intel on a Mac with an Apple chip gets the chip's. The one for Linux needs glibc 2.39. */
function system() {
  if (process.platform === "darwin") return "darwin-arm64";
  if (process.platform !== "linux") return "";
  const { glibcVersionRuntime: glibc = "0.0" } = (process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header;
  return Number(glibc.split(".")[1]) >= 39 ? `linux-${process.arch}` : "";
}

/** Where it's put, by its hash, so another one never mixes with it. */
export const folderIn = (tools: string, build = BUILDS[system()]) => (build ? join(tools, `engine-${build.sha256.slice(0, 12)}`) : undefined);

/** The folder with our build of the engine, fetched once. Nothing if there is none for this system or it can't be had: Thruput's release does then. */
export async function ourBuild(tools: string, say: (text: string) => void, { from = FROM, build = BUILDS[system()], quietMs = QUIET_MS } = {}) {
  if (!build) return;
  const { file, sha256, mb } = build;
  const dir = folderIn(tools, build)!;
  const part = `${dir}.part`;
  const instead = "Using Thruput's release instead";
  if (!existsSync(dir)) {
    say(`Fetching Thruput's engine with our patches (${mb} MB, once). They're in engine-patches. FLYBY_ENGINE=release takes Thruput's own release.`);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error("no answer")), quietMs);
    try {
      rmSync(part, { recursive: true, force: true });
      mkdirSync(part, { recursive: true });
      const answer = await fetch(from + file, { signal: stop.signal });
      if (!answer.ok) throw new Error(`${answer.status}`);
      const hash = createHash("sha256");
      const passing = new Transform({ transform(chunk, _, done) { timer.refresh(); hash.update(chunk); done(null, chunk); } });
      await pipeline(answer.body!, passing, createWriteStream(join(part, file)), { signal: stop.signal });
      // Before anything of it is unpacked or run.
      const got = hash.digest("hex");
      if (got !== sha256) throw new Error(`it isn't the file that this repository names: its SHA-256 is ${got}`);
      execFileSync("tar", ["-xzf", file], { cwd: part });
      rmSync(join(part, file));
      renameSync(part, dir);
    } catch (e) {
      rmSync(part, { recursive: true, force: true });
      say(`It can't be fetched (${stop.signal.aborted ? "no answer" : (e as Error).message}). ${instead}.`);
      return;
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const version = (name: string) => execFileSync(join(dir, name), ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    version("hog-devnode");
    if (version("thruput").includes(` ${THRUPUT} `)) return dir;
  } catch {}
  say(`Our build of the engine doesn't run on this computer. ${instead}.`);
}
