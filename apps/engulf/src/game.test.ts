import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { engulf } from "./engulf.ts";
import { frameOf } from "./example.ts";
import { botsCame, type Frame, gain, Game, money } from "./game.ts";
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

const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

/** A session that says what it is told to. */
function following(game: Game) {
  let told!: { take(events: object[]): void };
  game.follow({ client: {}, follow: (what: typeof told) => ((told = what), () => {}) } as never, new Uint8Array(32) as never);
  return told;
}

test("the page reads in the contract's news what the contract has, also if it comes in parts", () => {
  const rows = readFileSync(new URL("../contract/tests/told.txt", import.meta.url), "utf8").trim().split("\n");
  const events = rows.filter((row) => row.startsWith("event")).map((row) => {
    const [, topics, data] = row.split(" ") as [string, string, string];
    return { topics: topics.match(/.{64}/g)!.map((topic) => fromHex(topic)), data: fromHex(data), block: 1 };
  });
  assert.ok(events.length > 1 && events.some(({ data }) => data.length > 896));
  const frames: Frame[] = [];
  const told = following(new Game({ step: (frame) => frames.push(frame) }));
  // As they may come: not all at once.
  for (const event of events) told.take([event]);
  const [one] = frames;
  assert.ok(one && frames.length === 1);
  assert.deepEqual([
    ...[...one.players].map(([seat, { call, safe, leaving }]) => `player ${seat} ${call} ${safe} ${leaving ?? "stays"}`),
    ...[...one.pieces.values()].map((p) => `piece ${p.id} ${p.at.x} ${p.at.y} ${p.worth} ${p.joins}`),
    ...[...one.lunges].map(([id, { way, left }]) => `lunge ${id} ${way.x} ${way.y} ${left}`),
    ...one.viruses.map(({ at, hits }) => `virus ${at.x} ${at.y} ${hits}`),
    ...one.shots.map(({ from, way, left }) => `shot ${from.x} ${from.y} ${way.x} ${way.y} ${left}`),
    ...one.dots.map(([n, { at, worth }]) => `dot ${n} ${at.x} ${at.y} ${worth}`),
  ], rows.filter((row) => !row.startsWith("event")));
});

test("an arena has stopped once somebody is there and no step has come for ten seconds", (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const game = new Game(), step = () => game.step(frameOf(new Arena(3n), now, Array(SEATS).fill(0), []));
  step();
  now += 60_000;
  assert.ok(!game.isStopped(), "nobody is there, so nothing moves");
  game.sitters[2] = { name: "ann", life: 1, isIn: true };
  assert.ok(game.isStopped());
  step();
  now += 10_000;
  assert.ok(!game.isStopped());
  now += 1000;
  assert.ok(game.isStopped());
});

test("bots are said to come only if one is among the last eight who sat down", async (t) => {
  const who = (n: number) => new Uint8Array(32).fill(n) as ContractAddress, { SeatEvent } = engulf.v0_1;
  t.mock.method(SeatEvent, "filter", () => ({}) as never);
  t.mock.method(SeatEvent, "decode", ((player: object) => ({ fields: { player } })) as never);
  const came = (...last: number[]) => botsCame({ client: { getEvents: async () => ({ events: last.map((n) => ({ event: who(n), blockHeight: 1n })), nextCursor: null }) } } as never, who(9), [toBase58(who(7))]);
  assert.equal(await came(1, 7, 1), true);
  assert.equal(await came(1, 2, 3, 4, 5, 6, 1, 2, 7), false);
  assert.equal(await came(), false);
});
