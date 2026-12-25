import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { NotTaken } from "@flyby/sdk";
import { blocks, starts } from "./arena.fixture.ts";
import { type Block, COST, cost, distance, floor, JUMP, LEASH, passes, type Point, RADIUS, SPEED } from "./arena.ts";
import { Body } from "./body.ts";
import { type Fighter, Match, PATH, type Shooter } from "./game.ts";
import { Path } from "./path.ts";
import { type Keys, TICK, Walker } from "./walk.ts";

const rules = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
const sizes = readFileSync(new URL("../contract/src/arena.rs", import.meta.url), "utf8");
const airMs = Number(/AIR_MS: u64 = (\d+)/.exec(rules)![1]);

/** The contract's rules for steps and for where shots are fired, as `go` has them. */
class Referee {
  at: Point;
  #blocks: Block[];
  #left = 0;
  #stood = { z: 0, time: 0 };
  #last = 0;
  #walked = 0;
  #shot?: { time: number; at: Point; gone: number };

  constructor(blocks: Block[], at: Point) {
    this.#blocks = blocks;
    this.at = at;
    this.#stood.z = floor(blocks, at);
  }

  /** Why the contract would refuse a step at this time in milliseconds, if it would. */
  refuses(path: Point[], now: number, shot = false) {
    let left = Math.min(LEASH, this.#left + Math.trunc((SPEED * Math.min(1000, now - this.#last)) / 1000));
    let [at, stood] = [this.at, this.#stood];
    const under = floor(this.#blocks, at);
    if (at.z > under && now > stood.time + airMs) {
      at = { ...at, z: under };
      stood = { z: under, time: now };
    }
    const from = at;
    let sum = 0;
    for (const to of path) {
      if (!passes(this.#blocks, at, to)) return `through something: ${JSON.stringify({ from: at, to })}`;
      sum += cost(at, to);
      const ground = floor(this.#blocks, to);
      if (to.z <= ground) stood = { z: ground, time: now };
      else if (to.z > Math.max(ground, stood.z) + JUMP) return `too high at ${JSON.stringify(to)}`;
      else if (now > stood.time + airMs) return "too long in the air";
      at = to;
    }
    if (this.#shot && this.#shot.time >= this.#last) {
      const { time, gone } = this.#shot;
      const [there, on] = [cost(from, this.#shot.at), cost(this.#shot.at, at)];
      sum = Math.max(sum, time > this.#last ? gone + on : Math.min(there + on, sum + Math.max(0, gone + there - this.#walked)));
    }
    left -= Math.ceil(sum / COST);
    if (left < 0) return `${-left} cm too far`;
    if (shot) this.#shot = { time: now, at, gone: sum };
    else [this.at, this.#stood, this.#left, this.#last, this.#walked] = [at, stood, left, now, sum];
  }
}

/** Always the same walk for the same seed. */
function dice(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

test("the arena was read", () => {
  assert.equal(blocks.length, 24);
  assert.equal(starts.length, 10);
});

for (const every of [2, 6, 12]) {
  test(`a wild walk told every ${every} ticks is taken whole`, () => {
    let highest = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const roll = dice(seed * 7919);
      const start = starts[seed % starts.length]!;
      const walker = new Walker(blocks, start);
      const path = new Path(blocks, start);
      const referee = new Referee(blocks, path.sent);
      let yaw = 0;
      let turn = 0;
      let keys = { forward: 1, right: 0, jump: false, slow: false };
      for (let i = 1; i <= 120 * 20; i++) {
        if (i % 40 === 0) {
          turn = (roll() - 0.5) * 6;
          keys = { forward: Math.sign(roll() - 0.2), right: Math.round(roll() * 2) - 1, jump: roll() < 0.4, slow: roll() < 0.1 };
        }
        yaw += turn * TICK;
        walker.tick(keys, yaw);
        path.walked(walker.at, walker);
        highest = Math.max(highest, walker.at.z);
        if (i % every) continue;
        assert.equal(referee.refuses(path.take(), i * TICK * 1000), undefined, `seed ${seed}`);
        assert(distance(referee.at, walker.at) <= 4, `seed ${seed}: left behind at ${JSON.stringify({ at: walker.at })}`);
      }
    }
    assert(highest > 160, "nobody got onto the deck");
  });
}

test("jumping without end while running is taken whole", () => {
  for (const [n, start] of starts.entries()) {
    const walker = new Walker(blocks, start);
    const path = new Path(blocks, start);
    const referee = new Referee(blocks, path.sent);
    const yaw = Math.atan2(-start.x, -start.y);
    for (let i = 1; i <= 120 * 20; i++) {
      walker.tick({ forward: 1, right: 0, jump: true, slow: false }, yaw + Math.floor(i / 300));
      path.walked(walker.at, walker);
      if (i % 4 === 0) assert.equal(referee.refuses(path.take(), i * TICK * 1000), undefined, `start ${n}`);
    }
  }
});

test("the page knows that a long wall stops a player at any height", () => {
  const [wall] = blocks.filter((b) => b.high.z === 300 && b.high.x - b.low.x > b.high.y - b.low.y);
  const x = (wall!.low.x + wall!.high.x) / 2;
  const y = (wall!.low.y + wall!.high.y) / 2;
  assert(!passes(blocks, { x, y: y - 100, z: 280 + JUMP }, { x, y: y + 100, z: 280 + JUMP }));
});

test("a page that stood still in the middle of a jump goes on from where the session has it", async (t) => {
  let now = 0;
  mock.method(performance, "now", () => now);
  t.after(() => mock.restoreAll());
  // From the deck, which is higher than anybody can jump.
  const [deck] = blocks.filter((b) => b.high.z > JUMP && Math.min(b.high.x - b.low.x, b.high.y - b.low.y) > 3 * RADIUS);
  const top = { x: deck!.high.x - RADIUS, y: deck!.high.y - RADIUS, z: deck!.high.z };
  assert(passes(blocks, top, top));
  let fell = 0;
  for (let way = 0; way < 8; way++) {
    const match = new Match();
    match.blocks = blocks;
    const referee = new Referee(blocks, top);
    const me = { alive: true, trail: [{ time: 0, at: top }] } as Fighter;
    match.fighters.set(0, me);
    const refused: string[] = [];
    const step = async (_: number, path: Point[]) => {
      const why = referee.refuses(path, now);
      if (why) refused.push(why);
      if (why) throw new Error("BadStep");
      me.trail.push({ time: now, at: referee.at });
    };
    const body = new Body(match, { step } as unknown as Shooter, 0, top, 30);
    body.yaw = (way / 8) * 2 * Math.PI;
    let stalled = false;
    for (const until = now + 12_000; now < until; ) {
      if (!stalled && referee.at.z < top.z - 20 && referee.at.z > floor(blocks, referee.at)) {
        stalled = true;
        now += 2500;
      }
      now += 16;
      body.move(0.016, { forward: 1, right: 0, jump: false, slow: false });
      await new Promise(setImmediate);
    }
    fell += Number(stalled);
    assert(refused.length <= 2, `way ${way}: ${refused.join("; ")}`);
    assert(distance(referee.at, body.walker.at) < 40, `way ${way}: apart`);
  }
  assert(fell > 2, "nobody fell");
});

test("a walk with more corners than one call holds is told in several, whole and in order", async (t) => {
  let now = 0;
  mock.method(performance, "now", () => now);
  t.after(() => mock.restoreAll());
  const match = new Match();
  match.blocks = blocks;
  const told: Point[][] = [];
  let answer = () => {};
  const step = (_: number, path: Point[]) => (told.push(path), new Promise<void>((done) => (answer = done)));
  const body = new Body(match, { step } as unknown as Shooter, 0, starts[0]!, 30);
  const keys: Keys = { forward: 0, right: 0, jump: true, slow: false };
  // The same walk, told to nobody.
  const walker = new Walker(blocks, starts[0]!);
  const path = new Path(blocks, starts[0]!);
  const move = () => {
    now += TICK * 1000;
    body.move(TICK, keys);
    walker.tick(keys, 0);
    path.walked(walker.at, walker);
  };
  while (!told.length) move();
  const first = path.take();
  // Two corners a jump, while the session does not answer.
  for (let i = 0; i < 12 / TICK; i++) move();
  const due = path.take();
  assert(due.length > PATH, `only ${due.length} corners`);
  keys.jump = false;
  for (let calls = 1; told.flat().length < first.length + due.length; ) {
    answer();
    await new Promise(setImmediate);
    for (let i = 0; i < 20 && told.length === calls; i++) move();
    assert.equal(told.length, ++calls, "nothing more was told");
  }
  assert(told.every((places) => places.length <= PATH), "more than the contract reads");
  assert.deepEqual(told.flat().slice(0, first.length + due.length - 1), [...first, ...due.slice(0, -1)]);
});

test("a page holds its fire while a slow session owes it too many answers", (t) => {
  let now = 0;
  mock.method(performance, "now", () => now);
  t.after(() => mock.restoreAll());
  const match = new Match();
  match.blocks = blocks;
  let sent = 0;
  const fire = () => (sent++, new Promise(() => {}));
  const body = new Body(match, { fire } as unknown as Shooter, 0, starts[0]!, 30);
  for (let i = 0; i < 20; i++, now += 200) body.fire(0);
  assert.equal(sent, 8);
  assert.equal(body.rounds, 22);
});

test("a step refused in one life does not end the next", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.restoreAll());
  mock.method(performance, "now", () => 1000);
  const match = new Match();
  match.blocks = blocks;
  const refused = async (since: (me: Fighter) => void) => {
    const me = { seat: 0, alive: true, shield: 5, trail: [] } as unknown as Fighter;
    match.fighters.set(0, me);
    const body = new Body(match, { step: () => Promise.reject(new Error("Down")) } as unknown as Shooter, 0, starts[0]!, 30);
    body.move(0.02, {} as Keys);
    await new Promise((done) => setImmediate(done));
    since(me);
    t.mock.timers.tick(300);
    return match.fighters.get(0)!.alive;
  };
  assert.equal(await refused(() => {}), false);
  assert.equal(await refused((me) => (me.shield = 0)), false, "a shot ends a shield, and no life");
  assert.equal(await refused((me) => (me.trail = [])), true);
  assert.equal(await refused((me) => match.fighters.set(0, { ...me })), true);
});

test("a page hears that a full session takes no more steps", async () => {
  const match = new Match();
  match.blocks = blocks;
  const told = async (step: () => Promise<void>) => {
    const body = new Body(match, { step } as unknown as Shooter, 0, starts[0]!, 30, 0);
    body.move(0.02, {} as Keys);
    await new Promise((done) => setImmediate(done));
    return body.turnedAway?.message;
  };
  assert.equal(await told(() => Promise.reject(new NotTaken("The session is full"))), "The session is full");
  assert.equal(await told(() => Promise.reject(new Error("RoundOver"))), undefined);
  assert.equal(await told(() => Promise.resolve()), undefined);
});

test("a refused shot does not make a page forget the one after it", async (t) => {
  let now = 0;
  mock.method(performance, "now", () => now);
  t.after(() => mock.restoreAll());
  const match = new Match();
  match.blocks = blocks;
  const home = starts[0]!;
  match.fighters.set(0, { alive: true, trail: [{ time: 0, at: home }] } as Fighter);
  const answers: { done: () => void; fail: (e: Error) => void }[] = [];
  const call = () => new Promise<void>((done, fail) => answers.push({ done, fail }));
  const body = new Body(match, { fire: call, step: call, rounds: async () => 30 } as unknown as Shooter, 0, home, 30);
  const from = (x: number, y: number) => {
    now += 2000;
    body.walker.at = { ...home, x: home.x - Math.sign(home.x) * x, y: home.y - Math.sign(home.y) * y };
    return body.fire(0);
  };
  assert(from(0, 0));
  body.move(0, { forward: 0, right: 0, jump: false, slow: false });
  const [shot, step] = answers;
  shot!.fail(new Error("NotReady"));
  await new Promise(setImmediate);
  assert(from(180, 0));
  step!.done();
  await new Promise(setImmediate);
  assert(!from(0, 100), "no way home past both");
});

test("a shot refused during a reload does not empty the new magazine", async (t) => {
  let now = 0;
  mock.method(performance, "now", () => now);
  t.after(() => mock.restoreAll());
  const match = new Match();
  match.blocks = blocks;
  let refuse = (_: Error) => {};
  const fire = () => new Promise<void>((_, fail) => (refuse = fail));
  const body = new Body(match, { fire, reload: async () => {}, rounds: async () => 5 } as unknown as Shooter, 0, starts[0]!, 5);
  assert(body.fire(0));
  now += 1000;
  assert(body.reload());
  refuse(new Error("NotReady"));
  await new Promise(setImmediate);
  assert.equal(body.rounds, 30);
});

test("a gun fires as fast on a slow screen", async (t) => {
  let now = 1000;
  mock.method(performance, "now", () => now);
  t.after(() => mock.restoreAll());
  const match = new Match();
  match.blocks = blocks;
  const shots = [];
  for (const frame of [1000 / 30, 1000 / 60, 1000 / 144]) {
    const body = new Body(match, { fire: async () => {} } as unknown as Shooter, 0, starts[0]!, 30);
    let sent = 0;
    for (const end = now + 2200; now < end; now += frame, await null) sent += Number(body.fire(0));
    shots.push(sent);
  }
  assert.deepEqual(shots, [21, 21, 21]);
});

for (const far of [15, 60, 120]) {
  for (const held of [0, 300, 600, 1200]) {
    test(`someone who runs and shoots ${far} ms away goes on after a step is held up for ${held} ms`, async (t) => {
      let now = 0;
      mock.method(performance, "now", () => now);
      t.after(() => mock.restoreAll());
      const match = new Match();
      match.blocks = blocks;
      for (const [n, start] of starts.slice(-6).entries()) {
        const referee = new Referee(blocks, start);
        const me = { alive: true, trail: [{ time: now, at: start }] } as Fighter;
        match.fighters.set(0, me);
        const road: { at: number; go: () => void }[] = [];
        const after = (ms: number, go: () => void) => road.push({ at: now + ms, go });
        const [began, count] = [now, { steps: 0, shots: 0, refused: 0 }];
        let [last, longest, slow] = [now, 0, 0];
        const send = (path: Point[], shot: boolean) => new Promise<void>((done, fail) => {
          // One in the middle of a run in the open.
          const late = !shot && now > began + 1500 && !slow++ ? held : 0;
          count.steps += Number(!shot);
          after(far + late, () => {
            const time = now;
            const why = referee.refuses(path, time, shot);
            if (why) count.refused++;
            else if (shot) count.shots++;
            else [last, longest] = [now, Math.max(longest, now - last)];
            after(far, () => {
              if (why) return fail(new Error("BadStep"));
              if (!shot) me.trail.push({ time, at: path.at(-1)! });
              done();
            });
          });
        });
        const player = {
          step: (_: number, path: Point[]) => send(path, false),
          fire: (_: number, at: Point) => send([at], true),
          reload: async () => {},
          rounds: async () => 30,
        } as unknown as Shooter;
        const body = new Body(match, player, 0, start, 30);
        const roll = dice(n + 1);
        for (let i = 0; now < began + 6000; i++, now += 12) {
          if (i % 90 === 0) body.yaw = roll() * 2 * Math.PI;
          body.move(0.012, { forward: 1, right: 0, jump: false, slow: false });
          body.fire(0);
          for (const due of road.filter((r) => r.at <= now)) {
            road.splice(road.indexOf(due), 1);
            due.go();
          }
          await new Promise(setImmediate);
        }
        longest = Math.max(longest, now - last);
        assert(longest < 1000 + held, `start ${n}: rooted for ${longest} ms`);
        assert(count.shots > 20, `start ${n}: only ${count.shots} shots`);
        if (!held) assert(count.refused <= 2, `start ${n}: ${count.refused} refused`);
      }
    });
  }
}

test("the page plays by the contract's own numbers", async () => {
  const theirs = new Map([...(rules + sizes).matchAll(/const ([A-Z_]+): \w+ = ([\d_]+);/g)].map(([, name, value]) => [name, Number(value!.replaceAll("_", ""))]));
  const mine = { ...await import("./arena.ts"), ...await import("./game.ts") };
  const both = Object.entries(mine).filter(([name, value]) => typeof value === "number" && theirs.has(name));
  assert(both.length > 14, `only ${both.length} are in both`);
  for (const [name, value] of both) assert.equal(value, theirs.get(name), name);
});
