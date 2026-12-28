import assert from "node:assert/strict";
import { test } from "node:test";
import { type Fighter, type Match, REST_MS, type Shot } from "./game.ts";
import { around, between, evenly, EVERY_MS, LATE_MS, type Place, Recorder, type Scene } from "./replay.ts";

const scene = (time: number, ...places: (Place | null)[]): Scene => ({ time, places, kills: [] });

test("between two scenes everyone is on their way, and looks round the short way", () => {
  const [a, b] = [scene(0, [0, 0, 0, 170]), scene(200, [100, 40, 0, -170])];
  assert.deepEqual(between([undefined, a, b, undefined], 100), [[50, 20, 0, 180]]);
  assert.deepEqual(between([undefined, a, b, undefined], 900), [[100, 40, 0, 190]]);
});

test("whoever came back elsewhere does not glide there, and whoever is out is nowhere", () => {
  const [a, b] = [scene(0, [0, 0, 0, 0], [0, 0, 0, 0], null), scene(200, [5000, 0, 0, 0], null, [1, 1, 0, 0])];
  assert.deepEqual(between([undefined, a, b, undefined], 150), [[0, 0, 0, 0], [0, 0, 0, 0], null]);
  assert.deepEqual(between([undefined, a, b, undefined], 200), [[5000, 0, 0, 0], null, [1, 1, 0, 0]]);
});

test("the scenes around a time are the one before it and the next, and one more each way", () => {
  const all = [scene(0), scene(200), scene(400)];
  const times = (time: number) => around(all, time)!.map((s) => s?.time);
  assert.deepEqual([times(250), times(-5), times(999)], [[0, 200, 400, undefined], [undefined, 0, 200, 400], [200, 400, 400, undefined]]);
  assert.equal(around([], 1), undefined);
});

/** Where the only one there is, every 5 ms. */
const walk = (scenes: Scene[]) => {
  const all: Place[] = [];
  for (let time = scenes[0]!.time; time <= scenes.at(-1)!.time; time += 5) all.push(between(around(scenes, time)!, time)[0]!);
  return all;
};
const steps = (all: Place[], i: 0 | 1 | 2 | 3) => all.slice(1).map((place, n) => place[i] - all[n]![i]);

test("nobody changes pace or turns with a jerk at a scene, and each scene is kept to", () => {
  const scenes = [[0, 0, 0, 0], [40, 30, 0, 10], [120, 60, 0, 50], [180, 160, 30, 60], [280, 180, 30, 20], [380, 180, 0, 0]].map((place, i) => scene(i * 200, place as Place));
  const all = walk(scenes);
  scenes.forEach(({ places }, i) => assert.deepEqual(all[i * 40]!.map((n) => Math.round(n * 1e6) / 1e6), places[0]));
  for (const i of [0, 1, 3] as const) {
    const step = steps(all, i), jerks = step.slice(1).map((one, n) => Math.abs(one - step[n]!));
    // In straight lines it is 1.75 at once, and 2.5 for the turn.
    assert.ok(Math.max(...jerks) < 0.2, `${i}: ${Math.max(...jerks)}`);
  }
});

test("the curve does not go past where somebody stopped, turned back or began", () => {
  const scenes = [0, 0, 100, 100, 100, 20, 160, 165].map((x, i) => scene(i * 200, [x, 0, 0, x]));
  const all = walk(scenes);
  scenes.slice(1).forEach(({ places }, i) => {
    const [low, high] = [scenes[i]!.places[0]![0], places[0]![0]].sort((a, b) => a - b);
    for (const place of all.slice(i * 40, i * 40 + 41)) for (const n of [place[0], place[3]]) assert.ok(n >= low! - 1e-9 && n <= high! + 1e-9, `${n} is not in ${low} to ${high}`);
  });
});

test("whoever turns a corner stays within a hand's width of it, and only who turns back stops there", () => {
  /** A metre each time, and at the corner by so many degrees. */
  const corner = (degrees: number) => {
    const [x, y] = [Math.cos((degrees * Math.PI) / 180) * 100, Math.sin((degrees * Math.PI) / 180) * 100];
    const all = walk([[-200, 0], [-100, 0], [0, 0], [x, y], [2 * x, 2 * y]].map(([x, y], i) => scene(i * 200, [x!, y!, 0, 0])));
    const pace = Math.hypot(all[81]![0] - all[79]![0], all[81]![1] - all[79]![1]) / 10;
    // From the straight way in, or from the one out.
    const off = Math.max(...all.map((p) => Math.min(Math.hypot(p[0] - Math.min(0, p[0]), p[1]), Math.hypot(p[0] - Math.max(0, p[0] * x + p[1] * y) / 1e4 * x, p[1] - Math.max(0, p[0] * x + p[1] * y) / 1e4 * y))));
    return { pace, off };
  };
  // Half a metre a second is 0.05.
  const at = [45, 80, 90, 100, 135, 180].map(corner);
  for (const { off } of at) assert.ok(off < 10, `${off} cm`);
  const paces = at.map(({ pace }) => pace);
  assert.ok(paces[1]! > 0.3 && paces[3]! > 0.2, `${paces}`);
  assert.ok(paces.every((pace, i) => !i || pace < paces[i - 1]!), `${paces}`);
  assert.ok(paces.at(-1)! < 0.02, `${paces}`);
});

test("somebody's way before a respawn or a fall is no part of the curve after it", () => {
  const [a, b] = [scene(200, [5000, 0, 0, 0]), scene(400, [5100, 0, 0, 0])];
  for (const before of [scene(0, [0, 0, 0, 90]), scene(0, null)]) {
    assert.deepEqual(between([before, a, b, undefined], 300), [[5050, 0, 0, 0]]);
    assert.deepEqual(between([undefined, a, b, scene(600, before.places[0]!)], 300), [[5050, 0, 0, 0]]);
  }
});

test("a clock that is set a little on and back with each piece of news passes evenly, and one far off is set at once", () => {
  const clocked = evenly(), shown: number[] = [];
  for (let i = 0; i < 600; i++) shown.push(clocked(5000 + i * 16 + [0, 6, -4, 9][i % 4]!, 100 + i * 16));
  const passed = shown.slice(1).map((at, i) => at - shown[i]!);
  assert.ok(passed.every((ms) => Math.abs(ms - 16) < 0.2), `${Math.min(...passed)} to ${Math.max(...passed)}`);
  assert.ok(Math.abs(shown.at(-1)! - (5000 + 599 * 16)) < 10);
  assert.equal(clocked(90_000, 100 + 600 * 16), 90_000);
});

/** A match with one in it who runs east at 4 metres a second, a step every so often, which is heard 20 ms late. */
function run(every: number) {
  let now = 0;
  const runner = { seat: 3, name: "a", alive: true, left: 100, hurt: 0, kills: 0, yaw: 0, pitch: 0, stance: 0, trail: [{ time: 0, at: { x: 0, y: 0, z: 0 } }] as Fighter["trail"] };
  const match = { now: () => now, fighters: new Map([[3, runner]]), here: () => [...match.fighters.values()], round: { number: 1, starts: 0, ends: 60_000 } };
  const recorder = new Recorder(match as unknown as Match, 10_000);
  const until = (time: number) => {
    for (; now < time; now += 5) {
      const step = now - 20;
      if (runner.alive && step > 0 && step % every === 0) {
        runner.trail.push({ time: step, at: { x: step * 0.4, y: 0, z: 0 }, look: { yaw: step / 1000, pitch: 0, stance: 0 } });
        if (runner.trail.length > 24) runner.trail.shift();
      }
      if (now % EVERY_MS === 0) recorder.look();
    }
  };
  return { runner, match, recorder, until };
}
const shot = (time: number, hit: object) => ({ seat: 3, time, from: { x: 0, y: 0, z: 0 }, to: { x: 0, y: 0, z: 0 }, hit }) as unknown as Shot;

test("a steady run is just as steady in the scenes, however far apart its steps are", () => {
  for (const every of [40, 60, 90, 100]) {
    const { recorder, until } = run(every);
    until(6000);
    const scenes = recorder.scenes.filter(({ time }) => time >= 400);
    assert.ok(scenes.length > 20);
    for (const [i, { places }] of scenes.slice(1).entries()) {
      const [from, to] = [scenes[i]!.places[3]!, places[3]!];
      assert.ok(Math.abs(to[0] - from[0] - 80) <= 1, `${to[0] - from[0]} cm with a step every ${every} ms`);
      assert.ok(Math.abs(to[3] - from[3] - 11.5) < 1.6, `${to[3] - from[3]} degrees`);
    }
  }
});

test("a scene has everything as it was at its own moment, also what was heard of later", () => {
  const { runner, match, recorder, until } = run(40), of = (time: number) => recorder.scenes.find((s) => s.time === time)!;
  until(2050);
  // They hit somebody at 2,000, and are out at 2,200.
  recorder.shot(shot(2000, { seat: 1, health: 0 }));
  runner.kills++;
  until(2210);
  Object.assign(runner, { alive: false, left: 0, hurt: 2200 });
  until(3000);
  assert.deepEqual([of(1900).kills[3], of(2100).kills[3]], [0, 1]);
  assert.deepEqual([!!of(2100).places[3], !!of(2300).places[3]], [true, false]);
  // Back at 4,000, and the round ends at 5,000 while they stand.
  until(4010);
  Object.assign(runner, { alive: true, left: 100, trail: [{ time: 4000, at: { x: 0, y: 0, z: 0 } }] });
  until(5010);
  assert.deepEqual([!!of(3900).places[3], !!of(4100).places[3]], [false, true]);
  match.round = { number: 2, starts: 5000 + REST_MS, ends: 5000 + REST_MS + 60_000 };
  runner.alive = false;
  until(6000);
  assert.deepEqual([of(4900).ends, of(5100).ends], [60_000, 73_000]);
  assert.deepEqual([!!of(4900).places[3], !!of(5100).places[3], of(5100).names[3]], [true, false, "a"]);
  match.fighters.clear();
  until(7000);
  assert.deepEqual([recorder.scenes.at(-1)!.names[3], recorder.scenes.at(-1)!.places[3]], [null, null]);
});

test("a recorder keeps only as much as it was asked to, and who was hit", () => {
  let now = 0;
  const match = { now: () => now, fighters: new Map(), here: () => [], round: { starts: 0, ends: 9000 } } as unknown as Match;
  const recorder = new Recorder(match, 1000), at = { x: 0, y: 0, z: 0 };
  recorder.shot({ seat: 3, time: 0, from: at, to: at, hit: { seat: 1, health: 0 } } as unknown as Shot);
  assert.deepEqual(recorder.shots, [{ seat: 3, time: 0, from: [0, 0, 0], to: [0, 0, 0], hit: 1, isKill: true }]);
  for (; now <= 3000; now += 200) recorder.look();
  const times = () => recorder.scenes.map(({ time }) => time + LATE_MS);
  assert.deepEqual([times()[0], times().at(-1), recorder.shots.length], [1800, 3000, 0]);
  // A page that nobody saw looks once a second, or not for a while.
  now += 900;
  recorder.look();
  assert.deepEqual(times().slice(-2), [3000, 4100]);
  now += 2001;
  recorder.look();
  assert.deepEqual(times(), [now]);
});

test("whoever sprints is seen to between two scenes a second apart, too", () => {
  const [half] = between([undefined, scene(0, [0, 0, 0, 0]), scene(1000, [580, 0, 0, 0]), undefined], 500);
  assert.deepEqual(half, [290, 0, 0, 0]);
});
