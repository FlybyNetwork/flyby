// `npm run setup` in a project that the SDK makes: gets the compiler for the contract on the session into .tools/bin, and Rust's part of it.
// The compiler is the one in our build of the engine. If that can't be had or doesn't run here, or with --compile, cargo makes Thruput's own.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUILDS, fetched } from "./build.ts";
import { THRUPUT } from "./version.ts";

const tools = resolve(".tools"), thruput = join(tools, "bin/thruput");
const compiles = process.argv.includes("--compile");
const isRight = (version: string) => version.includes(` ${THRUPUT} `) && !(compiles && version.includes("flyby."));
const say = (file: string) => execFileSync(file, ["--version"], { encoding: "utf8", stdio: "pipe" });

if (spawnSync("cargo", ["--version"]).error) fail("This needs Rust, from https://rustup.rs. Then open a new terminal and run it again.");

if (!isRight(there())) {
  const why = compiles ? "" : await ready().then(() => "", (e) => String(e.stderr || e.message).trim().split("\n")[0]);
  if (why) console.log(`The finished compiler can't be used here (${why}), so cargo builds it. That takes some minutes.`);
  if (compiles || why) {
    const { status } = spawnSync("cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--force", "--root", tools], { stdio: "inherit" });
    if (status !== 0) process.exit(status ?? 1);
  }
}

// rustup fetches the nightly here, but doesn't notice if one that was there before has lost files, nor with its automatic installs off.
const nightly = /^channel = "(.+)"$/m.exec(readFileSync("engine/rust-toolchain.toml", "utf8"))![1];
const { stdout: sysroot } = spawnSync("rustc", ["--print", "sysroot"], { cwd: "engine", encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
if (!sysroot || !existsSync(join(sysroot.trim(), "lib/rustlib/src/rust/library/Cargo.lock"))) {
  fail(`The contracts need Rust's ${nightly} with its rust-src, and that isn't all here. This gets it, and then run npm run setup again:
  rustup toolchain uninstall ${nightly}; rustup toolchain install ${nightly} --component rust-src --target riscv32im-unknown-none-elf`);
}
console.log("Done, and your PATH can stay as it is. Next: npm run contracts");

function there() {
  try {
    return say(thruput);
  } catch {
    return "";
  }
}

async function ready() {
  const build = BUILDS[`${process.platform}-${process.arch}`];
  if (!build) throw new Error("there's none for this system");
  console.log(`Fetching the session's compiler (${build.mb} MB, once). \`npm run setup -- --compile\` builds it instead.`);
  const part = join(tools, "part");
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  try {
    execFileSync("tar", ["-xzf", "-"], { cwd: part, input: await fetched(build), stdio: "pipe" });
    const version = say(join(part, "thruput"));
    if (!isRight(version)) throw new Error(`it's ${version.trim()}`);
    mkdirSync(join(tools, "bin"), { recursive: true });
    renameSync(join(part, "thruput"), thruput);
    for (const file of ["LICENSE", "THIRD-PARTY.txt"]) renameSync(join(part, file), join(tools, file));
  } finally {
    rmSync(part, { recursive: true, force: true });
  }
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
