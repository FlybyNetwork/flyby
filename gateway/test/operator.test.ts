// The operator's command, as far as it goes without a network.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { Keypair, SorobanDataBuilder, StrKey } from "@stellar/stellar-sdk";
import { NETWORKS, openHub } from "@flyby/sdk";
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

test("the hub is never told to take a token in that the session doesn't know, but may be told to stop", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-operator-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const [hub, xlm, other] = [1, 2, 3].map((n) => StrKey.encodeContract(Buffer.alloc(32, n)));
  writeFileSync(join(dir, "session.json"), JSON.stringify({ hub, operator: 1, tokens: [{ symbol: "XLM", stellar: xlm }] }));
  // Nobody answers there, so whatever isn't refused before fails for that.
  const say = (what: string, given: string) => spawnSync(process.execPath, [new URL("../src/operator-main.ts", import.meta.url).pathname, what, given, "--dir", dir, "--rpc", "http://127.0.0.1:9", "--network", "local"], { encoding: "utf8" }).stderr;
  for (const wrong of [`${other}=5`, "EUR=5", `${other}=1`]) assert.match(say("cap", wrong), /This session has no /, wrong);
  for (const right of ["XLM=5", "XLM=0", `${xlm}=5`]) assert.doesNotMatch(say("cap", right), /This session has no /, right);
  // It goes on, as far as the missing key.
  assert.match(say("cap", `${other}=0`), /This session has no token \w+, so a limit of 0 stops none of its deposits\n[^]*keys\.json/);
  // The token that was meant would have no limit a day.
  for (const wrong of [`${other}=5`, `${other}=0`]) assert.match(say("limit", wrong), /This session has no /, wrong);
  assert.doesNotMatch(say("limit", `${xlm}=0`), /This session has no /);
});

test("away from the session's folder a limit for a token that the hub knows nothing of isn't refused, but said to be unchecked", async (t) => {
  const [hub, token] = [1, 2].map((n) => StrKey.encodeContract(Buffer.alloc(32, n)));
  let pool = { cap: 0n, deposited: 0n }, isDown = false;
  const stellar = createServer(async (request, answer) => {
    const { id, method } = JSON.parse(await text(request));
    if (isDown) return answer.writeHead(503).end();
    const { spec } = openHub(NETWORKS.local, hub!);
    const type = spec.getFunc("pool").outputs[0]!;
    const xdr = spec.nativeToScVal({ paid: 0n, ...pool }, type).toXdr("base64");
    answer.end(JSON.stringify({ jsonrpc: "2.0", id, ...(method === "simulateTransaction" ? { result: { latestLedger: 1, minResourceFee: "1", transactionData: new SorobanDataBuilder().build().toXdr("base64"), events: [], results: [{ auth: [], xdr }] } } : { error: { code: 1, message: "no more" } }) }));
  }).listen(0, "127.0.0.1");
  await once(stellar, "listening");
  t.after(() => stellar.close());
  const cap = async (most: number) => {
    const command = spawn(process.execPath, [new URL("../src/operator-main.ts", import.meta.url).pathname, "cap", `${token}=${most}`, "--hub", hub!, "--operator", "3", "--dir", join(tmpdir(), "flyby-nowhere"), "--rpc", `http://127.0.0.1:${(stellar.address() as AddressInfo).port}`, "--network", "local"]);
    return text(command.stderr);
  };
  const goesOn = /keys\.json/;
  const unchecked = await cap(5);
  assert.match(unchecked, /can't be checked from here/);
  assert.match(unchecked, goesOn);
  const shut = await cap(0);
  assert.match(shut, /can't be checked from here, only in its folder\. If it hasn't, a limit of 0 stops none/);
  assert.match(shut, goesOn);
  for (pool of [{ cap: 1n, deposited: 0n }, { cap: 0n, deposited: 1n }]) {
    const known = await cap(5);
    assert.doesNotMatch(known, /can't be checked/);
    assert.match(known, goesOn);
  }
  isDown = true;
  const unread = await cap(5);
  assert.match(unread, /^Couldn't ask the hub whether the session has the token \w+\. Whatever is deposited/m);
  assert.match(unread, goesOn);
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
