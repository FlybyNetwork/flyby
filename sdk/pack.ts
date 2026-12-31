// The SDK as one file that npm installs from an address: compiled, with types, and with a project for `npx` to copy.
// sdk/release.ts makes the one for the site.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MADE } from "../apps/own.ts";
import { FILE, fileOf, isKey, NAME, REPOSITORY, SDK } from "./src/project.ts";

const root = join(import.meta.dirname, "..");

/** Stands for the source of our crates, of which a packed file has only the commit. */
export function cratesOf(checkout: string) {
  const files = ["engine", "stellar"].flatMap((side) => {
    const crates = readdirSync(join(checkout, side)).filter((name) => existsSync(join(checkout, side, name, "Cargo.toml")));
    const inside = crates.flatMap((name) => readdirSync(join(checkout, side, name), { recursive: true, encoding: "utf8" }).map((file) => `${name}/${file}`));
    return ["Cargo.toml", "Cargo.lock", ...inside.filter((file) => /\.(rs|toml)$/.test(file))].map((file) => `${side}/${file}`);
  });
  const hash = createHash("sha256");
  for (const file of files.sort()) hash.update(`${file}\n`).update(readFileSync(join(checkout, file)));
  return hash.digest("hex");
}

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
    // Without the app that /docs/from-soroban/ has its reader make and the template that others copy, as a name that is here is taken. Nor what somebody made here.
    cpSync(join(root, bindings, "stellar"), join(at, "dist/bindings/stellar"), { recursive: true, filter: (path) => !["offer", "board", ...MADE].includes(basename(path)) });
    const { private: _, exports: __, ...about } = JSON.parse(readFileSync(join(root, "sdk/package.json"), "utf8"));
    writeFileSync(join(at, "package.json"), JSON.stringify({
      ...about,
      description: "Sessions for Stellar contracts",
      homepage: "https://flyby.network/docs/",
      repository: { type: "git", url: "git+https://github.com/FlybyNetwork/flyby.git", directory: "sdk" },
      engines: { node: ">=22.18" },
      crates: cratesOf(root),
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
    // Everybody gets this file, and git doesn't show one that it leaves out.
    const key = readdirSync(at, { recursive: true, encoding: "utf8" }).find((file) => isKey(basename(file)));
    if (key) throw new Error(`${key} may hold keys, so nothing was packed. Move it out of this checkout`);
    const made = execFileSync("npm", ["pack", "--ignore-scripts", "--loglevel", "error", "--pack-destination", at], { cwd: at, encoding: "utf8" }).trim();
    return readFileSync(join(at, made));
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

/** The compressed bytes differ from one npm to the next. */
export const contents = (packed: Buffer) => execFileSync("tar", ["-xzOf", "-"], { input: packed, encoding: "utf8", maxBuffer: 1 << 26 });
/** The commit that a packed file names. */
export const revOf = (packed: Buffer) => contents(packed).match(/, rev = "(\w+)"/)?.[1] ?? "";
/** Whether a packed file is what this checkout makes, whatever commit it names. */
export const isOurs = (packed: Buffer) => contents(pack(revOf(packed))) === contents(packed);

/** Puts a packed file in `folder`, as the newest and under its commit's name. If `site` has that one already, it's the very same bytes again, as lock files go by them. */
export async function release(file: Buffer, folder: string, site = SDK) {
  const name = fileOf(revOf(file));
  const stays = join(folder, name);
  const url = site.replace(FILE, name);
  const served = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!served.ok && served.status !== 404) throw new Error(`${url} answers ${served.status}, so nobody knows whether it is there already`);
  const before = [...(served.ok ? [Buffer.from(await served.arrayBuffer())] : []), ...(existsSync(stays) ? [readFileSync(stays)] : [])];
  if (before.some((one) => contents(one) !== contents(file))) throw new Error(`${name} is there with other contents, and projects may use it`);
  mkdirSync(folder, { recursive: true });
  for (const path of [stays, join(folder, FILE)]) {
    // Whole or not at all.
    writeFileSync(`${path}.new`, before[0] ?? file);
    renameSync(`${path}.new`, path);
  }
  return `${stays} and ${FILE} are made${served.ok ? ", and are what the site has" : ""}`;
}

/** What a packed file is made of, with the crates it leads to. */
export const PARTS = ["engine", "stellar", "sdk", "contracts/build.sh", "contracts/sources.sh", "contracts/stellar", "gateway/src/build.ts", "gateway/src/setup.ts", "gateway/src/version.ts", "new.ts", "package.json", "tsconfig.json", "LICENSE", "apps/starter"];

/** The newest commit that anybody can get from GitHub, if it has all of that as this checkout has it. */
export function publicCommit(repository = REPOSITORY, checkout = root) {
  const at = mkdtempSync(join(tmpdir(), "flyby-public-"));
  // Without this computer's settings and logins.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  // Lines with ids that go by the contents, so they are the same in our copy of the repository as on GitHub. The apps share the files right in apps/.
  const parts = (cwd: string, commit: string) =>
    [git(cwd, "ls-tree", commit, "--", ...PARTS), ...git(cwd, "ls-tree", commit, "apps/").split("\n").filter((line) => line.includes(" blob "))].join("\n");
  try {
    if (git(checkout, "status", "--porcelain")) throw new Error("This checkout has changes that are not committed");
    git(at, "init", "-q", "--bare");
    git(at, "fetch", "-q", "--depth", "1", repository, "refs/heads/main");
    if (parts(at, "FETCH_HEAD") !== parts(checkout, "HEAD")) throw new Error(`The newest commit of ${repository} differs from this checkout in what the SDK's file is made of`);
    return git(at, "rev-parse", "FETCH_HEAD");
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}
