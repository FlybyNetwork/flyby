import assert from "node:assert/strict";
import { type mock, test } from "node:test";
import { holdings } from "../../live/holdings.ts";
import { ASKED_AT_ONCE, REST_MS } from "../../gateway/src/bridge.ts";
import { booksNow, cell, counter, exact, notedWithin, readSums, type Sums } from "./books.ts";

const tokens = [{ symbol: "XLM", stellar: "CX", engine: "x" }];
const whole = (has = 300n, books = 300n, isAll = true) => ({ tokens: [{ symbol: "XLM", has, books }], isAll });
const of = (sums: Partial<Sums>): Sums => ({ token: "CX", symbol: "XLM", paid: 0n, ...sums });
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
async function reading(state: { deposited: bigint; paid: bigint; owed: bigint; amount?: string; surely?: string; uncounted?: boolean }, happens: (step: number) => void = () => {}) {
  let step = 0;
  const then = async <T>(value: T) => (happens(++step), value);
  const [one] = await readSums(tokens, {
    status: () => then({ tokens, cashOuts: { waiting: 0, seconds: 0, failed: 0, ...(state.uncounted && { uncounted: true }), ...(state.amount !== undefined && { unpaid: { CX: { amount: state.amount, surely: state.surely! } } }) } } as never),
    pool: () => then({ deposited: state.deposited, paid: state.paid }),
    owed: () => then(state.owed),
  });
  return one!;
}

test("a withdrawal, a payout or a deposit while the sums are read is no shortfall, whenever they come", async () => {
  const start = () => ({ deposited: 300n, paid: 200n, owed: 90n, amount: "10", surely: "10" });
  type Change = (state: ReturnType<typeof start>) => void;
  const add = (sum: string, more: bigint) => `${BigInt(sum) + more}`;
  const changes: Record<string, Change> = {
    asked: (s) => Object.assign(s, { owed: s.owed - 20n, amount: add(s.amount, 20n), surely: add(s.surely, 20n) }),
    paid: (s) => Object.assign(s, { paid: s.paid + 10n, amount: add(s.amount, -10n), surely: add(s.surely, -10n) }),
    deposited: (s) => Object.assign(s, { deposited: s.deposited + 50n, owed: s.owed + 50n }),
  };
  for (let first = 0; first <= 4; first++) for (let then = 0; then <= 4; then++) for (const [one, change] of Object.entries(changes)) for (const [other, more] of Object.entries(changes)) {
    const state = start();
    const sums = await reading(state, (step) => {
      if (step === first) change(state);
      if (step === then && one !== other) more(state);
    });
    assert(sums.held! >= sums.owed! + sums.waiting!, `${one} after reading ${first} and ${other} after ${then}`);
  }
});

test("what an older gateway doesn't say is unknown, and so is a sum that nobody answers", async () => {
  assert.deepEqual(await reading({ deposited: 3n, paid: 2n, owed: 1n }), { token: "CX", symbol: "XLM", held: 1n, paid: 2n, owed: 1n, waiting: undefined, surely: undefined });
  const no = async (): Promise<never> => { throw new Error("No answer"); };
  const asks = { pool: async () => ({ deposited: 3n, paid: 2n }), owed: async () => 1n, status: async () => ({ tokens, cashOuts: { waiting: 0, seconds: 0, failed: 0, unpaid: { CX: { amount: "0", surely: "0" } } } }) };
  const all = { token: "CX", symbol: "XLM", held: 1n, paid: 2n, owed: 1n, waiting: 0n, surely: 0n };
  assert.deepEqual(await readSums(tokens, { ...asks, owed: no }), [{ ...all, owed: undefined }]);
  assert.deepEqual(await readSums(tokens, { ...asks, pool: no }), [{ ...all, held: undefined, paid: undefined }]);
  let isDown = false;
  assert.deepEqual(await readSums(tokens, { ...asks, pool: () => (isDown ? no() : ((isDown = true), asks.pool())) }), [{ ...all, held: undefined }]);
});

test("on a list from an older copy some may be paid, so until the gateway has counted none is surely unpaid", async () => {
  const state = { deposited: 300n, paid: 210n, owed: 90n, amount: "10", surely: "10" };
  assert.equal((await reading(state)).surely, 10n);
  assert.equal((await reading({ ...state, uncounted: true })).surely, 0n);
});

test("the session is asked at least a second after the hub said what it has paid", async (t) => {
  let time = 5000;
  t.mock.method(performance, "now", () => time);
  const since: number[] = [];
  await readSums(tokens, {
    status: async (at) => (since.push(at), { tokens, cashOuts: { waiting: 0, seconds: 0, failed: 0 } }),
    pool: async () => ((time += 10), { deposited: 1n, paid: 0n }),
    owed: async () => 1n,
  });
  assert.deepEqual(since, [6010], "the gateway may have counted up to a second before it answers");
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
});

test("a payout that somebody else has sent is no shortfall before the gateway has asked about all who wait, and money that is missing is one after that", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const queue = 20_000, within = notedWithin(queue), round = (queue / ASKED_AT_ONCE) * (200 + REST_MS);
  assert(within > 2 * round && within < 3 * round);
  assert.equal(notedWithin(3), 300_000);
  const { count } = counter(), before = { held: 100n, paid: 50n, owed: 90n, waiting: 10n, surely: 5n };
  // How long after `at` something is named, if it is.
  const named = (sums: Partial<Sums>, ms: number) => {
    for (let at = 0; at < ms; at += 8000) {
      t.mock.timers.tick(8000);
      if (count([of(sums)], queue)[0]) return at;
    }
  };
  assert.equal(named(before, 2 * within), undefined);
  assert.equal(named({ ...before, held: 95n, paid: 55n }, within - 8000), undefined, "one of 5 has landed, and is still on the list");
  assert.equal(named({ ...before, held: 95n, paid: 55n, waiting: 5n }, 2 * within), undefined, "and then it isn't");
  const at = named({ ...before, held: 95n, paid: 55n }, 100_000)!;
  assert(at < 40_000, "5 are missing, and nothing was paid lately");
});

/** A session and a hub through half an hour, to the tenth of a second, with the times that ours has. `missing` is what a thief takes from the
 * hub after ten minutes. Says when the page called it a shortfall. */
async function halfAnHour(t: { mock: { method: typeof mock.method } }, { queue, payouts, isPaused, misses, changes, missing, seed = 5 }: { seed?: number; queue: string; payouts: string; isPaused: boolean; misses: boolean; changes: boolean; missing: bigint }) {
  let now = 1_000_000;
  const start = now, dice = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  t.mock.method(performance, "now", () => now);
  t.mock.method(Date, "now", () => now);
  type Row = { amount: bigint; at: number; sent?: number; landed?: number; isOut?: boolean };
  let [deposited, paid, owed, rows] = [0n, 0n, 0n, [] as Row[]];
  const begin = (sum: bigint) => {
    [deposited, paid, owed, rows] = [sum + 777n, 777n, sum, []];
    for (let i = 0; i < (queue === "shrinking" ? 300 : queue === "still" ? 40 : 0); i++) leave(0);
  };
  const leave = (at = now) => {
    const amount = BigInt(1 + Math.floor(dice() * 9));
    owed -= amount;
    rows.push({ amount, at });
  };
  let [round, isTaken] = [0, false];
  /** What a server says that hasn't got the newest ledger. */
  let behind = { deposited: 0n, paid: 0n };
  const { count, forget } = counter();
  begin(10_000_000n);
  behind = { deposited, paid };
  const step = () => {
    now += 100;
    const ms = now - start;
    if (ms === 600_000) deposited -= missing;
    if (changes && ms === 1_200_000) {
      begin(500_000n);
      deposited -= missing;
      behind = { deposited, paid };
      forget();
    }
    if (queue === "growing" && dice() < 0.3) leave();
    if (dice() < 0.1) {
      deposited += 25n;
      owed += 25n;
    }
    if (ms % 5000 === 0) behind = { deposited, paid };
    // One lands with each ledger. Ours is known to the gateway a second later. Somebody else's was refused before, so it is signed for.
    if (!isPaused && ms % 5000 === 0) {
      const lands = rows.find(({ sent, landed }) => sent && !landed) ?? (payouts === "ours" ? undefined : rows.find(({ landed }) => !landed));
      if (lands) [lands.landed, lands.isOut, paid] = [now, payouts !== "ours", paid + lands.amount];
      const next = payouts === "ours" && rows.find(({ sent, at }) => !sent && now - at > 500);
      if (next) next.sent = now;
    }
    rows = rows.filter(({ landed, isOut }) => !(landed && !isOut && now - landed >= 1000));
    // It asks the hub about all who wait, and rests.
    if (now >= round) {
      if (isTaken) rows = rows.filter(({ landed }) => !landed || landed > round - rows.length * 30);
      isTaken = true;
      round = now + 10_000 + rows.length * 30;
    }
  };
  const pass = (ms: number) => { for (let i = 0; i < ms; i += 100) step(); };
  let [kept, keptAt, polls] = [{ amount: "0", surely: "0" }, -Infinity, 0];
  const list = () => {
    if (now > keptAt + 1000) {
      const known = rows.filter(({ at }) => now - at >= 500), sum = (some: Row[]) => `${some.reduce((all, { amount }) => all + amount, 0n)}`;
      [kept, keptAt] = [{ amount: sum(known), surely: sum(known.filter(({ sent }) => !sent && payouts === "ours")) }, now];
    }
    return kept;
  };
  const asks: Parameters<typeof readSums>[1] = {
    // The page asks every two seconds, and takes the first answer that was asked for late enough.
    status: async (since) => {
      for (;;) {
        pass(2000);
        const asked = now;
        pass(100);
        const unpaid = { CX: list() };
        pass(100);
        if (asked >= since && !(misses && ++polls % 3 === 0)) return { tokens, cashOuts: { waiting: rows.length, seconds: 0, failed: 0, unpaid } };
      }
    },
    pool: async () => (pass(100), dice() < 0.4 ? behind : { deposited, paid }),
    owed: async () => (pass(100), owed),
  };
  const named: number[] = [];
  while (now - start < 1_800_000) {
    const operator = now - start < 1_200_000, sums = await readSums(tokens, asks);
    pass(200);
    // As the page does.
    if (!changes || operator === now - start < 1_200_000) if (booksNow(sums, whole(), count(sums, rows.length))[0] === false) named.push(now - start);
    pass(5000);
  }
  assert.equal(deposited - paid + missing, owed + rows.reduce((all, { amount, landed }) => (landed ? all : all + amount), 0n), "the model adds up");
  return named;
}

test("through half an hour a hub that has everything is never called short, and one that lacks money is", async (t) => {
  for (const queue of ["still", "growing", "shrinking"]) for (const payouts of ["ours", "somebody else's"]) for (const isPaused of [false, true]) for (const misses of [false, true]) for (const changes of [false, true]) {
    const all = { queue, payouts, isPaused, misses, changes }, name = JSON.stringify(all);
    assert.deepEqual(await halfAnHour(t, { ...all, missing: 0n }), [], name);
    // More than what is paid within five minutes, which may be on the list still.
    const named = await halfAnHour(t, { ...all, missing: 1000n });
    assert(named[0]! > 600_000 && named[0]! < 720_000, `${name} is named at ${named[0]}`);
    // It stays named, but another operator's payouts are only known once the page has looked on for a while.
    const isNew = (at: number) => changes && at > 1_190_000 && at < 1_200_000 + notedWithin(0) + 60_000;
    const isRow = named.every((at, i) => !i || at - named[i - 1]! < 30_000 || (isNew(named[i - 1]!) && isNew(at)));
    assert(isRow && named.at(-1)! > 1_770_000, `${name} stays named`);
  }
});

test("a sum is shown to the last unit, also where a number would round it", () => {
  assert.equal(exact(1n), "0.0000001");
  assert.equal(exact(-15_000_000n), "-1.5000000");
  assert.equal(exact(900_719_925_474_099_312_3n), "900,719,925,474.0993123");
});
