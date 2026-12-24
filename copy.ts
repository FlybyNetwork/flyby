// A copy of the repository for a check to change.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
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
    mkdirSync(join(root, side, "target"), { recursive: true });
    symlinkSync(join(root, side, "target"), join(copy, side, "target"));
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
