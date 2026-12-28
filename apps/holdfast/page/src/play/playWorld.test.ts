import { codeYardBoxes, dockBodyOnly, dockBoxes } from "../sim/dock.ts";
import { YARD_LADDERS } from "../sim/world.ts";
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three/webgpu";
import { describe, expect, it, vi } from "vitest";
import { sourceText } from "../sourceText.ts";
import type { Box, World } from "../sim/types.ts";
import { islandGrid } from "../sim/island.ts";
import { TEST_HILLS, terrainHeight, type TerrainSpec } from "../sim/terrain.ts";
import { boxGeo } from "../world/geo.ts";
import { type SimExports } from "../../rules/js/sim-wasm.ts";
import { createTown } from "./hills.ts";
import { placeScatter, scatterBoxes, scatterCapsules, treeSheer } from "./scatter.ts";
import { madeYard, measureBoxes, standAt, type WorldInfo } from "./playWorld.ts";

describe("the baked play world", () => {
  it("counts the dock and the code yard the page builds, and as many boxes as its parts", () => {
    const info = JSON.parse(
      readFileSync(new URL("../../../public/world/play.json", import.meta.url), "utf8"),
    ) as WorldInfo;
    expect([info.dock, info.codeYard]).toEqual([dockBoxes().length, codeYardBoxes(() => 0).boxes.length]);
    expect(info.yard + info.scatter + info.town + info.dock + info.codeYard).toBe(info.boxes);
  });
});

describe("the page hands the trees' body-only marks on", () => {
  const main = sourceText(new URL("../game.ts", import.meta.url)),
    play = sourceText(new URL("./playMode.ts", import.meta.url));
  it("game.ts gives play mode the scatter's sheer marks as its body-only marks too, then the dock's past the town", () => {
    expect(main).toMatch(
      /const dockBody = dockBodyOnly\(\)\.map\(\(i\) => townBoxes\.length \+ i\);\s+townBoxes\.push\(\.\.\.dock\);/,
    );
    expect(main).toContain(
      "{ ground, terrain: land, boxes: townBoxes, sheer, bodyOnly: [...sheer, ...dockBody, ...codeBody], capsules: scatterCapsules(scatterPlan) }",
    );
  });
  it("playMode.ts moves the body-only marks past the yard's boxes as it does the sheer ones", () => {
    const shift = (k: string) =>
      `world.${k} = land?.${k}.map((i) => i + world.boxes.length - land.boxes.length) ?? [];`;
    expect(play).toContain(shift("sheer"));
    expect(play).toContain(shift("bodyOnly"));
  });
});

describe("where a body is put down", () => {
  const box = (min: number[], max: number[]): Box => ({ min, max }) as Box;
  const street = box([-10, -0.2, -10], [10, 0.32, 10]),
    wall = box([2, 0, -1], [3, 3, 1]),
    roof = box([-10, 4, -10], [10, 4.3, 10]);
  const world = { floor: 0, ground: (x: number) => (x > 50 ? 7 : 0), boxes: [street, wall, roof] };
  it("stands on a low solid lying on the land, not on the land inside it", () => {
    expect(standAt(world, 0, 0)).toBeCloseTo(0.42);
  });
  it("stands on the land where nothing lies on it, at the land's own height", () => {
    expect(standAt(world, 20, 0)).toBeCloseTo(0.1);
    expect(standAt(world, 60, 0)).toBeCloseTo(7.1);
    expect(standAt({ floor: 2, boxes: [] }, 0, 0)).toBeCloseTo(2.1);
  });
  it("is not lifted onto a tree's sheer box, which a body never stands on", () => {
    const trunk = box([20, -0.2, -0.1], [20.2, 0.7, 0.1]);
    expect(standAt({ ...world, boxes: [...world.boxes, trunk] }, 20.1, 0)).toBeCloseTo(0.8);
    expect(standAt({ ...world, boxes: [...world.boxes, trunk], sheer: [3] }, 20.1, 0)).toBeCloseTo(0.1);
  });
  it("is not lifted onto a wall or a roof over the place", () => {
    expect(standAt(world, 2.5, 0)).toBeCloseTo(0.42);
  });
});
