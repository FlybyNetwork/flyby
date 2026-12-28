import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hold } from "./hold.ts";

test("a second maker cannot use a file in use, and one after a kill can", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-maker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "local", "maker-1.json");
  const code = `import { hold } from ${JSON.stringify(join(import.meta.dirname, "hold.ts"))}; hold(${JSON.stringify(file)});`;
  const other = (then = "") => execFileSync(process.execPath, ["--input-type=module", "-e", code + then], { stdio: "pipe" });
  assert.throws(() => other("process.kill(process.pid, 'SIGKILL')"), { signal: "SIGKILL" });
  const letGo = hold(file);
  assert.throws(() => other(), /Another maker is running with .*maker-1\.json/);
  hold(join(dir, "mine", "maker-1.json"))();
  letGo();
  other();
});
