import assert from "node:assert/strict";
import { register } from "node:module";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { anything } from "../../pretend.ts";
import { closes, DOLLAR, inUnits, SPOTS } from "./table.ts";
import "../../errors.ts";

/** What the page does ten times a second. */
let tick = () => {};
const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
Object.assign(globalThis, {
  document: anything({ hidden: false }), window: globalThis, setInterval: (then: () => void) => (tick = then, 0), addEventListener() {}, matchMedia: () => anything({ matches: false }),
  ResizeObserver: class { observe() {} }, requestAnimationFrame: () => 0, scrollY: 0, innerWidth: 1000,
});
register("data:text/javascript,export const load = (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)");
/** Their first dollars are here, and the dialog closes. */
let arrive = () => {};
let pick: (chip: number) => void;
let [at, isTold] = [closes(8) - 5000, true];
const bets: unknown[][] = [];
let options: { stays(): string | undefined; arrival(): Promise<{ isHere(): Promise<boolean> }> };
let show: (seen: object) => void;
/** What the session says of this player: a deposit on its way, their dollars, and the rounds that brought something. */
const mine = { comingBack: 0n, held: 0n, owed: [] as object[], stuck: [] as object[], collect: async () => {} };
mock.module("../../signin.ts", { namedExports: { NotSignedIn: Error, startSignIn: (given: typeof options) => (options = given, {
  who: {}, onChange() {}, wanted: () => JSON.stringify({ round: 8, spot: 17, chip: 5 }), need: () => new Promise<void>((done) => { arrive = done; }),
}) } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { app: "11111111111111111111111111111111" }, flyby: {
  status: { feeds: [{ engine: "11111111111111111111111111111111" }] }, watch: (given: { show: typeof show }) => (show = given.show, { again: async () => {} }),
} }) } });
mock.module("../../clock.ts", { namedExports: { sessionClock: () => ({ isSet: true, get isTold() { return isTold; }, told: async () => {}, heard() {}, now: () => at }) } });
mock.module("./player.ts", { namedExports: { whyNot: String, Player: class {
  ready = async () => false;
  chips = { last: () => undefined, read() {} };
  bet = async (...given: unknown[]) => void bets.push(given);
  funds = async () => ({ held: mine.held, may: 0n });
  owed = async () => mine.owed;
  get stuck() { return mine.stuck; }
  collect = () => mine.collect();
  ended() {}
} } });
const buttons = await import("../../buttons.ts");
let guess: ReturnType<typeof buttons.guesses>;
mock.module("../../buttons.ts", { namedExports: { ...buttons, guesses: () => (guess = buttons.guesses()), choices: (_group: object, _all: object, _first: object, _name: object, take: typeof pick) => {
  pick = take;
  return () => {};
} } });
mock.module("../../panel.ts", { namedExports: { startMoney: () => ({ open: async () => {}, coming: () => mine.comingBack }) } });
mock.module("./draw.ts", { namedExports: { startWheel: () => () => {} } });
mock.module("./grid.ts", { namedExports: { layTable: () => () => {} } });
mock.module("./look.ts", { namedExports: { startLook: () => anything({}) } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });

test("the chip that was tapped before the page started over goes down, also if another one is picked while the money comes", async () => {
  await import("./main.ts");
  await settled();
  pick(25);
  arrive();
  await settled();
  assert.deepEqual(bets, [[8, 17, inUnits(5)]]);
});

test("one whose dollars are on their way back is not new here", async () => {
  const isHere = async () => (await options.arrival()).isHere();
  assert.equal(await isHere(), false);
  mine.comingBack = 990n * DOLLAR;
  assert.equal(await isHere(), true);
  mine.comingBack = 0n;
  mine.held = 1000n * DOLLAR;
  assert.equal(await isHere(), true);
});

test("the account menu knows of money from one cent, and of what the table still has for them", async (t) => {
  t.mock.method(console, "warn", () => {});
  const none = Array(SPOTS).fill(0n);
  const has = (held: bigint) => show({ mark: guess.mark, isTold: true, round: 10, funds: { held }, bets: { all: none, mine: none, computers: none }, balls: [[10, undefined], [9, undefined]] });
  // The chip from before is of a round that is long over.
  at = closes(10) - 1;
  tick();
  await settled();
  has(DOLLAR / 100n - 1n);
  assert.equal(options.stays(), undefined);
  has(DOLLAR / 100n);
  assert.equal(options.stays(), undefined);
  has(0n);
  mine.owed = [{ round: 10, amount: 36n * DOLLAR, staked: DOLLAR, net: 35n * DOLLAR }];
  mine.collect = async () => { throw new Error("no answer"); };
  at = closes(11) - 1;
  tick();
  await settled();
  assert.equal(options.stays(), "$36.00 to collect");
  mine.collect = async () => {};
  at = closes(12) - 1;
  tick();
  await settled();
  assert.equal(options.stays(), undefined, "it's in the balance, which the money panel names");
});

test("a bet whose ball is stuck counts as theirs until the round is settled, and once", async (t) => {
  t.mock.method(console, "warn", () => {});
  const none = Array(SPOTS).fill(0n);
  const bet = none.with(17, 5n * DOLLAR);
  mine.owed = [];
  const goTo = async (round: number, bets: bigint[]) => {
    at = closes(round) - 1;
    tick();
    await settled();
    show({ mark: guess.mark, isTold: true, round, funds: { held: 0n }, bets: { all: bets, mine: bets, computers: none }, balls: [[round, undefined], [round - 1, undefined]] });
  };
  await goTo(20, bet);
  assert.equal(options.stays(), "$5.00 in bets");
  mine.stuck = [{ round: 20, staked: 5n * DOLLAR }];
  await goTo(21, none);
  assert.equal(options.stays(), "$5.00 in bets");
  await goTo(23, none);
  assert.equal(options.stays(), "$5.00 in bets", "also once the page shows that round no more");
  mine.stuck = [];
  await goTo(24, none);
  assert.equal(options.stays(), undefined);
});

test("a win counts once also if this page sees the ball only while it is being collected", async () => {
  const none = Array(SPOTS).fill(0n);
  const sees = (round: number, bets: bigint[], before?: object, mark = guess.mark) =>
    show({ mark, isTold: true, round, funds: { held: 0n }, bets: { all: bets, mine: bets, computers: none }, balls: [[round, undefined], [round - 1, before]] });
  at = closes(30) - 100;
  tick();
  await settled();
  sees(30, none.with(17, DOLLAR));
  let done = () => {};
  mine.owed = [{ round: 30, amount: 36n * DOLLAR, staked: DOLLAR, net: 35n * DOLLAR }];
  mine.collect = () => new Promise<void>((then) => { done = then; });
  at = closes(30) + 7001;
  tick();
  await settled();
  sees(31, none, { stage: 2n, number: 17 }, -1);
  at = closes(30) + 12_000;
  tick();
  await settled();
  assert.equal(options.stays(), "$36.00 to collect");
  done();
  mine.owed = [];
  await settled();
  assert.equal(options.stays(), undefined);
});

test("a ball that waits for Stellar into the next round still counts, and its bets are theirs until it rests", async () => {
  const none = Array(SPOTS).fill(0n), bets = none.with(17, DOLLAR);
  mine.owed = [];
  const sees = (round: number, mine: bigint[], ball?: object, before?: object) =>
    show({ mark: guess.mark, isTold: true, round, funds: { held: 0n }, bets: { all: mine, mine, computers: none }, balls: [[round, ball], [round - 1, before]] });
  const goTo = async (now: number) => { at = now; tick(); await settled(); };
  await goTo(closes(40) - 100);
  sees(40, bets, { stage: 0n });
  await goTo(closes(40) + 8000);
  sees(41, none, undefined, { stage: 1n });
  await goTo(closes(40) + 9000);
  assert.equal(options.stays(), "$1.00 in bets");
  mine.owed = [{ round: 40, amount: 36n * DOLLAR, staked: DOLLAR, net: 35n * DOLLAR }];
  sees(41, none, undefined, { stage: 2n, number: 17 });
  await goTo(closes(40) + 11_400);
  assert.equal(options.stays(), "$1.00 in bets", "it still slows down");
  let done = () => {};
  mine.collect = () => new Promise<void>((then) => { done = then; });
  await goTo(closes(40) + 11_600);
  assert.equal(options.stays(), "$36.00 to collect");
  done();
});
