// Copies of a session's folder, and which of them may be used. Needs nothing running.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { goBack, restoreCopy, saveCopy } from "../src/backup.ts";
import { realClock } from "../src/clock.ts";
import { holdFolder } from "../src/node.ts";
import { Payments } from "../src/payments.ts";
import { accountsIn, channelsIn, checkRecords } from "../src/session.ts";
import { load, save as write, toText } from "../src/text.ts";
import { Waiting } from "../src/waiting.ts";
import { PretendClock } from "./clock.ts";

function world(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "flyby-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [dir, copy, back] = ["session", "copy", "back"].map((name) => join(root, name)) as [string, string, string];
  mkdirSync(join(dir, "chain/logs"), { recursive: true });
  write(join(dir, "keys.json"), Object.fromEntries(["owner", "payer", "signer", "engine"].map((name) => [name, randomBytes(32).toString("hex")])));
  write(join(dir, "session.json"), { port: "port", progress: { block: 9n } });
  const [owner, payer] = accountsIn(dir) as [string, string];
  const channels = channelsIn(dir);
  write(join(dir, "numbers.json"), { [owner]: { number: 7n, hashes: [], at: 0 }, [payer]: 3n });
  new Payments(join(dir, "payments-port.db"), undefined, realClock).close();
  const journal = new DatabaseSync(join(dir, "journal.db"));
  journal.exec("CREATE TABLE signature (call BLOB NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (call, signature)) WITHOUT ROWID");
  journal.close();
  writeFileSync(join(dir, "chain/logs/1"), randomBytes(5000));
  mkdirSync(join(dir, "index-before"));
  writeFileSync(join(dir, "index-before/1"), "spare");
  holdFolder(dir)();
  const used = new Map([[owner, 7n], [payer, 3n]]);
  /** What Stellar has of transactions, by their hashes, and since which ledger. */
  const landed = new Set<string>();
  const since = { ledger: 1 };
  const silent = { is: false };
  const clock = new PretendClock();
  const ledger = {
    used: async (accounts: string[]) => {
      if (silent.is) throw new Error("no answer");
      return new Map([...used].filter(([account]) => accounts.includes(account)));
    },
    getTransaction: async (hash: string) => ({ status: landed.has(hash) ? "SUCCESS" : "NOT_FOUND", oldestLedger: since.ledger, latestLedgerCloseTime: Math.floor(clock.time() / 1000) }) as never,
  };
  return { dir, copy, back, owner, payer, channels, silent, used, landed, since, ledger, clock, save: () => saveCopy(dir, copy, ledger, clock), restore: (from = copy, to = back) => restoreCopy(from, to, ledger) };
}
const read = (...path: string[]) => readFileSync(join(...path)).toString("hex");

test("a lost folder comes back as it was", async (t) => {
  const { dir, copy, back, restore, save } = world(t);
  await save();
  const files = ["keys.json", "session.json", "numbers.json", "payments-port.db", "journal.db", "chain/logs/1"];
  const before = files.map((file) => read(dir, file));
  rmSync(dir, { recursive: true });
  assert(Date.now() - (await restore()) < 60_000);
  assert.deepEqual(files.map((file) => read(back, file)), before);
  assert.deepEqual(readdirSync(back).sort(), ["chain", "journal.db", "keys.json", "numbers.json", "payments-port.db", "session.json"]);
  // The copy is still there, and the folder is no longer free.
  await assert.rejects(restore(), /is not empty/);
});

test("a copy is refused once either account sent anything after it", async (t) => {
  const { dir, copy, back, owner, payer, used, restore, save } = world(t);
  await save();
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

test("a copy is refused once an account that sends commits sent one after it", async (t) => {
  const { dir, copy, back, channels: [known, later], used, landed, silent, save, restore } = world(t);
  const made = 9n << 32n;
  write(join(dir, "numbers-commits.json"), { [known!]: { number: made + 1n, hashes: ["one"], at: Date.now(), ledger: 50 } });
  used.set(known!, made + 1n);
  landed.add("one");
  await save();
  assert((load(join(copy, "copied.json")) as { landed: string[] }).landed.includes(known!));
  for (const [account, number] of [[known!, made + 2n], [later!, made + 1n]] as const) {
    const before = used.get(account);
    used.set(account, number);
    await assert.rejects(restore(), /too old/);
    if (before) used.set(account, before);
    else used.delete(account);
  }
  // Anyone can make an account.
  used.set(later!, made);
  silent.is = true;
  await assert.rejects(restore(), /no answer/);
  assert(!existsSync(back));
  silent.is = false;
  await restore();
});

test("a copy from before there were accounts for commits is refused once one of them sent something", async (t) => {
  const { channels: [first], used, save, restore } = world(t);
  await save();
  used.set(first!, (9n << 32n) + 1n);
  await assert.rejects(restore(), /too old/);
});

test("a copy that is damaged, cut short or added to is refused", async (t) => {
  const { dir, copy, back, restore, save } = world(t);
  await save();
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
  const { dir, copy, save, ledger } = world(t);
  const letGo = holdFolder(dir);
  // While a session runs, its file can name other rows than there are.
  const session = readFileSync(join(dir, "session.json"));
  write(join(dir, "session.json"), { port: "port", progress: { block: 9n, waiting: [1] } });
  await assert.rejects(save(), /Another gateway is using/);
  writeFileSync(join(dir, "session.json"), session);
  letGo();
  await assert.rejects(saveCopy(dir, join(dir, "copy"), ledger), /inside the folder itself/);
  mkdirSync(copy);
  writeFileSync(join(copy, "mine"), "");
  await assert.rejects(save(), /is not empty/);
  assert.deepEqual(readdirSync(copy), ["mine"]);
  rmSync(join(dir, "numbers.json"));
  await assert.rejects(saveCopy(dir, `${copy}2`, ledger), /numbers\.json.* is missing/);
});

test("a folder without the numbers of its accounts for commits is not copied, as no copy of it could start", async (t) => {
  const { dir, copy, channels: [known], used, silent, save } = world(t);
  // Made, but it has sent nothing.
  used.set(known!, 9n << 32n);
  await save();
  rmSync(copy, { recursive: true });
  used.set(known!, (9n << 32n) + 1n);
  await assert.rejects(save(), /numbers-commits\.json is missing.*bring that file along/);
  assert(!existsSync(copy));
  silent.is = true;
  assert.match((await save()).unknown!, /no answer/);
});

test("one question that Stellar doesn't answer takes nothing from what it says of the other accounts", async (t) => {
  const { dir, copy, back, owner, payer, channels, used, landed, since, ledger, clock, save, restore } = world(t);
  const all = [owner, payer, ...channels];
  const lastOf = (account: string) => ({ number: 7n, hashes: [account], at: clock.time(), ledger: 50 });
  write(join(dir, "numbers.json"), { [owner]: lastOf(owner), [payer]: lastOf(payer) });
  write(join(dir, "numbers-commits.json"), Object.fromEntries(channels.map((account) => [account, lastOf(account)])));
  for (const account of all) used.set(account, 7n), landed.add(account);
  const { getTransaction } = ledger;
  let failing = 1;
  ledger.getTransaction = async (hash) => {
    if (hash === payer && failing-- > 0) throw new Error("too many requests");
    return getTransaction(hash);
  };
  const kept = () => (load(join(copy, "copied.json")) as { landed: string[] }).landed.sort();
  assert.equal((await save()).unknown, undefined);
  assert.deepEqual(kept(), [...all].sort());
  rmSync(copy, { recursive: true });
  failing = Infinity;
  const from = clock.now();
  assert.match((await save()).unknown!, /too many requests/);
  assert(clock.now() - from <= 91_000);
  assert.deepEqual(kept(), all.filter((account) => account !== payer).sort());
  // Only that one is asked for again.
  failing = 0;
  landed.clear();
  landed.add(payer);
  since.ledger = 51;
  await restore();
  assert(existsSync(back));
});

test("what is still on its way when a session is copied is waited for, until it has landed or no longer can", async (t) => {
  for (const [which, lands] of [["owner", true], ["owner", false], ["channels", true], ["channels", false]] as const) {
    const { dir, copy, owner, channels, used, landed, since, clock, save, restore } = world(t);
    const out = which === "owner" ? [owner] : channels;
    const lastOf = (account: string) => [account, { number: 7n, hashes: [account], at: clock.time(), ledger: 50 }];
    const file = join(dir, which === "owner" ? "numbers.json" : "numbers-commits.json");
    write(file, { ...(which === "owner" && load(file)), ...Object.fromEntries(out.map(lastOf)) });
    for (const account of out) used.set(account, 6n);
    const from = clock.now();
    // One of them lands.
    const late = out[0]!;
    if (lands) void clock.sleep(20_000).then(() => (used.set(late, 7n), landed.add(late)));
    assert.equal((await save()).unknown, undefined);
    const took = clock.now() - from;
    assert(lands && out.length === 1 ? took < 25_000 : took >= 60_000 && took <= 91_000, `${took}`);
    assert.equal((load(join(copy, "copied.json")) as { landed: string[] }).landed.includes(late), lands);
    // Stellar forgets it.
    landed.clear();
    since.ledger = 51;
    await restore();
  }
});

test("a computer whose clock went ahead while the session ran waits as long for what is on its way", async (t) => {
  const { dir, copy, payer, used, landed, since, ledger, clock, restore } = world(t);
  write(join(dir, "numbers.json"), { ...load(join(dir, "numbers.json")), [payer]: { number: 4n, hashes: ["late"], at: clock.time(), ledger: 50 } });
  void clock.sleep(20_000).then(() => (used.set(payer, 4n), landed.add("late")));
  const ahead = { now: () => clock.now(), time: () => clock.time() + 600_000, sleep: (ms: number, signal?: AbortSignal) => clock.sleep(ms, signal) };
  assert.equal((await saveCopy(dir, copy, ledger, ahead)).unknown, undefined);
  assert((load(join(copy, "copied.json")) as { landed: string[] }).landed.includes(payer));
  landed.clear();
  since.ledger = 51;
  await restore();
});

test("a server that answers but stands still confirms nothing", async (t) => {
  const { dir, copy, payer, used, landed, ledger, clock, save } = world(t);
  const file = join(dir, "numbers.json");
  const session = readFileSync(join(dir, "session.json"), "utf8");
  write(file, { ...load(file), [payer]: { number: 4n, hashes: ["landed"], at: clock.time(), ledger: 50 } });
  const { getTransaction } = ledger;
  const still = Math.floor(clock.time() / 1000) - 5;
  ledger.getTransaction = async () => ({ status: "NOT_FOUND", oldestLedger: 1, latestLedgerCloseTime: still }) as never;
  const from = clock.now();
  assert.match((await save()).unknown!, /hasn't got as far/);
  assert(clock.now() - from <= 91_000);
  await assert.rejects(goBack(dir, ledger, clock), /the newest folder.*hasn't got as far.*Nothing was changed.*--rpc/);
  assert.equal(readFileSync(join(dir, "session.json"), "utf8"), session);
  // Another one has it.
  used.set(payer, 4n);
  landed.add("landed");
  ledger.getTransaction = getTransaction;
  rmSync(copy, { recursive: true });
  assert.equal((await save()).unknown, undefined);
  await goBack(dir, ledger, clock);
});

test("a folder can be made ready for an earlier version by another Stellar server", async (t) => {
  const { dir } = world(t);
  const server = createServer((_, res) => void res.writeHead(503).end()).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const rpc = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, [new URL("../src/operator-main.ts", import.meta.url).pathname, "before-going-back", "--dir", dir, "--rpc", rpc], { stdio: "ignore" });
  t.after(() => child.kill());
  assert.equal(await Promise.race([once(server, "request").then(() => "asked"), once(child, "exit").then(() => "gave up")]), "asked");
});

test("a session goes on from its copy with what waited, and a copy made by hand of two moments starts nothing", async (t) => {
  const { dir, copy, back, ledger, save, restore } = world(t);
  const table = join(dir, "payments-port.db");
  const session = join(dir, "session.json");
  const commit = (delegation: bigint) => ({ app: "a", commits: [{ key: Buffer.from([1]), delegation, number: 1n, state: Buffer.alloc(8), release: false }], actions: [] });
  const waits = [commit(1n), commit(2n)];
  const put = (bundles: typeof waits) => {
    const waiting = new Waiting(table);
    const [text, beside] = waiting.write(load(session), { bundles, offers: [] });
    const over = beside();
    writeFileSync(session, text);
    over();
    waiting.close();
  };
  put(waits);
  await save();
  const early = readFileSync(table);
  await restore();
  const saved = load(join(back, "session.json"));
  const there = new Waiting(join(back, "payments-port.db"));
  assert.deepEqual(there.read(saved.progress).bundles, waits);
  there.close();
  // By hand, while it ran: the table first, and the file after more came in.
  put([...waits, commit(3n)]);
  for (const end of ["-wal", "-shm"]) rmSync(table + end, { force: true });
  writeFileSync(table, early);
  assert.throws(() => checkRecords(dir, accountsIn(dir)), /payments-port\.db has of what waits for Stellar.*doesn't start/);
  await assert.rejects(saveCopy(dir, `${copy}2`, ledger), /of what waits for Stellar/);
  await assert.rejects(goBack(dir, ledger), /of what waits for Stellar/);
});

test("before an earlier version goes on, all that waits is put into the file it reads", async (t) => {
  const { dir, owner, channels: [known], used, silent, ledger, clock } = world(t);
  const back = (at = dir, most?: number) => goBack(at, ledger, clock, most);
  const [table, session] = [join(dir, "payments-port.db"), join(dir, "session.json")];
  const waits = [1n, 2n].map((delegation) => ({ app: "a", commits: [{ key: Buffer.from([1]), delegation, number: 1n, state: Buffer.alloc(8), release: true }], actions: [] }));
  const waiting = new Waiting(table);
  const [text, beside] = waiting.write(load(session), { bundles: waits, offers: [] });
  beside();
  waiting.close();
  writeFileSync(session, text);
  assert.equal(load(session).progress.bundles, undefined);
  const none = join(dir, "none");
  mkdirSync(none);
  await assert.rejects(back(none), /There is no .*none\/session\.json.*--dir/);
  assert.deepEqual(readdirSync(none), []);
  const letGo = holdFolder(dir);
  await assert.rejects(back(), /Another gateway is using/);
  letGo();
  // As one text, what waits has this many characters, and an earlier version can hold only so much.
  const size = waits.reduce((sum, one) => sum + toText(one).length + 1, 0);
  const before = readFileSync(session);
  await assert.rejects(back(dir, size - 1), /what waits for Stellar and for apps is 1 MB, and it can hold 1 MB\. Nothing was changed and nothing is lost/);
  // An earlier version would go on in an old copy, as it looks at two accounts only.
  const made = 9n << 32n;
  write(join(dir, "numbers-commits.json"), { [known!]: { number: made + 1n, hashes: [], at: 0 } });
  const from = clock.now();
  for (const [account, number] of [[known!, made + 2n], [owner, 8n]] as const) {
    const now = used.get(account);
    used.set(account, number);
    await assert.rejects(back(), new RegExp(`the newest folder.*${account} has sent something.*Nothing was changed`));
    used.set(account, now ?? made + 1n);
  }
  assert.equal(clock.now(), from);
  silent.is = true;
  await assert.rejects(back(), /the newest folder.*no answer.*Nothing was changed/);
  silent.is = false;
  assert.deepEqual(readFileSync(session), before);
  for (let again = 0; again < 2; again++) {
    assert.equal(await back(dir, size), 2);
    assert.deepEqual(load(session), { port: "port", progress: { block: 9n, bundles: waits, offers: [] } });
  }
});

test("a council member's folder is neither copied nor brought back, as an old one could sign twice", async (t) => {
  const { dir, copy, restore, save, ledger } = world(t);
  await save();
  for (const where of [dir, copy]) writeFileSync(join(where, "seen.db"), "");
  await assert.rejects(saveCopy(dir, `${copy}2`, ledger), /belongs to a member/);
  await assert.rejects(restore(), /seen\.db was added|belongs to a member/);
});

test("a copy is refused too if someone else took the last number that it knows", async (t) => {
  const { dir, copy, back, owner, payer, used, landed, since, save, restore } = world(t);
  const at = Date.now();
  write(join(dir, "numbers.json"), { [owner]: { number: 7n, hashes: ["first", "second"], at, ledger: 50 }, [payer]: 3n });
  // It was still on its way when the session stopped.
  used.set(owner, 6n);
  await save();
  assert.deepEqual((load(join(copy, "copied.json")) as { landed: string[] }).landed, [payer]);
  await restore();
  rmSync(back, { recursive: true });
  used.set(owner, 7n);
  await assert.rejects(restore(), /too old/);
  since.ledger = 51;
  await assert.rejects(restore(), /Nobody can tell any more.*--rpc/);
  assert(!existsSync(back));
  landed.add("second");
  await restore();
});

test("a copy whose last transactions had landed is good for as long as nothing follows, though Stellar forgets them", async (t) => {
  const { dir, owner, payer, landed, since, save, restore } = world(t);
  const at = Date.now();
  write(join(dir, "numbers.json"), { [owner]: { number: 7n, hashes: ["one"], at, ledger: 50 }, [payer]: 3n });
  landed.add("one");
  await save();
  landed.clear();
  since.ledger = 51;
  await restore();
});

test("a copy is good though one of its accounts has sent nothing for so long that Stellar forgot it", async (t) => {
  for (const quiet of ["owner", "payer", "channel"] as const) {
    const { dir, copy, owner, payer, channels, used, landed, since, save, restore } = world(t);
    const [now, day] = [Date.now(), 86_400_000];
    since.ledger = 45;
    const lastOf = (name: string) => (name === quiet ? { number: 7n, hashes: ["forgotten"], at: now - 8 * day, ledger: 40 } : (landed.add(name), { number: 7n, hashes: [name], at: now - 60_000, ledger: 50 }));
    write(join(dir, "numbers.json"), { [owner]: lastOf("owner"), [payer]: lastOf("payer") });
    write(join(dir, "numbers-commits.json"), Object.fromEntries(channels.map((account, i) => [account, lastOf(i ? `other ${i}` : "channel")])));
    for (const account of [owner, payer, ...channels]) used.set(account, 7n);
    await save();
    const account = { owner, payer, channel: channels[0]! }[quiet];
    used.set(account, 8n);
    await assert.rejects(restore(), /too old/, quiet);
    used.set(account, 7n);
    // Another account sends one after the copy.
    const other = quiet === "payer" ? owner : payer;
    used.set(other, 8n);
    await assert.rejects(restore(), /too old/, quiet);
    used.set(other, 7n);
    await restore();
    assert(existsSync(copy));
  }
});

test("a copy comes back from where nothing can be written, and a failed one leaves no keys behind", async (t) => {
  const { dir, copy, back, save, restore } = world(t);
  await save();
  chmodSync(copy, 0o500);
  await restore();
  assert.deepEqual(readdirSync(join(back, "..")).sort(), ["back", "copy", "session"]);
  rmSync(back, { recursive: true });
  chmodSync(copy, 0o700);
  appendFileSync(join(copy, "chain/logs/1"), "x");
  await assert.rejects(restore(), /damaged/);
  assert.deepEqual(readdirSync(join(dir, "..")).sort(), ["copy", "session"]);
});

test("a session that never let anyone in has nothing to copy, and says so", async (t) => {
  const { dir, owner, save } = world(t);
  write(join(dir, "session.json"), { port: "port", isNew: true, progress: { block: 0n } });
  write(join(dir, "numbers.json"), { [owner]: 7n });
  await assert.rejects(save(), /never let anyone in.*Start a new one/);
});
