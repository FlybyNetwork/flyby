import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a project of its own is made whatever contracts are here, and its build names none of them", () => {
  const at = mkdtempSync(join(tmpdir(), "flyby-new-"));
  try {
    execFileSync(process.execPath, [join(import.meta.dirname, "../new.ts"), "tryout", "--out", join(at, "made"), "--rev", "0".repeat(40)], { stdio: "pipe" });
    const build = readFileSync(join(at, "made/contracts/build.sh"), "utf8");
    assert.deepEqual(build.match(/^ +(engine|stellar)=.*$/gm), ['  engine="" apps=$* stellar=""', '  engine=""', '  stellar=""']);
  } finally {
    rmSync(at, { recursive: true });
  }
});
