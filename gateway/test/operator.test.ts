// The operator's command, as far as it goes without a network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { newSigners } from "../src/stellar.ts";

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

test("other keys that were announced on the hub are known until they're called off, too late or in place", async () => {
  const [old, fresh] = [Buffer.alloc(32, 1), Buffer.alloc(32, 2)];
  const ask = (change: object | undefined, latestLedger = 19_000) => newSigners({
    signer_change: async () => ({ result: change, simulation: { latestLedger } }),
    operator: async () => ({ result: { unwrap: () => ({ signers: [old], threshold: 1 }) } }),
  } as never, 1);
  const change = { from: 20_000, number: 1n, signers: [fresh], threshold: 1 };
  assert.equal(await ask(change), 20_000);
  assert.equal(await ask(change, 30_000), 20_000);
  assert.equal(await ask(change, 123_680), undefined);
  assert.equal(await ask({ ...change, signers: [old] }), undefined);
  assert.equal(await ask({ ...change, signers: [old, fresh], threshold: 1 }), 20_000);
  assert.equal(await ask({ ...change, from: null }), undefined);
  assert.equal(await ask(undefined), undefined);
  const fails = (why: string) => newSigners({ signer_change: async () => ({ get result() { throw new Error(why); } }) } as never, 1);
  assert.equal(await fails('Transaction simulation failed: "HostError: Error(WasmVm, MissingValue)"'), undefined);
  await assert.rejects(fails("Network Error"), /Network Error/);
});
