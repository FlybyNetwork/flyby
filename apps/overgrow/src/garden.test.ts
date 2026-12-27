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

test("a seed has room while ground is bare, and in a full garden only beside enough of the player's own", () => {
  const cells = (own: number, bare: number) => new Uint8Array(garden.SIDE ** 2).fill(2).fill(1, 0, own).fill(0, own, own + bare);
  assert.equal(garden.hasRoom(cells(0, 576), 0), true);
  assert.equal(garden.hasRoom(cells(0, 60), 0), true);
  assert.equal(garden.hasRoom(cells(0, 5), 0), false);
  assert.equal(garden.hasRoom(cells(9, 0), 0), false, "one seed alone is soon outnumbered");
  assert.equal(garden.hasRoom(cells(100, 0), 0), true);
  assert.equal(garden.hasRoom(cells(100, 0), 3), false);
});

test("the most cells lead, and nobody does if two have as many", () => {
  const cells = (...held: number[]) => Uint8Array.from(held.flatMap((n, seat) => Array(n).fill(seat + 1)));
  assert.equal(garden.leader(cells(3, 5, 4)), 1);
  assert.equal(garden.leader(cells(5, 5, 4)), undefined);
  assert.equal(garden.leader(new Uint8Array(garden.SIDE ** 2)), undefined);
});
