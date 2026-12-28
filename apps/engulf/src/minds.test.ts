import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GOOD, NEW, SPARED_MS, TEMPERS, think } from "./minds.ts";
import { Arena, ARENA, BEAT_MS, PIECES, radius, SEATS, STAKE, STILL, VIRUS, type Wish } from "./rules.ts";

/** Whether one who comes among six of our bots is eaten while those spare them. */
function isEaten(seed: number, mind: typeof NEW) {
  const arena = new Arena(BigInt(seed) * 7919n), random = () => arena.roll(1 << 20) / (1 << 20);
  arena.pool = 6 * STAKE;
  const minds = [mind, ...Object.values(TEMPERS), ...Object.values(TEMPERS)];
  const wishes: Wish[] = Array.from({ length: SEATS }, () => STILL), looks = Array<number>(SEATS).fill(0), spared = new Set([0]);
  // They were there before, and have grown.
  for (let seat = 1; seat < minds.length; seat++) arena.enter(seat, ARENA, 2 * STAKE);
  arena.enter(0, ARENA);
  for (let now = 0; now < SPARED_MS; now += BEAT_MS) {
    const worths = arena.worths();
    if (!worths[0]) return true;
    for (const [seat, temper] of minds.entries()) {
      if (!worths[seat]) (wishes[seat] = STILL), arena.enter(seat, ARENA);
      else if (now >= looks[seat]!) {
        wishes[seat] = { ...think(seat, { ...arena, side: ARENA, safe: arena.safe(), spared: seat ? spared : undefined }, wishes[seat]!, temper, random), leaves: false };
        looks[seat] = now + temper.looks * (0.7 + 0.6 * random());
      }
    }
    arena.step(wishes, BEAT_MS, ARENA);
  }
  return false;
}

test("our bots leave a newcomer alone for as long as the page says", () => {
  assert.match(readFileSync(new URL("../about/index.html", import.meta.url), "utf8"), new RegExp(`for your first ${SPARED_MS / 1000} seconds`));
  for (const mind of [NEW, GOOD]) assert.deepEqual(Array.from({ length: 10 }, (_, i) => i + 1).filter((seed) => isEaten(seed, mind)), []);
});

test("nor do they shoot a hexagon at them", () => {
  const cell = (seat: number, x: number, worth: number) => ({ id: seat * PIECES, at: { x, y: 0 }, worth });
  const [small, big] = [1.2 * STAKE, 5 * STAKE], v = radius(small) + 2 * VIRUS;
  const sight = { pieces: [cell(0, 0, small), cell(1, v + radius(big) + VIRUS, big)], viruses: [{ at: { x: v, y: 0 } }], dots: [], side: ARENA };
  const shoots = (spared?: Set<number>) => think(0, { ...sight, spared }, STILL, { ...TEMPERS.bold!, fear: 0 }).shots;
  assert.deepEqual([shoots(), shoots(new Set([1]))], [1, 0]);
});
