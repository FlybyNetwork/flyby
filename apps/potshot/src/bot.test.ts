import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { blocks, starts } from "./arena.fixture.ts";
import type { Flyby } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Body } from "./body.ts";
import { Bot, sees, Ways } from "./bot.ts";
import { AWAY_MS, type Fighter, Match, SEATS, type Shooter } from "./game.ts";
import { Potshot } from "./potshot.ts";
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

test("nobody loses their seat while another is empty", () => {
  const match = new Match();
  const sit = (seat: number, heard: number) => match.fighters.set(seat, { seat, heard } as Fighter);
  sit(0, 0);
  sit(1, Infinity);
  assert.deepEqual(match.free(), { empty: [2, 3, 4, 5, 6, 7], away: [0] });
  for (let seat = 2; seat < 8; seat++) sit(seat, Infinity);
  assert.deepEqual(match.free(), { empty: [], away: [0] });
  // Who stepped out a moment ago comes last.
  sit(5, Date.now() - 16_000);
  sit(3, Date.now() - 7_200_000);
  assert.deepEqual(match.free().away, [0, 3, 5]);
});

test("a computer player leaves those alone who closed the page", (t) => {
  let now = 1e6;
  mock.method(performance, "now", () => now);
  mock.method(Date, "now", () => now);
  t.after(() => mock.restoreAll());
  const shotsAt = (quiet: number) => {
    const match = new Match();
    match.blocks = blocks;
    let shots = 0;
    const place = (seat: number, at: Fighter["trail"][0]["at"], heard: number) => match.fighters.set(seat, {
      seat, alive: true, shield: 0, heard, trail: [{ time: now, at }],
    } as unknown as Fighter);
    const [here, there] = [{ x: 1700, y: 1700, z: 0 }, { x: 900, y: 1700, z: 0 }];
    place(0, here, Infinity);
    place(1, there, now - quiet);
    const session = new Proxy({}, { get: (_, call) => async () => void (shots += Number(call === "fire")) });
    const bot = new Bot(match, ways, session as Shooter);
    bot.body = new Body(match, bot.player, 0, here, 30);
    for (let i = 0; i < 100; i++, now += 20) bot.play(0.02, { number: 1, starts: 0, ends: Infinity });
    return shots;
  };
  assert(shotsAt(0) > 0);
  assert.equal(shotsAt(AWAY_MS), 0);
});

test("a computer player that leads keeps its seat until it is overtaken or the round is over", () => {
  const match = new Match();
  match.round = { number: 0, starts: 0, ends: Date.now() + 60_000 };
  const score = (seat: number, kills: number) => match.fighters.set(seat, { seat, kills, heard: Date.now() } as Fighter);
  score(0, 9);
  score(1, 10);
  score(2, 0);
  assert.deepEqual([0, 1, 2].map((n) => match.leads(n)), [false, true, false]);
  score(0, 10);
  assert(match.leads(1), "leaving would take the win of whoever is level");
  assert(match.stays(1));
  for (let seat = 3; seat < SEATS; seat++) score(seat, 0);
  assert(!match.stays(1), "a person needs the place more");
  match.fighters.get(7)!.heard = 0;
  assert(match.stays(1), "a person can have the place of someone who is gone");
  score(0, 11);
  assert(!match.leads(1));
  match.round.ends = Date.now() - 1;
  assert(!match.leads(0));
});

test("whoever went away stays on the score list while their kills can win", () => {
  const match = new Match();
  const seat = (seat: number, kills: number, heard: number) => match.fighters.set(seat, { seat, kills, deaths: 0, heard } as Fighter);
  seat(0, 7, Date.now());
  seat(1, 10, 0);
  seat(2, 0, 0);
  assert.deepEqual(match.scores().map((f) => [f.seat, f.away]), [[1, true], [0, false]]);
});

test("a page that connects again between rounds still has the scores of the last", async (t) => {
  t.after(() => mock.restoreAll());
  const point = { x: 0n, y: 0n, z: 0n };
  const fighter = (n: number, kills: bigint, alive = false) => ({
    seat: BigInt(n), player: new Uint8Array(32).fill(n + 1), alive, health: 0n, rounds: 0n, kills, deaths: 0n, safe: false, away: 0n,
    pose: { at: point, yaw: 0n, pitch: 0n },
  });
  const [last, next] = [1n, 2n].map((number) => ({ number, starts: 0n, ends: 0n }));
  const { arena, round, fighters } = Potshot.v0_1;
  let rounds: unknown[] = [];
  let there: unknown[] = [];
  const view = (value: () => unknown) => (async () => ({ value: value(), stateBlockHeight: 9n })) as never;
  mock.method(arena, "view", view(() => [{ low: point, high: point }]));
  mock.method(round, "view", view(() => rounds.shift()));
  mock.method(fighters, "view", view(() => there));
  let connected = async () => {};
  const flyby = {
    client: { getBlockByHeight: async () => ({ blockTimepoint: BigInt(Date.now()) * 1_000_000n }) },
    follow: (options: { connected(): Promise<void> }) => void (connected = options.connected),
  };
  const match = new Match();
  match.follow(flyby as unknown as Flyby, new Uint8Array(32) as ContractAddress);
  const read = async (before: unknown, now: unknown, ...all: unknown[]) => {
    [rounds, there] = [[before, now], all];
    await connected();
    return match.scores().map((f) => f.kills);
  };
  assert.deepEqual(await read(last, next, fighter(0, 3n), fighter(1, 5n)), [5, 3]);
  assert.deepEqual(await read(next, next, fighter(0, 0n), fighter(1, 0n)), [5, 3]);
  assert(!match.contested(), "they count for nothing any more");
  assert.deepEqual(await read(next, next, fighter(0, 0n, true), fighter(1, 0n)), [0, 0]);
});
