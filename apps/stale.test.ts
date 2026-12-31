import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { isStale } from "./stale.ts";

const noGit = spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0 && "git is not here";
test("a contract is stale once its source is another than the one that was built", { skip: noGit }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "stale-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const root = pathToFileURL(`${dir}/`);
  for (const side of ["contract", "stellar"]) {
    mkdirSync(join(dir, "apps/garden", side, "src"), { recursive: true });
    writeFileSync(join(dir, "apps/garden", side, "src/lib.rs"), side);
  }
  mkdirSync(join(dir, "contracts"));
  cpSync(new URL("../contracts/sources.sh", import.meta.url), join(dir, "contracts/sources.sh"));
  writeFileSync(join(dir, "contracts/sources.txt"), "");
  assert.equal(isStale(root, "garden"), false, "without git nobody knows");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  assert.equal(isStale(root, "garden"), true, "never built");
  writeFileSync(join(dir, "contracts/sources.txt"), execFileSync("sh", ["contracts/sources.sh", "apps/garden/contract", "apps/garden/stellar"], { cwd: dir }));
  assert.equal(isStale(root, "garden"), false);
  appendFileSync(join(dir, "apps/garden/contract/src/lib.rs"), "!");
  assert.equal(isStale(root, "garden"), true);
});

test("none of the apps here is", () => {
  for (const name of ["dice", "auction", "predict", "budget", "stream", "board", "roulette", "coinflip"]) assert.equal(isStale(new URL("..", import.meta.url), name), false, name);
});
