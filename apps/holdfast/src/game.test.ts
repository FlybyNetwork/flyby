import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test, type TestContext } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import * as rules from "./game.ts";
import { CROUCHED, eye, GLIDE_MS, Match, placed, type Point } from "./game.ts";
import { Holdfast, holdfast } from "./holdfast.ts";

const wide = ({ x, y, z }: Point) => ({ x: BigInt(x), y: BigInt(y), z: BigInt(z) });
const middle = wide({ x: 0, y: 0, z: 0 });
const EYE = eye(0);
const pose = (at = middle, stance = 0n) => ({ at, yaw: 0n, pitch: 0n, stance });
const fighter = (seat: number, kills = 0n, alive = false) => ({
  seat: BigInt(seat), player: new Uint8Array(32).fill(seat + 1), alive, health: 100n, armor: 60n, hurt: 0n, rounds: 30n, kills, deaths: 0n, safe: false, away: 0n,
  pose: pose(),
});
const [last, next] = [1n, 2n].map((number) => ({ number, starts: 0n, ends: 0n }));
const resting = { ...next!, starts: BigInt(Date.now() + 60_000) };

/** A page on a session that says what the test wants, as of block 9. */
function page(t: TestContext) {
  t.after(() => mock.restoreAll());
  const { round, fighters } = Holdfast.v0_1;
  let rounds: unknown[] = [];
  let there: unknown[] = [];
  const view = (value: () => unknown) => (async () => ({ value: value(), stateBlockHeight: 9n })) as never;
  mock.method(round, "view", view(() => rounds.shift()));
  mock.method(fighters, "view", view(() => there));
  for (const name of ["RoundEvent", "SeatEvent", "ShotEvent", "SpawnEvent", "StepEvent"] as const) {
    mock.method(holdfast.v0_1[name], "decode", ((e: { data: { name: string } }) => (e.data.name === name ? e.data : null)) as never);
  }
  let options!: { connected(): Promise<void>; take(events: unknown[]): void };
  const flyby = {
    client: { getBlockByHeight: async () => ({ blockTimepoint: BigInt(Date.now()) * 1_000_000n }) },
    follow: (given: typeof options) => void (options = given),
  };
  const told: boolean[] = [];
  const match = new Match({ round: (_winner, _block, played) => void told.push(played) });
  match.follow(flyby as unknown as Flyby, new Uint8Array(32) as ContractAddress);
  return {
    match,
    rounds: told,
    hear: (name: string, fields: object, block = 10) => options.take([{ block, topics: [], data: { name, fields } }]),
    read: async (before: unknown, now: unknown, ...all: unknown[]) => {
      [rounds, there] = [[before, now], all];
      const done = options.connected();
      return () => done;
    },
    kills: () => match.scores().map((f) => f.kills),
  };
}

const shot = (seat: number, time: number, from: Point, killed?: number, rounds = 29) => ({
  seat: BigInt(seat), time: BigInt(time), from: wide(from), stance: 0n, to: middle, rounds: BigInt(rounds),
  hit: killed === undefined ? null : { seat: BigInt(killed), zone: 1n, damage: 33n, health: 0n, armor: 0n },
});

test("a page that connects again between rounds still has the scores of the last", async (t) => {
  const { match, read, kills } = page(t);
  await (await read(last, resting, fighter(0, 3n), fighter(1, 5n)))();
  assert.deepEqual(kills(), [5, 3]);
  await (await read(resting, resting, fighter(0), fighter(1)))();
  assert.deepEqual(kills(), [5, 3]);
  assert(!match.contested(), "they count for nothing any more");
  // The next one is on. Whoever has kills in it may be away, and all others gone.
  await (await read(next, next, fighter(0), fighter(1, 4n)))();
  assert.deepEqual(kills(), [4, 0]);
  assert(match.contested());
});

test("the first player of a round clears the scores of the last", async (t) => {
  const { match, read, hear, kills } = page(t);
  await (await read(last, next, fighter(0, 3n), fighter(1, 5n)))();
  hear("SpawnEvent", { seat: 0n, time: 5n, at: middle, yaw: 0n, round: 2n });
  assert.deepEqual(kills(), [0, 0]);
  hear("ShotEvent", shot(0, 6, { x: 0, y: 0, z: EYE }, 1));
  hear("SpawnEvent", { seat: 1n, time: 7n, at: middle, yaw: 0n, round: 2n });
  assert.deepEqual(kills(), [1, 0]);
  assert(match.contested());
});

test("a round that ends while a page reads everything was still played", async (t) => {
  const { match, read, hear, rounds } = page(t);
  const done = await read(last, resting, fighter(0, 3n, true));
  hear("RoundEvent", { winner: new Uint8Array(32).fill(1), round: resting });
  await done();
  assert.deepEqual(rounds, [true]);
  assert.equal(match.round.number, 2);
});

test("one that ended before the players were read is over", async (t) => {
  const { match, read, hear, rounds } = page(t);
  const done = await read(last, resting, fighter(0));
  hear("RoundEvent", { winner: new Uint8Array(32).fill(1), round: resting }, 8);
  await done();
  assert.deepEqual([rounds, match.round.number], [[], 2]);
});

test("whoever says nothing for long is out, until they come back", async (t) => {
  const { match, read, hear } = page(t);
  await (await read(last, last, fighter(0, 0n, true), { ...fighter(1, 0n, true), away: BigInt(rules.AWAY_MS) }))();
  const up = () => [0, 1].map((seat) => match.fighters.get(seat)!.alive);
  assert.deepEqual(up(), [true, false]);
  hear("StepEvent", { seat: 1n, time: 4n, pose: pose(), told: 9n });
  assert.equal(match.fighters.get(1)!.told, 9);
  hear("SpawnEvent", { seat: 1n, time: 5n, at: middle, yaw: 0n, round: 1n });
  assert.deepEqual(up(), [true, true]);
  // A new life counts its corners anew.
  assert.equal(match.fighters.get(1)!.told, 0);
});

test("a shot tells what is left in the gun, also after a reload", async (t) => {
  const { match, read, hear } = page(t);
  await (await read(last, last, fighter(0, 0n, true)))();
  for (const left of [0, 29]) {
    hear("ShotEvent", shot(0, 6, { x: 0, y: 0, z: EYE }, undefined, left));
    assert.equal(match.fighters.get(0)!.rounds, left);
  }
});

test("what happens while a page reads everything counts once", async (t) => {
  const { read, hear, kills } = page(t);
  const done = await read(last, last, fighter(0, 3n, true), fighter(1, 0n, true));
  // The first is in what was read, the second is not.
  hear("ShotEvent", shot(0, 6, { x: 0, y: 0, z: EYE }, 1), 9);
  hear("ShotEvent", shot(0, 7, { x: 0, y: 0, z: EYE }, 1), 10);
  await done();
  assert.deepEqual(kills(), [4, 0]);
});

test("a kill counts also if the victim leaves in the same block", async (t) => {
  const { read, hear, kills } = page(t);
  await (await read(last, last, fighter(0, 3n, true), fighter(1, 0n, true)))();
  hear("SeatEvent", { seat: 1n, player: null });
  hear("ShotEvent", shot(0, 6, { x: 0, y: 0, z: EYE }, 1));
  assert.deepEqual(kills(), [4]);
});

test("whoever fired is where they fired until their next step", async (t) => {
  const { match, read, hear } = page(t);
  await (await read(last, last, fighter(0, 0n, true)))();
  const at = (x: number): Point => ({ x, y: 0, z: 0 });
  const where = () => match.fighters.get(0)!.trail.map((m) => [m.time, m.at.x]);
  hear("StepEvent", { seat: 0n, time: 100n, pose: pose(wide(at(10))), told: 3n });
  assert.equal(match.fighters.get(0)!.told, 3);
  assert.deepEqual(match.fighters.get(0)!.trail.at(-1)!.look, { yaw: match.fighters.get(0)!.yaw, pitch: match.fighters.get(0)!.pitch, stance: 0 });
  hear("ShotEvent", shot(0, 120, { x: 15, y: 0, z: EYE }));
  hear("ShotEvent", shot(0, 230, { x: 25, y: 0, z: EYE }));
  assert.deepEqual(where(), [[0, 0], [100, 10], [230, 25]]);
  hear("StepEvent", { seat: 0n, time: 240n, pose: pose(wide(at(27))) });
  assert.deepEqual(where(), [[0, 0], [100, 10], [240, 27]]);
});

test("whoever fired is still there after a gap in the news, also if the gap had the shot, but not in another life", async (t) => {
  const { match, read, hear } = page(t), at = (x: number) => wide({ x, y: 0, z: 0 });
  const told = (x: number, told: bigint, shot?: number, alive = true) => ({ ...fighter(0, 0n, alive), pose: pose(at(x)), told, shot: shot && { time: 120n, at: at(shot), crouched: false } });
  const where = () => match.fighters.get(0)!.trail.map((m) => m.at.x);
  const fire = async () => {
    await (await read(last, last, told(0, 0n)))();
    hear("StepEvent", { seat: 0n, time: 100n, pose: pose(at(10)), told: 3n });
    hear("ShotEvent", shot(0, 120, { x: 15, y: 0, z: EYE }));
  };
  for (const [after, there] of [[told(10, 3n, 15), [10, 15]], [told(20, 4n), [20]], [told(10, 3n, 15, false), [10]]] as const) {
    await fire();
    await (await read(last, last, after))();
    assert.deepEqual(where(), there);
  }
});

/** As `rewound` in the contract has it, newest first. */
function rewound(trail: { time: number; at: Point }[], then: number) {
  const i = trail.findIndex((m) => m.time <= then);
  const a = trail[i]!;
  const b = trail[i - 1];
  if (!b) return a.at;
  const start = Math.max(a.time, b.time - GLIDE_MS);
  const [part, whole] = [Math.max(0, then - start), Math.max(1, b.time - start)];
  const mix = (a: number, b: number) => a + Math.trunc(((b - a) * part) / whole);
  return { x: mix(a.at.x, b.at.x), y: mix(a.at.y, b.at.y), z: mix(a.at.z, b.at.z) };
}

test("the page has others where the contract looks for them", () => {
  let seed = 7;
  const pick = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
  for (let n = 0; n < 200; n++) {
    let time = 1000;
    const trail = Array.from({ length: 2 + pick(20) }, () => ({ time: (time += 10 + pick(pick(4) ? 60 : 900)), at: { x: pick(3000), y: pick(3000), z: pick(200) } }));
    for (let then = trail[0]!.time; then < time + 50; then += 1 + pick(20)) {
      const [here, there] = [placed({ trail }, then), rewound(trail.toReversed(), then)];
      for (const way of ["x", "y", "z"] as const) assert(Math.abs(here[way] - there[way]) < 1, `${then}: ${here[way]} ${there[way]}`);
    }
  }
});

test("the game's clock does not follow someone who sets the computer's", async (t) => {
  let [real, set] = [0, 0];
  mock.method(performance, "now", () => real);
  const session = 5e12;
  mock.method(Date, "now", () => session + real);
  const { match, hear, read } = page(t);
  await (await read(last, last, fighter(0)))();
  mock.method(Date, "now", () => session + real + set);
  const late = () => Math.abs(match.now() - (session + real));
  for (const by of [4000, -4000, 3_600_000]) {
    set = by;
    assert(late() < 1, `off by ${late()} ms once set by ${by}`);
    assert.equal(match.here().length, 1, "still here");
    real += 16;
    hear("StepEvent", { seat: 0n, time: BigInt(session + real), pose: pose() });
    assert(late() < 1);
  }
  // A computer that slept did not count.
  hear("StepEvent", { seat: 0n, time: BigInt(session + real + 60_000), pose: pose() });
  assert.equal(match.now(), session + real + 60_000);
});

test("whoever fires in the block of their own step is where they fired", async (t) => {
  const { match, read, hear } = page(t);
  await (await read(last, last, fighter(0, 0n, true)))();
  const at = (x: number): Point => ({ x, y: 0, z: 0 });
  hear("ShotEvent", shot(0, 100, { x: 390, y: 0, z: EYE }));
  hear("StepEvent", { seat: 0n, time: 100n, pose: pose(wide(at(10))) });
  assert.equal(match.fighters.get(0)!.trail.at(-1)!.at.x, 390);
  hear("StepEvent", { seat: 0n, time: 140n, pose: pose(wide(at(12))) });
  assert.deepEqual(match.fighters.get(0)!.trail.map((m) => m.at.x), [0, 10, 12]);
});

test("a long life does not keep every step", async (t) => {
  const { match, read, hear } = page(t);
  await (await read(last, last, fighter(0, 0n, true)))();
  for (let time = 1; time <= 1000; time++) hear("StepEvent", { seat: 0n, time: BigInt(time), pose: pose() });
  const { trail } = match.fighters.get(0)!;
  assert.deepEqual([trail.length, trail.at(-1)!.time], [24, 1000]);
});

test("a slow reading is dropped once a newer one was taken", async (t) => {
  const { match, kills, read } = page(t);
  let go = () => {};
  const real = Holdfast.v0_1.fighters.view;
  mock.method(Holdfast.v0_1.fighters, "view", async () => (await new Promise<void>((done) => (go = done)), { value: [fighter(0, 1n)], stateBlockHeight: 9n }));
  const slow = await read(last, last, fighter(0, 1n));
  await new Promise(setImmediate);
  assert(!match.isRead);
  mock.method(Holdfast.v0_1.fighters, "view", real);
  await (await read(last, last, fighter(0, 5n)))();
  assert(match.isRead);
  assert.deepEqual(kills(), [5]);
  go();
  await slow();
  assert.deepEqual(kills(), [5]);
});

test("health comes back by the session's clock, and armour does not", async (t) => {
  let real = 0;
  mock.method(performance, "now", () => real);
  mock.method(Date, "now", () => 5e12 + real);
  const { match, read, hear } = page(t);
  // Hit seven seconds ago, so that two of healing are in what the session says.
  await (await read(last, last, fighter(0, 0n, true), { ...fighter(1, 0n, true), health: 90n, hurt: 7000n }))();
  const { placed: where, fighters } = match;
  const ben = () => fighters.get(1)!;
  assert.equal(ben().health, 90);
  real += 300;
  assert.equal(ben().health, 96);
  real += 1000;
  assert.equal(ben().health, 100);
  const hit = { seat: 1n, zone: 2n, damage: 41n, health: 70n, armor: 19n };
  hear("ShotEvent", { ...shot(0, 5e12 + real, { x: 0, y: 0, z: EYE }), hit });
  for (const [ms, health] of [[0, 70], [5000, 70], [5050, 71], [9000, 100]] as const) {
    real += ms;
    assert.deepEqual([ben().health, ben().armor], [health, 19]);
    real -= ms;
  }
  hear("ShotEvent", { ...shot(0, 5e12 + real + 1, { x: 0, y: 0, z: EYE }, 1) });
  real += 20_000;
  assert.deepEqual([ben().health, ben().alive], [0, false]);
  assert.deepEqual(where(ben(), 5e12), { x: 0, y: 0, z: 0 });
});

test("whoever crouches to fire has their feet where they are", async (t) => {
  const { match, read, hear } = page(t);
  await (await read(last, last, fighter(0, 0n, true)))();
  hear("ShotEvent", { ...shot(0, 100, { x: 5, y: 0, z: 259 + eye(CROUCHED) }), stance: BigInt(CROUCHED) });
  assert.deepEqual(match.fighters.get(0)!.trail.at(-1)!.at, { x: 5, y: 0, z: 259 });
});

test("a player's wins are kept if they are in the table, which has no room for one more first win", async (t) => {
  t.after(() => mock.restoreAll());
  const winners = Array.from({ length: rules.WINNERS }, (_, n) => ({ player: new Uint8Array(32).fill(n + 1), wins: 1n }));
  mock.method(Holdfast.v0_1.standings, "view", (async () => ({ value: winners, stateBlockHeight: 9n })) as never);
  const flyby = { url: "", wallet: () => ({ account: { address: new Uint8Array(32).fill(99) } }) } as unknown as Flyby;
  const me = new rules.Shooter(flyby, toBase58(new Uint8Array(32).fill(100)), new Uint8Array(32));
  assert.deepEqual([await me.isKept(), await me.isKept(toBase58(winners[19]!.player as ContractAddress))], [false, true]);
  winners[19] = { player: new Uint8Array(32).fill(99), wins: 2n };
  assert.equal(await me.isKept(), true);
});

test("the page's rules are the contract's", () => {
  const rust = ["lib.rs", "arena.rs"].map((file) => readFileSync(new URL(`../contract/src/${file}`, import.meta.url), "utf8")).join("\n");
  const names = Object.entries(rules).filter(([name, value]) => typeof value === "number" && !["AIMING", "SPRINTING", "RELOADING", "TURN"].includes(name));
  assert.ok(names.length > 15);
  for (const [name, value] of names) assert.equal(value, Number(rust.match(new RegExp(`const ${name}: \\w+ = ([\\d_]+);`))?.[1]?.replaceAll("_", "")), name);
});
