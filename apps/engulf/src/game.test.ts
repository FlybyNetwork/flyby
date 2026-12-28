import assert from "node:assert/strict";
import { test } from "node:test";
import { frameOf } from "./example.ts";
import { gain, Game, money } from "./game.ts";
import { ARENA, Arena, SEATS, STAKE } from "./rules.ts";

test("nobody is shown more than they get", () => {
  assert.equal(money(50_999_999), "5.09");
  assert.equal(money(52_000_000), "5.20");
  assert.equal(money(gain(50_999_999)), "0.09");
  assert.equal(money(-gain(49_950_000)), "0.01");
});

test("a stake that waits counts for whoever put it in, and a cell for what it is worth", () => {
  const game = new Game(), arena = new Arena(3n);
  arena.enter(2, ARENA);
  game.sitters[2] = { name: "ann", life: 1, isIn: false };
  game.sitters[5] = { name: "bob", life: 1, isIn: false };
  assert.equal(game.worthOf(2), STAKE);
  game.step(frameOf(arena, 1000, Array(SEATS).fill(0), []));
  assert.equal(game.worthOf(2), (4 / 5) * STAKE);
  assert.equal(game.worthOf(5), STAKE);
  assert.deepEqual([game.worthOf(4), game.worthOf(-1)], [0, 0]);
});
