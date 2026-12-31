// `npm run setup` in a project that the SDK makes: gets the compiler for the contract on the session into .tools/bin, and Rust's part of it.
// The compiler is the one in our build of the engine. If that can't be had or doesn't run here, or with --compile, cargo makes Thruput's own.

import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { ask, BUILDS, fetched, saysOf, system, versionOf } from "./build.ts";
import { THRUPUT } from "./version.ts";

const tools = resolve(".tools"), thruput = join(tools, "bin/thruput");
const compiles = process.argv.includes("--compile");
const isRight = (version: string) => version.includes(` ${THRUPUT} `) && !(compiles && version.includes("flyby."));
const stuck: string[] = [];

// Its handlers stay to the end, and nothing long blocks this program, so a stop is always heard.
let onStop = (): void => process.exit(1);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) process.on(signal, () => onStop());

if (spawnSync("cargo", ["--version"]).error) fail("This needs Rust, from https://rustup.rs. Then open a new terminal and run it again.");

if (!isRight(await saysOf(thruput, []))) {
  const why = compiles ? undefined : await ready().catch((e: Error) => e.message.trim().split("\n")[0]);
  if (why !== undefined) console.log(`The finished compiler can't be used here (${why}), so cargo builds it. That takes some minutes.`);
  if (compiles || why !== undefined) {
    const status = await inPart(async (part, signal) => {
      // All that it writes goes there, or a stop would leave its build behind.
      const { status } = await go("cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--root", part, "--target-dir", join(part, "target")], { stdio: "inherit" }, signal);
      if (existsSync(join(part, "bin/thruput"))) renameSync(join(part, "bin/thruput"), thruput);
      return status;
    });
    if (status !== 0) process.exit(status ?? 1);
  }
  if (!isRight(await saysOf(thruput, stuck))) fail(`The compiler isn't ready${stuck.map((why) => `: ${why}`).join("")}. Run npm run setup again.`);
}

// rustup fetches the nightly here, but doesn't notice if one that was there before has lost files, nor with its automatic installs off.
const nightly = /^channel = "(.+)"$/m.exec(readFileSync("engine/rust-toolchain.toml", "utf8"))![1];
const { said: sysroot } = await go("rustc", ["--print", "sysroot"], { cwd: "engine", stdio: ["ignore", "pipe", "inherit"] });
if (!sysroot || !existsSync(join(sysroot.trim(), "lib/rustlib/src/rust/library/Cargo.lock"))) {
  fail(`The contracts need Rust's ${nightly} with its rust-src, and that isn't all here. This gets it, and then run npm run setup again:
  rustup toolchain uninstall ${nightly}; rustup toolchain install ${nightly} --component rust-src --target riscv32im-unknown-none-elf`);
}
console.log("Done, and your PATH can stay as it is. Next: npm run contracts");

async function ready() {
  const build = BUILDS[system()];
  if (!build) throw new Error("there's none for this system");
  console.log(`Fetching the session's compiler (${build.mb} MB, once). \`npm run setup -- --compile\` builds it instead.`);
  await inPart(async (part, signal) => {
    await ask("tar", ["-xzf", "-"], { cwd: part, input: await fetched(build, { signal }), signal });
    const version = await versionOf(join(part, "thruput"), undefined, signal).catch((e: Error) => {
      throw new Error(e.message.replaceAll(`${part}/`, ""));
    });
    if (!isRight(version)) throw new Error(`it's ${version.trim()}`);
    renameSync(join(part, "thruput"), thruput);
    for (const file of ["LICENSE", "THIRD-PARTY.txt"]) renameSync(join(part, file), join(tools, file));
  });
}

/** Does `work` in a folder of its own, as another setup may be at work, and clears it, also after a stop. */
async function inPart<T>(work: (part: string, signal: AbortSignal) => Promise<T>) {
  mkdirSync(join(tools, "bin"), { recursive: true });
  const part = mkdtempSync(join(tools, "part-"));
  const stop = new AbortController(), { signal } = stop;
  onStop = () => stop.abort();
  try {
    return await work(part, signal);
  } finally {
    try {
      rmSync(part, { recursive: true, force: true, maxRetries: 5 });
    } catch (e) {
      console.error(`${part} can go: ${(e as Error).message}`);
    }
    if (signal.aborted) process.exit(1);
    onStop = () => process.exit(1);
  }
}

/** Runs a command that shows what it does. It ends with this program or a stop, and all that it started with it. */
async function go(command: string, args: string[], options: SpawnOptions, signal?: AbortSignal) {
  const child = spawn(command, args, { ...options, detached: true });
  const end = () => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch { /* It has ended. */ }
  };
  process.once("exit", end);
  signal?.addEventListener("abort", end);
  const said = child.stdout ? text(child.stdout) : "";
  const status: number | null = await once(child, "close").then(([code]) => code, () => 1);
  process.off("exit", end);
  return { said: await said, status };
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}
