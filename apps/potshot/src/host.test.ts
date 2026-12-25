import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { keepCompany } from "../host/host.ts";
import { blocks, starts } from "./arena.fixture.ts";
import { Bot, Ways } from "./bot.ts";
import { type Fighter, Match, type Shooter } from "./game.ts";

test("computer players make it four, in the last seats, and only while someone plays", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1e6 });
  t.after(() => mock.restoreAll());
  mock.method(performance, "now", () => Date.now());
  const match = new Match();
  match.blocks = blocks;
  match.round = { number: 1, starts: 0, ends: 1e12 };
  const sit = (seat: number, name: string) => match.fighters.set(seat, {
    seat, name, alive: false, health: 100, rounds: 30, kills: 0, deaths: 0, shield: 0, heard: Infinity, yaw: 0, pitch: 0, trail: [{ time: 0, at: starts[seat]! }],
  } satisfies Fighter);
  let ended = 0;
  const player = (name: string) => ({
    name,
    join: async (seat: number) => {
      assert(!match.fighters.has(seat), "two asked for one seat");
      sit(seat, name);
    },
    leave: async (seat: number) => void match.fighters.delete(seat),
    spawn: async (seat: number) => void (match.fighters.get(seat)!.alive = true),
    end: async () => {
      ended++;
      match.round = { number: 2, starts: 0, ends: 1e12 };
    },
    step: async () => {},
    fire: async () => {},
    reload: async () => {},
  }) as unknown as Shooter;
  const ways = new Ways(blocks);
  t.after(keepCompany(match, ["x", "y", "z"].map((name) => new Bot(match, ways, player(name))), (event) => assert.fail(JSON.stringify(event))));
  const seats = async (people: number) => {
    for (let seat = 0; seat < 5; seat++) seat < people ? match.fighters.has(seat) || sit(seat, `person ${seat}`) : match.fighters.delete(seat);
    for (let i = 0; i < 400; i++) t.mock.timers.tick(25), await new Promise(setImmediate);
    return [...match.fighters.values()].filter((f) => !f.name.startsWith("person")).map((f) => f.seat).sort();
  };
  for (const [people, bots] of [[0, []], [1, [5, 6, 7]], [2, [6, 7]], [3, [7]], [4, []], [5, []], [3, [7]], [2, [6, 7]], [0, []]] as const) {
    assert.deepEqual(await seats(people), bots, `${people} people`);
  }
  await seats(1);
  assert(match.fighters.get(7)!.alive, "they come to life");
  assert.equal(ended, 0);
  match.round.ends = Date.now();
  await seats(1);
  assert.equal(ended, 1, "someone has to end a round that is over");
});
