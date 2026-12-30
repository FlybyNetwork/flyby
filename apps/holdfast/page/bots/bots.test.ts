import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { random } from "../src/core/random.ts";
import { BACK_MS, type Caller, Company, type Fighter } from "./bots.ts";
import { Mind, type Point } from "./mind.ts";

const mind = new Mind(8);
const settled = () => new Promise(setImmediate);

// A bot's skill and seed are drawn by chance: each test draws the same ones every run.
beforeEach(() => void vi.spyOn(Math, "random").mockImplementation(random(1)));
afterEach(() => void vi.restoreAllMocks());

/** One bot in a session of our own making: every call waits until the test answers it. */
function alone(isAlone = false) {
  let clock = 0,
    people = 1;
  const fighters = new Map<number, Fighter>(),
    waiting: { what: string; path: Point[]; done(): void; fail(e: Error): void }[] = [],
    reports: unknown[] = [];
  const call = (what: string, path: Point[] = []) =>
    new Promise<void>((done, fail) => waiting.push({ what, path, done, fail }));
  const caller: Caller = {
    name: "bot",
    fund: async () => {},
    rounds: async () => 30,
    end: () => call("end"),
    join: () => call("join"),
    leave: () => call("leave"),
    spawn: () => call("spawn"),
    step: (_, _first, path) => call("step", path),
    fire: () => call("fire"),
  };
  const round = { starts: 0, ends: 1e9 };
  const company = new Company(
    {
      fighters,
      round,
      now: () => clock,
      here: () => Array.from({ length: people }, (_, n) => ({ name: `person ${n}` })),
      free: () => ({ empty: [1, 2, 3], away: [] }),
      contested: () => false,
      stays: () => false,
    },
    mind,
    [caller],
    { placed: (f) => f.trail.at(-1)!.at, report: (e) => reports.push(e), clock: () => clock, isAlone },
  );
  return {
    fighters,
    round,
    waiting,
    reports,
    company,
    people: (n: number) => {
      people = n;
    },
    sit: (x: number) =>
      fighters.set(3, {
        seat: 3,
        name: "bot",
        alive: true,
        health: 100,
        armor: 60,
        rounds: 30,
        kills: 0,
        shield: 0,
        yaw: 0,
        pitch: 0,
        stance: 0,
        told: 0,
        trail: [{ time: clock, at: { x, y: 0, z: 0 } }],
      }),
    pass: async (ms: number) => {
      for (let t = 0; t < ms; t += 15) {
        clock += 15;
        company.beat();
        await settled();
      }
    },
    take: (what: string) => {
      const i = waiting.findIndex((w) => w.what === what);
      return i < 0 ? undefined : waiting.splice(i, 1)[0];
    },
  };
}

test("a step refused after the bot gave up its seat changes nothing", async () => {
  const s = alone();
  s.sit(3300);
  await s.pass(90);
  const step = s.take("step")!;
  s.fighters.delete(3);
  await s.pass(30);
  step.fail(new Error("BadStep"));
  await s.pass(30);
  expect([s.company.bots[0]!.body, s.reports]).toEqual([undefined, []]);
});

test("a step refused in the last life does not move the bot in this one", async () => {
  const s = alone();
  s.sit(3300);
  await s.pass(90);
  const step = s.take("step")!;
  s.sit(-5700);
  await s.pass(30);
  step.fail(new Error("BadStep"));
  await s.pass(30);
  expect(mind.read(3).at.x).toBeLessThan(-5000);
});

test("a refused step puts the bot back where the session has it", async () => {
  const s = alone();
  s.sit(3300);
  const step = await (async () => {
    for (;;) {
      await s.pass(15);
      const step = s.take("step");
      if (!step) continue;
      // Until it has walked somewhere.
      if (Math.abs(step.path.at(-1)!.x - 3300) + Math.abs(step.path.at(-1)!.y) > 200) return step;
      step.done();
    }
  })();
  step.fail(new Error("BadStep"));
  await s.pass(45);
  const { x, y } = mind.read(3).at;
  expect(Math.hypot(x - 3300, y), `${x}, ${y}`).toBeLessThan(20);
});

test("in a match of bots alone it sits down with nobody there, and ends the round when its time is up", async () => {
  const s = alone(true);
  s.people(0);
  await s.pass(100);
  s.take("join")!.done();
  s.sit(3300);
  s.round.ends = 200;
  await s.pass(1000);
  expect([s.take("end"), s.take("leave")]).toEqual([expect.anything(), undefined]);
});

test("it sits down while somebody plays, comes back some time after a death, and leaves with the last person", async () => {
  const s = alone();
  s.people(0);
  await s.pass(100);
  expect(s.waiting).toEqual([]);
  s.people(1);
  await s.pass(100);
  s.take("join")!.done();
  s.sit(3300);
  await s.pass(100);
  s.fighters.get(3)!.alive = false;
  await s.pass(BACK_MS - 200);
  expect(s.take("spawn")).toBeUndefined();
  await s.pass(400);
  s.take("spawn")!.done();
  s.people(0);
  await s.pass(1000);
  expect(s.take("leave")).toBeDefined();
});
