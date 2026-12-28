// A copy of the repository for a check to change.

import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dirname;

/** Puts it in .tools/<name>. It stays there after a failure, or with --keep. */
export function repositoryCopy(name: string) {
  const copy = join(root, ".tools", name);
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy, { recursive: true });
  const list = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  for (const file of list.split("\0").filter(Boolean)) cpSync(join(root, file), join(copy, file), { recursive: true, verbatimSymlinks: true });
  // Shares what is already built, so only the new app is compiled.
  for (const side of ["engine", "stellar"]) {
    const target = join(root, side, "target");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(copy, side, "target"));
    // By its real path: a library of the engine's remembers where it was built, and this copy will be gone.
    mkdirSync(join(copy, side, ".cargo"), { recursive: true });
    appendFileSync(join(copy, side, ".cargo/config.toml"), `\n[build]\ntarget-dir = ${JSON.stringify(target)}\n`);
  }
  symlinkSync(join(root, ".tools"), join(copy, ".tools"));
  return {
    copy,
    run: (command: string, args: string[], cwd = copy) =>
      execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] }),
    done: () => {
      if (!process.argv.includes("--keep")) rmSync(copy, { recursive: true });
    },
  };
}
