import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toBase58 } from "@thruputchain/client";
import { tellBots } from "../../apps/saved.ts";
import { type Call, Callers, listedIn } from "../src/callers.ts";

const HOUR = 3_600_000, MINUTE = 60_000;
const some = () => new Uint8Array(randomBytes(32)) as Call["account"];
const call = (account: Call["account"]): Call => ({ account, hash: some(), tx: { invocation: {} as Call["tx"]["invocation"] } });
const counts = (callers: Callers, now: number) => {
  const { ours, bots, others } = callers.told(now);
  return [ours, bots, others].map(({ calls, accounts }) => [calls, accounts]);
};

test("a call counts for who the list says, also if the list comes later, and a call that is sent again counts once", () => {
  const callers = new Callers(), now = Date.now();
  const [maker, bot, person, test] = [some(), some(), some(), some()];
  callers.list({ ours: [], bots: [toBase58(bot)] });
  callers.heard(call(maker), true, now);
  callers.heard(call(bot), true, now);
  callers.heard(call(test), false, now);
  const twice = call(person);
  for (const again of [twice, twice, call(person)]) callers.heard(again, false, now);
  assert.deepEqual(counts(callers, now), [[1, 1], [1, 1], [3, 2]]);
  // Whoever passes on what somebody else has sent isn't its caller.
  callers.heard(twice, true, now);
  assert.deepEqual(counts(callers, now), [[1, 1], [1, 1], [3, 2]]);
  callers.list({ ours: [toBase58(test)], bots: [toBase58(bot)] });
  assert.deepEqual(counts(callers, now), [[2, 2], [1, 1], [2, 1]]);
  assert.deepEqual([...new Set(callers.told(now).others.newest.map((one) => one.account))], [toBase58(person)]);
  assert.deepEqual(callers.accounts(now), { ours: [toBase58(test), toBase58(maker)], bots: [toBase58(bot)] });
});

test("with an engine that tells of its blocks only what is in one counts, once, and with the contracts it went to", () => {
  const callers = new Callers(), now = Date.now(), [sent, refused] = [call(some()), call(some())];
  let tells = true, skipped = 0;
  callers.tells = () => tells;
  for (const one of [sent, refused, sent]) callers.heard(one, false, now);
  assert.deepEqual(counts(callers, now), [[0, 0], [0, 0], [0, 0]]);
  // It tells of calls that came by another way, too.
  for (let i = 0; i < 2; i++) callers.ran(["no hash", ...[sent.hash, some()].map((hash) => toBase58(hash))], () => skipped++, now);
  assert.equal(skipped, 2);
  callers.heard(sent, false, now);
  assert.deepEqual(counts(callers, now + 1000), [[0, 0], [0, 0], [1, 1]]);
  assert.deepEqual(callers.told(now + 1000).others.newest.map((one) => one.tx), [toBase58(sent.hash)]);
  tells = false;
  callers.heard(call(some()), false, now);
  assert.deepEqual(counts(callers, now + 2000)[2], [2, 2]);
});

test("a program of ours is never taken for somebody else while one of its calls still counts", () => {
  const callers = new Callers(), start = Math.ceil(Date.now() / HOUR) * HOUR, maker = some();
  callers.heard(call(maker), true, start);
  for (let at = start; at < start + 3 * HOUR; at += MINUTE) assert.deepEqual(counts(callers, at)[2], [0, 0]);
  assert.deepEqual(counts(callers, start + 3 * HOUR), [[0, 0], [0, 0], [0, 0]]);
  assert.deepEqual(callers.told(start + 3 * HOUR).ours.newest, []);
});

test("with more accounts than are counted apart, every call still counts, and ours are not mixed in", () => {
  const callers = new Callers(), now = Date.now(), maker = some();
  for (let i = 0; i < 20_010; i++) callers.heard(call(some()), false, now);
  callers.heard(call(maker), true, now);
  assert.deepEqual(counts(callers, now), [[1, 1], [0, 0], [20_010, 20_001]]);
});

test("the list is what the apps and the operator put in the folder, and a wrong file is refused whole", async () => {
  const root = mkdtempSync(join(tmpdir(), "flyby-"));
  const folder = join(root, "testnet", "accounts");
  assert.deepEqual(await listedIn(folder), { ours: [], bots: [] });
  const [bot, test] = [toBase58(some()), toBase58(some())];
  // A session that is elsewhere has no folder here.
  tellBots("data/testnet", "roulette", [bot], root + "/");
  assert.deepEqual(await listedIn(folder), { ours: [], bots: [] });
  mkdirSync(join(root, "testnet"));
  tellBots("data/testnet", "roulette", [bot], root + "/");
  writeFileSync(join(folder, "tests.json"), JSON.stringify({ ours: [test] }));
  assert.deepEqual(await listedIn(folder), { ours: [test], bots: [bot] });
  writeFileSync(join(folder, "wrong.json"), JSON.stringify({ ours: ["not an account"] }));
  await assert.rejects(listedIn(folder), /wrong\.json/);
});
