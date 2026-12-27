import assert from "node:assert/strict";
import { test } from "node:test";
import { Bets } from "./bets.ts";
import { COLUMN, DOLLAR, inUnits } from "./market.ts";

const ROW = 500_000_000;
const C = 340_000_000;
/** The square's prices: from `LOW`, up to but not with `LOW + ROW`. */
const [SQUARE, LOW] = [10_000, 10_000 * ROW];
const FAR = LOW - 3 * ROW;
const [me, you] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
type Placed = Parameters<Bets["open"]>[0];
type Settled = Parameters<Bets["settle"]>[0];

const placed = (row = SQUARE, player = me, column = C) =>
  ({ name: "TapEvent", topics: { player }, fields: { column: BigInt(column), row: BigInt(row), stake: DOLLAR, payout: 3n * DOLLAR } }) as unknown as Placed;
const settled = (paid: bigint) =>
  ({ name: "SettleEvent", topics: { player: me }, fields: { column: BigInt(C), row: BigInt(SQUARE), stake: DOLLAR, paid } }) as unknown as Settled;
/** Milliseconds, that many seconds into the column. */
const into = (seconds: number) => (C * COLUMN + seconds) * 1000;

function page() {
  let time = 1000;
  const bets = new Bets(BigInt(ROW), () => time);
  return { bets, state: () => bets.mine.get(`${C}/${SQUARE}`)?.state, wait: (ms: number) => (time += ms) };
}

test("a touch in the first second is a hit at once, and counts once until the session pays", () => {
  const { bets, state } = page();
  bets.open(placed());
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
  bets.open(placed());
  bets.price(LOW, into(-0.1));
  assert.equal(bets.price(FAR, into(0.1)).length, 1);
});

test("the lower edge belongs to a square and the upper one does not", () => {
  for (const [price, hit] of [[LOW, 1], [LOW - 1, 0], [LOW + ROW - 1, 1], [LOW + ROW, 0]] as const) {
    const { bets } = page();
    bets.open(placed());
    assert.equal(bets.price(price, into(1)).length, hit, String(price - LOW));
  }
});

test("squares are as tall as the market has them, once the page knows", () => {
  for (const [height, hit] of [[ROW, 0], [2 * ROW, 1]] as const) {
    const { bets } = page();
    bets.height = height;
    bets.open(placed());
    // In the upper half of a square of twice the height, whose lower edge is at twice the price too.
    assert.equal(bets.price(SQUARE * 2 * ROW + 1.5 * ROW, into(1)).length, hit, `${height}`);
  }
});

test("a jump over the whole square touches it, unless seconds are missing between", () => {
  const over = (seconds: number) => {
    const { bets } = page();
    bets.open(placed());
    bets.price(LOW - 1, into(0.9));
    return bets.price(LOW + 4 * ROW, into(0.9 + seconds)).length;
  };
  assert.equal(over(0.05), 1, "in one second");
  assert.equal(over(0.2), 1, "into the next");
  assert.equal(over(2.2), 0, "nobody saw a price there");
});

test("a void column takes a touched square back", () => {
  const { bets, state } = page();
  bets.open(placed());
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
    assert.equal(bets.open(placed())?.state, known ? "hit" : "open");
    if (!known) assert.equal(bets.recall(C * COLUMN + 1, FAR, LOW).length, 1);
    assert.equal(bets.coming, 3n * DOLLAR);
    assert.equal(bets.settle(settled(3n * DOLLAR))!.wasHit, true);
    assert.deepEqual([state(), bets.coming], ["won", 0n]);
  }
});

test("a tap that is on its way, or was not taken, does not win", () => {
  const { bets, wait } = page();
  const mark = bets.send(C, SQUARE, 1, 3);
  assert.deepEqual(bets.price(LOW, into(0)), []);
  assert.ok(bets.has(C, SQUARE));
  bets.drop(mark);
  assert.deepEqual([bets.has(C, SQUARE), bets.running.length, bets.coming], [false, 0, 0n]);
  assert.ok(bets.mine.size, "it fades");
  wait(4000);
  bets.sweep(into(0));
  assert.equal(bets.mine.size, 0);
  // It had landed after all.
  assert.equal(bets.open(placed())?.state, "hit");
});

test("others' taps keep their place and colour, light up at the touch and go with their column", () => {
  const { bets } = page();
  for (const player of [you, me, you]) bets.see(placed(SQUARE, player));
  const there = [...bets.others.values()][0]!;
  assert.equal(there.length, 2, "each player once");
  assert.notEqual(there[0]!.player, there[1]!.player);
  const again = page().bets;
  again.see(placed(3, you));
  assert.equal([...again.others.values()][0]![0]!.colour, there[0]!.colour);
  assert.deepEqual(bets.price(LOW, into(2)), [], "none of the player's own");
  assert.ok(there.every(({ hit }) => hit));
  bets.sweep(into(COLUMN));
  assert.equal(bets.others.size, 1);
  bets.sweep(into(COLUMN + 4));
  assert.equal(bets.others.size, 0);
});

test("what is on its way is counted in whole units", () => {
  const { bets } = page();
  const event = placed();
  event.fields.payout = inUnits(0.246);
  bets.open(event);
  bets.price(LOW, into(0));
  assert.equal(bets.coming, 2_460_000n);
});
