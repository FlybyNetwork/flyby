import { readFileSync } from "node:fs";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWorld } from "../../rules/js/host.ts";
import { loadSim, type SimExports } from "../../rules/js/sim-wasm.ts";
import { ownRules } from "../net/rules.ts";
import { type OnlineGame, startOnline } from "../play/onlinePlay.ts";
import { DOCK_AT, dockBodyOnly, dockBoxes } from "../sim/dock.ts";
import { DOCK_LEVEL, islandGrid } from "../sim/island.ts";
import { type Button, buttons, packInput } from "../sim/input.ts";
import { TEST_HILLS, terrainHeight } from "../sim/terrain.ts";
import type { Box } from "../sim/types.ts";
import { ContractLink, type Field, type Fighter, type Player } from "./link.ts";
import { dock, edged, floor, passes, type Point, rest } from "./solid.ts";

vi.mock("./chip.ts", () => ({ net: {}, ruled() {}, say() {} }));
vi.mock("./firstWin.ts", () => ({ wonRound() {} }));
vi.mock("../../../../names.ts", () => ({ nameOf: (address: string) => address }));
vi.stubGlobal("document", { hidden: false });
const session = vi.hoisted(() => ({ enter: (_: unknown): unknown => undefined }));
vi.mock("./open.ts", () => ({ contractLink: async (sim: unknown) => session.enter(sim) }));
vi.mock("../net/beat.ts", () => ({
  workerEvery: (ms: number, fn: () => void) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
}));

/** A number that the contract keeps in arena.rs, with what it is worked out from. */
const source = readFileSync(new URL("../../../contract/src/arena.rs", import.meta.url), "utf8");
const inContract = (name: string): number => {
  const said = new RegExp(`const ${name}: i32 = ([^;]+);`).exec(source)?.[1];
  if (!said) throw new Error(`The contract has no ${name}`);
  return said.split(" ").reduce((sum, part, i, all) => {
    if (i % 2) return sum;
    const value = /^-?[\d_]+$/.test(part) ? Number(part.replaceAll("_", "")) : inContract(part);
    return all[i - 1] === "-" ? sum - value : sum + value;
  }, 0);
};
const [WEST, EAST, SIDE, QUAY, BED, WATER] = ["WEST_END", "EAST_END", "SIDE", "QUAY", "BED", "WATER"].map(inContract) as [
  number, number, number, number, number, number,
];
/** How far under the quay a swimmer's feet hang. */
const AFLOAT = -370;

const file = readFileSync(new URL("../../../public/terrain/island.bin", import.meta.url)),
  land = { ...TEST_HILLS, grid: islandGrid(new Uint8Array(file).buffer) },
  ground = (x: number, z: number) => terrainHeight(land, x, z),
  { blocks } = dock();
const world = { floor: 0, terrain: land, ground, boxes: dockBoxes(), bodyOnly: dockBodyOnly() };

interface Ask {
  /** 0 is north, a quarter turn is west. */
  yaw: number;
  crouch?: boolean;
  pitch?: number;
  still?: boolean;
  on?: Partial<Record<Button, boolean>>;
}
const opened: OnlineGame[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
});
afterEach(() => {
  for (const game of opened.splice(0)) game.dispose();
  vi.useRealTimers();
});

/** Plays from `at` for so long, as the page does, in a session that takes every step, and tells each place on the way. */
async function walk(at: Point, ms: number, ask: (ms: number) => Ask) {
  const me = {
    seat: 0, name: "p0", alive: true, health: 100, armor: 60, rounds: 30, kills: 0, deaths: 0, shield: 0, hurt: 0,
    yaw: 0, pitch: 0, stance: 0, trail: [{ time: 0, at }], told: 0,
  } as Fighter;
  const field = {
    now: () => performance.now(),
    round: { number: 1, starts: 0, ends: 1e9 },
    fighters: new Map([[0, me]]),
    here: () => [me],
    tell() {},
  } as unknown as Field;
  const told: Point[] = [];
  const player = {
    name: "p0",
    step: async (_: number, first: number, path: Point[]) => {
      told.push(...path);
      me.told = Math.max(me.told, first + path.length);
      me.trail = [{ time: performance.now(), at: path.at(-1)! }];
    },
  } as unknown as Player;
  let link!: ContractLink;
  session.enter = (sim) => (link = new ContractLink(sim as SimExports, field, player, 0, blocks));
  const t0 = performance.now(),
    sample = () => {
      const { yaw, crouch, pitch = 0, still, on = {} } = ask(performance.now() - t0);
      return { stance: crouch ? "crouch" : "stand", forward: still ? 0 : 1, right: 0, yaw, pitch, buttons: buttons(on) } as const;
    };
  const game = await startOnline(loadSim, world, { sample, tick() {}, start() {}, body: () => assert.fail() }, new AbortController().signal);
  opened.push(game);
  const places: Point[] = [];
  while (performance.now() - t0 < ms) {
    await vi.advanceTimersByTimeAsync(16);
    game.frame(0.016);
    places.push(link.look().at);
  }
  return { places, told, putBack: link.counts.putBack, end: places.at(-1)! };
}
/** How far past the contract's limits, in centimetres. */
const past = (p: Point) =>
  Math.max(WEST - p.x, p.x - EAST, Math.abs(p.y) - SIDE, (p.x <= QUAY ? 0 : BED) - p.z);

it("the page's walls and the water's bed stand where the contract's limits are", () => {
  const half = inContract("RADIUS"),
    [west, east, north, south, bed] = edged({ floor: 0, boxes: [] }).boxes as [Box, Box, Box, Box, Box],
    cm = (v: number, from: number) => Math.round((v - from) * 1e4) / 100;
  expect([
    cm(west.max[0], DOCK_AT[0]) + half,
    cm(east.min[0], DOCK_AT[0]) - half,
    cm(north.max[2], DOCK_AT[1]) + half,
    cm(south.min[2], DOCK_AT[1]) - half,
    cm(bed.min[0], DOCK_AT[0]),
    cm(bed.max[1], DOCK_LEVEL),
  ]).toEqual([WEST, EAST, -SIDE, SIDE, QUAY, BED]);
  // And the link sends no place that the contract refuses.
  const over = (x: number, y: number, z: number) => ({ x, y, z });
  for (const [last, beyond] of [
    [over(WEST, 0, 900), over(WEST - 1, 0, 900)],
    [over(EAST, 0, AFLOAT), over(EAST + 1, 0, AFLOAT)],
    [over(EAST, SIDE, AFLOAT), over(EAST, SIDE + 1, AFLOAT)],
    [over(EAST, -SIDE, AFLOAT), over(EAST, -SIDE - 1, AFLOAT)],
    [over(EAST, 0, BED), over(EAST, 0, BED - 1)],
  ] as const)
    expect([passes([], last, last), passes([], last, beyond)]).toEqual([true, false]);
  expect([rest([], over(QUAY, 0, 0)), rest([], over(QUAY + 1, 0, 0)), floor([], over(QUAY + 1, 0, 0))]).toEqual([0, WATER, BED]);
});

describe("nobody gets past the edges, or is put back at them", () => {
  // Each from the top of something that stands near the edge, or in the water.
  it.each([
    ["west", { x: -5947, y: 1900, z: 259 }, Math.PI / 2],
    ["north", { x: -1700, y: -4147, z: 518 }, 0],
    ["south", { x: -5200, y: 4147, z: 518 }, Math.PI],
    ["east", { x: 8300, y: -3800, z: AFLOAT }, -Math.PI / 2],
  ])("%s", { timeout: 60_000 }, async (_, from, yaw) => {
    for (const off of [-0.5, 0, 0.5]) {
      const { places, told, putBack } = await walk(from, 5000, (ms) => ({
        yaw: yaw + off,
        on: { sprint: true, jump: ms % 700 < 60, mantle: ms % 900 < 400 },
      }));
      expect([putBack, Math.max(...places.map(past), ...told.map(past))]).toEqual([0, 0]);
    }
  });
});

describe("one slides along the edge without a jolt", () => {
  it.each([
    ["on the ground", 2, 0, false],
    ["in jumps", 2, 0, true],
    ["in the air", 0.2, 15, false],
  ])("%s", async (_, away, up, jumps) => {
    const sim = await loadSim();
    loadWorld(sim, edged({ floor: DOCK_LEVEL, boxes: [] }));
    const rules = ownRules(sim, 11),
      least = DOCK_AT[0] + WEST / 100;
    expect(sim.hf_port_life(0, 0, least + away, DOCK_LEVEL + up + 0.001, DOCK_AT[1], 0, 0, 30)).toBe(0);
    let [met, north] = [0, 0];
    for (let tick = 1; tick < 130; tick++) {
      // It runs north-west into the wall, and along it from there.
      const on = { sprint: true, jump: jumps && tick % 60 > 50 };
      rules.step(packInput({ tick, stance: "stand", forward: 1, right: 0, yaw: Math.PI / 4, pitch: 0, buttons: buttons(on) }));
      const [x, , , , , vz] = rules.block();
      expect(x!).toBeGreaterThanOrEqual(least);
      if (x! < least + 1e-3) met ||= tick;
      expect(-vz!, `north on tick ${tick}`).toBeGreaterThan(north - 0.01);
      north = -vz!;
    }
    expect(met).toBeGreaterThan(0);
    expect(met).toBeLessThan(80);
  });
});

describe("in the water one stays at the surface", () => {
  const sea = { x: 7900, y: -4000, z: AFLOAT };
  it("whatever is pressed", async () => {
    for (const still of [true, false]) {
      const { places, putBack } = await walk(sea, 3000, () => ({ yaw: 0, crouch: true, pitch: -1.2, still }));
      expect([putBack, new Set(places.map((p) => p.z))]).toEqual([0, new Set([AFLOAT])]);
    }
  });
  it("and comes up again after a fall from high up", async () => {
    const { places, putBack, end } = await walk({ x: 7600, y: -4000, z: 3000 }, 5000, () => ({ yaw: 0, still: true }));
    expect([putBack, Math.max(...places.map(past)), end.z]).toEqual([0, 0, AFLOAT]);
  });
  it("and gets out over the steps", async () => {
    const { putBack, end } = await walk({ x: 6130, y: -3700, z: AFLOAT }, 9000, (ms) => ({ yaw: ms < 7000 ? 0 : Math.PI / 2 }));
    expect([putBack, end.z]).toEqual([0, 0]);
  });
});
