import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SPEED, eyePoint } from "./numbers.ts";
import type { Box } from "./types.ts";

describe("eyePoint", () => {
  it("does not search the boxes for the eye of one who does not swim", () => {
    const untouched = new Proxy([], {
      get: () => {
        throw new Error("boxes read");
      },
    }) as unknown as Box[];
    expect(eyePoint(1, 2, 3, 1.6, 0, 0.5, 0, 0, untouched)).toEqual([1, 3.6, 3]);
  });
  it("stops a swimmer's eye, ahead of the body, short of a wall, and not at a box that only stops shots", () => {
    const wall: Box = { min: [-1, 0, -1], max: [1, 3, -0.3] },
      eye = (boxes: Box[]) => eyePoint(0, 0, 0, 1.6, 0, 0, 1, 0, boxes);
    const free = eye([]);
    expect(free[2]).toBeCloseTo(-0.33, 9);
    expect(eye([wall])[2]).toBeGreaterThan(-0.3);
    expect(eye([{ ...wall, shot: true }])).toEqual(free);
  });
});

describe("SPEED", () => {
  it("holds the rules' speeds and sideways share", () => {
    const src = readFileSync(new URL("../../rules/src/movement.rs", import.meta.url), "utf8");
    const rule = (name: string) => Number(new RegExp(`const ${name}: f64 = ([0-9.]+);`).exec(src)?.[1]);
    const names = {
      sprint: "SPRINT",
      jog: "JOG",
      walk: "WALK",
      crouch: "CROUCH_SPEED",
      side: "SIDE_FACTOR",
      back: "BACK_FACTOR",
    } as const;
    for (const [key, name] of Object.entries(names))
      expect([key, SPEED[key as keyof typeof SPEED]]).toEqual([key, rule(name)]);
  });
});
