// Two copies of one session must not both pay. Needs nothing running.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import { realClock } from "../src/clock.ts";
import { Numbers, numbersIn } from "../src/numbers.ts";
import { Journal } from "../src/journal.ts";
import { Payments } from "../src/payments.ts";
import { checkChain, checkClock, clockFault, clockOff, checkRecords, neededFrom, startSession } from "../src/session.ts";
import { fromText, load, save, toText } from "../src/text.ts";
import { bothClocks } from "./clocks.ts";
import { signedCall } from "./signed.ts";

const { SUCCESS, NOT_FOUND } = rpc.Api.GetTransactionStatus;

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  /** What landed, by hash, the ledger that Stellar is at, and the oldest that it remembers. */
  const [landed, stellar] = [new Set<string>(), { ledger: 70, oldest: 1, asked: 0, now: 0, used: new Map<string, bigint>() }];
  const server = {
    getTransaction: async (hash: string) => {
      stellar.asked++;
      return { status: landed.has(hash) ? SUCCESS : NOT_FOUND, ledger: 77, oldestLedger: stellar.oldest, latestLedgerCloseTime: stellar.now };
    },
    used: async () => ({ numbers: stellar.used, ledger: stellar.ledger }),
  } as unknown as Parameters<typeof Numbers.open>[3];
  const tx = (source: string, sequence: number, name = `${source}/${sequence}`) =>
    ({ source, sequence: String(sequence), hash: () => Buffer.from(name) }) as unknown as Transaction;
  const land = (...all: Transaction[]) => all.forEach((one) => landed.add(Buffer.from(one.hash()).toString("hex")));
  const forget = (one: Transaction) => landed.delete(Buffer.from(one.hash()).toString("hex"));
  /** G1 is the owner's, G2 the payer's, and the rest send commits. */
  const open = (used: [string, bigint][], from = dir, takeOver?: bigint) => {
    const [own, channels] = [["G1", "G2"], ["G3", "G4"]].map((names) => new Map(used.filter(([name]) => names.includes(name)))) as [Map<string, bigint>, Map<string, bigint>];
    return Numbers.open(from, own, channels, server, { account: "G1", takeOver }, realClock);
  };
  return { dir, file: numbersIn(dir).own, stellar, tx, land, forget, open };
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
  bothClocks(t);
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

test("a start waits for 90 seconds at most, though the clock was two days ahead before and Stellar's says no end", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000_000 });
  const set = bothClocks(t);
  const { tx, open } = world(t);
  set(2 * 86_400_000);
  await open([["G1", 10n]]).sending(tx("G1", 11));
  set(-2 * 86_400_000);
  let ledger: number | undefined;
  void open([["G1", 10n]]).settled(["G1"], new AbortController().signal).then((l) => (ledger = l));
  t.mock.timers.tick(89_000);
  await sleep(1100);
  assert.equal(ledger, undefined);
  t.mock.timers.tick(2000);
  await sleep(1100);
  assert.equal(ledger, 0);
});

test("of two copies that send at the same moment, the one that lost sends nothing more", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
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
  bothClocks(t);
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

for (const [most, seeds] of [[14_000, 4], [40_000, 4]] as const) test(`what a session sent is never taken for another copy's, with servers up to ${most / 1000} s behind and a clock that keeps jumping back`, async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000_000 });
  // The mocked wait reaches a named import only so.
  syncBuiltinESMExports();
  t.after(() => (t.mock.timers.reset(), syncBuiltinESMExports()));
  const set = bothClocks(t);
  let stops = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    let state = seed;
    const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
    const { dir, tx } = world(t);
    const start = performance.now();
    const names = ["G1", "G2", "G3", "G4"];
    const actual = new Map(names.map((name) => [name, 0n]));
    const landed: { source: string; number: bigint; hash: string; at: number }[] = [];
    let coming: typeof landed = [];
    /** The two questions go to two servers, each behind by as much as it likes for half a minute. */
    let behind = [0, 0];
    const seen = (server: 0 | 1) => {
      const upTo = performance.now() - behind[server]!;
      return { ledger: 70 + Math.floor((upTo - start) / 5000), all: landed.filter(({ at }) => at <= upTo) };
    };
    const used = () => {
      const { ledger, all } = seen(0);
      return { ledger, numbers: new Map(names.map((name) => [name, all.findLast(({ source }) => source === name)?.number ?? 0n])) };
    };
    const server = {
      used: async () => used(),
      getTransaction: async (hash: string) => ({ status: seen(1).all.some((one) => one.hash === hash) ? SUCCESS : NOT_FOUND, oldestLedger: 1 }),
    } as unknown as Parameters<typeof Numbers.open>[3];
    const pass = (ms: number) => {
      for (let left = ms; left > 0; left -= 1000) {
        t.mock.timers.tick(1000);
        // Fast in between, and set right every 32 seconds.
        const isNew = !(Math.floor((performance.now() - start) / 1000) % 32);
        set(isNew ? -527 : 17);
        if (isNew) behind = [random() < 0.7 ? 0 : random() * most, random() * most];
        const now = performance.now();
        for (const one of coming.filter(({ at }) => at <= now).sort((a, b) => a.at - b.at)) {
          if (one.number !== actual.get(one.source)! + 1n) continue;
          actual.set(one.source, one.number);
          landed.push({ ...one, at: now });
        }
        coming = coming.filter(({ at }) => at > now);
      }
    };
    const open = () => {
      const { numbers } = used();
      const of = (...some: string[]) => new Map(some.map((name) => [name, numbers.get(name)!]));
      return Numbers.open(dir, of("G1", "G2"), of("G3", "G4"), server, { account: "G1" }, realClock);
    };
    let numbers = open();
    const send = async (source: string, name: string) => {
      const one = tx(source, Number(used().numbers.get(source)! + 1n), name);
      let isOver = false;
      const sent = numbers.sending(one).finally(() => (isOver = true));
      sent.catch(() => {});
      while (!isOver) {
        for (let i = 0; i < 20 && !isOver; i++) await new Promise((done) => setImmediate(done));
        if (!isOver) pass(1000);
      }
      await sent;
      // Some never land, and some long after nobody waits for an answer any more.
      if (random() < 0.8) coming.push({ source, number: BigInt(one.sequence), hash: Buffer.from(name).toString("hex"), at: performance.now() + (random() < 0.8 ? 5000 : 30_000) * random() });
    };
    for (let i = 0; i < 40; i++) {
      await send(names[Math.floor(random() * 4)]!, `${seed}/${i}`).catch((e) => {
        if (most < 15_000) throw e;
        stops++;
      });
      pass(random() * 8000);
      if (random() < 0.05) numbers = open();
    }
    // Once the servers have caught up it goes on by itself, whatever it took for another copy's meanwhile.
    for (const name of names) {
      pass(80_000);
      await send(name, `${seed}/last ${name}`);
    }
    assert(landed.length > 15, `${landed.length} landed`);
  }
  assert.equal(stops > 0, most > 15_000, `${stops} sends waited for a server`);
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
  bothClocks(t);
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
  stellar.oldest = 71;
  await numbers.sending(tx("G1", 12));
});

for (const isRestarted of [false, true]) test(`nor does one from while the clock was two days ahead, eight quiet days later${isRestarted ? " and after a restart" : ""}`, async (t) => {
  const day = 86_400_000;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const set = bothClocks(t);
  const { tx, land, forget, open, stellar } = world(t);
  const made = 9n << 32n;
  stellar.used = new Map([["G1", 10n], ["G2", 5n], ["G3", made]]);
  let numbers = open([...stellar.used]);
  set(2 * day);
  await numbers.sending(tx("G3", Number(made + 1n)));
  land(tx("G3", Number(made + 1n)));
  stellar.used.set("G3", made + 1n);
  set(-2 * day);
  t.mock.timers.tick(8 * day);
  // Stellar keeps seven days.
  forget(tx("G3", Number(made + 1n)));
  [stellar.ledger, stellar.oldest] = [70 + 8 * 17_280, 70 + 17_280];
  if (isRestarted) numbers = open([...stellar.used]);
  await numbers.sending(tx("G3", Number(made + 2n)));
  await numbers.sending(tx("G2", 6));
});

test("a file from before the ledger was kept counts as ours if its number fits, and not if another one follows", async (t) => {
  const { tx, open, dir, stellar } = world(t);
  const made = 9n << 32n;
  const used = (last: bigint): [string, bigint][] => [["G1", 10n], ["G2", 5n], ["G3", last]];
  open(used(made));
  save(numbersIn(dir).channels, { G3: { number: made + 1n, hashes: ["one"], at: Date.now() } });
  stellar.used = new Map(used(made + 1n));
  await open(used(made + 1n)).sending(tx("G3", Number(made + 2n)));
  assert.throws(() => open(used(made + 3n)), /go on with that copy/);
});

test("a start with a clock that is days behind forgets no payment of another copy", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const set = bothClocks(t);
  const { tx, open, dir, stellar } = world(t);
  await open([["G1", 10n]]).sending(tx("G1", 11, "lost"));
  set(-3 * 86_400_000);
  const back = open([["G1", 11n]], dir);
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

test("one that comes late with a number that was passed long ago doesn't bring the account back to it", async (t) => {
  const { tx, land, open } = world(t);
  const numbers = open([["G1", 10n]]);
  await numbers.sending(tx("G1", 11));
  land(tx("G1", 11));
  await numbers.sending(tx("G1", 12));
  await numbers.sending(tx("G1", 11, "late"));
  land(tx("G1", 12));
  await numbers.sending(tx("G1", 13));
  open([["G1", 12n]]);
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
  new Payments(payments, undefined, realClock).close();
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
  new Payments(payments, undefined, realClock).close();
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

/** A session's folder at work, and what its gateway does to the files that are compared. */
async function atWork(t: TestContext) {
  const { dir } = world(t);
  const seeds = Object.fromEntries(["owner", "payer", "signer", "engine"].map((name, i) => [name, Buffer.alloc(32, i + 1).toString("hex")]));
  const accounts = [seeds.owner!, seeds.payer!].map((seed) => Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex")).publicKey());
  const [file, owed, signed] = ["session.json", "payments-P1.db", "journal.db"].map((name) => join(dir, name)) as [string, string, string];
  save(join(dir, "keys.json"), seeds);
  save(numbersIn(dir).own, Object.fromEntries(accounts.map((account) => [account, 5n])));
  save(file, { port: "P1", progress: { block: 9n } });
  const [engine, body] = ["http://127.0.0.1:1", await signedCall()];
  new Payments(owed, undefined, realClock).close();
  await new Journal(signed, engine).close();
  let total = 0n;
  const start = () => {
    checkRecords(dir, accounts);
    const saved = load(file);
    const [payments, journal] = [new Payments(owed, undefined, realClock), new Journal(signed, engine, undefined, saved.written?.journal)];
    return {
      owe: () => payments.owe([{ token: "T", player: new Uint8Array(32) as never, to: "G", total: ++total, amount: 1n }]),
      // It is kept before it is sent, and nothing listens there.
      sign: async () => {
        assert.match(await journal.fetch(engine, { body }).then(() => "", (e) => String(e)), /fetch failed|ECONNREFUSED/);
      },
      write: () => save(file, { ...saved, written: { payments: payments.written, journal: journal.written } }),
      stop: async () => (payments.close(), journal.close()),
    };
  };
  const names = [owed, signed];
  /** All files as they are at this moment, as a kill leaves them or a copy by hand has them. */
  const image = () => {
    const to = mkdtempSync(join(dir, "image-"));
    for (const name of readdirSync(dir)) if (!name.startsWith("image-")) cpSync(join(dir, name), join(to, name));
    return to;
  };
  /** Puts one of these files back as it was, with what SQLite keeps beside it. */
  const bringBack = (from: string, name: string, to = dir) => {
    for (const end of ["", "-wal", "-shm"]) {
      rmSync(join(to, basename(name) + end), { force: true });
      if (existsSync(join(from, basename(name) + end))) cpSync(join(from, basename(name) + end), join(to, basename(name) + end));
    }
  };
  return { dir, file, owed, signed, names, accounts, start, image, bringBack, check: (at = dir) => checkRecords(at, accounts) };
}

test("a session doesn't start with payments or signatures that are older than its own file, and names the older one", async (t) => {
  const { dir, owed, signed, start, image, bringBack, check } = await atWork(t);
  const running = start();
  await running.sign();
  running.write();
  const early = image();
  check(early);
  running.owe();
  await running.sign();
  running.write();
  await running.stop();
  check();
  const late = image();
  const older = (name: string) => new RegExp(`${basename(name)} is older than .*session\\.json.*doesn't start.*Delete nothing here`);
  for (const [name, other] of [[owed, signed], [signed, owed]] as const) {
    bringBack(early, name);
    assert.throws(() => check(), (e: Error) => older(name).test(e.message) && !e.message.includes(basename(other)));
    await assert.rejects(startSession({ dir } as Parameters<typeof startSession>[0]), older(name));
    bringBack(late, name);
    check();
  }
  assert(!existsSync(join(dir, "chain")));
});

test("wherever a kill comes, a healthy session starts again", async (t) => {
  const { start, image, check } = await atWork(t);
  for (let again = 0; again < 3; again++) {
    const running = start();
    for (const step of [running.owe, running.sign, running.write, running.write, running.sign, running.owe, running.write, running.owe]) {
      await step();
      check(image());
    }
    // Once as after a stop, and then as after a kill, before anything was written.
    if (!again) await running.stop();
    else t.after(running.stop);
  }
  check();
});

test("after writes that failed, as on a full disk, a healthy session starts again", async (t) => {
  const { names, start, image, check } = await atWork(t);
  const running = start();
  t.after(running.stop);
  running.owe();
  await running.sign();
  for (const name of names) {
    const db = new DatabaseSync(name);
    t.after(() => db.close());
    db.exec("CREATE TRIGGER full BEFORE UPDATE ON written BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
  }
  assert.throws(running.owe, /disk is full/);
  await assert.rejects(running.sign(), /could not be kept: .*disk is full/);
  running.write();
  check(image());
});

test("a session from an earlier version starts, and its files are compared from then on", async (t) => {
  const { file, owed, signed, names, start, image, bringBack, check } = await atWork(t);
  await start().stop();
  // As that version left them.
  for (const name of names) {
    const db = new DatabaseSync(name);
    db.exec("DROP TABLE written");
    db.close();
  }
  check();
  const before = image();
  const running = start();
  running.owe();
  await running.sign();
  check(image());
  running.write();
  // That version goes on in between: it keeps what it doesn't know, and counts nothing.
  await running.stop();
  save(file, { ...load(file), progress: { block: 12n } });
  check();
  for (const name of [owed, signed]) {
    const now = image();
    bringBack(before, name, now);
    // A journal without any signature is one that the operator made anew.
    if (name === owed) assert.throws(() => check(now), /payments-P1\.db is older/);
    else check(now);
  }
});

test("a journal that the operator made anew, as the old one is lost, is taken and compared again", async (t) => {
  const { signed, start, image, bringBack, check } = await atWork(t);
  let running = start();
  for (let i = 0; i < 5; i++) await running.sign();
  running.write();
  await running.stop();
  for (const end of ["", "-wal", "-shm"]) rmSync(signed + end, { force: true });
  const made = new DatabaseSync(signed);
  // As the operator's page says it.
  made.exec("CREATE TABLE signature (call BLOB NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (call, signature)) WITHOUT ROWID");
  made.close();
  running = start();
  await running.sign();
  // Killed before the session's file was written again.
  check(image());
  const early = image();
  await running.sign();
  running.write();
  await running.stop();
  check();
  bringBack(early, signed);
  assert.throws(() => check(), /journal\.db is older/);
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
  // Once old blocks go, the one that is compared stays until a later one is written down.
  const kept = (oldest: number) => ({
    getChainTip: async () => ({ blockHeight: 900n }),
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => (blockHeight < oldest ? null : { blockHash: hashed(`ours ${blockHeight}`) }),
  }) as never;
  const saved = { progress: { block: 121n }, owed: { block: "300" }, last } as never;
  await check(kept(neededFrom(saved)), saved);
  await assert.rejects(check(kept(neededFrom(saved) + 1), saved), /older copy/);
  assert.equal(neededFrom({ progress: { block: 121n }, owed: { block: "90" }, last } as never), 90);
});

test("a session doesn't start while its clock is far ahead, and does while Stellar itself stands still", async (t) => {
  const failed: unknown[] = [];
  /** By the clock of the Stellar server, which goes on without new ledgers. */
  let [date, isUp] = [() => Date.now() - 6 * 3_600_000, true];
  t.mock.method(globalThis, "fetch", async () => (isUp ? new Response("{}", { headers: { date: new Date(date()).toUTCString() } }) : Promise.reject(new Error("down"))));
  const check = (closed: () => number, ms = 0) => checkClock({ serverURL: new URL("http://127.0.0.1:1"), getLatestLedger: async () => ({ closeTime: String(closed()) }) } as never, (e) => failed.push(e), ms);
  const now = () => Math.floor(Date.now() / 1000);
  const isNow = (time: number) => assert(Math.abs(time - Date.now()) < 1000);
  isNow(await check(() => now() - 45));
  assert.deepEqual(failed, []);
  // One that is behind writes nothing that can't be made up for, but nothing is paid with it.
  assert(Math.abs((await check(() => now() + 3600)) - Date.now() - 3_600_000) < 2000);
  assert.match(String(failed.pop()), /clock is 3(600|599) seconds behind Stellar/);
  await assert.rejects(check(() => now() - 6 * 3600), /clock is 2160\d seconds ahead/);
  // It's put right, or another of Stellar's servers answers.
  let looks = 0;
  await check(() => now() - (++looks > 2 ? 5 : 90), 10_000);
  assert.equal(looks, 3);
  assert.deepEqual(failed, []);
  // Its ledgers are as old, but its server has the same time as we do.
  date = () => Date.now() - 20_000;
  isNow(await check(() => now() - 6 * 3600));
  assert.match(String(failed.pop()), /newest ledger is 2160\d seconds old, though/);
  // While a session runs, only that clock is looked at.
  const running = async () => clockFault(await clockOff("http://127.0.0.1:1"));
  assert.equal(await running(), undefined);
  date = () => Date.now() + 90_000;
  assert.match((await running())!, /clock is (89|90) seconds behind Stellar/);
  date = () => Date.now() - 90_000;
  assert.match((await running())!, /clock is 9[01] seconds ahead of the Stellar server/);
  // Its answers have no time, or there are none.
  t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  assert.equal(await clockOff("http://127.0.0.1:1"), NaN);
  isUp = false;
  await assert.rejects(check(() => now() - 6 * 3600), /start again later/);
});
