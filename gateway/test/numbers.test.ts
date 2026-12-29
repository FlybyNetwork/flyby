// Two copies of one session must not both pay. Needs nothing running.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import { Numbers } from "../src/numbers.ts";
import { Payments } from "../src/payments.ts";
import { checkRecords, startSession } from "../src/session.ts";
import { save } from "../src/text.ts";

const { SUCCESS, NOT_FOUND } = rpc.Api.GetTransactionStatus;

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  /** What landed, by hash, and since when Stellar remembers. */
  const [landed, stellar] = [new Set<string>(), { since: 0, asked: 0, now: 0 }];
  const server = {
    getTransaction: async (hash: string) => {
      stellar.asked++;
      return { status: landed.has(hash) ? SUCCESS : NOT_FOUND, ledger: 77, oldestLedgerCloseTime: stellar.since, latestLedgerCloseTime: stellar.now };
    },
  } as unknown as rpc.Server;
  const tx = (source: string, sequence: number, name = `${source}/${sequence}`) =>
    ({ source, sequence: String(sequence), hash: () => Buffer.from(name) }) as unknown as Transaction;
  const land = (...all: Transaction[]) => all.forEach((one) => landed.add(Buffer.from(one.hash()).toString("hex")));
  /** G1 is the owner's. */
  const open = (used: [string, bigint][], file = join(dir, "numbers.json"), takeOver?: bigint) =>
    Numbers.open(file, new Map(used), server, { account: "G1", takeOver });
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

test("an account that sends commits tells of another copy too, also after a start without it", async (t) => {
  const { tx, land, open } = world(t);
  const numbers = open([["G1", 10n], ["G3", 5n]]);
  await numbers.sending(tx("G3", 6));
  land(tx("G3", 6));
  open([["G1", 10n]]);
  assert.throws(() => open([["G1", 10n], ["G3", 7n]]), /go on with that copy/);
});

test("a copy from before an account sent its first commit is old", async (t) => {
  const { open, file } = world(t);
  // A new account's number says when it was made, in the upper half, and how much it sent, in the lower.
  const made = 9n << 32n;
  // Set up with keys that another session had, so that all have sent something.
  save(file, { G1: 10n });
  open([["G1", 10n], ["G2", 5n], ["G3", made + 7n]]);
  assert.throws(() => open([["G1", 10n], ["G2", 5n], ["G3", made + 7n], ["G4", made + 1n]]), /go on with that copy/);
  // Anybody can make an account by sending something to it.
  open([["G1", 10n], ["G2", 5n], ["G3", made + 7n], ["G4", made]]);
});

test("an account can come later, but not one that something else has used", async (t) => {
  const { tx, open } = world(t);
  const numbers = open([["G1", 10n], ["G2", 5n]]);
  numbers.add("G3", 9n << 32n);
  await numbers.sending(tx("G3", Number((9n << 32n) + 1n)));
  // Asked again, by a server that is behind.
  numbers.add("G3", 9n << 32n);
  await numbers.sending(tx("G3", Number((9n << 32n) + 1n), "again"));
  assert.throws(() => numbers.add("G4", (9n << 32n) + 1n), /go on with that copy/);
  assert.throws(() => numbers.add("G3", (9n << 32n) + 2n), /go on with that copy/);
});

test("a start waits until what was sent before it has landed, or can no longer", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { tx, land, open, stellar } = world(t);
  const numbers = open([["G1", 10n], ["G2", 5n], ["G3", 5n]]);
  const { signal } = new AbortController();
  assert.equal(await numbers.settled(["G1", "G2"], signal), 0);
  await numbers.sending(tx("G1", 11));
  await numbers.sending(tx("G3", 6));
  const again = open([["G1", 10n], ["G2", 5n], ["G3", 5n]]);
  let ledger: number | undefined;
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await sleep(1100);
  };
  const wait = (accounts: string[]) => {
    ledger = undefined;
    void again.settled(accounts, signal).then((l) => (ledger = l));
  };
  wait(["G1", "G2"]);
  await pass(5000);
  assert.equal(ledger, undefined);
  land(tx("G1", 11));
  await pass(1000);
  assert.equal(ledger, 77);

  // The other never lands. Stellar says when it is too late for that.
  wait(["G1", "G2", "G3"]);
  await pass(5000);
  assert.equal(ledger, undefined);
  stellar.now = 1_000_000 / 1000 + 61;
  await pass(1000);
  assert.equal(ledger, 77);
  wait(["G3"]);
  await pass(1000);
  assert.equal(ledger, 0);
});

test("of two copies that send at the same moment, the one that lost sends nothing more", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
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
