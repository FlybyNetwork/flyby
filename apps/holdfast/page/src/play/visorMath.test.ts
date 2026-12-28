import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HUD_SCALE_RANGE, MAP_SCALE_RANGE } from "../core/settings.ts";
import {
  FEED_FITS,
  FEED_LINE_W,
  FEED_TOP,
  feedFits,
  feedLineW,
  inkBox,
  HUD_BASE,
  HUD_MIN_Z,
  MAP_ACROSS,
  MAP_MIN_Z,
  MAP_BOX,
  mapMatrix,
  zooms,
  armourSegments,
  armourStrip,
  bearingOf,
  compassMark,
  compassX,
  healthShare,
  hudScale,
  mapPin,
  turnTo,
  CX,
} from "./visorMath.ts";

describe("bars", () => {
  it("health is one bar, clamped", () => {
    expect([healthShare(100), healthShare(31), healthShare(-5), healthShare(140)]).toEqual([1, 0.31, 0, 1]);
  });
  it("armour fills a segment per plate of 20, one for each of the carrier's 1, 3 or 5 slots", () => {
    expect(armourSegments(20, 1)).toEqual([1]);
    expect(armourSegments(60, 3)).toEqual([1, 1, 1]);
    expect(armourSegments(30, 3)).toEqual([1, 0.5, 0]);
    expect(armourSegments(73, 5)).toEqual([1, 1, 1, 0.65, 0]);
    expect(armourSegments(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(armourSegments(1, 1)).toEqual([0.05]);
  });
  it("paints the row as one strip with gaps, a part-filled segment split at its share", () => {
    const g = armourStrip([1, 0.5, 0], 217);
    expect(g.startsWith("linear-gradient(90deg,#5d9bd8 0.00px")).toBe(true);
    const aw = (217 - 5) / 3;
    expect(g).toContain(`#5d9bd8 ${(aw + 2.5 + aw / 2).toFixed(2)}px`);
    expect(g).toContain("rgba(120,130,142,.28)");
  });
});

describe("compass", () => {
  it("reads the bearing clockwise from north, which is -z", () => {
    expect(bearingOf(0, -1)).toBe(0);
    expect(bearingOf(1, 0)).toBe(90);
    expect(bearingOf(0, 1)).toBe(180);
    expect(bearingOf(-1, 0)).toBe(270);
  });
  it("places marks on their spacing, wrapping through north", () => {
    expect(compassX(0)).toBe(CX);
    expect(compassX(-15)).toBe(CX - 80);
    expect(compassX(45)).toBe(CX + 194);
    expect(turnTo(350, 10)).toBe(20);
    expect(turnTo(10, 350)).toBe(-20);
    const n = compassMark(0, 345);
    expect([n.x, n.label]).toEqual([CX + 71, true]);
    expect(compassMark(0, 0).label, "under the arrow").toBe(true);
    expect(
      [10, 30, 45, 135].map((d) => compassMark(d, 20).label),
      "unnamed",
    ).toEqual([false, false, false, false]);
    expect(
      [20, 40, 90, 270, 340].map((d) => compassMark(d, d - 20).label),
      "every 20, and east and west",
    ).toEqual([true, true, true, true, true]);
    expect(compassMark(180, 0).fade, "behind").toBe(0);
    expect(compassMark(90, 0).fade, "faded at the end").toBe(0);
    expect(compassMark(60, 0).fade).toBeGreaterThan(0.5);
  });
});

describe("minimap", () => {
  it("turns the world about the player, the way faced up", () => {
    const k = MAP_BOX.k;
    const ahead = mapPin(580, 130, 580, 140, 0),
      east = mapPin(590, 140, 580, 140, 90),
      self = mapPin(580, 140, 580, 140, 33);
    expect([ahead.x, ahead.y]).toEqual([MAP_BOX.AX, MAP_BOX.AY - 10 * k]);
    expect(east.x).toBeCloseTo(MAP_BOX.AX, 6);
    expect(east.y).toBeCloseTo(MAP_BOX.AY - 10 * k, 6);
    expect([self.x, self.y, self.edge]).toEqual([MAP_BOX.AX, MAP_BOX.AY, false]);
  });
  it("draws the plan where the pins go", () => {
    for (const [px, pz, b] of [
      [580, 130, 0],
      [612, 171, 37],
      [-300, 320, 250],
    ]) {
      const [a, c, d, e, f, g] = mapMatrix(600, 150, b),
        p = mapPin(px, pz, 600, 150, b, -1e9);
      expect(a * px + d * pz + f).toBeCloseTo(p.x, 6);
      expect(c * px + e * pz + g).toBeCloseTo(p.y, 6);
    }
  });
  it("shows MAP_ACROSS m of ground across the box", () => {
    const l = mapPin(-MAP_ACROSS / 2, 0, 0, 0, 0, -1e9),
      r = mapPin(MAP_ACROSS / 2, 0, 0, 0, 0, -1e9);
    expect(r.x - l.x).toBeCloseTo(MAP_BOX.W, 6);
  });
  // The HUD loads the nine squares about the player's own: every corner of the box, at every heading and from anywhere
  // in a square, is on ground one of them holds. The map's size setting zooms the box, not the ground in it.
  it("the nine squares about the player hold the whole box at every heading", () => {
    const { x0, z0, m } = JSON.parse(readFileSync("public/hud/map/tiles.json", "utf8")) as {
      x0: number;
      z0: number;
      m: number;
    };
    for (const [u, v] of [
      [0.001, 0.001],
      [0.999, 0.001],
      [0.001, 0.999],
      [0.999, 0.999],
      [0.5, 0.5],
    ])
      for (let b = 0; b < 360; b += 1) {
        const x = x0 + 5 * m + u * m,
          z = z0 + 7 * m + v * m,
          [a, c, e, f, g, h] = mapMatrix(x, z, b),
          det = a * f - e * c;
        for (const [X, Y] of [
          [0, 0],
          [MAP_BOX.W, 0],
          [0, MAP_BOX.H],
          [MAP_BOX.W, MAP_BOX.H],
        ]) {
          const wx = (f * (X - g) - e * (Y - h)) / det,
            wz = (a * (Y - h) - c * (X - g)) / det;
          expect(Math.floor((wx - x0) / m) - 5, `${u},${v} at ${b}`).toBeGreaterThanOrEqual(-1);
          expect(Math.floor((wx - x0) / m) - 5).toBeLessThanOrEqual(1);
          expect(Math.floor((wz - z0) / m) - 7).toBeGreaterThanOrEqual(-1);
          expect(Math.floor((wz - z0) / m) - 7).toBeLessThanOrEqual(1);
        }
      }
  });
  it("holds a far pin on the box edge", () => {
    const p = mapPin(580, -500, 580, 140, 0);
    expect(p.edge).toBe(true);
    expect(p.y).toBeCloseTo(6, 6);
  });
});

describe("layout", () => {
  it("fits the design frame: width-bound when tall, height-bound when wide", () => {
    expect(hudScale(1672, 941)).toBe(1);
    expect(hudScale(1920, 1080)).toBeCloseTo(1.148, 3);
    expect(hudScale(3440, 1440)).toBeCloseTo(1440 / 941, 6);
    expect(hudScale(1280, 1024)).toBeCloseTo(1280 / 1672, 6);
  });
});

describe("HUD scale", () => {
  const SIZES = [
    [1066, 600],
    [1280, 720],
    [1600, 900],
    [1920, 1080],
    [2560, 1440],
    [1280, 960],
    [1440, 1080],
    [2048, 1536],
    [2560, 1080],
    [3440, 1440],
    [960, 1040],
  ];
  it("sizes a gun picture by its drawn part, and fits the feed's lines to the window", () => {
    // A 6 by 4 picture drawn only in its middle 3 by 2, a faint pixel left as not drawn; one drawn nowhere is all box.
    const rgba = new Uint8Array(6 * 4 * 4);
    for (const [x, y] of [
      [2, 1],
      [3, 1],
      [4, 1],
      [2, 2],
      [4, 2],
    ])
      rgba[4 * (y * 6 + x) + 3] = 255;
    rgba[4 * (3 * 6 + 0) + 3] = 20;
    expect([inkBox(rgba, 6, 4), inkBox(new Uint8Array(16), 2, 2)]).toEqual([
      [2, 1, 5, 3],
      [0, 0, 2, 2],
    ]);
    // The feed's foot stays within 30% of the window, so a small window lists fewer lines; never under three, never over five.
    const fits = [
      [2560, 1440],
      [1920, 1080],
      [1066, 600],
      [960, 540],
    ].map(([w, h]) => {
      const z = zooms(w, h, 1, 1)[0],
        n = feedFits(h, z);
      return [n, (FEED_TOP + 37 * n - 4) * z <= 0.3 * h || n === 3];
    });
    expect(fits).toEqual([
      [5, true],
      [5, true],
      [4, true],
      [4, true],
    ]);
    // Every count any window or zoom gives is within FEED_FITS, and each is given (visorHud.test holds a hide rule for each).
    const given = new Set<number>();
    for (let h = 200; h <= 3000; h += 10) for (let z = 0.5; z <= 2; z += 0.01) given.add(feedFits(h, z));
    expect([...given].sort()).toEqual(
      Array.from({ length: FEED_FITS[1] - FEED_FITS[0] + 1 }, (_, i) => FEED_FITS[0] + i),
    );
  });
  it("keeps the HUD and the map at a readable floor on a small window, never past the largest setting", () => {
    for (const [w, h] of SIZES)
      for (const k of HUD_SCALE_RANGE)
        for (const m of MAP_SCALE_RANGE) {
          const s = hudScale(w, h) * HUD_BASE,
            [z, zm] = zooms(w, h, k, m);
          expect(z).toBeGreaterThanOrEqual(Math.min(HUD_MIN_Z, s * HUD_SCALE_RANGE[1]));
          expect(zm).toBeGreaterThanOrEqual(Math.min(MAP_MIN_Z, s * HUD_SCALE_RANGE[1] * MAP_SCALE_RANGE[1]));
          expect(zm).toBeLessThanOrEqual(s * HUD_SCALE_RANGE[1] * MAP_SCALE_RANGE[1] + 1e-9);
        }
    // 720p at the smallest settings: the map at least 238 px across, as large as at 1080p's smallest.
    expect(zooms(1280, 720, 0.75, 0.7)).toEqual([HUD_MIN_Z, MAP_MIN_Z]);
  });
  it("changes the map's size at every step of Map size from the design frame's own size up, on a 1080p window or larger", () => {
    for (const [w, h] of [
      [1920, 1080],
      [2560, 1440],
      [2560, 1080],
      [3440, 1440],
    ])
      for (const k of [1 / HUD_BASE, HUD_SCALE_RANGE[1]]) {
        let last = -Infinity;
        for (let m = MAP_SCALE_RANGE[0]; m <= MAP_SCALE_RANGE[1] + 1e-9; m += 0.01) {
          const zm = zooms(w, h, k, m)[1];
          expect(zm, `${w}x${h} HUD ${k} map ${m.toFixed(2)}`).toBeGreaterThan(last + 1e-4);
          last = zm;
        }
      }
  });
  it("gives the feed's lines the room the score header leaves: all of it at 1080p and 1440p, the narrowest at the smallest window", () => {
    expect(
      [
        [1066, 600],
        [1920, 1080],
        [2560, 1440],
      ].map(([w, h]) => feedLineW(w, zooms(w, h, 1, 1)[0])),
    ).toEqual([FEED_LINE_W, 620, 620]);
  });
});
