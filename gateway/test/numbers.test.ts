// Two copies of one session must not both pay. Needs nothing running.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import { Numbers, numbersIn } from "../src/numbers.ts";
import { Payments } from "../src/payments.ts";
import { checkRecords, startSession } from "../src/session.ts";
import { load, save } from "../src/text.ts";

const { SUCCESS, NOT_FOUND } = rpc.Api.GetTransactionStatus;

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  /** What landed, by hash, and since when Stellar remembers. */
  const [landed, stellar] = [new Set<string>(), { since: 0, asked: 0, now: 0, used: new Map<string, bigint>() }];
  const server = {
    getTransaction: async (hash: string) => {
      stellar.asked++;
      return { status: landed.has(hash) ? SUCCESS : NOT_FOUND, ledger: 77, oldestLedgerCloseTime: stellar.since, latestLedgerCloseTime: stellar.now };
    },
    used: async () => stellar.used,
  } as unknown as Parameters<typeof Numbers.open>[3];
  const tx = (source: string, sequence: number, name = `${source}/${sequence}`) =>
    ({ source, sequence: String(sequence), hash: () => Buffer.from(name) }) as unknown as Transaction;
  const land = (...all: Transaction[]) => all.forEach((one) => landed.add(Buffer.from(one.hash()).toString("hex")));
  /** G1 is the owner's, G2 the payer's, and the rest send commits. */
  const open = (used: [string, bigint][], from = dir, takeOver?: bigint) => {
    const [own, channels] = [["G1", "G2"], ["G3", "G4"]].map((names) => new Map(used.filter(([name]) => names.includes(name)))) as [Map<string, bigint>, Map<string, bigint>];
    return Numbers.open(from, own, channels, server, { account: "G1", takeOver });
  };
  return { dir, file: numbersIn(dir).own, stellar, tx, land, open };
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
  const { tx, land, open, dir } = world(t);
  const numbers = open([["G1", 10n], ["G2", 5n]]);
  await numbers.sending(tx("G1", 11));
  land(tx("G1", 11));
  // Something else sent 12.
  await assert.rejects(numbers.sending(tx("G1", 13)), /--take-over 12\b.*Keep the folder/);
  assert.throws(() => open([["G1", 12n]]), /--take-over 12\b.*Keep the folder/);
  assert.throws(() => open([["G1", 12n]], dir, 11n), /--take-over 12\b/);
  const back = open([["G1", 12n]], dir, 12n);
  await back.sending(tx("G1", 13));
  land(tx("G1", 13));
  // The option may stay in a script: it does not cover the next time.
  assert.throws(() => open([["G1", 14n]], dir, 12n), /--take-over 14\b/);
  await open([["G1", 13n]], dir, 12n).sending(tx("G1", 14));
});

test("nobody can take over where another copy has paid", async (t) => {
  const { open, dir } = world(t);
  open([["G1", 10n], ["G2", 5n]]);
  for (const owners of [10n, 11n]) assert.throws(() => open([["G1", owners], ["G2", 6n]], dir, 6n), (e: Error) => /go on with that copy/.test(e.message) && !/take-over|new session/.test(e.message));
});

test("an account that sends commits tells of another copy too, also after a start without it", async (t) => {
  const { tx, land, open } = world(t);
  const numbers = open([["G1", 10n], ["G3", 5n]]);
  await numbers.sending(tx("G3", 6));
  land(tx("G3", 6));
  open([["G1", 10n]]);
  assert.throws(() => open([["G1", 10n], ["G3", 7n]]), /go on with that copy/);
});

/** What a version from before there were accounts for commits leaves of the numbers. */
const goBack = (dir: string, owners: bigint) => save(numbersIn(dir).own, { G1: { number: owners, hashes: [], at: 0 }, G2: load(numbersIn(dir).own).G2 });

test("a session goes back to a version without accounts for commits, and forward again", async (t) => {
  const { tx, land, open, dir } = world(t);
  const made = 9n << 32n;
  // From before them, and up.
  save(numbersIn(dir).own, { G1: 10n, G2: 5n });
  const numbers = open([["G1", 10n], ["G2", 5n], ["G3", made]]);
  await numbers.sending(tx("G3", Number(made + 1n)));
  land(tx("G3", Number(made + 1n)));
  const old = join(dir, "copy");
  mkdirSync(old);
  for (const file of ["numbers.json", "numbers-commits.json"]) cpSync(join(dir, file), join(old, file));
  for (const owners of [11n, 12n]) {
    goBack(dir, owners);
    const again = open([["G1", owners], ["G2", 5n], ["G3", made + 1n]]);
    await again.sending(tx("G3", Number(made + 2n), `${owners}`));
  }
  land(tx("G3", Number(made + 2n), "12"));
  open([["G1", 12n], ["G2", 5n], ["G3", made + 2n]]);
  // A copy from between is old all the same, whichever version ran after it.
  assert.throws(() => open([["G1", 10n], ["G2", 5n], ["G3", made + 2n]], old), /go on with that copy/);
  assert.throws(() => open([["G1", 12n], ["G2", 5n], ["G3", made + 1n]], old), /another copy/);
});

test("once one account tells of another copy, none sends anything more", async (t) => {
  const { tx, open } = world(t);
  const made = 9n << 32n;
  for (const [n, tell] of ([
    (numbers) => numbers.sending(tx("G3", Number(made + 2n))),
    async (numbers) => numbers.add("G4", made + 1n),
    (numbers) => numbers.sending(tx("G2", 7)),
  ] as ((numbers: Numbers) => Promise<void>)[]).entries()) {
    const numbers = open([["G1", 10n], ["G2", 5n], ["G3", made]]);
    await assert.rejects(tell(numbers), /go on with that copy/);
    for (const [account, number] of [["G1", 11], ["G2", 6], ["G3", Number(made + 1n)]] as const) await assert.rejects(numbers.sending(tx(account, number)), /go on with that copy/, `${account} after ${n}`);
  }
});

test("what one account tells of another copy is not forgotten for what another tells", async (t) => {
  const { tx, land, open } = world(t);
  const made = 9n << 32n;
  const owners = (numbers: Numbers) => assert.rejects(numbers.sending(tx("G1", 12)), /another copy|go on with that copy/);
  const channels = (numbers: Numbers) => assert.rejects(numbers.sending(tx("G3", Number(made + 2n))), /go on with that copy/);
  // As when both are on their way at the same moment.
  const both = open([["G1", 10n], ["G2", 5n], ["G3", made]]);
  await Promise.all([channels(both), owners(both)]);
  for (const [account, number] of [["G2", 6], ["G1", 11], ["G3", Number(made + 1n)]] as const) await assert.rejects(both.sending(tx(account, number)), /go on with that copy/, account);

  // One that a slow server may explain comes after one that nothing does.
  const numbers = open([["G1", 10n], ["G2", 5n], ["G3", made], ["G4", made]]);
  await numbers.sending(tx("G4", Number(made + 1n)));
  await channels(numbers);
  land(tx("G4", Number(made + 1n)));
  await assert.rejects(numbers.sending(tx("G2", 6)), /go on with that copy/);
});

test("a folder without the numbers of its accounts for commits says which file it lacks", async (t) => {
  const { tx, land, open, dir } = world(t);
  const made = 9n << 32n;
  const numbers = open([["G1", 10n], ["G2", 5n], ["G3", made]]);
  await numbers.sending(tx("G3", Number(made + 1n)));
  land(tx("G3", Number(made + 1n)));
  rmSync(numbersIn(dir).channels);
  assert.throws(() => open([["G1", 10n], ["G2", 5n], ["G3", made + 1n]]), /numbers-commits\.json is missing.*bring that file along.*go on with that copy/);
});

test("once something else used the owner's account, commits stop and payouts go on", async (t) => {
  const { tx, open } = world(t);
  const made = 9n << 32n;
  const numbers = open([["G1", 10n], ["G2", 5n], ["G3", made]]);
  await assert.rejects(numbers.sending(tx("G1", 12)), /--take-over 11\b/);
  await assert.rejects(numbers.sending(tx("G3", Number(made + 1n))), /--take-over 11\b/);
  await numbers.sending(tx("G2", 6));
});

test("a transaction from the owner's own wallet stops commits until the operator says that it was theirs, and no payout", async (t) => {
  const { tx, land, open, dir, stellar } = world(t);
  const made = 9n << 32n;
  stellar.used = new Map([["G1", 10n], ["G2", 5n], ["G3", made]]);
  const numbers = open([...stellar.used]);
  await numbers.sending(tx("G3", Number(made + 1n)));
  land(tx("G3", Number(made + 1n)));
  // Our own order goes out, and is on Stellar before we hear of it.
  await numbers.sending(tx("G1", 11));
  land(tx("G1", 11));
  stellar.used.set("G1", 11n).set("G3", made + 1n);
  await numbers.sending(tx("G3", Number(made + 2n)));
  land(tx("G3", Number(made + 2n)));
  stellar.used.set("G1", 12n).set("G3", made + 2n);
  await assert.rejects(numbers.sending(tx("G3", Number(made + 3n))), /--take-over 12\b/);
  await numbers.sending(tx("G2", 6));
  await open([...stellar.used], dir, 12n).sending(tx("G3", Number(made + 3n)));
});

test("a copy whose last number another one took sends nothing from any account after a restart", async (t) => {
  const { tx, land, open, stellar } = world(t);
  stellar.now = 2000;
  const made = 9n << 32n;
  const before = open([["G1", 10n], ["G2", 5n], ["G3", made], ["G4", made]]);
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  await before.sending(tx("G4", Number(made + 1n), "ours"));
  const used: [string, bigint][] = [["G1", 10n], ["G2", 5n], ["G3", made], ["G4", made + 1n]];
  t.mock.timers.setTime(2_000_000);
  const { signal } = new AbortController();
  stellar.used = new Map(used);
  const again = open(used);
  // Stellar's clock is past the time that it was valid.
  assert.equal(await again.settled(["G1", "G3", "G4"], signal), 0);
  const refused = assert.rejects(again.sending(tx("G3", Number(made + 1n))), /go on with that copy/);
  const { asked } = stellar;
  while (stellar.asked === asked) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await refused;
  // A server that was behind has it after all.
  land(tx("G4", Number(made + 1n), "ours"));
  await again.sending(tx("G3", Number(made + 1n)));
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
  const { tx, land, open, dir, stellar } = world(t);
  const copy = join(dir, "copy");
  mkdirSync(copy);
  const [one, two] = [open([["G1", 10n]]), open([["G1", 10n]], copy)];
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
  const back = open([["G1", 11n]], copy);
  const still = assert.rejects(back.sending(tx("G1", 12, "two at last")), /another copy/);
  while (stellar.asked < 4) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await still;
});

test("of two copies that take the same number, the one that lost sends nothing from another account either", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { tx, land, open, dir, stellar } = world(t);
  const made = 9n << 32n;
  const used: [string, bigint][] = [["G1", 10n], ["G2", 5n], ["G3", made], ["G4", made]];
  stellar.used = new Map(used);
  const copy = join(dir, "copy");
  mkdirSync(copy);
  const [one, two] = [open(used), open(used, copy)];
  const at = Number(made + 1n);
  await one.sending(tx("G3", at, "one"));
  await two.sending(tx("G3", at, "two"));
  land(tx("G3", at, "one"));
  stellar.used.set("G3", made + 1n);
  const refused = assert.rejects(two.sending(tx("G4", at, "two again")), /go on with that copy/);
  while (stellar.asked < 1) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await refused;
  // Nor is anybody paid, while the other one goes on.
  await assert.rejects(two.sending(tx("G2", 6, "a payout")), /go on with that copy/);
  await one.sending(tx("G4", at, "one again"));
});

test("before each send Stellar is asked about one transaction at most, however many go at once", async (t) => {
  const { tx, land, open, stellar } = world(t);
  const made = 9n << 32n;
  stellar.used = new Map([["G1", 10n], ["G2", 5n], ["G3", made], ["G4", made]]);
  const numbers = open([...stellar.used]);
  let sends = 0;
  for (let i = 0; i < 10; i++) {
    const all = ["G2", "G3", "G4"].map((from) => tx(from, Number(stellar.used.get(from)! + 1n)));
    await Promise.all(all.map((one) => numbers.sending(one)));
    sends += all.length;
    land(...all);
    for (const one of all) stellar.used.set(one.source, BigInt(one.sequence));
  }
  assert(stellar.asked <= sends, `${stellar.asked} for ${sends}`);
});

test("a copy whose last payout lost its number to another one sends nothing after a restart", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { tx, open, stellar } = world(t);
  const made = 9n << 32n;
  const used = (payer: bigint): [string, bigint][] => [["G1", 10n], ["G2", payer], ["G3", made]];
  stellar.used = new Map(used(5n));
  await open(used(5n)).sending(tx("G2", 6, "ours"));
  // The other one's payout has the number.
  stellar.used = new Map(used(6n));
  const back = open(used(6n));
  const refused = assert.rejects(back.sending(tx("G3", Number(made + 1n))), /go on with that copy/);
  while (stellar.asked < 1) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(20_000);
  await refused;
  await assert.rejects(back.sending(tx("G2", 7)), /go on with that copy/);
});

test("of two copies, the one that didn't send first sends nothing, from whichever account the other did", async (t) => {
  const { tx, land, open, dir, stellar } = world(t);
  const made = 9n << 32n;
  const used = (): [string, bigint][] => [["G1", 10n], ...stellar.used];
  stellar.used = new Map([["G2", 5n], ["G3", made], ["G4", made]]);
  const send = async (numbers: Numbers, from: string, name: string) => {
    const one = tx(from, Number(stellar.used.get(from)! + 1n), name);
    await numbers.sending(one);
    land(one);
    stellar.used.set(from, BigInt(one.sequence));
  };
  const original = open(used());
  await send(original, "G3", "first");
  // The payer's too, as a commit of a copy that hasn't paid what the other did is of another history.
  for (const [i, from] of ["G4", "G2"].entries()) {
    const copy = join(dir, `copy${i}`);
    mkdirSync(copy);
    for (const file of ["numbers.json", "numbers-commits.json"]) cpSync(join(dir, file), join(copy, file));
    const other = open(used(), copy);
    await send(original, from, `after ${i}`);
    await assert.rejects(send(other, "G3", "of the copy"), /go on with that copy/);
    await send(original, "G3", `third ${i}`);
  }
  // One of our own that is on its way is no other copy's, whether Stellar has it yet or not.
  await original.sending(tx("G2", 7, "a payout"));
  await send(original, "G4", "beside it");
  land(tx("G2", 7, "a payout"));
  stellar.used.set("G2", 7n);
  await send(original, "G3", "after it");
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
