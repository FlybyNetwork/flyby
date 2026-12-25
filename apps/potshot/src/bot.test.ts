import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { blocks, starts } from "./arena.fixture.ts";
import { Body } from "./body.ts";
import { Bot, sees, Ways } from "./bot.ts";
import { AWAY_MS, type Fighter, Match, SEATS, type Shooter } from "./game.ts";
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
  sit(0, -Infinity);
  sit(1, Infinity);
  assert.deepEqual(match.free(), { empty: [2, 3, 4, 5, 6, 7], away: [0] });
  for (let seat = 2; seat < 8; seat++) sit(seat, Infinity);
  assert.deepEqual(match.free(), { empty: [], away: [0] });
  // Who stepped out a moment ago comes last.
  sit(5, match.now() - 16_000);
  sit(3, match.now() - 7_200_000);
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
  match.round = { number: 0, starts: 0, ends: match.now() + 60_000 };
  const score = (seat: number, kills: number) => match.fighters.set(seat, { seat, kills, heard: match.now() } as Fighter);
  score(0, 9);
  score(1, 10);
  score(2, 0);
  assert.deepEqual([0, 1, 2].map((n) => match.leads(n)), [false, true, false]);
  score(0, 10);
  assert(match.leads(1), "leaving would take the win of whoever is level");
  assert(match.stays(1));
  for (let seat = 3; seat < SEATS; seat++) score(seat, 0);
  assert(!match.stays(1), "a person needs the place more");
  match.fighters.get(7)!.heard = -Infinity;
  assert(match.stays(1), "a person can have the place of someone who is gone");
  score(0, 11);
  assert(!match.leads(1));
  match.round.ends = match.now() - 1;
  assert(!match.leads(0));
});

test("whoever went away stays on the score list while their kills can win", () => {
  const match = new Match();
  const seat = (seat: number, kills: number, heard: number) => match.fighters.set(seat, { seat, kills, deaths: 0, heard } as Fighter);
  seat(0, 7, match.now());
  seat(1, 10, -Infinity);
  seat(2, 0, -Infinity);
  assert.deepEqual(match.scores().map((f) => [f.seat, f.away]), [[1, true], [0, false]]);
});

