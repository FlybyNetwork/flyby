import assert from "node:assert/strict";
import { test } from "node:test";
import { Example, frameOf } from "./example.ts";
import type { Frame } from "./game.ts";
import { ARENA, Arena, BEAT_MS, between, type Dot, length, middles, SEATS, side, speed, radius, SCATTER, STAKE, STILL, type Wish } from "./rules.ts";
import { Sight } from "./sight.ts";

/** The same luck in every run. */
function luck(seed: number) {
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
}

/** One plays a minute with a line that takes `ping` there and back, more or less `shakes`, and another swims about. Gives how far
 * off the page was, in units, and how fast anything moved from one frame to the next, against the fastest that it may. */
function played(ping: number, shakes: number, splits = true) {
  const random = luck(7), arena = new Arena(99n), sight = new Sight(), changed = new Map<number, Dot>();
  arena.changed = (n, dot) => changed.set(n, dot);
  arena.enter(0, ARENA);
  arena.enter(1, ARENA, 3 * STAKE);
  sight.begin(0);
  const AHEAD = 5000, wishes: Wish[] = Array.from({ length: SEATS }, () => STILL), calls = Array<number>(SEATS).fill(0);
  const up: { at: number; call: number; wish: Wish }[] = [], down: { at: number; frame: Frame }[] = [];
  const off: number[] = [], truth: { at: number; x: number; y: number }[] = [], shown: { at: number; x: number; y: number }[] = [];
  const speeds: number[] = [], others: number[] = [];
  let ahead = Number.NEGATIVE_INFINITY, late = 0, wish = STILL, call = 0, stepAt = 0, before: { x: number; y: number } | undefined, other: { x: number; y: number } | undefined;
  const line = () => ping / 2 + (random() ** 3) * shakes;
  for (let now = 0; now < 60_000; now += 1) {
    // The page: a new direction now and then, a frame every 16 ms.
    if (now % 700 === 350) {
      const angle = random() * 2 * Math.PI;
      wish = { ...wish, aim: { x: Math.round(Math.cos(angle) * 8000), y: Math.round(Math.sin(angle) * 8000) } };
      if (splits && now % 21_000 === 350 + 7000) wish = { ...wish, splits: wish.splits + 1 };
      call++;
      sight.wish(call, wish, now);
      up.push({ at: now + line(), call, wish });
    }
    while (down.length && down[0]!.at <= now) {
      const { frame } = down.shift()!, lead = frame.time - now;
      ahead = Math.max(lead, ahead - 0.02);
      late = Math.max(ahead - lead, late * 0.985);
      sight.step(frame, ahead);
    }
    if (now % 16 === 0 && now > 2000) {
      const scene = sight.scene(now, ahead, late), mine = scene.pieces.filter((p) => p.seat === 0);
      const all = mine.reduce((sum, p) => sum + p.worth, 0);
      const at = { x: mine.reduce((sum, p) => sum + p.at.x * p.worth, 0) / all, y: mine.reduce((sum, p) => sum + p.at.y * p.worth, 0) / all };
      // The session's clock is only known by news that has been on its way.
      shown.push({ at: now + sight.up - ping / 2, ...at });
      if (before) speeds.push(length(between(before, at)) / 16 / 0.016);
      before = at;
      const their = scene.pieces.find((p) => p.seat === 1)?.at;
      if (their && other) others.push(length(between(other, their)) / 16 / 0.016);
      other = their;
    }
    // The session: what has arrived counts from its next step on.
    for (const [i, sent] of [...up.entries()].reverse()) {
      if (sent.at > now) continue;
      if (sent.call > calls[0]!) (calls[0] = sent.call), (wishes[0] = sent.wish);
      up.splice(i, 1);
    }
    if (now % 900 === 0) wishes[1] = { ...STILL, aim: { x: Math.round((random() - 0.5) * 20_000), y: Math.round((random() - 0.5) * 20_000) } };
    if (now - stepAt >= BEAT_MS + Math.floor(random() * 6)) {
      arena.step(wishes, now - stepAt, side(200_000));
      stepAt = now;
      const last = down.at(-1)?.at ?? 0;
      down.push({ at: Math.max(last, now + line()), frame: frameOf(arena, now + AHEAD, calls, [...changed]) });
      changed.clear();
      truth.push({ at: now, ...middles(arena.pieces)[0]! });
    }
  }
  for (const { at, x, y } of shown) {
    const next = truth.findIndex((t) => t.at > at);
    if (next < 1) continue;
    const [a, b] = [truth[next - 1]!, truth[next]!], part = (at - a.at) / (b.at - a.at);
    off.push(Math.hypot(a.x + (b.x - a.x) * part - x, a.y + (b.y - a.y) * part - y) / 16);
  }
  const at = (list: number[], part: number) => [...list].sort((a, b) => a - b)[Math.floor(list.length * part)]!;
  return { ping, typical: at(off, 0.5), worst: at(off, 0.99), fastest: at(speeds, 0.995), others: at(others, 0.995) };
}

const TOP = speed(radius(STAKE - SCATTER)) / 16;

for (const [ping, shakes] of [[20, 10], [150, 40], [250, 80]] as const) {
  test(`with a ping of ${ping} ms the player's cell is where the session will have it`, (t) => {
    // Half of a cell that splits is off by some 40 units if the split counts a step sooner or later than the page thought.
    for (const [splits, most, top] of [[false, 40, 1.5], [true, 48, 2.3]] as const) {
      const smooth = played(ping, shakes, splits), { typical, worst, fastest, others } = smooth;
      t.diagnostic(JSON.stringify(smooth));
      assert.ok(typical < 6, `typically off by ${typical}`);
      assert.ok(worst < most, `at worst off by ${worst}`);
      assert.ok(fastest < top * TOP, `as fast as ${fastest}`);
      assert.ok(others < 1.5 * TOP, `others as fast as ${others}`);
    }
  });
}

test("the cell turns in the very next frame, whatever the ping", () => {
  const arena = new Arena(5n), sight = new Sight();
  arena.enter(0, ARENA);
  arena.pieces[0]!.at = { x: 0, y: 0 };
  sight.begin(0);
  sight.step(frameOf(arena, 1000, Array(SEATS).fill(0), []), 0);
  const at = (now: number) => sight.scene(now, 0, 0).pieces.find((p) => p.seat === 0)!.at;
  const from = at(1250);
  sight.wish(1, { ...STILL, aim: { x: 8000, y: 0 } }, 1255);
  const to = at(1266);
  assert.ok(to.x - from.x > 0.5 * 0.016 * TOP * 16, `moved ${(to.x - from.x) / 16}`);
});

test("a dot under the player's cell is gone at once, and comes back if the session does not say so", () => {
  const arena = new Arena(5n), sight = new Sight();
  arena.enter(0, ARENA);
  arena.pieces[0]!.at = { x: 0, y: 0 };
  sight.begin(0);
  sight.reset([{ at: { x: 100, y: 0 }, worth: 7 }]);
  sight.step(frameOf(arena, 1000, Array(SEATS).fill(0), []), 0);
  assert.equal(sight.scene(1216, 0, 0).dots.length, 0);
  assert.equal(sight.scene(2400, 0, 0).dots.length, 1);
});

/** A line that takes 50 ms each way, and a session that steps every 50. `at` is called once a frame, with the arena as the calls of now will find it. */
function steady(press: (now: number) => Wish | undefined, look: (now: number, scene: ReturnType<Sight["scene"]>, arena: Arena) => void) {
  const arena = new Arena(5n), sight = new Sight(), calls = Array<number>(SEATS).fill(0), wishes = Array.from({ length: SEATS }, () => STILL);
  arena.enter(0, ARENA);
  arena.viruses = [];
  arena.pieces[0] = { ...arena.pieces[0]!, at: { x: 0, y: 0 }, worth: 4 * STAKE };
  sight.begin(0);
  sight.up = 50;
  const up: { at: number; call: number; wish: Wish }[] = [], down: { at: number; frame: Frame }[] = [];
  for (let now = 0, call = 0; now < 2000; now += 10) {
    const wish = press(now);
    if (wish) sight.wish(++call, wish, now), up.push({ at: now + 50, call, wish });
    while (up[0] && up[0].at <= now) (calls[0] = up[0].call), (wishes[0] = up.shift()!.wish);
    if (now % 50 === 0) {
      arena.viruses = [];
      arena.step(wishes, 50, ARENA);
      down.push({ at: now + 50, frame: frameOf(arena, now, calls, []) });
    }
    while (down[0] && down[0].at <= now) sight.step(down.shift()!.frame, -50);
    look(now, sight.scene(now, -50, 0), arena);
  }
}

test("a split is seen at the press, and its halves go where the session has them", () => {
  const seen: { now: number; own: Map<number, { x: number; y: number }> }[] = [], truth = new Map<number, Map<number, { x: number; y: number }>>();
  steady((now) => (now === 1000 ? { ...STILL, aim: { x: 9000, y: 0 }, splits: 1 } : undefined), (now, { pieces }, arena) => {
    seen.push({ now, own: new Map(pieces.map((p) => [p.id, { ...p.at }])) });
    if (now % 50 === 0) truth.set(now, new Map(arena.pieces.map((p) => [p.id, p.at])));
  });
  assert.equal(seen.find(({ now }) => now === 990)!.own.size, 1);
  assert.equal(seen.find(({ now }) => now === 1010)!.own.size, 2);
  let worst = 0;
  for (const { now, own } of seen) {
    const there = truth.get(now + 50);
    if (now < 1000 || !there) continue;
    assert.deepEqual([...own.keys()].sort(), [...there.keys()].sort());
    for (const [id, at] of own) worst = Math.max(worst, length(between(at, there.get(id)!)) / 16);
  }
  assert.ok(worst < 25, `off by ${worst}`);
});

test("two splits at once are two on the page as well", () => {
  let most = 0;
  steady((now) => (now === 1000 || now === 1010 ? { ...STILL, aim: { x: 9000, y: 0 }, splits: now === 1000 ? 1 : 2 } : undefined), (now, { pieces }) => {
    if (now < 1080) most = Math.max(most, pieces.length);
  });
  assert.equal(most, 4);
});

test("whoever sits in the player's seat after them is not steered by them", () => {
  const arena = new Arena(5n), sight = new Sight();
  const frame = (time: number) => frameOf(arena, time, Array(SEATS).fill(0), []);
  arena.enter(0, ARENA);
  arena.pieces[0]!.at = { x: 0, y: 0 };
  sight.begin(0);
  sight.step(frame(1000), 0);
  sight.step(frame(1050), 0);
  sight.wish(1, { ...STILL, aim: { x: 9000, y: 0 } }, 1050);
  sight.scene(1060, 0, 0);
  sight.end();
  // Their old cell does not come back for the moment that the others are behind.
  assert.deepEqual(sight.scene(1070, 0, 0).pieces, []);
  arena.pieces[0]!.at = { x: 0, y: 4000 };
  for (let time = 1100; time < 1600; time += 50) sight.step(frame(time), 0);
  const [other] = sight.scene(1590, 0, 0).pieces;
  assert.deepEqual(other?.at, { x: 0, y: 4000 });
});

const lying = (all: readonly Dot[]) => all.filter((dot) => dot?.worth).map((dot) => `${dot.at.x} ${dot.at.y} ${dot.worth}`).sort();

test("all that lies about is seen from the first look on, and after a new connection", () => {
  const example = new Example(), sight = new Sight();
  assert.ok(lying(example.arena.dots).length > 20);
  for (let from = 0; from < 3; from++) {
    // What has changed while the page had no connection is in what it reads anew.
    for (let n = 0; n < 40; n++) example.step();
    sight.reset(example.arena.dots.slice());
    for (let n = 0; n < 60; n++) {
      const frame = example.step(), there = lying(example.arena.dots);
      sight.step(frame, 0);
      // Long after the step, so that all of it is drawn.
      assert.deepEqual(lying(sight.scene(frame.time + 300, 0, 0).dots), there, `${n} steps after connection ${from}`);
    }
  }
});

test("a hidden page keeps only the last steps, and what lies about is right when it is seen again", () => {
  const arena = new Arena(5n), sight = new Sight(), dots: Dot[] = [], eaten: number[] = [];
  let changed: [number, Dot][] = [];
  arena.changed = (n, dot) => (changed.push([n, dot]), (dots[n] = dot));
  arena.enter(0, ARENA);
  arena.enter(1, ARENA);
  arena.pool += 20 * STAKE;
  const steps = 2000, swims = (n: number) => Array.from({ length: SEATS }, (_, seat) => ({ ...STILL, aim: { x: Math.round(9000 * Math.cos(n / 60 + 3 * seat)), y: Math.round(9000 * Math.sin(n / 60 + 3 * seat)) } }));
  for (let n = 1; n <= steps; n++) {
    arena.step(swims(n), BEAT_MS, ARENA);
    sight.step(frameOf(arena, n * BEAT_MS, Array(SEATS).fill(0), changed), 0);
    eaten.push(changed.filter(([, dot]) => !dot.worth).length);
    changed = [];
  }
  const { swallowed } = sight.scene((steps + 5) * BEAT_MS, 0, 0), sum = (some: number[]) => some.reduce((a, b) => a + b, 0);
  assert.ok(sum(eaten) > 10 + sum(eaten.slice(-40)), "nothing was eaten that it could have kept");
  assert.ok(swallowed.length <= sum(eaten.slice(-40)), `${swallowed.length} are shown to be eaten now`);
  assert.deepEqual(lying(sight.scene((steps + 10) * BEAT_MS, 0, 0).dots), lying(dots));
});
