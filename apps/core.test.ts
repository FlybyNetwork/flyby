import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { coreFiles, kept, SCRIPTS } from "../core.ts";
import * as install from "../gateway/src/install.ts";
import { notesOf } from "../release.ts";

const text = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
// Without what was deleted and not committed yet.
const all = kept().filter((file) => existsSync(new URL(`../${file}`, import.meta.url)));
const about = JSON.parse(text("package.json")) as { version: string };

test("the core's archive has all that its files import, and nothing of another app", () => {
  const files = coreFiles(all);
  for (const file of ["stellar/hub/src/lib.rs", "engine/port/src/lib.rs", "gateway/src/bridge.ts", "gateway/src/witness-main.ts", "gateway/test/roundtrip.test.ts", "sdk/src/index.ts", "apps/starter/src/main.ts", "LICENSE"]) {
    assert(files.includes(file), file);
  }
  assert.deepEqual(files.filter((file) => /^(site|live|apps\/(?!starter)[^/]+)\//.test(file)), []);
});

test("the archive's commands call what is there, and build contracts with the engine that its setup installs", () => {
  const [, called] = /\bit\.(\w+)\(/.exec(SCRIPTS.setup)!;
  assert.equal(typeof install[called as keyof typeof install], "function", called);
  assert.equal(SCRIPTS.contracts, JSON.parse(text("package.json")).scripts.contracts);
  const files = coreFiles(all);
  for (const [file] of Object.values(SCRIPTS).join(" ").matchAll(/(?<=[\s"']|\.\/)\w[\w/-]*\.(?:c?js|ts|sh)\b/g)) assert(files.includes(file), file);
});

test("a file of the core that comes to need an app, the site or the wallets is named", () => {
  for (const needs of ["../../apps/tapline/src/player.ts", "../../site/src/frame.ts", "../../apps/wallet.ts", "../../start.ts"]) {
    const read = (file: string) => text(file) + (file === "gateway/src/main.ts" ? `import { any } from "${needs}";` : "");
    assert.throws(() => coreFiles(all, read), { message: `gateway/src/main.ts needs ${needs.slice(6)}, which the core's archive doesn't have. See core.ts` });
  }
  // Also through a file that comes along.
  const read = (file: string) => text(file) + (file === "apps/ending.ts" ? 'import "./dice/src/dice.ts";' : "");
  assert.throws(() => coreFiles(all, read), /^Error: apps\/ending\.ts needs apps\/dice\/src\/dice\.ts/);
});

test("every version is the same, and the changelog has notes on it", () => {
  assert.equal(JSON.parse(text("sdk/package.json")).version, about.version);
  const { version, packages } = JSON.parse(text("package-lock.json"));
  assert.deepEqual([version, packages[""].version, packages.sdk.version], Array(3).fill(about.version), "package-lock.json: run npm install");
  for (const side of ["engine", "stellar"]) assert.equal(/^version = "(.+)"/m.exec(text(`${side}/Cargo.toml`))![1], about.version, side);
  assert.doesNotMatch(notesOf(about.version), /<|&\w+;|\]\(\//);
  assert.equal(notesOf("1.2.3", '<section id="v1-2-3">\n<h2>1.2.3</h2>\n<p>What&nbsp;is &lt;new&gt;.</p>\n<ul>\n<li><a href="/docs/x/#y"><code>open</code></a> is <a href="https://a.b/">there</a>.</li>\n<li>More.</li>\n</ul>\n</section>\n<section id="old">'),
    "What is <new>.\n\n- [`open`](https://flyby.network/docs/x/#y) is [there](https://a.b/).\n- More.");
  assert.throws(() => notesOf("9.9.9"), /no section on 9\.9\.9/);
});
