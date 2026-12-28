import assert from "node:assert/strict";
import { test } from "node:test";
import type { Match, Shot } from "./game.ts";
import { around, between, type Place, Recorder, type Scene } from "./replay.ts";

const scene = (time: number, ...places: (Place | null)[]): Scene => ({ time, places, kills: [] });

test("between two scenes everyone is on their way, and looks round the short way", () => {
  const [a, b] = [scene(0, [0, 0, 0, 170]), scene(200, [100, 40, 0, -170])];
  assert.deepEqual(between(a, b, 100), [[50, 20, 0, 180]]);
  assert.deepEqual(between(a, b, 900), [[100, 40, 0, 190]]);
});

test("whoever came back elsewhere does not glide there, and whoever is out is nowhere", () => {
  const [a, b] = [scene(0, [0, 0, 0, 0], [0, 0, 0, 0], null), scene(200, [5000, 0, 0, 0], null, [1, 1, 0, 0])];
  assert.deepEqual(between(a, b, 150), [[0, 0, 0, 0], [0, 0, 0, 0], null]);
  assert.deepEqual(between(a, b, 200), [[5000, 0, 0, 0], null, [1, 1, 0, 0]]);
});

test("the scenes around a time are the one before it and the next", () => {
  const all = [scene(0), scene(200), scene(400)];
  assert.deepEqual(around(all, 250)!.map((s) => s.time), [200, 400]);
  assert.deepEqual([around(all, -5), around(all, 999)].map((pair) => pair!.map((s) => s.time)), [[0, 200], [400, 400]]);
  assert.equal(around([], 1), undefined);
});

test("a recorder keeps only as much as it was asked to, and who was hit", () => {
  let now = 0;
  const fighter = { seat: 3, name: "a", alive: true, kills: 2, yaw: Math.PI / 2 };
  const match = { now: () => now, fighters: new Map([[3, fighter]]), placed: () => ({ x: 1.4, y: 2, z: 0 }) } as unknown as Match;
  const recorder = new Recorder(match, 1000), at = { x: 0, y: 0, z: 0 };
  recorder.shot({ seat: 3, time: 0, from: at, to: at, hit: { seat: 1, health: 0 } } as unknown as Shot);
  assert.deepEqual(recorder.shots, [{ seat: 3, time: 0, from: [0, 0, 0], to: [0, 0, 0], hit: 1, isKill: true }]);
  for (; now <= 3000; now += 200) recorder.look();
  assert.deepEqual([recorder.scenes[0]!.time, recorder.scenes.at(-1)!.time, recorder.shots.length], [1800, 3000, 0]);
  assert.deepEqual([recorder.scenes[0]!.places[3], recorder.scenes[0]!.places[0], recorder.scenes[0]!.kills[3]], [[1, 2, 0, 90], null, 2]);
});
