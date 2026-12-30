import assert from "node:assert/strict";
import { test } from "node:test";
import { Bets } from "./bets.ts";
import { COLUMN, DOLLAR, Heights, inUnits } from "./market.ts";

const ROW = 500_000_000;
const C = 340_000_000;
/** The square's prices: from `LOW`, up to but not with `LOW + ROW`. */
const [SQUARE, LOW] = [10_000, 10_000 * ROW];
const FAR = LOW - 3 * ROW;
const [me, you] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
type Placed = Parameters<Bets["open"]>[0];
type Landed = Parameters<Bets["land"]>[0];
type Settled = Parameters<Bets["settle"]>[0];

const placed = (row = SQUARE, player = me, column = C, block = 5n) =>
  ({ name: "TapEvent", topics: { player }, fields: { column: BigInt(column), row: BigInt(row), stake: DOLLAR }, block }) as unknown as Placed;
/** `stake` and `payout` are of all that counts there. */
const landed = (row = SQUARE, player = me, payout = 3n * DOLLAR, stake = DOLLAR) =>
  ({ name: "LandEvent", topics: { player }, fields: { column: BigInt(C), row: BigInt(row), stake, payout } }) as unknown as Landed;
/** A tap that counts. */
const open = (bets: Bets, tap = placed()) => (bets.open(tap), bets.land(landed(Number(tap.fields.row))));
const settled = (paid: bigint, stake = DOLLAR, block = 9n) =>
  ({ name: "SettleEvent", topics: { player: me }, fields: { column: BigInt(C), row: BigInt(SQUARE), stake, paid }, block }) as unknown as Settled;
/** What was read of a square, by default before all that is heard here. */
const has = (stake: number, payout: number, waiting: number, { column = C, row = SQUARE, tapped = 1n, back = 0n } = {}) => ({ column, row, stake, payout, waiting, tapped, back });
/** Milliseconds, that many seconds into the column. */
const into = (seconds: number) => (C * COLUMN + seconds) * 1000;

function page() {
  let time = 1000;
  const heights = new Heights(BigInt(ROW));
  const bets = new Bets(heights, () => time);
  return { bets, heights, state: () => bets.mine.get(`${C}/${SQUARE}`)?.state, wait: (ms: number) => (time += ms) };
}

test("a tap says at which odds it counts, also on top of another one", () => {
  const { bets } = page();
  bets.send(C, SQUARE, 1, 30);
  bets.open(placed());
  assert.deepEqual(bets.land(landed(SQUARE, me, 18n * DOLLAR))!.landed, { seen: 30, pays: 18 });
  bets.send(C, SQUARE, 1, 20);
  bets.open(placed());
  assert.deepEqual(bets.land(landed(SQUARE, me, 39n * DOLLAR, 2n * DOLLAR))!.landed, { seen: 20, pays: 21 });
});

test("a touch in the first second is a hit at once, and counts once until the session pays", () => {
  const { bets, state } = page();
  open(bets);
  assert.deepEqual(bets.price(LOW + 1, into(-0.5)), [], "the column has not begun");
  assert.deepEqual(bets.price(FAR, into(-0.2)), []);
  assert.equal(bets.coming, 0n);
  assert.equal(bets.price(LOW + 1, into(0.05)).length, 1);
  assert.equal(state(), "hit");
  assert.equal(bets.coming, 3n * DOLLAR);
  assert.deepEqual(bets.price(LOW + 2, into(0.1)), [], "no second time");
  const end = bets.settle(settled(3n * DOLLAR))!;
  assert.deepEqual([end.wasHit, state(), bets.coming], [true, "won", 0n]);
  assert.equal(bets.settle(settled(3n * DOLLAR)), undefined);
  assert.equal(bets.open(placed()), undefined, "late news of the tap opens nothing");
});

test("the price in force as the column begins counts with its first price, as in the feed's contract", () => {
  const { bets } = page();
  open(bets);
  bets.price(LOW, into(-0.1));
  assert.equal(bets.price(FAR, into(0.1)).length, 1);
});

test("the lower edge belongs to a square and the upper one does not", () => {
  for (const [price, hit] of [[LOW, 1], [LOW - 1, 0], [LOW + ROW - 1, 1], [LOW + ROW, 0]] as const) {
    const { bets } = page();
    open(bets);
    assert.equal(bets.price(price, into(1)).length, hit, String(price - LOW));
  }
});

test("squares are as tall as their column has them", () => {
  for (const [height, hit] of [[ROW, 0], [2 * ROW, 1]] as const) {
    const { bets, heights } = page();
    heights.set(C, height);
    heights.set(C + 1, 5 * ROW);
    open(bets);
    // In the upper half of a square of twice the height, whose lower edge is at twice the price too.
    assert.equal(bets.price(SQUARE * 2 * ROW + 1.5 * ROW, into(1)).length, hit, `${height}`);
  }
});

test("a jump over the whole square touches it, unless seconds are missing between", () => {
  const over = (seconds: number) => {
    const { bets } = page();
    open(bets);
    bets.price(LOW - 1, into(0.9));
    return bets.price(LOW + 4 * ROW, into(0.9 + seconds)).length;
  };
  assert.equal(over(0.05), 1, "in one second");
  assert.equal(over(0.2), 1, "into the next");
  assert.equal(over(2.2), 0, "nobody saw a price there");
});

test("a tap that was decided too late counts at 1x, and a touch pays its stake back", () => {
  const { bets, state } = page();
  bets.send(C, SQUARE, 1, 3);
  bets.open(placed());
  assert.deepEqual(bets.land(landed(SQUARE, me, DOLLAR))!.landed, { seen: 3, pays: 1 });
  bets.price(LOW, into(0.5));
  const { mark, wasHit } = bets.settle(settled(DOLLAR))!;
  assert.deepEqual([wasHit, state(), mark.counts.payout], [true, "back", 1], "given back and not won");
});

test("a void column takes a touched square back", () => {
  const { bets, state } = page();
  open(bets);
  bets.price(LOW, into(0.5));
  const end = bets.settle(settled(DOLLAR))!;
  assert.deepEqual([end.wasHit, state(), bets.coming], [true, "back", 0n]);
});

test("a page opened between the touch and the settlement finds the touch in what the contract kept", () => {
  for (const known of [true, false]) {
    const { bets, state } = page();
    // This page's own first price is from after the touch.
    bets.price(FAR, into(1.5));
    if (known) bets.recall(C * COLUMN + 1, FAR, LOW);
    assert.equal(open(bets)?.state, known ? "hit" : "open");
    if (!known) assert.equal(bets.recall(C * COLUMN + 1, FAR, LOW).length, 1);
    assert.equal(bets.coming, 3n * DOLLAR);
    assert.equal(bets.settle(settled(3n * DOLLAR))!.wasHit, true);
    assert.deepEqual([state(), bets.coming], ["won", 0n]);
  }
});

test("a tap that is on its way, or was not taken, does not win", () => {
  const { bets, wait } = page();
  const { mark, tap } = bets.send(C, SQUARE, 1, 3);
  assert.deepEqual(bets.price(LOW, into(0)), []);
  assert.ok(bets.has(C, SQUARE));
  bets.drop(mark, tap);
  assert.deepEqual([bets.has(C, SQUARE), bets.running.length, bets.coming], [false, 0, 0n]);
  assert.ok(bets.mine.size, "it fades");
  wait(4000);
  bets.sweep(into(0));
  assert.equal(bets.mine.size, 0);
  // It had landed after all.
  assert.equal(open(bets)?.state, "hit");
});

test("a tap shows as placed only once the contract decided that it counts, and one that does not leaves its square free", () => {
  const { bets, state } = page();
  bets.send(C, SQUARE, 1, 3);
  assert.equal(bets.land(landed()), undefined, "the session is not known to have it");
  assert.equal(bets.open(placed())?.state, "sending");
  assert.deepEqual([bets.price(LOW, into(0)), bets.coming], [[], 0n]);
  assert.equal(bets.land(landed())?.state, "hit", "what the line did meanwhile counts");
  assert.equal(bets.land(landed()), undefined);
  assert.equal(bets.refuse(settled(DOLLAR)), undefined, "it is decided once");
  assert.equal(state(), "hit");

  const other = page();
  other.bets.open(placed());
  assert(other.bets.refuse(settled(DOLLAR)));
  assert.equal(other.bets.mine.size, 0, "its odds show again at once");
  assert.deepEqual([other.bets.has(C, SQUARE), other.bets.land(landed())], [false, undefined]);
  assert.equal(open(other.bets)?.state, "open", "the square can be tapped again");
});

test("others' taps show once they count", () => {
  const { bets } = page();
  const turnedDown = { ...settled(DOLLAR), topics: { player: you } } as Settled;
  bets.see(placed(SQUARE, you));
  assert.equal(bets.others.size, 0);
  bets.see(turnedDown);
  bets.see(landed(SQUARE, you));
  assert.equal(bets.others.size, 0);
  bets.see(placed(SQUARE, you));
  bets.see(landed(SQUARE, you));
  assert.equal(bets.others.size, 1);
});

test("of two taps of another player on a square the second shows, also if the first came back", () => {
  const { bets } = page();
  const turnedDown = { ...settled(DOLLAR), topics: { player: you } } as Settled;
  bets.see(placed(SQUARE, you));
  bets.see(placed(SQUARE, you));
  bets.see(turnedDown);
  assert.equal(bets.others.size, 0);
  bets.see(landed(SQUARE, you));
  assert.equal(bets.others.get(`${C}/${SQUARE}`)?.length, 1);
});

test("two taps that a reload found undecided count one after the other", () => {
  const { bets } = page();
  const shows = () => { const { stake, payout, counts, waits } = bets.mine.get(`${C}/${SQUARE}`)!; return [stake, payout, counts.stake, waits.length]; };
  bets.restore([has(0, 0, 2)], 1000, true);
  bets.land(landed());
  assert.deepEqual(shows(), [2, 4, 1, 1]);
  bets.land(landed(SQUARE, me, 6n * DOLLAR, 2n * DOLLAR));
  assert.deepEqual(shows(), [2, 6, 2, 0]);

  const other = page().bets;
  other.restore([has(0, 0, 2)], 1000, true);
  assert.equal(other.refuse(settled(DOLLAR))?.stake, 1);
  assert.equal(open(other)?.counts.stake, 1);
});

test("others' taps keep their place and colour, light up at the touch and go with their column", () => {
  const { bets } = page();
  for (const player of [you, me, you]) for (const event of [placed(SQUARE, player), landed(SQUARE, player)]) bets.see(event);
  const there = [...bets.others.values()][0]!;
  assert.equal(there.length, 2, "each player once");
  assert.notEqual(there[0]!.player, there[1]!.player);
  const again = page().bets;
  again.see(placed(3, you));
  again.see(landed(3, you));
  assert.equal([...again.others.values()][0]![0]!.colour, there[0]!.colour);
  assert.deepEqual(bets.price(LOW, into(2)), [], "none of the player's own");
  assert.ok(there.every(({ hit }) => hit));
  bets.sweep(into(COLUMN));
  assert.equal(bets.others.size, 1);
  bets.sweep(into(COLUMN + 4));
  assert.equal(bets.others.size, 0);
});

test("a square keeps what it was to pay until it lands, and then has what it pays", () => {
  const { bets } = page();
  bets.send(C, SQUARE, 1, 3.2);
  assert.equal(bets.open(placed())?.payout, 3.2);
  const mark = bets.land(landed(SQUARE, me, 31n * DOLLAR / 10n))!;
  assert.deepEqual([mark.was, mark.payout], [3.2, 3.1]);
});

test("what the keeper leaves undone the page asks for itself, again and again", () => {
  const { bets, wait } = page();
  const calls = (seconds: number) => bets.overdue(into(seconds)).map(({ call }) => call);
  bets.send(C, SQUARE, 1, 3);
  wait(5000);
  assert.deepEqual(calls(-4), [], "nobody knows whether the session has it");
  bets.open(placed());
  wait(750);
  assert.deepEqual(calls(-4), []);
  wait(100);
  assert.deepEqual([calls(-4), calls(-4)], [["land"], []]);
  wait(700);
  assert.deepEqual(calls(-3), ["settle"], "the stake comes back after a second");
  bets.land(landed());
  wait(700);
  assert.deepEqual([calls(4.9), calls(COLUMN + 2)], [[], []], "the keeper has its time");
  assert.deepEqual(calls(COLUMN + 3), ["settle"]);
  bets.price(LOW, into(1));
  wait(3100);
  assert.deepEqual(calls(4), ["settle"], "a hit is paid at once");
  bets.settle(settled(3n * DOLLAR));
  wait(3100);
  assert.deepEqual(calls(COLUMN + 9), []);
});

test("a new tap on a square doesn't make the page wait longer for those before it", () => {
  const { bets, wait } = page();
  const calls = () => bets.overdue(into(-3)).map(({ call }) => call);
  for (const n of [0, 1]) {
    if (n) wait(700);
    bets.send(C, SQUARE, 1, 3);
    bets.open(placed());
  }
  assert.deepEqual(calls(), []);
  wait(150);
  assert.deepEqual(calls(), ["land"], "850 ms after the first");
  bets.land(landed());
  wait(600);
  assert.deepEqual(calls(), [], "750 ms after the second");
  wait(100);
  assert.deepEqual(calls(), ["land"]);
});

test("more taps on a square add up, and one that does not count or never came leaves the others", () => {
  const { bets, state } = page();
  const shows = () => { const { stake, payout, waits } = bets.mine.get(`${C}/${SQUARE}`)!; return [stake, Math.round(payout * 100) / 100, waits.length]; };
  bets.send(C, SQUARE, 1, 3);
  bets.send(C, SQUARE, 1, 3);
  assert.deepEqual(shows(), [2, 6, 2]);
  bets.open(placed());
  bets.open(placed());
  bets.land(landed(SQUARE, me, 58n * DOLLAR / 10n, 2n * DOLLAR));
  assert.deepEqual([shows(), state()], [[2, 5.8, 0], "open"]);

  const lost = bets.send(C, SQUARE, 5, 15);
  assert.deepEqual([shows(), state()], [[7, 20.8, 1], "open"]);
  bets.drop(lost.mark, lost.tap);
  assert.deepEqual([shows(), bets.has(C, SQUARE)], [[2, 5.8, 0], true]);

  bets.send(C, SQUARE, 1, 3);
  bets.send(C, SQUARE, 0.1, 0.3);
  bets.open(placed());
  const back = bets.refuse(settled(DOLLAR))!;
  assert.deepEqual([back.stake, Math.round(back.payout), shows()], [1, 3, [2.1, 6.1, 1]]);
  bets.price(LOW, into(1));
  assert.equal(state(), "hit");
});

test("what the session has of a square is what it shows, whatever was missed or heard twice", () => {
  const { bets, wait } = page();
  const shows = () => { const { stake, payout, counts, waits } = bets.mine.get(`${C}/${SQUARE}`)!; return [stake, payout, counts.stake, waits.length]; };
  bets.restore([has(1, 3, 0.1)], 1000, true);
  assert.deepEqual(shows(), [1.1, 3.1, 1, 1], "a page that knew nothing");
  bets.send(C, SQUARE, 1, 4);
  bets.restore([has(2.1, 7, 0)], 1000, true);
  assert.deepEqual(shows(), [2.1, 7, 2.1, 0], "and one that heard no answer");
  bets.open(placed());
  bets.restore([has(2.1, 7, 0)], 1000, true);
  assert.equal(shows()[3], 1, "the history may not have it yet");
  wait(5000);
  assert.deepEqual(bets.restore([has(2.1, 7, 0)], 6000, true).gone, []);
  assert.deepEqual(shows(), [2.1, 7, 2.1, 0], "it was the news of an old one");

  assert.equal(bets.restore([], 6000, false).gone.length, 0, "others' taps may hide it");
  assert.equal(bets.restore([], 6000, true).gone.length, 1, "a restart undid it");
  assert.equal(bets.has(C, SQUARE), false);
});

test("a square that the session does not have goes only if the session had it, and not too long ago", () => {
  const { bets, wait } = page();
  bets.send(C, 1, 1, 3);
  bets.restore([has(1, 3, 0, { column: C - 60, row: 2 })], 1000, true);
  bets.open(placed(3));
  wait(5000);
  assert.deepEqual(bets.restore([has(1, 3, 0, { row: 4 })], 6000, true).gone.map(({ row }) => row), [3]);
  assert.deepEqual([1, 3, 4].map((row) => bets.has(C, row)), [true, false, true]);
  assert(bets.has(C - 60, 2), "further back than the history goes");
});

test("a square from before what the session still has is not called undone", () => {
  const { bets, wait } = page();
  for (const column of [C - 2, C - 1, C, C + 1]) bets.open(placed(1, me, column));
  wait(5000);
  const has = { column: C + 1, row: 1, stake: 1, payout: 3, waiting: 0, tapped: 0n, back: 0n };
  const { gone, isOld } = bets.restore([has], 6000, true, C);
  assert.deepEqual([gone.length, isOld], [1, true]);
  assert.deepEqual([C - 2, C - 1, C, C + 1].map((column) => bets.has(column, 1)), [false, false, false, true]);
  bets.open(placed(2, me, C - 1));
  wait(5000);
  assert.deepEqual(bets.restore([has], 11_000, true, C), { gone: [], isOld: true, isLess: false, again: Infinity });
});

test("what is on its way is counted in whole units", () => {
  const { bets } = page();
  bets.open(placed());
  bets.land(landed(SQUARE, me, inUnits(0.246)));
  bets.price(LOW, into(0));
  assert.equal(bets.coming, 2_460_000n);
});

test("a square whose stake came back is not opened again by what was read before", () => {
  const { bets, wait } = page();
  bets.open(placed());
  bets.refuse(settled(DOLLAR));
  bets.restore([has(0, 0, 1, { tapped: 5n })], 1000, true);
  wait(60_000);
  assert.deepEqual([bets.running, bets.overdue(into(0))], [[], []]);
  // A tap after that is another one.
  bets.restore([has(0, 0, 1, { tapped: 12n, back: 9n })], 61_000, true);
  assert.equal(bets.running.length, 1);
});

test("a tap that was read before it is heard is one tap", () => {
  const { bets } = page();
  bets.restore([has(0, 0, 1, { tapped: 5n })], 1000, true);
  assert.equal(bets.open(placed()), undefined);
  assert.equal(bets.mine.get(`${C}/${SQUARE}`)!.stake, 1);
  bets.open(placed(SQUARE, me, C, 6n));
  assert.equal(bets.mine.get(`${C}/${SQUARE}`)!.stake, 2, "the next is one more");
});

test("the balance leaves out each tap that is on its way, also the second on a square", () => {
  const { bets } = page();
  const [first, second] = [bets.send(C, SQUARE, 5, 15), bets.send(C, SQUARE, 5, 15)];
  assert.equal(bets.sending, 10n * DOLLAR);
  bets.taken(first.tap);
  assert.equal(bets.sending, 5n * DOLLAR);
  bets.drop(second.mark, second.tap);
  assert.equal(bets.sending, 0n);
});

test("a tap that the session took goes once it was decided unheard, alone or on top of others", () => {
  for (const counts of [0, 1]) {
    const { bets, wait } = page();
    if (counts) open(bets);
    bets.taken(bets.send(C, SQUARE, 2, 6).tap);
    wait(5000);
    const { gone } = bets.restore(counts ? [has(1, 3, 0)] : [], 6000, true);
    assert.equal(gone.length, counts ? 0 : 1);
    assert.equal(bets.running.reduce((sum, { stake }) => sum + stake, 0), counts);
  }
});

test("a stake that came back unheard goes with the read after the one that is too early to tell", () => {
  for (const counts of [0, 1]) {
    const { bets, wait } = page();
    if (counts) open(bets);
    wait(1000);
    const { tap } = bets.send(C, SQUARE, 5, 15);
    wait(80);
    bets.taken(tap);
    wait(1920);
    const now = counts ? [has(1, 3, 0, { back: 9n })] : [];
    const early = bets.restore(now, 3000, true);
    assert.deepEqual([early.gone.length, early.isLess, bets.running[0]!.stake], [0, false, 5 + counts]);
    assert(early.again > 0 && early.again <= 2001, `${early.again}`);
    wait(early.again);
    const { gone, isLess, again } = bets.restore(now, 3000 + early.again, true);
    assert.deepEqual([gone.length, isLess, again], [counts ? 0 : 1, !!counts, Infinity]);
    assert.deepEqual(bets.running.map(({ stake, payout }) => [stake, payout]), counts ? [[1, 3]] : []);
    assert.equal(bets.restore(now, 9000, true).isLess, false, "it is told once");
  }
});

test("a square that was paid shows what was paid, though a stake on top of it came back unheard", () => {
  const { bets } = page();
  open(bets);
  bets.taken(bets.send(C, SQUARE, 5, 15).tap);
  bets.price(LOW, into(0));
  const { mark } = bets.settle(settled(3n * DOLLAR))!;
  assert.deepEqual([mark.state, mark.stake, mark.payout, bets.coming], ["won", 1, 3, 0n]);
});

test("a stake that came back is news where no tap waits for it: after a reload, also beside what counts there, or once its tap was given up", () => {
  const back = [{ ...settled(DOLLAR), fields: { ...settled(DOLLAR).fields, counted: false } } as Settled];
  const { bets } = page();
  assert.deepEqual(bets.unawaited(back), back, "this page never had it");
  bets.send(C, SQUARE, 1, 3);
  bets.open(placed());
  assert.deepEqual(bets.unawaited(back), [], "its square tells of it");
  bets.land(landed());
  assert.deepEqual(bets.unawaited(back), back, "another tap counts there");
  const { mark } = bets.send(C, SQUARE + 1, 1, 3);
  const other = [{ ...back[0]!, fields: { ...back[0]!.fields, row: BigInt(SQUARE + 1) } }];
  assert.deepEqual(bets.unawaited(other), []);
  bets.drop(mark);
  assert.deepEqual(bets.unawaited(other), other);
  assert.deepEqual(bets.unawaited([{ ...back[0]!, fields: { ...back[0]!.fields, counted: true } }, placed()]), [], "a square that ended is told of elsewhere");
});

test("a tap that came back says since when the session had it", () => {
  const { bets, wait } = page();
  bets.open(placed());
  wait(1000);
  assert.equal(bets.refuse(settled(DOLLAR))!.since, 1000);
});

test("what a second tap on a square counts at is told in hundredths, however sums of dollars come out", () => {
  const units = (amount: bigint) => Number(amount) / Number(DOLLAR);
  for (const stakes of [[1, 1], [1, 0.1], [0.1, 5], [5, 0.1], [0.1, 0.1]]) for (let pays = 105; pays <= 1000; pays++) for (const late of [false, true]) {
    const { bets } = page();
    const [first, second] = stakes.map(inUnits) as [bigint, bigint];
    const its = (stake: bigint) => (stake * BigInt(pays)) / 100n;
    const tap = (stake: bigint, all: bigint, payout: bigint) => {
      bets.send(C, SQUARE, units(stake), units(its(stake)));
      const { fields, ...event } = placed();
      bets.open({ ...event, fields: { ...fields, stake } } as Placed);
      return bets.land(landed(SQUARE, me, payout, all))!.landed;
    };
    tap(first, first, its(first));
    const told = tap(second, first + second, its(first) + (late ? second : its(second)));
    assert.deepEqual(told, { seen: pays / 100, pays: late ? 1 : pays / 100 });
  }
});
