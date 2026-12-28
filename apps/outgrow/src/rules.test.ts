import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as rules from "./rules.ts";
import { ARENA, Arena, SEATS, side, STILL, type Wish } from "./rules.ts";

const contract = (file: string) => readFileSync(new URL(`../contract/${file}`, import.meta.url), "utf8");

test("the page's numbers are the contract's", () => {
  const source = contract("src/arena.rs") + contract("src/lib.rs");
  const known: Record<string, number> = {};
  for (const [, name, sum] of source.matchAll(/^(?:pub )?const ([A-Z_]+): \w+ = ([^;[]+);$/gm)) {
    const value = sum!.replace(/_(?=\d)/g, "").replace(/[A-Z_]{2,}/g, (other) => String(known[other]));
    if (/^[\d\s*/+-]+$/.test(value)) known[name!] = Math.trunc(Number(new Function(`return ${value}`)()));
  }
  let compared = 0;
  for (const [name, value] of Object.entries(rules)) {
    if (typeof value !== "number") continue;
    assert.equal(value, known[name], name);
    compared++;
  }
  assert.ok(compared > 35, String(compared));
});

/** As in the contract's tests. */
function dice(state: bigint) {
  const mask = (1n << 64n) - 1n;
  return (most: number) => {
    state ^= (state << 13n) & mask;
    state ^= state >> 7n;
    state ^= (state << 17n) & mask;
    return Number((state >> 20n) % BigInt(most));
  };
}

test("the page's rules come to the same as the contract's", () => {
  const roll = dice(21n), arena = new Arena(5n), wishes: Wish[] = Array.from({ length: SEATS }, () => STILL);
  const rows: string[] = [];
  for (let step = 1; step <= 8000; step++) {
    for (let n = 0; n < SEATS; n++) {
      const kind = roll(200), x = roll(40_000) - 20_000, y = roll(40_000) - 20_000, wish = wishes[n]!;
      if (!arena.worths()[n]) {
        if (kind < 5) (wishes[n] = STILL), arena.enter(n, ARENA);
      } else if (kind < 8) wishes[n] = { ...wish, aim: { x, y } };
      else if (kind < 11) wishes[n] = { ...wish, splits: wish.splits + 1 };
      else if (kind < 20) wishes[n] = { ...wish, shots: wish.shots + 1 };
      else if (kind === 20 && x > 18_000) wishes[n] = { ...wish, leaves: true };
    }
    const outs = arena.step(wishes, 30 + roll(60), side(40_000 - (step % 4000) * 10));
    const count = step % 4000 ? outs.length : arena.finish().length;
    if (step % 100) continue;
    const sum = (of: (p: rules.Piece) => number) => arena.pieces.reduce((all, p) => all + of(p), 0);
    const dots = arena.dots.reduce((all, d) => all + BigInt(d.worth) * BigInt(d.at.x + 30_000), 0n);
    const hits = arena.viruses.reduce((all, v) => all + v.hits, 0);
    rows.push([step, arena.random, arena.pool, arena.pieces.length, arena.shots.length, arena.viruses.length, hits, sum((p) => p.at.x), sum((p) => p.at.y), dots, count].join(" "));
  }
  assert.deepEqual(rows, contract("tests/steps.txt").trim().split("\n"));
});
