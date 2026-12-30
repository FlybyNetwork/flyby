import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import * as sdk from "@flyby/sdk";
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";

const PER_PAGE = 200, LEDGER = 1000;
/** The commits on Stellar, by the ledger they are in, and the newest one. */
let commits: { who: string; at: number; released?: boolean }[] = [];
let newest = LEDGER;
/** What each player's record says, and what was offered. */
const best: Record<string, number> = {};
let offers: string[] = [];
/** Whom an offer fails for. */
let fails: string | undefined;
let asked: { startLedger?: number; cursor?: string }[] = [];
/** The server has forgotten everything before this ledger. */
let oldest = 1;
const at = (cursor: string) => Number(cursor);

mock.module("@flyby/sdk", { namedExports: {
  ...sdk, refill: async () => {}, friendbot: async () => {}, clientOptions: () => ({}), readOptions: () => ({}),
  openHub: () => ({ spec: { eventTopicFilter: () => [] } }),
  openRpc: () => ({
    getAccount: async () => ({}),
    getLatestLedger: async () => ({ sequence: newest, closeTime: "0" }),
    getEvents: async (ask: { startLedger?: number; cursor?: string }) => {
      asked.push(ask);
      const from = ask.cursor ? at(ask.cursor) : ask.startLedger!;
      if (from < oldest) throw new Error(`startLedger must be within the ledger range: ${oldest} - ${newest}`);
      const all = commits.filter((commit) => commit.at >= from), events = all.slice(0, PER_PAGE);
      return {
        events: events.map(({ who, released = false }) => ({ value: nativeToScVal({ released, key: Buffer.from(new Address(who).toScVal().toXdr()) }) })),
        cursor: String(events.length === PER_PAGE ? events.at(-1)!.at + 1 : newest + 1),
      };
    },
  }),
} });
mock.module("@flyby/sdk/bindings/stellar/dice/index.js", { namedExports: { Client: class {
  score = async ({ user }: { user: string }) => ({ result: { unwrap: () => ({ best: best[user] ?? 0 }) } });
  offer = async ({ who }: { who: string }) => {
    if (who === fails) throw new Error("Stellar is busy");
    offers.push(who);
    return { sign: async () => {}, send: async () => ({ result: { unwrap() {} } }) };
  };
} } });
const { startTable } = await import("./table.ts");

const [one, two] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
/** A program with a file of its own, and what has it look again. */
async function start(t: TestContext, dir = mkdtempSync(join(tmpdir(), "table-")), warned: object[] = []) {
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const looks: (() => unknown)[] = [];
  t.mock.method(globalThis, "setTimeout", (look: () => unknown) => looks.push(look));
  const file = join(dir, "table.json");
  const stop = await startTable({ status: { network: {}, hub: "HUB", operator: 1 } } as never, "HOME", file, (event) => "why" in event && warned.push(event));
  const settled = async () => { while (!looks.length) await new Promise((done) => setImmediate(done)); };
  await settled();
  return { stop, dir, file, look: async () => { newest++; await looks.pop()!(); await settled(); } };
}
function begin() {
  [commits, offers, asked, fails, newest, oldest] = [[], [], [], undefined, LEDGER, 1];
  for (const who in best) delete best[who];
}
const banks = (who: string, round: number, ledger = newest + 1) => {
  best[who] = Math.max(best[who] ?? 0, round);
  commits.push({ who, at: ledger });
};

test("each better best round is offered once, whether or not its player is still there", async (t) => {
  begin();
  const { look } = await start(t);
  banks(one, 20);
  await look();
  await look();
  assert.deepEqual(offers, [one]);
  banks(one, 12);
  banks(two, 1);
  await look();
  assert.deepEqual(offers, [one, two], "a round that is no better needs no call, and a small one may still move up later");
  banks(one, 21);
  await look();
  assert.deepEqual(offers, [one, two, one]);
  best[two] = 40;
  commits.push({ who: two, at: newest + 1, released: true });
  await look();
  await look();
  assert.deepEqual(offers, [one, two, one], "a record that comes home needs no call");
});

test("a record that a server shows too late is read once more", async (t) => {
  begin();
  const { look } = await start(t);
  banks(one, 20);
  best[one] = 0;
  await look();
  best[one] = 20;
  await look();
  assert.deepEqual(offers, [one]);
});

test("one offer that fails is tried again, later only now and then, and holds up no other", async (t) => {
  begin();
  const { look, stop, dir, file } = await start(t);
  fails = one;
  banks(one, 20);
  banks(two, 10);
  await look();
  assert.deepEqual(offers, [two]);
  fails = undefined;
  await look();
  assert.deepEqual(offers, [two, one]);
  fails = one;
  banks(one, 30);
  for (let i = 0; i < 10; i++) await look();
  fails = undefined;
  await look();
  assert.deepEqual(offers, [two, one]);
  // After a minute it's offered all the same, also by a program that was started again.
  stop();
  const again = await start(t, dir), now = performance.now();
  t.mock.method(performance, "now", () => now + 61_000);
  await again.look();
  assert.deepEqual(offers, [two, one, one]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).later, []);
});

test("an offer that failed while the clock was a day ahead is tried again a minute later, not a day", async (t) => {
  begin();
  const right = Date.now, real = performance.now.bind(performance);
  const clock = t.mock.method(Date, "now", () => right() + 86_400_000);
  const { look } = await start(t);
  fails = one;
  banks(one, 20);
  for (let i = 0; i < 10; i++) await look();
  fails = undefined;
  clock.mock.restore();
  await look();
  assert.deepEqual(offers, []);
  t.mock.method(performance, "now", () => real() + 61_000);
  await look();
  assert.deepEqual(offers, [one]);
});

test("an offer's tries are spread over as many looks, and an idle program keeps its place", async (t) => {
  begin();
  const warned: object[] = [], { look, file } = await start(t, undefined, warned);
  fails = one;
  banks(one, 20);
  await look();
  assert.equal(warned.length, 1);
  await look();
  await look();
  assert.equal(warned.length, 3);
  fails = undefined;
  await look();
  assert.deepEqual(offers, [one]);
  await look();
  const now = performance.now(), place = () => JSON.parse(readFileSync(file, "utf8")).cursor, before = place();
  newest += 50_000;
  await look();
  await look();
  assert.equal(place(), before);
  t.mock.method(performance, "now", () => now + 61_000);
  await look();
  assert(Number(place()) > Number(before) + 49_000);
});

test("a commit that came while the program was off is found, and many at once as well", async (t) => {
  begin();
  const first = await start(t);
  banks(one, 20);
  await first.look();
  assert(existsSync(first.file) && JSON.parse(readFileSync(first.file, "utf8")).cursor);
  first.stop();
  newest += 5000;
  const many = Array.from({ length: PER_PAGE + 5 }, () => Keypair.random().publicKey());
  many.forEach((who, i) => banks(who, 5, newest - 4000 + i));
  offers = [];
  await start(t, first.dir);
  assert.deepEqual(new Set(offers), new Set([one, ...many]));
});

test("after a longer time than the server remembers it goes on from now", async (t) => {
  begin();
  const { look } = await start(t);
  [newest, oldest] = [900_000, 800_000];
  await look();
  banks(two, 9);
  await look();
  assert.deepEqual(offers, [two]);
  assert.equal(asked.at(-1)!.startLedger, newest - 24);
});
