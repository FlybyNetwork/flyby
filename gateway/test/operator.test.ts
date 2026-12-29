// The operator's command, as far as it goes without a network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

test("a new owner's key is made once, for its owner's eyes, and never printed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-operator-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [new URL("../src/operator-main.ts", import.meta.url).pathname, ...args], { encoding: "utf8", env: { ...process.env, INIT_CWD: dir } });
  const { status, stdout } = run("new-key", "owner.json");
  assert.equal(status, 0);
  const file = join(dir, "owner.json");
  const text = readFileSync(file, "utf8");
  const { owner } = JSON.parse(text);
  assert(stdout.includes(Keypair.fromRawEd25519Seed(Buffer.from(owner, "hex")).publicKey()));
  assert(!stdout.includes(owner));
  assert.equal(statSync(file).mode & 0o077, 0);
  const again = run("new-key", "owner.json");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /is there already/);
  assert.equal(readFileSync(file, "utf8"), text);
  const none = run("pause", "24", "--dir", "nowhere");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /There is no .*nowhere/);
});
