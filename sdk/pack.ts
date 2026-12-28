// The SDK as one file that npm installs from an address: compiled, with types, and with a project for `npx` to copy.
// sdk/release.ts makes the one for the site.

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME, REPOSITORY } from "./src/project.ts";

const root = join(import.meta.dirname, "..");

/** `rev` is the commit on GitHub that a project takes the crates from. */
export function pack(rev: string) {
  const at = mkdtempSync(join(tmpdir(), "flyby-sdk-"));
  try {
    const bindings = "sdk/src/bindings";
    const sources = [bindings, "sdk/src"].flatMap((dir) => readdirSync(join(root, dir)).filter((file) => file.endsWith(".ts")).map((file) => `${dir}/${file}`));
    execFileSync(process.execPath, [
      join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--strict", "--skipLibCheck", "--declaration", "--rewriteRelativeImportExtensions",
      "--target", "es2024", "--lib", "es2024,dom,dom.iterable,dom.asynciterable", "--module", "nodenext", "--types", "node",
      "--rootDir", "sdk/src", "--outDir", join(at, "dist"), ...sources,
    ], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
    cpSync(join(root, bindings, "stellar"), join(at, "dist/bindings/stellar"), { recursive: true });
    const { private: _, exports: __, ...about } = JSON.parse(readFileSync(join(root, "sdk/package.json"), "utf8"));
    writeFileSync(join(at, "package.json"), JSON.stringify({
      ...about,
      description: "Sessions for Stellar contracts",
      homepage: "https://flyby.network/docs/",
      repository: { type: "git", url: "git+https://github.com/FlybyNetwork/flyby.git", directory: "sdk" },
      engines: { node: ">=22.18" },
      bin: { flyby: "dist/create.js" },
      exports: {
        ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
        // By the same names as in the repository.
        "./bindings/*.ts": { types: "./dist/bindings/*.d.ts", default: "./dist/bindings/*.js" },
        "./bindings/*": "./dist/bindings/*",
      },
    }, null, 2));
    cpSync(join(root, "LICENSE"), join(at, "LICENSE"));
    execFileSync(process.execPath, [join(root, "new.ts"), NAME, "--out", join(at, "template"), "--rev", rev], { stdio: ["ignore", "inherit", "inherit"] });
    const made = execFileSync("npm", ["pack", "--ignore-scripts", "--loglevel", "error", "--pack-destination", at], { cwd: at, encoding: "utf8" }).trim();
    return readFileSync(join(at, made));
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

const contents = (packed: Buffer) => execFileSync("tar", ["-xzOf", "-"], { input: packed, encoding: "utf8", maxBuffer: 1 << 26 });
/** The commit that a packed file names. */
export const revOf = (packed: Buffer) => contents(packed).match(/, rev = "(\w+)"/)?.[1] ?? "";
/** Whether a packed file is what this checkout makes, whatever commit it names. */
export const isOurs = (packed: Buffer) => contents(pack(revOf(packed))) === contents(packed);

/** The newest commit that anybody can get from GitHub, if it has the same crates and SDK as this checkout. */
export function publicCommit(repository = REPOSITORY, checkout = root) {
  const at = mkdtempSync(join(tmpdir(), "flyby-public-"));
  // Without this computer's settings and logins.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  // A tree's id goes by what is in it, so it is the same in our copy of the repository as on GitHub.
  const parts = (cwd: string, commit: string) => ["engine", "stellar", "sdk"].map((part) => git(cwd, "rev-parse", `${commit}:${part}`)).join();
  try {
    if (git(checkout, "status", "--porcelain")) throw new Error("This checkout has changes that are not committed");
    git(at, "init", "-q", "--bare");
    git(at, "fetch", "-q", "--depth", "1", repository, "refs/heads/main");
    if (parts(at, "FETCH_HEAD") !== parts(checkout, "HEAD")) throw new Error(`The newest commit of ${repository} has another engine, stellar or sdk than this checkout`);
    return git(at, "rev-parse", "FETCH_HEAD");
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}
