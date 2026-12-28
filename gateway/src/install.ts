import { execFileSync } from "node:child_process";
import { delimiter, join, resolve } from "node:path";
import { THRUPUT } from "./version.ts";

const root = join(import.meta.dirname, "../..");

/** Installs the engine that fits our contracts in .tools, unless it's there. `instead` is another way for somebody without Rust. */
export function installEngine(say: (text: string) => void, instead = "") {
  const tools = join(root, ".tools");
  const named = process.env.FLYBY_ENGINE && resolve(process.env.FLYBY_ENGINE);
  const env = { ...process.env, PATH: [named, join(tools, "bin"), process.env.PATH].filter(Boolean).join(delimiter) };
  const version = (command: string) => {
    try {
      return execFileSync(command, ["--version"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return undefined;
    }
  };
  if (version("thruput")?.includes(` ${THRUPUT} `)) return;
  if (named) throw new Error(`FLYBY_ENGINE names ${named}, which has no thruput ${THRUPUT}. Build it again from engine-patches, or start without it.`);
  if (version("cargo") === undefined) throw new Error(`Install Rust first (https://rustup.rs)${instead}.`);
  say(`Installing Thruput ${THRUPUT}. This takes a few minutes, once.`);
  execFileSync("cargo", ["install", "thruput", "--version", THRUPUT, "--locked", "--root", tools], { env, cwd: root, stdio: "inherit" });
}
