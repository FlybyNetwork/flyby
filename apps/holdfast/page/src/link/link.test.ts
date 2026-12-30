import { readFileSync } from "node:fs";
import { looked } from "../../../src/game.ts";
import { plan } from "../../../src/plan.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWorld } from "../../rules/js/host.ts";
import { loadSim } from "../../rules/js/sim-wasm.ts";
import { DOCK_LEVEL } from "../sim/island.ts";
import { dockBodyOnly, dockBoxes } from "../sim/dock.ts";
import { CLOSE, decodeServer, encodeClient, TICK_RATE } from "../net/protocol.ts";
import { Scoreboard } from "../net/scoreboard.ts";
import { summaryOf } from "../play/matchSummary.ts";
import { buttons, packInput } from "../sim/input.ts";
import {
  ContractLink,
  Delay,
  type Field,
  type Fighter,
  known,
  type Player,
  shotOf,
  standing,
  type Told,
  toWorld,
} from "./link.ts";
import { net } from "./chip.ts";
import { machines } from "./names.ts";
import { type Block, dock, floor, passes, type Point, struck } from "./solid.ts";

const START = [-61, -41, -120] as const;

const said = vi.hoisted(() => [] as unknown[][]);
vi.mock("./chip.ts", () => ({ net: {}, ruled() {}, say: (...what: unknown[]) => void said.push(what) }));
const wins = vi.hoisted(() => ({ own: [] as string[] }));
vi.mock("./firstWin.ts", () => ({ wonRound: (player: string) => wins.own.push(player) }));
// Who plays here is called by letters that are no address.
vi.mock("../../../../names.ts", () => ({ nameOf: (address: string) => address }));
const at = (x: number, y = 0, z = 0): Point => ({ x, y, z });

it("the others are shown as far behind as their steps come late, and no further", () => {
  const delay = new Delay();
  const play = (from: number, late: () => number, gap = 50) => {
    for (let t = from; t < from + 8000; t += gap) {
      delay.heard(t + late(), t, t - gap);
      delay.passed(t, gap);
    }
  };
  play(0, () => 5);
  expect(delay.ms).toBe(60);
  let n = 0;
  play(8000, () => (++n % 10 ? 40 : 90));
  expect(delay.ms).toBeGreaterThanOrEqual(130);
  expect(delay.ms).toBeLessThanOrEqual(145);
  // One lost packet in a while is not worth showing everybody later.
  n = 0;
  play(16_000, () => (++n % 40 ? 40 : 400));
  expect(delay.ms).toBeCloseTo(90, 0);
  play(24_000, () => 900);
  expect(delay.ms).toBe(220);
  play(32_000, () => 5);
  play(40_000, () => 5);
  expect(delay.ms).toBe(60);
});

it("time for the others never jumps", () => {
  const delay = new Delay();
  for (let t = 0; t < 1000; t += 50) delay.heard(t + 300, t, t - 50);
  for (let t = 1000, before = delay.ms; t < 3000; t += 8, before = delay.ms) {
    delay.passed(t, 8);
    expect(Math.abs(delay.ms - before)).toBeLessThan(0.81);
  }
});

it("someone turns between two steps, the short way round", () => {
  const look = (yaw: number, stance = 0) => ({ yaw, pitch: 0, stance });
  const trail = [
      { time: 0, at: at(0), look: look(3) },
      { time: 30, at: at(9), shot: true as const },
      { time: 40, at: at(10), look: look(-3, 1) },
    ],
    one = { trail, yaw: 9, pitch: 0, stance: 0 };
  const half = looked(one, 20);
  expect(Math.cos(half.yaw)).toBeCloseTo(-1, 3);
  expect(half.stance).toBe(1);
  expect(looked(one, 0).yaw).toBe(3);
  expect(looked(one, -50).yaw).toBe(3);
  expect(looked(one, 99)).toEqual(look(-3, 1));
  // Who stood still for long turns only at the end of it, as they are moved.
  const late = {
    ...one,
    trail: [
      { time: 0, at: at(0), look: look(0) },
      { time: 1000, at: at(0), look: look(1) },
    ],
  };
  expect(looked(late, 900).yaw).toBe(0);
  expect(looked(late, 950).yaw).toBeCloseTo(0.5);
  // Before any step they are as they were put down.
  expect(looked({ ...one, trail: [{ time: 0, at: at(0) }] }, 20).yaw).toBe(9);
});

it("a hit is shown at once where the contract will say the same", () => {
  const bodies = [
      { feet: at(1000), low: false },
      { feet: at(2000), low: false },
    ],
    from = at(0, 0, 162);
  const shot = (z: number, blocks: Block[] = []) => struck(blocks, from, { x: 15_000, y: 0, z }, bodies);
  // The contract's own numbers (arena.rs, `damage`): 33 for a chest and 132 for a head, less with the way.
  expect(shot(0)).toMatchObject({ who: bodies[0], zone: 0, damage: 128 });
  expect(shot(-500)).toMatchObject({ who: bodies[0], zone: 1, damage: 32 });
  expect(shot(-900)).toMatchObject({ zone: 2 });
  expect(shot(-1500)).toMatchObject({ zone: 4 });
  expect(shot(900)).toBeUndefined();
  const crate = { ...dock().blocks[0]!, low: at(500, -50, 0), high: at(600, 50, 300) };
  expect(shot(0, [crate])).toBeUndefined();
  // Behind them it stops nothing.
  expect(shot(0, [{ ...crate, low: at(1100, -50, 0), high: at(1200, 50, 300) }])).toMatchObject({ who: bodies[0] });
  expect(struck([], from, { x: 15_000, y: 0, z: 0 }, [{ feet: at(1000), low: true }])).toBeUndefined();
});

it("no hit is shown on someone whom the shots before it bring down", () => {
  const f = { alive: true, shield: 0, health: 40, armor: 20 };
  expect(standing(f, 100, 32)).toBe(true);
  expect(standing(f, 100, 64)).toBe(false);
  // Safe still, but no more when the shot gets there.
  expect(standing({ ...f, shield: 150 }, 100, 0)).toBe(false);
  expect(standing({ ...f, shield: 150 }, 160, 0)).toBe(true);
  expect(standing({ ...f, alive: false }, 100, 0)).toBe(false);
});

it("a ruling is told of the shot it is about, also when an earlier one was refused", () => {
  const eye = { x: 100, y: 200, z: 162 },
    shot = (x: number, y: number, z = 0) => ({ eye, ray: { x, y, z } });
  const flying = [shot(15000, 0), shot(14990, 520), shot(14990, 520), shot(-15000, 0)];
  expect(shotOf(flying, eye, { x: 1099, y: 235, z: 162 })).toBe(flying[1]);
  expect(shotOf(flying, eye, { x: 1100, y: 200, z: 162 })).toBe(flying[0]);
  expect(shotOf(flying, eye, { x: -900, y: 200, z: 162 })).toBe(flying[3]);
  // Too near to tell them apart: the first.
  expect(shotOf(flying, eye, { x: 110, y: 200, z: 162 })).toBe(flying[0]);
  expect(shotOf([], eye, eye)).toBeUndefined();
  // About none of them: one that was given up on, ruled late.
  expect(shotOf([flying[0]!], eye, { x: 100, y: 1200, z: 162 })).toBeUndefined();
  // The same way from another place.
  const moved = { ...shot(15000, 0), eye: { ...eye, y: 260 } };
  expect(shotOf([flying[0]!, moved], moved.eye, { x: 1100, y: 260, z: 162 })).toBe(moved);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
});
const opened: ContractLink[] = [];
afterEach(() => {
  for (const link of opened.splice(0)) link.close();
  vi.useRealTimers();
});

/** A page's links to a session that this test speaks for: `news.at` is when it last showed that it goes on. */
async function rig() {
  const { blocks } = dock(),
    [x, z] = START,
    stood = { x: x * 100, y: z * 100, z: 0 };
  const someone = (seat: number): Fighter => ({
    seat,
    name: `p${seat}`,
    alive: true,
    health: 100,
    armor: 60,
    rounds: 30,
    kills: 0,
    deaths: 0,
    shield: 0,
    hurt: 0,
    yaw: 0,
    pitch: 0,
    stance: 0,
    trail: [{ time: 0, at: stood }],
    told: 0,
  });
  const fighters = new Map([0, 1].map((n) => [n, someone(n)])),
    news = { at: performance.now() },
    left: number[] = [],
    fired: { from: Point; ray: Point; sent: number }[] = [],
    loads: number[] = [];
  let told!: Told,
    steps = 0;
  const field: Field = {
    now: () => performance.now(),
    quiet: () => performance.now() - news.at,
    round: { number: 1, starts: 0, ends: 1e9 },
    fighters,
    here: () => [...fighters.values()],
    winsOf: async () => 1,
    placed: (f, then) => (f.trail.filter((m) => m.time <= then).at(-1) ?? f.trail[0]!).at,
    tell: (t) => {
      told = t;
    },
  };
  const ok = async () => {},
    calls: { step(path: Point[]): Promise<unknown>; fire?(): Promise<unknown> } = { step: ok },
    me: Player = {
      name: "p0",
      spawn: ok,
      step: async (_, first, more, _yaw, _pitch, _stance, loaded) => {
        steps++;
        await calls.step(more);
        loads.push(loaded);
        const f = fighters.get(0)!;
        if (first > f.told) throw new Error("BadStep");
        f.told = Math.max(f.told, first + more.length);
      },
      end: ok,
      ping: async () => 5,
      fire: async (_, path, ray) => {
        if (calls.fire) await calls.fire();
        const feet = path.at(-1)!;
        fired.push({ from: { ...feet, z: feet.z + 162 }, ray, sent: performance.now() });
      },
      leave: async (seat) => {
        left.push(seat);
      },
    };
  const open = async () => {
    const sim = await loadSim();
    loadWorld(sim, { floor: DOCK_LEVEL, boxes: dockBoxes(), bodyOnly: dockBodyOnly() });
    const link = new ContractLink(sim, field, me, 0, blocks);
    opened.push(link);
    const heard: { kind: string; at: number; m: ReturnType<typeof decodeServer> }[] = [];
    link.onmessage = (b) => {
      const m = decodeServer(b);
      heard.push({ kind: m.kind, at: performance.now(), m });
    };
    link.send(encodeClient({ kind: "hello" }));
    await vi.advanceTimersByTimeAsync(20);
    return { link, heard };
  };
  /** So many ms go by, in which the session goes on or not. */
  const pass = async (ms: number, goesOn: boolean) => {
    for (let i = 0; i < ms; i += 100) {
      await vi.advanceTimersByTimeAsync(100);
      if (goesOn) news.at = performance.now();
    }
  };
  return {
    stepped: () => steps,
    open,
    pass,
    news,
    left,
    fired,
    loads,
    calls,
    me,
    field,
    fighters,
    told: () => told,
    kill: () =>
      told.shot({
        seat: 1,
        time: performance.now(),
        block: 1,
        from: { ...stood, z: 162 },
        to: stood,
        hit: { seat: 0, zone: 1, damage: 200, health: 0, armor: 0 },
      }),
  };
}

/** A call that nobody answered. */
const unanswered = async () => {
  throw Object.assign(new Error("No answer to the call"), { name: "NoAnswer" });
};

it("a session that goes on telling but answers no call is as good as silent", async () => {
  const { open, pass, calls } = await rig(),
    { heard } = await open(),
    taken = calls.step;
  await pass(2000, true);
  calls.step = unanswered;
  await pass(5000, true);
  const then = performance.now();
  await pass(3000, true);
  expect(heard.filter((m) => m.at > then)).toEqual([]);
  // One that refuses a step does answer.
  calls.step = async () => {
    throw new Error("Down");
  };
  await pass(1000, true);
  expect(heard.at(-1)!.at).toBeGreaterThan(then + 3000);
  calls.step = taken;
});

it("a session that owes no answer is not taken for a deaf one", async () => {
  const { open, pass, calls, field, fighters } = await rig(),
    { heard } = await open();
  await pass(2000, true);
  calls.step = unanswered;
  await pass(500, true);
  // Nobody steps or comes back between two rounds.
  fighters.get(0)!.alive = false;
  Object.assign(field.round, { number: 2, starts: performance.now() + 8000 });
  await pass(7900, true);
  expect(heard.at(-1)!.at).toBeGreaterThan(performance.now() - 1200);
});

it("a session that lets nobody back in, without a word, is deaf", async () => {
  const { open, pass, calls, me, kill, fighters } = await rig(),
    { heard } = await open();
  await pass(2000, true);
  calls.step = me.spawn = unanswered;
  fighters.get(0)!.alive = false;
  kill();
  await pass(3000, true);
  expect(heard.at(-1)!.at).toBeGreaterThan(performance.now() - 1200);
  await pass(6000, true);
  const then = performance.now();
  await pass(2000, true);
  expect(heard.filter((m) => m.at > then)).toEqual([]);
});

it("the page hears nothing while the session is silent, however well it answers, and all of it once it goes on", async () => {
  const { open, pass, news, kill } = await rig(),
    { link, heard } = await open();
  await pass(3000, true);
  expect(heard.at(-1)!.at).toBeGreaterThan(performance.now() - 1100);
  await pass(1500, false);
  const then = performance.now();
  // A minute in which every ping is answered.
  await pass(60_000, false);
  expect(heard.filter((m) => m.at > then + 100)).toEqual([]);
  // What it tells first is not lost, though nothing ran since.
  heard.length = 0;
  news.at = performance.now();
  kill();
  expect(heard.map((m) => m.kind)).toContain("damaged");
  link.close();
});

it("what the session tells after a line that stood still is told once it answers, and once", async () => {
  for (const ms of [3000, 5500]) {
    const { open, pass, news, kill, calls, fighters, told } = await rig(),
      { link, heard } = await open();
    await pass(2000, true);
    let up = false;
    calls.step = async () => {
      for (let t = 0; !up; t += 20) {
        if (t > 3000) return unanswered();
        await new Promise((done) => setTimeout(done, 20));
      }
      await new Promise((done) => setTimeout(done, 40));
    };
    await pass(ms, false);
    heard.length = 0;
    // What was held up comes at once, a little before the first answer.
    news.at = performance.now();
    up = true;
    fighters.set(5, { ...fighters.get(1)!, seat: 5, name: "p5" });
    told().seats();
    told().spawned(5);
    kill();
    Object.assign(fighters.get(0)!, { alive: false, health: 0, deaths: 1 });
    await pass(2000, true);
    expect(heard.map((m) => m.kind).filter((k) => ["back", "damaged", "kill"].includes(k))).toEqual([
      "back",
      "damaged",
      "kill",
    ]);
    link.close();
  }
});

it("a page that comes in while the session is silent is welcomed once it goes on", async () => {
  const { open, pass, news } = await rig();
  await pass(2000, false);
  const { heard } = await open();
  await pass(1000, false);
  expect(heard).toEqual([]);
  news.at = performance.now();
  await pass(300, true);
  expect(heard.filter((m) => m.kind === "welcome")).toHaveLength(1);
});

it("no hit is shown on someone who may have gone on since their last step", () => {
  const look = { yaw: 0, pitch: 0, stance: 0 },
    step = (time: number, x: number) => ({ time, at: at(x), look }),
    shot = (time: number, x: number) => ({ time, at: at(x), shot: true as const });
  const knows = (trail: Fighter["trail"]) => [40, 50, 60, 100, 400, 800].map((t) => known({ trail }, t));
  expect(knows([step(0, 0), step(50, 30)])).toEqual([true, true, true, false, false, false]);
  expect(knows([step(0, 30), step(50, 30)])).toEqual([true, true, true, true, true, false]);
  // One who fires as they run is still running.
  expect(knows([step(0, 0), step(50, 30), shot(50, 30)])).toEqual([true, true, true, false, false, false]);
  expect(knows([step(0, 0), step(42, 26), shot(50, 30)])).toEqual([true, true, true, false, false, false]);
  expect(known({ trail: [step(0, 0)] }, 300)).toBe(true);
  // Read afresh, and heard of from 50 on.
  expect(knows([{ time: 0, at: at(0) }, step(50, 0), step(100, 0)] as Fighter["trail"])).toEqual([
    false,
    true,
    true,
    true,
    true,
    false,
  ]);
});

describe("a hit is shown before it is ruled on", () => {
  const look = { yaw: 0, pitch: 0, stance: 0 },
    [x, z, turn] = START,
    yaw = (turn * Math.PI) / 180;
  /** So many cm before the player's eyes, and to the side. */
  const before = (cm: number, aside = 0) => ({
    x: Math.round(x * 100 - Math.sin(yaw) * cm + Math.cos(yaw) * aside),
    y: Math.round(z * 100 - Math.cos(yaw) * cm - Math.sin(yaw) * aside),
    z: 0,
  });
  /** A player before whom another stands, and whose shots until now were ruled on so many ms after they left. */
  async function duel(...ways: number[]) {
    const r = await rig(),
      t0 = performance.now(),
      { link, heard } = await r.open(),
      foe = r.fighters.get(1)!;
    foe.trail = [{ time: 0, look, at: before(300) }];
    let next = 0;
    /** So many ms, in which the other says each 100 ms that they are there, or not. */
    const play = async (ms: number, { fires = false, tells = true, loads = false } = {}) => {
      for (let i = 0; i < ms; i += 20) {
        if (tells && i % 100 === 0)
          foe.trail = [...foe.trail.slice(-19), { time: performance.now(), look, at: foe.trail.at(-1)!.at }];
        const until = 1002 + Math.floor(((performance.now() - t0) * TICK_RATE) / 1000);
        for (next ||= until; next <= until; next++)
          link.send(
            encodeClient({
              kind: "inputs",
              inputs: [
                packInput({
                  tick: next,
                  stance: "stand",
                  forward: 0,
                  right: 0,
                  yaw,
                  pitch: -0.05,
                  buttons: buttons({ fire: fires && i < 60, reload: loads && i < 60 }),
                }),
              ],
              drawn: [NaN],
            }),
          );
        await vi.advanceTimersByTimeAsync(20);
        r.news.at = performance.now();
      }
    };
    /** Pulls the trigger, and tells how many hits were shown at once. */
    const fire = async () => {
      const had = heard.filter((m) => m.kind === "hit").length,
        shots = r.fired.length;
      await play(80, { fires: true, tells: false });
      expect(r.fired.length).toBe(shots + 1);
      return heard.filter((m) => m.kind === "hit").length - had;
    };
    await play(1500);
    for (const way of ways) {
      await fire();
      ruling(r.fired.at(-1)!, r.told(), way);
      await play(500);
    }
    return { ...r, link, foe, heard, play, fire };
  }
  /** The contract rules, `way` ms after a shot was sent, that it hit nobody. */
  const ruling = ({ from, ray, sent }: { from: Point; ray: Point; sent: number }, told: Told, way: number) =>
    told.shot({
      seat: 0,
      time: sent + way,
      block: 1,
      from,
      to: { x: from.x + ray.x / 10, y: from.y + ray.y / 10, z: from.z + ray.z / 10 },
    });
  /** They were there until 40 ms ago, and are three metres off now. */
  const stepsAside = (foe: Fighter) => {
    const now = performance.now();
    foe.trail = [
      ...foe.trail,
      { time: now - 40, look, at: before(300, 300) },
      { time: now, look, at: before(300, 300) },
    ];
  };

  it("one who heals goes on healing when the state is read afresh, and once they get in again", async () => {
    const { fighters, told, heard, play, link } = await duel(),
      mine = fighters.get(0)!;
    const health = async (ms: number) => {
      await play(ms);
      link.send(encodeClient({ kind: "blockRequest", tick: 0 }));
      await play(100);
      return heard.flatMap(({ m }) => (m.kind === "block" ? [m.block[33]!] : [])).at(-1)!;
    };
    // Down to 40 so many seconds ago, and at 60 now.
    const reread = (ago: number, life = 0) => {
      Object.assign(mine, { health: 60, hurt: performance.now() - ago, deaths: life });
      told().connected();
    };
    reread(6000);
    expect(await health(1000)).toBeGreaterThan(75);
    reread(6000);
    expect(await health(1000)).toBeGreaterThan(75);
    reread(6000, 1);
    expect(await health(1000)).toBeGreaterThan(75);
    // Whoever was hit only four seconds ago waits one more.
    reread(4000, 1);
    expect(await health(700)).toBe(60);
    expect(await health(700)).toBeGreaterThan(65);
  });

  it("what is read afresh after a gap in the news holds: the health, a death and a new life", async () => {
    const { heard, fighters, told, stepped, play, field } = await duel(),
      mine = fighters.get(0)!;
    /** Health, armour, and whether they are down, as the page is told. */
    const reread = async (now: Partial<Fighter>) => {
      Object.assign(mine, now);
      heard.length = 0;
      told().connected();
      await play(200);
      return heard.flatMap(({ m }) => (m.kind === "block" ? [[m.block[33], m.block[34], m.block[35]]] : [])).at(-1);
    };
    expect(await reread({ health: 20, armor: 0 })).toEqual([20, 0, 0]);
    expect((await reread({ alive: false, health: 0, deaths: 1 }))![2]).toBe(1);
    // Up again, by a call whose news never came.
    const before = stepped();
    expect(await reread({ alive: true, health: 100, armor: 60, told: 0 })).toEqual([100, 60, 0]);
    await play(1000);
    expect(stepped()).toBeGreaterThan(before);
    // Down and up again in one gap.
    await reread({ deaths: 2, told: 0 });
    expect(heard.map((m) => m.kind)).toContain("back");
    await reread({});
    expect(heard.map((m) => m.kind)).not.toContain("back");
    // Up again after having been away, without a death.
    expect(mine.told).toBeGreaterThan(0);
    await reread({ told: 0 });
    expect(heard.map((m) => m.kind)).toContain("back");
    const taken = mine.told;
    await play(1000);
    expect(mine.told).toBeGreaterThan(taken);
    // Whoever is up when a round ends was not shot.
    Object.assign(field.round, { number: 2 });
    expect(await reread({ alive: false })).toBeUndefined();
  });

  it("on one who stands there, but for the first shot of all", async () => {
    expect(await (await duel()).fire()).toBe(0);
    expect(await (await duel(60)).fire()).toBe(1);
  });
  it("not if it may get there after the round", async () => {
    const { field, fire } = await duel(60, 300);
    Object.assign(field.round, { ends: performance.now() + 250 });
    expect(await fire()).toBe(0);
  });
  it("not on one who stepped aside since, where the contract looks back no further", async () => {
    const shown: number[] = [];
    // The last had one slow way among many quick ones.
    for (const ways of [[60], [700], [700, ...Array<number>(12).fill(60)]]) {
      const { foe, fire } = await duel(...ways);
      stepsAside(foe);
      shown.push(await fire());
    }
    expect(shown).toEqual([1, 0, 0]);
  });
  it("not where a slow way makes a head of a chest", async () => {
    const shown: number[] = [];
    for (const ways of [[60], [700]]) {
      const { foe, fire } = await duel(...ways),
        now = performance.now(),
        low = { ...before(300), z: -15 };
      foe.trail = [...foe.trail, { time: now - 40, look, at: low }, { time: now, look, at: low }];
      shown.push(await fire());
    }
    expect(shown).toEqual([1, 0]);
  });
  it("not on one whose news stopped", async () => {
    const { play, fire } = await duel(60);
    await play(700, { tells: false });
    expect(await fire()).toBe(0);
  });
  it("not on one whom the shots before it bring down", async () => {
    const { foe, play, fire } = await duel(60);
    Object.assign(foe, { health: 20, armor: 0 });
    expect(await fire()).toBe(1);
    await play(300);
    expect(await fire()).toBe(0);
  });
  it("not on one whom a shot that was not sure may have brought down", async () => {
    const { foe, play, fire } = await duel(60);
    Object.assign(foe, { health: 20, armor: 0 });
    await play(700, { tells: false });
    expect(await fire()).toBe(0);
    await play(300);
    expect(await fire()).toBe(0);
  });
  it("not on one who is safe still should it be quick", async () => {
    const { foe, fire } = await duel(60, 300);
    foe.shield = performance.now() + 110;
    expect(await fire()).toBe(0);
  });
  it("each step tells when the gun was last loaded in this life, whatever came of those before", async () => {
    const { calls, fighters, told, play, loads } = await duel(60),
      taken = calls.step;
    await play(300);
    expect(loads.at(-1)).toBe(0);
    const began = performance.now();
    calls.step = unanswered;
    await play(1000, { loads: true });
    calls.step = taken;
    await play(500);
    const loaded = loads.at(-1)!;
    expect(loaded).toBeGreaterThanOrEqual(began - 1);
    expect(loaded).toBeLessThan(began + 200);
    await play(3000);
    expect(loads.at(-1)).toBe(loaded);
    Object.assign(fighters.get(0)!, { deaths: 1, told: 0 });
    told().connected();
    await play(1500);
    expect(loads.at(-1)).toBe(0);
  });
  it("a reload that waits for a last shot held up on its way takes as much longer on the page", async () => {
    const { play, fire, fired, told, link, heard } = await duel(60, 60);
    const left = async () => {
      link.send(encodeClient({ kind: "blockRequest", tick: 0 }));
      await play(60);
      return heard.flatMap(({ m }) => (m.kind === "block" ? [m.block[45]!] : [])).at(-1)!;
    };
    await fire();
    const last = fired.at(-1)!;
    await play(1000, { loads: true });
    const before = await left();
    ruling(last, told(), 1000);
    const after = await left();
    expect(after - before).toBeGreaterThan(0.5);
    expect(after - before).toBeLessThan(0.9);
    // The word on it comes once more, or on one that got there in time.
    ruling(last, told(), 1000);
    expect(await left()).toBeLessThan(after);
    // The next one is as quick as ever.
    await play(4000);
    await play(200, { loads: true });
    expect(await left()).toBe(0);
  });
  it("a last shot that comes in once the gun is loaded again starts no other reload", async () => {
    const { play, fire, fired, told, link, heard } = await duel(60, 60);
    const left = async () => {
      link.send(encodeClient({ kind: "blockRequest", tick: 0 }));
      await play(60);
      return heard.flatMap(({ m }) => (m.kind === "block" ? [m.block[45]!] : [])).at(-1)!;
    };
    await fire();
    const last = fired.at(-1)!;
    await play(2200, { loads: true });
    expect(await left()).toBe(0);
    ruling(last, told(), 2250);
    expect(await left()).toBe(0);
    await fire();
  });
  it("a shot that got lost is not taken for the next one along the same line", async () => {
    const { play, fire, fired, told, link, heard, calls } = await duel(60, 60);
    const left = async () => {
      link.send(encodeClient({ kind: "blockRequest", tick: 0 }));
      await play(60);
      return heard.flatMap(({ m }) => (m.kind === "block" ? [m.block[45]!] : [])).at(-1)!;
    };
    calls.fire = unanswered;
    await play(80, { fires: true });
    calls.fire = undefined;
    await play(200, { loads: true });
    await play(2700);
    expect(await left()).toBe(0);
    await fire();
    ruling(fired.at(-1)!, told(), 60);
    // The gun was full, and shots take as long as ever.
    expect(await left()).toBe(0);
    await play(300);
    expect(await fire()).toBe(1);
  });
  it("a reload that the contract heard of late takes longer on the page, and is not over before it did", async () => {
    const { calls, play, fire, fired, link, heard, loads } = await duel(60, 60),
      taken = calls.step;
    const left = async () => {
      link.send(encodeClient({ kind: "blockRequest", tick: 0 }));
      await play(60);
      return heard.flatMap(({ m }) => (m.kind === "block" ? [m.block[45]!] : [])).at(-1)!;
    };
    await fire();
    calls.step = unanswered;
    const before = fired.length;
    await play(3500, { loads: true });
    expect(await left()).toBeGreaterThan(0);
    await play(80, { fires: true });
    expect(fired.length).toBe(before);
    calls.step = taken;
    for (const had = loads.length; loads.length === had;) await play(20);
    // It counts from 1.5 s ago, so there is a third of a second to go.
    expect(await left()).toBeGreaterThan(0.1);
    expect(await left()).toBeLessThan(0.4);
    await play(600);
    expect(await left()).toBe(0);
    expect(await fire()).toBe(1);
  });
  it("a reload is told at once, also by one who stands still", async () => {
    const { play, loads } = await duel(60);
    await play(3000);
    const before = loads.length;
    await play(100, { loads: true });
    expect(loads.slice(before).at(-1)).toBeGreaterThan(0);
  });
  it("not while no step is answered, as then no shot may get there", async () => {
    const { calls, play, fire } = await duel(60);
    calls.step = unanswered;
    await play(1500);
    expect(await fire()).toBe(0);
  });
  it("a reload fills the gun for whoever gets in again too", async () => {
    const { play, fire, fighters } = await duel(60),
      mine = fighters.get(0)!;
    await fire();
    mine.rounds = 29;
    await play(300, { loads: true });
    expect(mine.rounds).toBe(30);
  });
  it("one shot without an answer stops no hits, and one without a ruling counts against its target for a few seconds only", async () => {
    const { calls, play, fire, foe } = await duel(60);
    calls.fire = unanswered;
    await play(80, { fires: true });
    calls.fire = undefined;
    await play(500);
    expect(await fire()).toBe(1);
    // As good as dead, if the shots on their way hit.
    Object.assign(foe, { health: 60, armor: 0 });
    await play(300);
    expect(await fire()).toBe(0);
    await play(4500);
    expect(await fire()).toBe(1);
  });
  it("not while shots are refused, until a later one is ruled on", async () => {
    const { calls, play, fire, fired, told } = await duel(400);
    expect(await fire()).toBe(1);
    const first = fired.at(-1)!;
    calls.fire = async () => {
      throw new Error("NotReady");
    };
    await play(80, { fires: true });
    calls.fire = undefined;
    ruling(first, told(), 300);
    await play(500);
    expect(await fire()).toBe(0);
    ruling(fired.at(-1)!, told(), 300);
    await play(500);
    expect(await fire()).toBe(1);
  });
  it("not while the contract refuses the way that was walked", async () => {
    const { calls, play, fire } = await duel(60);
    let refused = false;
    calls.step = async () => {
      refused = true;
      throw new Error("BadStep");
    };
    // One who stands still tells of it now and then.
    while (!refused) await play(20);
    expect(await fire()).toBe(0);
  });
  it("not through one who may or may not be safe still", async () => {
    const { fighters, foe, fire } = await duel(60, 300);
    fighters.set(2, {
      ...foe,
      seat: 2,
      shield: performance.now() + 200,
      trail: [{ time: performance.now(), look, at: before(150) }],
    });
    expect(await fire()).toBe(0);
  });
});

it("a player who gets in again goes on as the contract has them, and as the same one", async () => {
  const { open, pass, fighters } = await rig();
  Object.assign(fighters.get(1)!, { kills: 5 });
  const first = await open();
  await pass(1200, true);
  Object.assign(fighters.get(0)!, { rounds: 3, health: 25, armor: 0, kills: 9 });
  const again = await open();
  await pass(1200, true);
  const who = ({ heard }: typeof first) =>
    heard.flatMap(({ m }) => (m.kind === "matchState" ? m.scores.filter((s) => s.seat === 0).map((s) => s.who) : []));
  expect(new Set([...who(first), ...who(again)]).size).toBe(1);
  const arena = ({ heard }: typeof first) => heard.flatMap(({ m }) => (m.kind === "welcome" ? [m.run] : []))[0];
  expect(arena(again)).toBe(arena(first));
  const far = await rig();
  Object.assign(far.field, { region: "us" });
  expect(arena(await far.open())).not.toBe(arena(first));
  const block = again.heard.flatMap(({ m }) => (m.kind === "welcome" ? [m.block] : []))[0]!;
  // Health, armour and the rounds in the gun (rules player.rs, gun.rs).
  expect([block[33], block[34], block[42]]).toEqual([25, 0, 3]);
});

it("a player whose seat went to another is told that they were away", async () => {
  const { open, pass, fighters } = await rig(),
    { link } = await open(),
    closed: number[] = [];
  link.onclose = (code) => closed.push(code);
  await pass(200, true);
  fighters.set(0, { ...fighters.get(0)!, name: "somebody else" });
  await pass(200, true);
  expect(closed).toEqual([CLOSE.IDLE]);
});

it("a player whose seat went to another while their line was down may come in again", async () => {
  const { open, pass, fighters } = await rig(),
    { link } = await open(),
    closed: number[] = [];
  link.onclose = (code) => closed.push(code);
  await pass(3000, false);
  fighters.set(0, { ...fighters.get(0)!, name: "somebody else" });
  await pass(200, true);
  expect(closed).toEqual([1006]);
});

it("a player who was just hit is let go as soon as the contract allows it, and nobody waits for a line that is down", async () => {
  const { open, me } = await rig();
  const { link } = await open(),
    from = performance.now();
  me.leave = async () => {
    if (performance.now() - from < 4000) throw new Error("TooSoon");
  };
  let soon = 0;
  const gone = async () => {
    let at: number | undefined;
    soon = 0;
    void net.leave!(() => soon++).then(() => (at = performance.now() - from));
    await vi.advanceTimersByTimeAsync(8000);
    return at;
  };
  link.close();
  const at = await gone();
  expect(soon).toBeGreaterThan(1);
  expect(at).toBeGreaterThanOrEqual(4000);
  expect(at).toBeLessThan(4500);
  let asked = 0;
  me.leave = () => (asked++, new Promise(() => {}));
  const other = await open(),
    then = performance.now() - from;
  other.link.close();
  expect((await gone())! - then).toBe(5000);
  // One question is enough for a line that is silent.
  expect(asked).toBe(1);
});

/** Leaves with a contract that answers as `asks` says, given the time since the press. */
async function leaving(asks: (ms: number) => Promise<void>) {
  const { open, me } = await rig(),
    { link } = await open(),
    from = performance.now(),
    told: string[] = [];
  me.leave = () => asks(performance.now() - from);
  link.close();
  let at: number | undefined;
  void net.leave!((why) => told.push(why)).then(() => (at = performance.now() - from));
  await vi.advanceTimersByTimeAsync(20_000);
  return { at, told };
}
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const refuse = (why: string, name = "Error") => Promise.reject(Object.assign(new Error(why), { name }));

it("whoever is hit again at three seconds stays until the contract lets them go", async () => {
  const { at, told } = await leaving((ms) => (ms < 8000 ? refuse("TooSoon") : Promise.resolve()));
  expect(at).toBeGreaterThanOrEqual(8000);
  expect(at).toBeLessThan(8500);
  expect(new Set(told).size).toBe(1);
  expect(told[0]).toContain("You were hit just now");
});

it("goes on asking after an answer that came late, or was lost", async () => {
  // The first says after three seconds that it is too soon.
  const late = await leaving((ms) => (ms < 6000 ? wait(3000).then(() => refuse("TooSoon")) : Promise.resolve()));
  expect(late.at).toBeGreaterThanOrEqual(6000);
  expect(late.told[0]).toContain("hasn't answered yet");
  // An answer that is late again changes nothing for whoever was hit.
  expect(late.told.at(-1)).toContain("You were hit just now");
  let asked = 0;
  const lost = await leaving(() => (++asked < 3 ? refuse("No answer to the call", "NoAnswer") : Promise.resolve()));
  expect([asked, lost.at! < 1000]).toEqual([3, true]);
});

it("says why the session does not take the call, and goes on asking for five seconds", async () => {
  let asked = 0;
  const taken = await leaving(() => (++asked < 3 ? refuse("Too many calls", "NotTaken") : Promise.resolve()));
  expect([asked, taken.told[0]]).toEqual([3, "The session didn't take it: Too many calls."]);
  const poor = await leaving(() => refuse("This account has too few session tokens", "NotTaken"));
  expect(poor.at).toBeGreaterThanOrEqual(5000);
  expect(poor.at).toBeLessThan(5500);
  expect(new Set(poor.told)).toEqual(new Set(["The session didn't take it: This account has too few session tokens."]));
});

it("goes at once if the contract says no for good, as when the seat is somebody else's", async () => {
  expect((await leaving(() => refuse("NotAllowed"))).at).toBe(0);
});

it("a page that stays open gives up the seat of a player who was just hit, unless it gets in again", async () => {
  const { open, me } = await rig();
  let from = 0,
    asked = 0,
    left = false;
  me.leave = async () => {
    asked++;
    if (performance.now() - from < 4000) throw new Error("TooSoon");
    left = true;
  };
  const close = async () => {
    const { link } = await open();
    from = performance.now();
    asked = 0;
    link.close();
  };
  await close();
  await vi.advanceTimersByTimeAsync(4500);
  expect(left).toBe(true);
  left = false;
  await close();
  await vi.advanceTimersByTimeAsync(1000);
  net.keep!();
  const before = asked;
  await vi.advanceTimersByTimeAsync(8000);
  expect([left, asked]).toEqual([false, before]);
});

it("a link that is not used leaves the seat to the one that is", async () => {
  const { open, left } = await rig(),
    one = await open(),
    two = await open();
  two.link.close();
  expect(left).toEqual([]);
  // Got in again after a silence, with news from the start.
  const again = await rig(),
    three = await again.open();
  one.link.close();
  expect(left).toEqual([]);
  // The same seat in another region is another seat.
  const far = await rig();
  Object.assign(far.field, { region: "us" });
  const four = await far.open();
  three.link.close();
  expect(again.left).toEqual([0]);
  four.link.close();
  expect(far.left).toEqual([0]);
});

it("the end screen names the winner that the contract named, whoever is still there, and nobody where it named none", async () => {
  const shows = async (kills: number[], winner: number | undefined, leaves?: number, told = true) => {
    const { open, pass, fighters, field, told: hear } = await rig();
    kills.forEach((k, seat) => Object.assign(fighters.get(seat)!, { kills: k, alive: false }));
    const { heard } = await open();
    await pass(100, true);
    const { here } = field,
      name = winner === undefined ? undefined : fighters.get(winner)!.name;
    Object.assign(field, {
      here: () => here().filter((f) => f.seat !== leaves),
      round: { number: 2, starts: performance.now() + 9000, ends: 1e9 },
    });
    if (told) hear().round(name);
    if (winner === leaves && leaves !== undefined) fighters.delete(leaves);
    await pass(1500, true);
    const m = heard.map((h) => h.m).findLast((m) => m.kind === "matchState")!,
      board = new Scoreboard();
    if (m.kind !== "matchState") throw new Error("no board");
    board.take(m);
    const s = summaryOf(board.rows(0), 5, board.killLimit);
    return `${s.result.text}|${s.sub?.name?.text === undefined ? "" : "other"}`;
  };
  expect(await shows([9, 5], 0)).toBe("You won|");
  expect(await shows([5, 9], 1)).toMatch(/^2nd of 2\|other$/);
  // The winner closed the page, or left since.
  expect(await shows([9, 12], 1, 1)).toMatch(/\|other$/);
  // Level with one who is away or gone, or no kills at all.
  expect(await shows([9, 5], undefined)).toBe("Nobody won|");
  expect(await shows([9, 9], undefined, 1)).toBe("Nobody won|");
  // Whoever comes in between two rounds has not heard.
  expect(await shows([9, 5], 0, undefined, false)).toBe("Final scores|");
});

it("a win is told with the way to the winners on Stellar, and one's own is noted", async () => {
  const { open, field, fighters, told } = await rig();
  Object.assign(field, { winners: "https://explorer.example/C" });
  const { link } = await open();
  wins.own = [];
  said.length = 0;
  told().round(fighters.get(1)!.name);
  await vi.waitFor(() => expect(said).toHaveLength(1));
  expect([said[0], wins.own]).toEqual([[expect.stringContaining("The win goes to Stellar."), { href: "https://explorer.example/C", text: "See it on Stellar" }], []]);
  told().round(fighters.get(0)!.name);
  expect(wins.own).toEqual([fighters.get(0)!.name]);
  await vi.waitFor(() => expect(said).toHaveLength(2));
  told().round(undefined);
  // The table is full, and the winner has no more wins than its last.
  field.winsOf = async () => 0;
  told().round(fighters.get(1)!.name);
  await vi.waitFor(() => expect(said).toHaveLength(3));
  expect(said[2]).toEqual([expect.stringContaining("wins the round. Stellar keeps the 20 players with the most wins."), undefined]);
  field.winsOf = () => Promise.reject(new Error("Failed to fetch"));
  told().round(fighters.get(1)!.name);
  await vi.waitFor(() => expect(said).toHaveLength(4));
  expect(said[3]).toEqual([expect.stringMatching(/wins the round\.$/), undefined]);
  expect(wins.own).toHaveLength(1);
  link.close();
});

it("a win's own transaction is linked once it is on Stellar, unless a round has ended since", async () => {
  const { open, field, fighters, told } = await rig(),
    { name } = fighters.get(1)!;
  const { link } = await open();
  let found!: (href?: string) => void;
  const asked: unknown[] = [];
  Object.assign(field, { winners: "https://explorer.example/C", round: { number: 5, starts: 0, ends: 1e9 } });
  field.winsOf = async () => 3;
  field.landed = (win) => (asked.push([win.name, win.wins]), new Promise((done) => (found = done)));
  const text = expect.stringContaining("The win goes to Stellar.");
  said.length = 0;
  told().round(name);
  await vi.waitFor(() => expect(asked).toEqual([[name, 3]]));
  found("https://explorer.example/tx");
  await vi.waitFor(() => expect(said).toHaveLength(2));
  expect(said).toEqual([
    [text, { href: "https://explorer.example/C", text: "See it on Stellar" }],
    [text, { href: "https://explorer.example/tx", text: "See the transaction" }],
  ]);
  told().round(name);
  await vi.waitFor(() => expect(asked).toHaveLength(2));
  Object.assign(field, { round: { number: 6, starts: 0, ends: 1e9 } });
  found("https://explorer.example/late");
  await vi.advanceTimersByTimeAsync(100);
  expect(said).toHaveLength(3);
  link.close();
});

it("a win's transaction is still linked after a slow answer, and after the link was replaced", async () => {
  const { open, field, fighters, told } = await rig(),
    { name } = fighters.get(1)!;
  const { link } = await open();
  Object.assign(field, { round: { number: 5, starts: 0, ends: 1e9 } });
  field.winsOf = () => new Promise((done) => setTimeout(() => done(3), 3000));
  field.landed = async (_, isOver) => (isOver() ? undefined : "https://explorer.example/tx");
  said.length = 0;
  told().round(name);
  await vi.advanceTimersByTimeAsync(1500);
  expect(said).toEqual([[expect.stringMatching(/wins the round\.$/), undefined]]);
  link.close();
  const { link: next } = await open();
  await vi.advanceTimersByTimeAsync(2000);
  expect(said.slice(1)).toEqual([[expect.stringContaining("The win goes to Stellar."), { href: "https://explorer.example/tx", text: "See the transaction" }]]);
  next.close();
});

it("nothing says that a bot's win goes to Stellar, or that the table was full", async () => {
  const { open, field, fighters, told } = await rig(),
    { name } = fighters.get(1)!;
  const { link } = await open();
  field.winsOf = async () => 0;
  machines.add(name);
  said.length = 0;
  told().round(name);
  await vi.advanceTimersByTimeAsync(100);
  machines.delete(name);
  expect(said).toEqual([[`${name} (bot) wins the round. The table on Stellar is for players only.`]]);
  link.close();
});

it("the block of the player's last shot is kept for the menu, and of nobody else's", async () => {
  const { open, told } = await rig();
  const { link } = await open();
  const shot = { time: performance.now(), from: at(0, 0, 162), to: at(0, 500, 162) };
  told().shot({ ...shot, seat: 0, block: 41 });
  told().shot({ ...shot, seat: 1, block: 42 });
  expect(net.block).toBe(41);
  link.close();
});

it("one who got in again after a shot round a corner goes on from where they fired", async () => {
  const { open, pass, fighters, calls } = await rig(),
    { blocks } = dock(),
    mine = fighters.get(0)!,
    stood = mine.trail[0]!.at;
  const hidden = Array.from({ length: 640 }, (_, n) => ({
    x: stood.x + Math.round(Math.cos(n / 10) * (200 + n * 2)),
    y: stood.y + Math.round(Math.sin(n / 10) * (200 + n * 2)),
    z: stood.z,
  })).find((p) => passes(blocks, p, p) && !passes(blocks, stood, p))!;
  mine.trail.push({ time: performance.now(), at: hidden, shot: true });
  const told: Point[][] = [];
  calls.step = async (path) => {
    told.push(path);
    throw new Error("BadStep");
  };
  const { heard } = await open();
  await pass(3000, true);
  const back = heard.map((h) => h.m).find((m) => m.kind === "rescued")!;
  if (back.kind !== "rescued") throw new Error("never put back");
  const [x, , z] = toWorld(hidden);
  expect([back.mv[0], back.mv[2]]).toEqual([expect.closeTo(x, 1), expect.closeTo(z, 1)]);
  expect(told).toContainEqual([hidden]);
});

it("what is solid to the page is what is solid to the contract", () => {
  const source = readFileSync(new URL("../../../contract/src/dock.rs", import.meta.url), "utf8");
  // It gives only what stops shots, unless it takes everything for that.
  const theirs = plan(source.replace(/(BODY_ONLY: \w+ = )\d+/, "$199999"));
  expect(theirs.length).toBeGreaterThan(1000);
  // Not box by box, as the contract has those that touch as one.
  const { blocks } = dock(),
    differ: Point[] = [];
  for (const { low, high } of [...blocks, ...theirs]) {
    const [x, y, z] = [(low.x + high.x) >> 1, (low.y + high.y) >> 1, Math.max(low.z - 60, 0)];
    for (const p of [at(x, y, high.z), at(x, y, z), at(low.x - 29, y, z), at(high.x + 29, y, z), at(x, low.y - 29, high.z), at(x, high.y + 29, high.z)])
      if (passes(blocks, p, p) !== passes(theirs, p, p) || floor(blocks, p) !== floor(theirs, p)) differ.push(p);
  }
  expect(differ).toEqual([]);
});

it("nobody is put back who walks along the ledge over the warehouse's door, under its gutter", async () => {
  const { open, news, fighters, calls } = await rig(),
    t0 = performance.now(),
    told: Point[] = [];
  calls.step = async (path) => void told.push(...path);
  const mine = fighters.get(0)!;
  mine.trail = [{ time: 0, at: at(-3080, 2246, 570) }];
  const { link, heard } = await open();
  let next = 0;
  for (let ms = 0; ms < 1600; ms += 20) {
    const until = 1002 + Math.floor(((performance.now() - t0) * TICK_RATE) / 1000);
    for (next ||= until; next <= until; next++) {
      const input = packInput({ tick: next, stance: "stand", forward: 1, right: 0, yaw: ms < 200 ? Math.PI : -Math.PI / 2, pitch: 0, buttons: 0 });
      link.send(encodeClient({ kind: "inputs", inputs: [input], drawn: [NaN] }));
    }
    await vi.advanceTimersByTimeAsync(20);
    news.at = performance.now();
  }
  expect(heard.filter((m) => m.kind === "rescued")).toEqual([]);
  expect(told.at(-1)!.x).toBeGreaterThan(-2700);
});
