import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { THRUPUT } from "../src/version.ts";

test("the engine is installed once, and without Rust it says what to do", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [src, bin] = [join(dir, "gateway/src"), join(dir, "bin")];
  for (const one of [src, bin]) mkdirSync(one, { recursive: true });
  for (const name of ["install.ts", "version.ts"]) cpSync(new URL(`../src/${name}`, import.meta.url), join(src, name));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "run.ts"), 'import { installEngine } from "./gateway/src/install.ts"; try { installEngine(console.log, ", or not"); } catch (e) { console.log((e as Error).message); }');
  const run = (FLYBY_ENGINE = "") => spawnSync(process.execPath, ["run.ts"], { cwd: dir, encoding: "utf8", env: { PATH: bin, FLYBY_ENGINE } }).stdout;

  assert.equal(run(), "Install Rust first (https://rustup.rs), or not.\n");
  // It is given `--root .tools` last, and puts the engine there.
  writeFileSync(join(bin, "cargo"), `#!/bin/sh
[ "$1" = --version ] && exit
echo "cargo $1 $2 $4"
for to; do :; done
/bin/mkdir -p "$to/bin"
printf '#!/bin/sh\\necho "thruput ${THRUPUT} (test)"\\n' > "$to/bin/thruput"
/bin/chmod +x "$to/bin/thruput"
`, { mode: 0o755 });
  assert.match(run("elsewhere"), /^FLYBY_ENGINE names .*elsewhere, which has no thruput/);
  assert.equal(run(), `Installing Thruput ${THRUPUT}. This takes a few minutes, once.\ncargo install thruput ${THRUPUT}\n`);
  assert.equal(run(), "");
});
