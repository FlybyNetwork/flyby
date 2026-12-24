import assert from "node:assert/strict";
import { test } from "node:test";
import { blocks, starts } from "./arena.fixture.ts";
import { sees, Ways } from "./bot.ts";
import { TICK, Walker } from "./walk.ts";

const ways = new Ways(blocks);

test("there is a way between all starts, and onto the deck", () => {
  const places = [...starts, { x: 200, y: 200, z: 160 }].map((p) => ways.near(p));
  for (const from of places) for (const to of places) {
    if (from !== to) assert(ways.way(from, to).length, `${from} to ${to}`);
  }
});

test("a walk along a way gets there", () => {
  for (const start of starts) {
    const walker = new Walker(blocks, start);
    for (const spot of ways.way(ways.near(start), ways.near({ x: 200, y: 200, z: 160 }))) {
      const to = ways.spots[spot]!;
      let ticks = 0;
      while (Math.hypot(to.x - walker.at.x, to.y - walker.at.y) >= 25) {
        walker.tick({ forward: 1, right: 0, jump: false, slow: false }, Math.atan2(to.x - walker.at.x, to.y - walker.at.y));
        assert(ticks++ < 1.5 / TICK, `stuck at ${JSON.stringify(walker.at)}`);
      }
    }
    assert.equal(walker.at.z, 160);
  }
});

test("nobody sees through the long walls", () => {
  assert(!sees(blocks, { x: -600, y: 700, z: 0 }, { x: -600, y: 1300, z: 0 }));
  assert(sees(blocks, { x: 1700, y: 1700, z: 0 }, { x: 0, y: 1700, z: 0 }));
});
