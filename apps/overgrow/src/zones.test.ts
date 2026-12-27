import assert from "node:assert/strict";
import { test } from "node:test";
import { SIDE } from "./garden.ts";
import { middles, node, outline, WIDE } from "./zones.ts";

const cell = (x: number, y: number) => y * SIDE + x;
/** The loops around these cells. */
function loops(cells: number[], split = false) {
  const held = new Float32Array(WIDE * WIDE), found: [number, number][][] = [];
  for (const one of cells) held[node(one)] = 1;
  outline(held, { moveTo: (x, y) => found.push([[x, y]]), lineTo: (x, y) => found.at(-1)!.push([x, y]), closePath() {} }, () => split);
  return found;
}

test("each zone has one closed outline, also in the corners of the board", () => {
  for (const at of [cell(0, 0), cell(SIDE - 1, 0), cell(0, SIDE - 1), cell(SIDE - 1, SIDE - 1), cell(7, 9)]) {
    const [loop, ...more] = loops([at]);
    assert.equal(more.length, 0);
    assert.equal(loop!.length, 4);
    for (const [x, y] of loop!) assert(x > at % SIDE && x < (at % SIDE) + 1 && y > Math.floor(at / SIDE) && y < Math.floor(at / SIDE) + 1);
  }
  assert.deepEqual(loops([]), []);
});

test("cells that touch at a corner are one zone, as they are neighbours, but not across another pair", () => {
  for (const pair of [[cell(4, 4), cell(5, 5)], [cell(5, 4), cell(4, 5)]]) {
    assert.equal(loops(pair).length, 1);
    assert.equal(loops(pair, true).length, 2);
  }
  assert.equal(loops([cell(4, 4), cell(6, 4)]).length, 2);
});

test("a hole in a zone has an outline of its own", () => {
  const ring = [0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => cell(4 + x, 4 + y))).filter((at) => at !== cell(5, 5));
  assert.equal(loops(ring).length, 2);
});

test("a name goes where a zone is widest, and stays while that is as good", () => {
  const cells = new Uint8Array(SIDE * SIDE);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) cells[cell(3 + x, 3 + y)] = 2;
  for (let x = 8; x < 20; x++) cells[cell(x, 5)] = 2;
  assert.deepEqual(middles(cells, 3, []), [undefined, cell(5, 5), undefined]);
  assert.equal(middles(cells, 3, [undefined, cell(6, 5)])[1], cell(6, 5));
  assert.equal(middles(cells, 3, [undefined, cell(19, 5)])[1], cell(5, 5));
});
