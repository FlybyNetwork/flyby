// Follows /docs/first-app/ word for word in a copy of the repository: makes the app, puts every
// sample where the page says, then builds, tests and typechecks it. Needs what the page needs.
// Usage: npm run check:tutorial [-- --keep]
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { snippets } from "./src/snippets.ts";

const root = join(import.meta.dirname, "..");
const copy = join(root, ".tools/first-app");
const run = (command: string, args: string[], cwd = copy) => execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });

rmSync(copy, { recursive: true, force: true });
mkdirSync(copy, { recursive: true });
const list = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
for (const file of list.split("\0").filter(Boolean)) cpSync(join(root, file), join(copy, file));
// Shares what is already built, so only the new app is compiled.
for (const side of ["engine", "stellar"]) {
  mkdirSync(join(root, side, "target"), { recursive: true });
  symlinkSync(join(root, side, "target"), join(copy, side, "target"));
}
symlinkSync(join(root, ".tools"), join(copy, ".tools"));

run("npm", ["run", "new", "--", "garden"]);
for (const { src, after, instead, code } of snippets(readFileSync(join(root, "site/docs/first-app/index.html"), "utf8"))) {
  if (!src) continue;
  const path = join(copy, src);
  const text = readFileSync(path, "utf8");
  const place = after ?? instead;
  if (place && text.split(place).length !== 2) throw new Error(`${src} does not have this once: ${place}`);
  const put = after ? `${after}\n${code}` : code;
  writeFileSync(path, place ? text.replace(place, () => put) : `${text}${code}\n`);
}
run("npm", ["run", "contracts", "--", "garden"]);
run("npm", ["run", "check"]);
run("cargo", ["test", "-q", "-p", "garden"], join(copy, "engine"));
run("npx", ["vite", "build", "--logLevel", "warn"], join(copy, "apps/garden"));
if (!process.argv.includes("--keep")) rmSync(copy, { recursive: true });
console.log("The tutorial works as written.");
