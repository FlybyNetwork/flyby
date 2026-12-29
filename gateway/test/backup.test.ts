// Copies of a session's folder, and which of them may be used. Needs nothing running.

import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { restoreCopy, saveCopy } from "../src/backup.ts";
import { holdFolder } from "../src/node.ts";
import { Payments } from "../src/payments.ts";
import { accountsIn } from "../src/session.ts";
import { save } from "../src/text.ts";

function world(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "flyby-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [dir, copy, back] = ["session", "copy", "back"].map((name) => join(root, name)) as [string, string, string];
  mkdirSync(join(dir, "chain/logs"), { recursive: true });
  save(join(dir, "keys.json"), Object.fromEntries(["owner", "payer", "signer", "engine"].map((name) => [name, randomBytes(32).toString("hex")])));
  save(join(dir, "session.json"), { port: "port", progress: { block: 9n } });
  const [owner, payer] = accountsIn(dir) as [string, string];
  save(join(dir, "numbers.json"), { [owner]: { number: 7n, hashes: [], at: 0 }, [payer]: 3n });
  new Payments(join(dir, "payments-port.db")).close();
  writeFileSync(join(dir, "chain/logs/1"), randomBytes(5000));
  mkdirSync(join(dir, "index-before"));
  writeFileSync(join(dir, "index-before/1"), "spare");
  holdFolder(dir)();
  const used = new Map([[owner, 7n], [payer, 3n]]);
  return { dir, copy, back, owner, payer, used, restore: (from = copy, to = back) => restoreCopy(from, to, async (account) => used.get(account)!) };
}
const read = (...path: string[]) => readFileSync(join(...path)).toString("hex");

test("a lost folder comes back as it was", async (t) => {
  const { dir, copy, back, restore } = world(t);
  await saveCopy(dir, copy);
  const files = ["keys.json", "session.json", "numbers.json", "payments-port.db", "chain/logs/1"];
  const before = files.map((file) => read(dir, file));
  rmSync(dir, { recursive: true });
  assert(Date.now() - (await restore()) < 60_000);
  assert.deepEqual(files.map((file) => read(back, file)), before);
  assert.deepEqual(readdirSync(back).sort(), ["chain", "keys.json", "numbers.json", "payments-port.db", "session.json"]);
  // The copy is still there, and the folder is no longer free.
  await assert.rejects(restore(), /is not empty/);
});

test("a copy is refused once either account sent anything after it", async (t) => {
  const { dir, copy, back, owner, payer, used, restore } = world(t);
  await saveCopy(dir, copy);
  for (const account of [owner, payer]) {
    const before = used.get(account)!;
    used.set(account, before + 1n);
    await assert.rejects(restore(), /too old.*would pay some cash-outs again/);
    assert(!existsSync(back));
    used.set(account, before);
  }
  // A server that is behind says less, which is no reason to refuse.
  used.set(owner, 6n);
  await restore();
});

test("a copy that is damaged, cut short or added to is refused", async (t) => {
  const { dir, copy, back, restore } = world(t);
  await saveCopy(dir, copy);
  const spoil = async (name: string, how: (bad: string) => void, why: RegExp) => {
    const bad = `${copy}-${name}`;
    cpSync(copy, bad, { recursive: true });
    how(bad);
    await assert.rejects(restore(bad), why, name);
    assert(!existsSync(back), name);
  };
  await spoil("changed", (bad) => appendFileSync(join(bad, "chain/logs/1"), "x"), /damaged/);
  await spoil("missing", (bad) => rmSync(join(bad, "chain/logs/1")), /1 is missing/);
  await spoil("added", (bad) => writeFileSync(join(bad, "chain/logs/2"), "x"), /2 was added/);
  await spoil("short", (bad) => rmSync(join(bad, "copied.json")), /no whole copy/);
  // By hand, with its numbers made to fit.
  await spoil("edited", (bad) => writeFileSync(join(bad, "numbers.json"), readFileSync(join(bad, "numbers.json"), "utf8").replace('"7"', '"9"')), /numbers\.json is damaged/);
});

test("only a session that is stopped is copied, and only to a new folder", async (t) => {
  const { dir, copy } = world(t);
  const letGo = holdFolder(dir);
  await assert.rejects(saveCopy(dir, copy), /Another gateway is using/);
  letGo();
  await assert.rejects(saveCopy(dir, join(dir, "copy")), /inside the folder itself/);
  mkdirSync(copy);
  writeFileSync(join(copy, "mine"), "");
  await assert.rejects(saveCopy(dir, copy), /is not empty/);
  assert.deepEqual(readdirSync(copy), ["mine"]);
  rmSync(join(dir, "numbers.json"));
  await assert.rejects(saveCopy(dir, `${copy}2`), /numbers\.json.* is missing/);
});

test("a council member's folder is neither copied nor brought back, as an old one could sign twice", async (t) => {
  const { dir, copy, restore } = world(t);
  await saveCopy(dir, copy);
  for (const where of [dir, copy]) writeFileSync(join(where, "seen.db"), "");
  await assert.rejects(saveCopy(dir, `${copy}2`), /belongs to a member/);
  await assert.rejects(restore(), /seen\.db was added|belongs to a member/);
});
