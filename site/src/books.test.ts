import assert from "node:assert/strict";
import { test } from "node:test";
import { holdings } from "../../live/holdings.ts";
import { booksNow, cell, counter, exact, readSums, type Sums } from "./books.ts";

const tokens = [{ symbol: "XLM", stellar: "CX", engine: "x" }];
const whole = (has = 300n, books = 300n, isAll = true) => ({ tokens: [{ symbol: "XLM", has, books }], isAll });
const of = (sums: Partial<Sums>): Sums => ({ token: "CX", symbol: "XLM", ...sums });
/** What is said of sums that stay the same for so many counts in a row. */
const now = (sums: Partial<Sums>, times = 4, all: Parameters<typeof booksNow>[1] = whole()) => {
  const { count } = counter();
  let missing: bigint[] = [];
  for (let i = 0; i < times; i++) missing = count([of(sums)]);
  return booksNow([of(sums)], all, missing);
};

test("the hub has to hold what the accounts have and what waits, to the last unit", () => {
  const sums = (held: bigint) => ({ held, owed: 90n, waiting: 10n, surely: 10n });
  assert.deepEqual(now(sums(100n)), [true, "The hub holds all that the session owes"]);
  // A deposit that is on its way in.
  assert.equal(now(sums(101n))[0], true);
  assert.deepEqual(now(sums(99n)), [false, "The hub holds 0.0000001 XLM less than the session owes"]);
  assert.equal(now(sums(99n), 3)[0], undefined, "one count can be from a server that is behind");
  // Without what waits it would look as if all were there.
  assert.equal(now({ held: 95n, owed: 90n, waiting: 10n, surely: 10n })[0], false);
  assert.equal(now({ held: 95n, owed: 90n, waiting: 10n, surely: 5n })[0], null, "some of it is on its way");
  assert.deepEqual(now({ held: 95n, owed: 90n, waiting: 10n, surely: 5n }, 30), [false, "The hub holds 0.0000005 XLM less than the session owes"], "after minutes it was paid or it wasn't");
});

test("a sum that can't be read is unknown and never 0, and hides no shortfall", () => {
  const all = { held: 100n, owed: 90n, waiting: 10n, surely: 10n };
  for (const one of ["held", "owed"] as const) assert.deepEqual(now({ ...all, [one]: undefined }), [undefined, "Unknown for XLM, as not every sum can be read now"], one);
  const older = now({ held: 100n, owed: 90n });
  assert.equal(older[0], null, "an older gateway never says what waits");
  assert.match(older[1], /waits to be paid out is unknown/);
  assert.equal(booksNow([], whole(), [])[0], undefined);
  assert.equal(now({ held: 80n, owed: 90n })[0], false, "what waits would only add to it");
  assert.equal(booksNow([of(all)], undefined, [0n])[0], undefined);
  assert.equal(now(all, 4, null)[0], undefined);
  assert.equal(now(all, 4, whole(300n, 300n, false))[0], null);
  assert.deepEqual([cell(), cell(0n)], ["Unknown", "0.0000000"]);
});

test("an operator before this one on the same hub counts as neither ours nor missing", async () => {
  const read = (has: bigint) => holdings({ tokens } as never, {
    isOperator: async (n) => n <= 2,
    pool: async (n) => ({ deposited: n === 1 ? 230n : 100n, paid: n === 1 ? 30n : 0n }),
    balance: async () => has,
  });
  const ours = { held: 100n, owed: 90n, waiting: 10n, surely: 10n };
  assert.equal(now(ours, 4, await read(300n))[0], true);
  // Theirs don't make up for ours.
  assert.equal(now({ ...ours, held: 99n }, 4, await read(300n))[0], false);
});

test("tokens that the hub's books have and the hub has not are a fault", () => {
  assert.deepEqual(now({ held: 100n, owed: 100n, waiting: 0n, surely: 0n }, 4, whole(299n)), [false, "The hub has only 0.0000299 XLM, and by its books it should have 0.0000300"]);
});

/** A session and a hub in which `happens` comes after each reading. */
async function reading(state: { held: bigint; owed: bigint; amount?: string; surely?: string }, happens: (step: number) => void = () => {}) {
  let step = 0;
  const then = async <T>(value: T) => (happens(++step), value);
  const all = await readSums(tokens, {
    status: () => then({ tokens, cashOuts: { waiting: 0, seconds: 0, failed: 0, ...(state.amount !== undefined && { unpaid: { CX: { amount: state.amount, surely: state.surely! } } }) } } as never),
    held: () => then(state.held),
    owed: () => then(state.owed),
  });
  return all![0]!;
}

test("a withdrawal, a payout or a deposit while the sums are read is no shortfall, whenever it comes", async () => {
  for (let at = 0; at <= 5; at++) {
    const start = () => ({ held: 100n, owed: 90n, amount: "10", surely: "10" });
    const changes: Record<string, (state: ReturnType<typeof start>) => void> = {
      asked: (s) => Object.assign(s, { owed: 80n, amount: "20", surely: "20" }),
      paid: (s) => Object.assign(s, { held: 90n, amount: "0", surely: "0" }),
      deposited: (s) => Object.assign(s, { held: 150n, owed: 140n }),
    };
    for (const [name, change] of Object.entries(changes)) {
      const state = start();
      const sums = await reading(state, (step) => step === at && change(state));
      assert.notEqual(now(sums)[0], false, `${name} after reading ${at}`);
    }
  }
});

test("what an older gateway doesn't say is unknown, and so is a sum that nobody answers", async () => {
  assert.deepEqual(await reading({ held: 1n, owed: 1n }), { token: "CX", symbol: "XLM", held: 1n, owed: 1n, waiting: undefined, surely: undefined });
  const asks = { held: async () => 1n, owed: async (): Promise<bigint> => { throw new Error("No answer"); }, status: async () => ({ tokens, cashOuts: { waiting: 0, seconds: 0, failed: 0, unpaid: { CX: { amount: "0", surely: "0" } } } }) };
  assert.deepEqual(await readSums(tokens, asks), [{ token: "CX", symbol: "XLM", held: 1n, owed: undefined, waiting: 0n, surely: 0n }]);
});

test("only counts in a row make a shortfall, for each token by itself", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { count, forget } = counter();
  const usd = (sums: Partial<Sums>) => ({ ...of(sums), token: "CUSD", symbol: "USD" });
  // As from an older gateway, which never says what waits.
  const [good, short, unread] = [{ held: 90n, owed: 90n }, { held: 89n, owed: 90n }, { owed: 90n }];
  const counts = (...all: Sums[][]) => all.map((one) => (t.mock.timers.tick(8000), count(one))).at(-1);
  for (let i = 0; i < 10; i++) assert.deepEqual(counts([of(short)], [of(good)]), [0n], "blips far apart are none");
  for (let i = 0; i < 10; i++) assert.deepEqual(counts([of(short), usd(good)], [of(good), usd(short)]), [0n, 0n], "nor are those of two tokens in turn");
  forget();
  // What can't be compared neither ends a row nor adds to it.
  assert.deepEqual(counts([of(short)], [of(short)], [of(unread)], [of(unread)], [of(short)]), [0n]);
  assert.deepEqual(counts([of(short), usd(short)]), [1n, 0n], "and only the one that has stayed short is named");
  assert.deepEqual(counts([of(unread)]), [0n]);
  forget();
  counts([of(short)], [of(short)], [of(short)]);
  // The tab was hidden.
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(counts([of(short)]), [0n]);
  // Payouts that land one after the other, each noticed a moment later.
  const [paid, noticed] = [{ held: 95n, owed: 90n, waiting: 10n, surely: 5n }, { held: 95n, owed: 90n, waiting: 5n, surely: 5n }];
  for (let i = 0; i < 40; i++) assert.deepEqual(counts([of(paid)], [of(paid)], [of(noticed)]), [0n]);
});

test("the session is asked again after the hub, and an answer that takes too long is compared with nothing", async (t) => {
  let time = 5000;
  t.mock.method(performance, "now", () => time);
  const since: number[] = [];
  const sums = (ms: number) => readSums(tokens, {
    status: async (at) => {
      since.push(at);
      if (at) time += ms;
      return { tokens, cashOuts: { waiting: 0, seconds: 0, failed: 0 } };
    },
    held: async () => ((time += 10), 1n),
    owed: async () => 1n,
  });
  assert.equal((await sums(5000))?.length, 1);
  // The gateway may have counted up to a second before it answers.
  assert.deepEqual(since, [0, 6020]);
  assert.equal(await sums(20_000), undefined);
});

test("a sum is shown to the last unit, also where a number would round it", () => {
  assert.equal(exact(1n), "0.0000001");
  assert.equal(exact(-15_000_000n), "-1.5000000");
  assert.equal(exact(900_719_925_474_099_312_3n), "900,719,925,474.0993123");
});
