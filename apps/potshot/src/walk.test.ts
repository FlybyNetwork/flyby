import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { blocks, starts } from "./arena.fixture.ts";
import { type Block, COST, cost, distance, floor, JUMP, LEASH, passes, type Point, RADIUS, SPEED } from "./arena.ts";
import { Body } from "./body.ts";
import { type Fighter, Match, type Shooter } from "./game.ts";
import { Path } from "./path.ts";
import { TICK, Walker } from "./walk.ts";

const rules = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
const airMs = Number(/AIR_MS: u64 = (\d+)/.exec(rules)![1]);

/** The contract's rules for steps, as `go` has them. */
class Referee {
  at: Point;
  #blocks: Block[];
  #left = 0;
  #stood = { z: 0, time: 0 };
  #last = 0;

  constructor(blocks: Block[], at: Point) {
    this.#blocks = blocks;
    this.at = at;
    this.#stood.z = floor(blocks, at);
  }

  /** Why the contract would refuse a step at this time in milliseconds, if it would. */
  refuses(path: Point[], now: number) {
    let left = Math.min(LEASH, this.#left + Math.trunc((SPEED * Math.min(1000, now - this.#last)) / 1000));
    let [at, stood] = [this.at, this.#stood];
    const under = floor(this.#blocks, at);
    if (at.z > under && now > stood.time + airMs) {
      at = { ...at, z: under };
      stood = { z: under, time: now };
    }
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
    left -= Math.ceil(sum / COST);
    if (left < 0) return `${-left} cm too far`;
    [this.at, this.#stood, this.#left, this.#last] = [at, stood, left, now];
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
