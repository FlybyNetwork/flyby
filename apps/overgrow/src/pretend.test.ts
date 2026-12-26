import assert from "node:assert/strict";
import { test } from "node:test";
import { REST, ROUND, SIDE, sizes } from "./garden.ts";
import { grow, Pretend } from "./pretend.ts";

test("a plant moves onto bare ground, and onto another only where it has more around it", () => {
  const cells = new Uint8Array(SIDE * SIDE);
  const at = 5 * SIDE + 5;
  cells[at - 1] = 1;
  // The fourth neighbour of eight is the one to the left.
  const left = () => 3 / 8;
  assert.equal(grow(cells, left)[at], 1);
  cells[at] = 2;
  assert.equal(grow(cells, left)[at], 1, "one against none");
  cells[at + 1] = cells[at + SIDE] = 2;
  assert.equal(grow(cells, left)[at], 2, "one against two");
});

test("the garden behind the title fills, rests and begins again", () => {
  let turn = 1;
  const random = () => (turn = (turn * 16807) % 2147483647) / 2147483647;
  const garden = new Pretend(random);
  for (let i = 0; i < ROUND; i++) garden.step();
  const full = sizes(garden.cells).filter(Boolean);
  assert.equal(full.length, 5);
  assert(full.reduce((a, b) => a + b) > 0.95 * SIDE * SIDE);
  const { cells } = garden;
  for (let i = 0; i < REST; i++) assert.deepEqual(garden.step().cells, cells);
  assert(sizes(garden.step().cells).reduce((a, b) => a + b) <= 9);
});
