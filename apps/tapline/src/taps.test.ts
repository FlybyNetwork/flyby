import assert from "node:assert/strict";
import { test } from "node:test";
import { DOLLAR } from "./market.ts";
import { squaresOf } from "./taps.ts";

type Event = Parameters<typeof squaresOf>[0][number];
const at = (row: number) => ({ column: 100n, row: BigInt(row) });
const tapped = (row: number, stake: bigint) => ({ name: "TapEvent", fields: { ...at(row), stake: stake * DOLLAR } }) as Event;
const landed = (row: number, stake: bigint, payout: bigint) => ({ name: "LandEvent", fields: { ...at(row), stake: stake * DOLLAR, payout: payout * DOLLAR } }) as Event;
const ended = (row: number, stake: bigint, counted: boolean) => ({ name: "SettleEvent", fields: { ...at(row), stake: stake * DOLLAR, counted } }) as Event;

test("a square has what counts and what waits of all its taps", () => {
  const squares = squaresOf([
    tapped(1, 1n), tapped(1, 5n), tapped(1, 2n), landed(1, 1n, 3n), landed(1, 6n, 20n),
    tapped(2, 1n), tapped(2, 1n), ended(2, 1n, false),
    tapped(3, 1n), landed(3, 1n, 3n), ended(3, 1n, true),
    tapped(4, 1n), ended(4, 1n, false),
  ]);
  assert.deepEqual(squares, [
    { column: 100, row: 1, stake: 6, payout: 20, waiting: 2 },
    { column: 100, row: 2, stake: 0, payout: 0, waiting: 1 },
  ]);
});
