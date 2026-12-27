import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { toBase58 } from "@thruputchain/client";
import { address } from "../../pretend.ts";
import * as garden from "./garden.ts";

test("the page's constants are the contract's", () => {
  const rust = ["lib.rs", "garden.rs"]
    .map((file) => readFileSync(new URL(`../contract/src/${file}`, import.meta.url), "utf8"))
    .join("\n");
  for (const name of ["SIDE", "SEATS", "BEAT_MS", "ROUND", "REST", "SEED_MS"] as const) {
    assert.equal(garden[name], Number(rust.match(new RegExp(`const ${name}: \\w+ = (\\d+);`))?.[1]), name);
  }
});

test("a player is listed with their place also below the first five", () => {
  const winners = Array.from({ length: 20 }, (_, i) => ({ player: address(i + 1), wins: 30 - i }));
  const places = (me: number) => garden.leaders(winners, toBase58(address(me))).map(({ place, wins }) => [place, wins]);
  const first = [[1, 30], [2, 29], [3, 28], [4, 27], [5, 26]];
  assert.deepEqual(places(8), [...first, [8, 23]]);
  assert.deepEqual(places(20), [...first, [20, 11]]);
  assert.deepEqual(places(3), first);
  assert.deepEqual(places(99), first);
});
