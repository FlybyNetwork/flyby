// Two copies of one session must not both pay. Needs nothing running.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import { Numbers } from "../src/numbers.ts";
import { Journal } from "../src/journal.ts";
import { Payments } from "../src/payments.ts";
import { checkChain, checkClock, clockFault, clockOff, checkRecords, startSession } from "../src/session.ts";
import { fromText, save, toText } from "../src/text.ts";
import { bothClocks } from "./clocks.ts";

const { SUCCESS, NOT_FOUND } = rpc.Api.GetTransactionStatus;

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  /** What landed, by hash, and since when Stellar remembers. */
  const [landed, stellar] = [new Set<string>(), { since: 0, asked: 0 }];
  const server = {
    getTransaction: async (hash: string) => {
      stellar.asked++;
      return { status: landed.has(hash) ? SUCCESS : NOT_FOUND, oldestLedgerCloseTime: stellar.since };
    },
  } as unknown as rpc.Server;
  const tx = (source: string, sequence: number, name = `${source}/${sequence}`) =>
    ({ source, sequence: String(sequence), hash: () => Buffer.from(name) }) as unknown as Transaction;
  const land = (...all: Transaction[]) => all.forEach((one) => landed.add(Buffer.from(one.hash()).toString("hex")));
  /** G1 is the owner's. */
  const open = (used: [string, bigint][], file = join(dir, "numbers.json"), takeOver?: bigint, now = Date.now()) =>
    Numbers.open(file, new Map(used), server, { account: "G1", takeOver }, now);
  return { file: join(dir, "numbers.json"), stellar, tx, land, open };
}

test("a session whose accounts another copy uses sends nothing more", async (t) => {
  const { tx, land, open } = world(t);
  const numbers = open([["G1", 10n], ["G2", 5n]]);
  await numbers.sending(tx("G1", 11, "lost"));
  // The same number again, after a try that was lost.
  await numbers.sending(tx("G1", 11, "again"));
  land(tx("G1", 11, "again"));
  await numbers.sending(tx("G1", 12));
  await assert.rejects(numbers.sending(tx("G1", 14)), /another copy/);
  await assert.rejects(numbers.sending(tx("G1", 14)), /another copy/);
  await numbers.sending(tx("G2", 6));
  assert.throws(() => open([["G1", 14n]]), /another copy/);
});

test("an operator who used the owner's key goes on from the number they were told, and only from that", async (t) => {
  const { tx, land, open, file } = world(t);
  const numbers = open([["G1", 10n], ["G2", 5n]]);
  await numbers.sending(tx("G1", 11));
  land(tx("G1", 11));
  // Something else sent 12.
  await assert.rejects(numbers.sending(tx("G1", 13)), /--take-over 12\b.*Keep the folder/);
  assert.throws(() => open([["G1", 12n]]), /--take-over 12\b.*Keep the folder/);
  assert.throws(() => open([["G1", 12n]], file, 11n), /--take-over 12\b/);
  const back = open([["G1", 12n]], file, 12n);
  await back.sending(tx("G1", 13));
  land(tx("G1", 13));
  // The option may stay in a script: it does not cover the next time.
  assert.throws(() => open([["G1", 14n]], file, 12n), /--take-over 14\b/);
  await open([["G1", 13n]], file, 12n).sending(tx("G1", 14));
});

test("nobody can take over where another copy has paid", async (t) => {
  const { open, file } = world(t);
  open([["G1", 10n], ["G2", 5n]]);
  for (const owners of [10n, 11n]) assert.throws(() => open([["G1", owners], ["G2", 6n]], file, 6n), (e: Error) => /go on with that copy/.test(e.message) && !/take-over|new session/.test(e.message));
});

test("of two copies that send at the same moment, the one that lost sends nothing more", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  const { tx, land, open, file, stellar } = world(t);
  const [one, two] = [open([["G1", 10n]]), open([["G1", 10n]], `${file}.copy`)];
  await one.sending(tx("G1", 11, "one"));
  await two.sending(tx("G1", 11, "two"));
  land(tx("G1", 11, "one"));
  await one.sending(tx("G1", 12, "one again"));
  const refused = assert.rejects(two.sending(tx("G1", 12, "two again")), /another copy/);
  // Not before a server that is behind had time to hear of it.
  while (stellar.asked < 2) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await refused;
  // Also after a restart.
  const back = open([["G1", 11n]], `${file}.copy`);
  const still = assert.rejects(back.sending(tx("G1", 12, "two at last")), /another copy/);
  while (stellar.asked < 4) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await still;
});

test("a transaction that Stellar has forgotten holds up nothing", async (t) => {
  const { tx, open, stellar } = world(t);
  const numbers = open([["G1", 10n]]);
  await numbers.sending(tx("G1", 11));
  stellar.since = Date.now() / 1000 + 60;
  await numbers.sending(tx("G1", 12));
});

test("nor does one that was sent while the clock ran ahead, after a restart with the right time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const set = bothClocks(t);
  const { tx, open, stellar } = world(t);
  set(86_400_000);
  await open([["G1", 10n]]).sending(tx("G1", 11));
  set(-86_400_000);
  const back = open([["G1", 10n]]);
  stellar.since = Date.now() / 1000 + 60;
  await back.sending(tx("G1", 12));
});

test("a start with a clock that is days behind forgets no payment of another copy", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const set = bothClocks(t);
  const { tx, open, file, stellar } = world(t);
  const now = Date.now();
  stellar.since = now / 1000 - 86_400;
  await open([["G1", 10n]]).sending(tx("G1", 11, "lost"));
  set(-3 * 86_400_000);
  const back = open([["G1", 11n]], file, undefined, now);
  set(3 * 86_400_000);
  const refused = assert.rejects(back.sending(tx("G1", 12)), /another copy/);
  while (stellar.asked < 1) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await refused;
});

test("two of our own that take the same number are both ours", async (t) => {
  const { tx, land, open } = world(t);
  const numbers = open([["G1", 10n]]);
  await numbers.sending(tx("G1", 11));
  land(tx("G1", 11));
  await Promise.all([numbers.sending(tx("G1", 12, "rent")), numbers.sending(tx("G1", 12, "cash-out"))]);
  land(tx("G1", 12, "rent"));
  await numbers.sending(tx("G1", 13));
});

test("a number that could not be written down is written by the next try", async (t) => {
  const { tx, open, file } = world(t);
  const numbers = open([["G1", 10n]]);
  // In the way of the write.
  mkdirSync(`${file}.new`);
  await assert.rejects(numbers.sending(tx("G1", 11)));
  rmdirSync(`${file}.new`);
  await numbers.sending(tx("G1", 11));
  open([["G1", 11n]]);
});

test("the last number of the set-up counts, also if a server is behind it", async (t) => {
  const { tx, open, file } = world(t);
  save(file, { G1: 12n });
  const numbers = open([["G1", 11n], ["G2", 5n]]);
  await numbers.sending(tx("G1", 13));
  await numbers.sending(tx("G2", 6));
});

test("a session whose keys are gone is not opened with new ones", async (t) => {
  const { file } = world(t);
  const dir = dirname(file);
  save(join(dir, "session.json"), {});
  await assert.rejects(startSession({ dir } as Parameters<typeof startSession>[0]), /keys\.json is missing/);
  assert(!existsSync(join(dir, "keys.json")));
});

test("keys that were cut short are told in words, without a piece of them", async (t) => {
  const { file } = world(t);
  const dir = dirname(file);
  const whole = JSON.stringify(Object.fromEntries(["owner", "payer", "signer", "engine"].map((name) => [name, "5e".repeat(32)])));
  for (const cut of ["", whole.slice(0, 40), whole.slice(0, -30), `x${whole}`, "{}"]) {
    writeFileSync(join(dir, "keys.json"), cut);
    await assert.rejects(startSession({ dir } as Parameters<typeof startSession>[0]), (e: Error) => /keys\.json is not complete.*put it back from a copy$/.test(e.message) && !/5e5e/.test(e.message));
    assert.equal(readFileSync(join(dir, "keys.json"), "utf8"), cut);
  }
});

test("a session without its records of money does not start, and any other does", async (t) => {
  const { file } = world(t);
  const dir = dirname(file);
  const seeds = Object.fromEntries(["owner", "payer", "signer", "engine"].map((name, i) => [name, Buffer.alloc(32, i + 1).toString("hex")]));
  const [owner, payer] = [seeds.owner!, seeds.payer!].map((seed) => Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex")).publicKey()) as [string, string];
  const [session, payments] = [join(dir, "session.json"), join(dir, "payments-P1.db")];
  const start = () => startSession({ dir } as Parameters<typeof startSession>[0]);
  const check = () => checkRecords(dir, [owner, payer]);
  save(join(dir, "keys.json"), seeds);
  const all = { [owner]: { number: 5n, hashes: [], at: 0 }, [payer]: { number: 7n, hashes: [], at: 0 } };

  // Before its first start, with an old session's numbers or none.
  check();
  save(file, all);
  check();
  // Stopped while it was set up: nobody was let in, and not all of it is there yet.
  save(session, { port: "P1", isNew: true, progress: { block: 0n } });
  save(file, { [owner]: 5n });
  check();
  rmSync(file);
  check();
  // The same by an older version, which did not say that it is new.
  save(session, { port: "P1", progress: { block: 0n } });
  check();
  // At work, also with numbers as an older version wrote them.
  save(session, { port: "P1", progress: { block: 9n } });
  new Payments(payments).close();
  const journal = join(dir, "journal.db");
  const makeJournal = () => new Journal(journal, "http://127.0.0.1:1").close();
  await makeJournal();
  save(file, all);
  check();
  save(file, { [owner]: 5n, [payer]: 7n });
  check();

  rmSync(payments);
  await assert.rejects(start(), /payments-P1\.db.* is missing.*doesn't start/);
  // A copy that was cut short.
  writeFileSync(payments, "");
  await assert.rejects(start(), /payments-P1\.db.* not complete/);
  rmSync(payments);
  assert(!existsSync(payments) && !existsSync(join(dir, "chain")));
  new Payments(payments).close();
  // Nor one whose blocks nobody could check any more.
  for (const name of ["", "-wal", "-shm"]) rmSync(journal + name, { force: true });
  await assert.rejects(start(), /journal\.db.* is missing.*doesn't start/);
  writeFileSync(journal, "");
  await assert.rejects(start(), /journal\.db.* not complete/);
  assert(!existsSync(join(dir, "chain")));
  rmSync(journal);
  await makeJournal();
  save(file, { [owner]: 5n });
  await assert.rejects(start(), /numbers\.json.* not complete/);
  writeFileSync(file, '{"G');
  await assert.rejects(start(), /numbers\.json.* not complete.*Delete nothing here/);
  rmSync(file);
  await assert.rejects(start(), /numbers\.json.* is missing/);
  assert(!existsSync(file));
  // The payments of another session are not this one's.
  save(file, all);
  save(session, { port: "P2", progress: { block: 9n } });
  await assert.rejects(start(), /payments-P2\.db/);
  writeFileSync(session, "");
  await assert.rejects(start(), /session\.json is not complete.*Delete nothing here/);
  // Without its name a session is no new one, and its numbers stay.
  rmSync(session);
  await assert.rejects(start(), /session\.json is missing, and payments-P1\.db says/);
  assert(existsSync(file) && !existsSync(session));
  // Nor does it get new keys, which would hide that the old ones are gone too.
  rmSync(join(dir, "keys.json"));
  await assert.rejects(start(), /keys\.json is missing/);
  assert(!existsSync(join(dir, "keys.json")));
  // With its payments gone as well, its chain and what it sent still say that it was here.
  rmSync(payments);
  mkdirSync(join(dir, "chain"));
  await assert.rejects(start(), /keys\.json is missing/);
  save(join(dir, "keys.json"), seeds);
  await assert.rejects(start(), /session\.json is missing, and numbers\.json says/);
  assert(existsSync(file));
  // A set-up that was cut short goes on.
  save(file, { [owner]: { number: 5n, hashes: [], at: 0 } });
  check();
  rmSync(file);
  check();
});

test("a session starts only on the chain its files were written beside, however long another one is", async () => {
  /** An engine whose blocks up to `same` are the session's own. */
  const hashed = (text: string) => new Uint8Array(createHash("sha256").update(text).digest());
  const chain = (tip: bigint, same = tip) => ({
    getChainTip: async () => ({ blockHeight: tip }),
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => (blockHeight > tip ? null : { blockHash: hashed(`${blockHeight <= same ? "ours" : "other"} ${blockHeight}`) }),
  }) as never;
  const check = (engine: never, saved: object) => checkChain(engine, saved as never, "data");
  // As it comes back from the file.
  const { progress, last } = fromText(toText({ progress: { block: 101n }, last: { height: 120n, hash: hashed("ours 120") } }));
  await check(chain(121n), { progress, last });
  await check(chain(900n), { progress, last });
  // An older copy, also once it made blocks of its own.
  await assert.rejects(check(chain(119n), { progress, last }), /ends at block 119, .* up to 120: its chain is an older copy/);
  await assert.rejects(check(chain(900n, 90n), { progress, last }), /has another block 120 .* older copy/);
  await assert.rejects(check(chain(900n, 119n), { progress, last }), /another block 120/);
  // As an earlier version wrote it, without its last block.
  await check(chain(100n), { progress });
  await assert.rejects(check(chain(99n), { progress }), /ends at block 99, .* up to 100/);
  await check(chain(5n), { progress: { block: 0n } });
});

test("a session doesn't start while its clock is far ahead, and does while Stellar itself stands still", async (t) => {
  const failed: unknown[] = [];
  /** By the clock of the Stellar server, which goes on without new ledgers. */
  let [date, isUp] = [() => Date.now() - 6 * 3_600_000, true];
  t.mock.method(globalThis, "fetch", async () => (isUp ? new Response("{}", { headers: { date: new Date(date()).toUTCString() } }) : Promise.reject(new Error("down"))));
  const check = (closed: () => number, ms = 0) => checkClock({ serverURL: new URL("http://127.0.0.1:1"), getLatestLedger: async () => ({ closeTime: String(closed()) }) } as never, (e) => failed.push(e), ms);
  const now = () => Math.floor(Date.now() / 1000);
  await check(() => now() - 45);
  assert.deepEqual(failed, []);
  // One that is behind writes nothing that can't be made up for, but nothing is paid with it.
  await check(() => now() + 3600);
  assert.match(String(failed.pop()), /clock is 3(600|599) seconds behind Stellar/);
  await assert.rejects(check(() => now() - 6 * 3600), /clock is 2160\d seconds ahead/);
  // It's put right, or another of Stellar's servers answers.
  let looks = 0;
  await check(() => now() - (++looks > 2 ? 5 : 90), 10_000);
  assert.equal(looks, 3);
  assert.deepEqual(failed, []);
  // Its ledgers are as old, but its server has the same time as we do.
  date = () => Date.now() - 20_000;
  await check(() => now() - 6 * 3600);
  assert.match(String(failed.pop()), /newest ledger is 2160\d seconds old, though/);
  // While a session runs, only that clock is looked at.
  const running = async () => clockFault(await clockOff("http://127.0.0.1:1"));
  assert.equal(await running(), undefined);
  date = () => Date.now() + 90_000;
  assert.match((await running())!, /clock is (89|90) seconds behind Stellar/);
  date = () => Date.now() - 90_000;
  assert.match((await running())!, /clock is 9[01] seconds ahead of the Stellar server/);
  // Nobody can tell.
  isUp = false;
  await assert.rejects(check(() => now() - 6 * 3600), /start again later/);
});
