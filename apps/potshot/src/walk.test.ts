import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Block, distance, floor, JUMP, LEASH, passes, type Point, SPEED } from "./arena.ts";
import { Path } from "./path.ts";
import { TICK, Walker } from "./walk.ts";

/** Read from the contract, so that this cannot drift from it. */
const source = readFileSync(new URL("../contract/src/arena.rs", import.meta.url), "utf8");
const list = source.slice(source.indexOf("pub const BLOCKS"), source.indexOf("pub const STARTS"));
const blocks: Block[] = [...list.matchAll(/^    block\(([^)]+)\)/gm)].map((found) => {
  const [x, y, wide, deep, z, tall] = found[1]!.split(",").map(Number) as [number, number, number, number, number, number];
  return { low: { x: x - wide / 2, y: y - deep / 2, z }, high: { x: x + wide / 2, y: y + deep / 2, z: z + tall } };
});
const starts = [...source.slice(source.indexOf("pub const STARTS")).matchAll(/^    at\((-?\d+), (-?\d+), 0\)/gm)]
  .map((found) => ({ x: Number(found[1]), y: Number(found[2]), z: 0 }));

const rules = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
const airMs = Number(/AIR_MS: u64 = (\d+)/.exec(rules)![1]);

/** Always the same walk for the same seed. */
function dice(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

test("the arena was read", () => {
  assert.equal(blocks.length, 24);
  assert.equal(starts.length, 10);
});

for (const every of [2, 6, 12]) {
  test(`a wild walk told every ${every} ticks is taken whole`, () => {
    let highest = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const roll = dice(seed * 7919);
      const start = starts[seed % starts.length]!;
      const walker = new Walker(blocks, start);
      const path = new Path(blocks, start);
      let from: Point = path.sent;
      let left = 0;
      let stood = { z: 0, tick: 0 };
      let yaw = 0;
      let turn = 0;
      let keys = { forward: 1, right: 0, jump: false, slow: false };
      for (let i = 1; i <= 120 * 20; i++) {
        if (i % 40 === 0) {
          turn = (roll() - 0.5) * 6;
          keys = { forward: Math.sign(roll() - 0.2), right: Math.round(roll() * 2) - 1, jump: roll() < 0.4, slow: roll() < 0.1 };
        }
        yaw += turn * TICK;
        walker.tick(keys, yaw);
        path.walked(walker.at, walker);
        highest = Math.max(highest, walker.at.z);
        if (i % every) continue;
        left = Math.min(LEASH, left + Math.trunc(SPEED * every * TICK));
        for (const to of path.take()) {
          assert(passes(blocks, from, to), `seed ${seed}: ${JSON.stringify({ from, to })}`);
          left -= distance(from, to);
          const ground = floor(blocks, to);
          if (to.z <= ground) stood = { z: ground, tick: i };
          assert(to.z <= Math.max(ground, stood.z) + JUMP, `seed ${seed}: too high at ${JSON.stringify(to)}`);
          assert((i - stood.tick) * TICK * 1000 <= airMs, `seed ${seed}: too long in the air`);
          from = to;
        }
        assert(left >= 0, `seed ${seed}: ${-left} cm too far`);
        assert(distance(from, walker.at) <= 4, `seed ${seed}: left behind at ${JSON.stringify({ from, at: walker.at })}`);
      }
    }
    assert(highest > 160, "nobody got onto the deck");
  });
}
