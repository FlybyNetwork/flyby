import assert from "node:assert/strict";
import { test } from "node:test";
import { COLUMN, Heights } from "./market.ts";
import { COSTS, START, Trial } from "./trial.ts";

const ROW = 1_000_000_000;
const C = 340_000_000;
const SQUARE = 6000;
const INSIDE = SQUARE * ROW + 1;
const FAR = (SQUARE - 3) * ROW;
/** Milliseconds, that many seconds into the column. */
const into = (seconds: number) => (C * COLUMN + seconds) * 1000;

function round() {
  let time = 1000;
  const trial = new Trial(new Heights(BigInt(ROW)), () => time);
  const hold = (from: number, to: number, price = FAR) => {
    const ended = [];
    for (let second = from; second < to; second++) ended.push(...trial.price(price, into(second)));
    return ended;
  };
  return { trial, hold, wait: (ms: number) => (time += ms) };
}

test("a touch pays at once, and only once", () => {
  const { trial, hold } = round();
  assert.equal(trial.tap(C, SQUARE, 340), true);
  assert.equal(trial.points, START - COSTS);
  assert.deepEqual(hold(-2, 2), []);
  const [end, ...more] = trial.price(INSIDE, into(2));
  assert.equal(end!.paid, 17);
  assert.equal(end!.mark.state, "won");
  assert.deepEqual(more, []);
  assert.deepEqual(hold(3, 8), []);
  assert.equal(trial.points, START - COSTS + 17);
});

test("a miss ends with its column, and with most prices missing the points come back", () => {
  const { trial, hold } = round();
  trial.tap(C, SQUARE, 340);
  assert.deepEqual(hold(-1, 5), []);
  assert.deepEqual(hold(5, 6).map(({ paid, mark }) => [paid, mark.state]), [[0, "lost"]]);
  assert.equal(trial.points, START - COSTS);
  trial.tap(C + 2, SQUARE, 340);
  assert.deepEqual(hold(16, 17).map(({ paid, mark }) => [paid, mark.state]), [[COSTS, "back"]]);
  assert.equal(trial.points, START - COSTS);
});

test("points run out, and start again once the last square has ended", () => {
  const { trial, hold } = round();
  for (let i = 0; i < START / COSTS; i++) assert.equal(trial.tap(C, SQUARE + i, 200), true);
  assert.equal(trial.tap(C, SQUARE - 1, 200), false);
  hold(-1, 5);
  assert.deepEqual([trial.again(), trial.points], [false, 0]);
  hold(5, 6);
  assert.deepEqual([trial.again(), trial.points], [true, START]);
  assert.equal(trial.tap(C + 2, SQUARE - 1, 200), true);
});

test("a square goes by the prices that a broken stream missed", () => {
  const { trial, hold } = round();
  for (const [column, row] of [[C, SQUARE], [C, SQUARE + 5], [C + 9, SQUARE]] as const) trial.tap(column, row, 340);
  hold(-1, 1);
  const seconds = trial.missed(into(7));
  assert.deepEqual(seconds, [0, 1, 2, 3, 4].map((second) => C * COLUMN + second));
  // Prices go on before the missing ones are here.
  assert.deepEqual(hold(7, 9), []);
  const ended = trial.caughtUp(seconds, seconds.map((second, i) => ({ second, low: FAR, high: i === 3 ? INSIDE : FAR })));
  assert.deepEqual(ended.map(({ paid, mark }) => [paid, mark.state]).sort(), [[0, "lost"], [17, "won"]]);
  assert.equal(trial.bets.running.length, 1);
});

test("a touch in the second that the page's clock hasn't come to is asked for", () => {
  const { trial, hold } = round();
  trial.tap(C, SQUARE, 340);
  hold(-1, 1);
  // The session is at 2.05 seconds already.
  const seconds = trial.missed(into(1.95));
  assert.deepEqual(seconds, [0, 1, 2].map((second) => C * COLUMN + second));
  assert.deepEqual(trial.caughtUp(seconds, [{ second: C * COLUMN + 2, low: FAR, high: INSIDE }]).map(({ paid }) => paid), [17]);
});

test("of two broken streams the first one's prices don't end a square before the second one's are here", () => {
  const { trial, hold } = round();
  trial.tap(C, SQUARE, 340);
  hold(-1, 1);
  const bars = (seconds: number[], high = FAR) => seconds.map((second) => ({ second, low: FAR, high }));
  const first = trial.missed(into(2));
  const second = trial.missed(into(7));
  hold(7, 9);
  assert.deepEqual(trial.caughtUp(first, bars(first)), []);
  assert.deepEqual(trial.caughtUp(second, bars(second, INSIDE)).map(({ paid }) => paid), [17]);
});

test("a round that ends takes its open squares with it, and none of them pays later", () => {
  const { trial, hold } = round();
  trial.tap(C, SQUARE, 340);
  const seconds = trial.missed(into(3));
  trial.stop();
  assert.deepEqual([trial.points, trial.bets.running.length], [START, 0]);
  // The answer was on its way when they logged in.
  assert.deepEqual(trial.caughtUp(seconds, seconds.map((second) => ({ second, low: FAR, high: INSIDE }))), []);
  assert.deepEqual([...trial.price(INSIDE, into(4)), ...hold(5, 8)], []);
});

test("the points outlast the page, with what was on open squares", (t) => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const had = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  t.after(() => had ? Object.defineProperty(globalThis, "sessionStorage", had) : Reflect.deleteProperty(globalThis, "sessionStorage"));
  const has = (get: () => object) => Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get });
  has(() => storage);
  const next = () => {
    const { trial, hold } = round();
    trial.resume();
    return { trial, hold };
  };
  const { trial, hold } = next();
  trial.keep();
  assert.deepEqual([trial.points, trial.hasTapped, kept.size], [START, false, 0], "nobody has tapped");
  trial.tap(C, SQUARE, 340);
  hold(0, 5);
  hold(5, 6);
  trial.tap(C + 2, SQUARE, 340);
  trial.keep();
  assert.equal(trial.points, START - 2 * COSTS);
  assert.deepEqual([...kept.values()], [String(START - COSTS)], "one number");
  const after = next().trial;
  assert.deepEqual([after.points, after.hasTapped, after.bets.running.length], [START - COSTS, true, 0]);
  for (const odd of ["", "many", "-5", "Infinity"]) {
    kept.set([...kept.keys()][0]!, odd);
    assert.equal(next().trial.points, odd === "" ? 0 : START, odd);
  }
  // Back on a board that stood still while the other one was played on.
  kept.set([...kept.keys()][0]!, "60");
  const still = next().trial;
  still.tap(C, SQUARE, 340);
  still.keep();
  still.resume();
  assert.deepEqual([still.points, still.bets.running.length], [60 - COSTS, 1], "nothing changed there");
  kept.set([...kept.keys()][0]!, "30");
  still.resume();
  still.keep();
  assert.deepEqual([still.points, still.bets.running.length, ...kept.values()], [30, 0, "30"]);
  kept.set([...kept.keys()][0]!, "145");
  still.points -= COSTS;
  still.keep();
  assert.deepEqual([still.points, ...kept.values()], [145, "145"], "a change here is not written over a newer one");
  still.points -= COSTS;
  still.keep();
  assert.deepEqual([...kept.values()], [String(145 - COSTS)]);
  has(() => { throw new Error("blocked"); });
  const { trial: blocked } = next();
  blocked.tap(C, SQUARE, 340);
  blocked.keep();
  assert.equal(blocked.points, START - COSTS);
});
