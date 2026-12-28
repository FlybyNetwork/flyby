import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Box, World } from "../sim/types.ts";
import { SEA } from "../sim/island.ts";
import { EYE } from "../sim/numbers.ts";
import {
  CHECK_LEGS,
  DEEP,
  FAR_SEND,
  GAP,
  LEGS,
  amountAt,
  cornerOf,
  FAR_TAIL,
  Hearing,
  LAND,
  RAYS,
  RISE,
  ROOMS,
  SEND,
  THIN_HZ,
  WALL,
  amountOf,
  farSend,
  impulse,
  muffleOf,
  readSpace,
  stagesOf,
  underground,
  type Space,
} from "./space.ts";
import type { V3 } from "./steps.ts";

/** A Web Audio lowpass's power at `hz`, its corner `corner` and its Q in dB (analogue, as the biquad is at these rates). */
const power = (hz: number, corner: number, q: number) => {
  const u = (hz / corner) ** 2;
  return 1 / ((1 - u) ** 2 + u / 10 ** (q / 10));
};
/** Where the filters a muffle of `amount` makes are 3 dB down: how dark it is. */
const darkness = (amount: number) => {
  const m = muffleOf(amount),
    s = stagesOf(amount),
    at = (hz: number) => power(hz, m.hz, s ? s.q : 1) * (s ? power(hz, s.top, 20 * Math.log10(Math.SQRT1_2)) : 1);
  let lo = 100,
    hi = 40000;
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(lo * hi);
    if (at(mid) > 0.5) lo = mid;
    else hi = mid;
  }
  return lo;
};
/** A town of 12,600 boxes, and a fence of posts 1.2 m apart along x = 0 from z = -50 to 250. */
function town(): Box[] {
  const rand = seeded(7),
    boxes: Box[] = [];
  for (let i = 0; i < 12600; i++) {
    const x = rand() * 2000 - 1000,
      z = rand() * 2000 - 1000,
      w = 0.2 + rand() * 6,
      d = 0.2 + rand() * 6;
    boxes.push({ min: [x, 0, z], max: [x + w, 1 + rand() * 8, z + d], hollow: rand() < 0.2 ? true : undefined });
  }
  for (let z = -50; z < 250; z += 1.2) boxes.push({ min: [-0.05, 0, z], max: [0.05, 1.5, z + 0.1] });
  return boxes;
}

const EAR: V3 = [0, 1.6, 0];
type Ground = (x: number, z: number) => number;
/** Two 40 ft containers stacked across the line of fire, 5 m ahead: too high and too wide for a sound to bend round. */
const CONTAINER: Box = { min: [-6, 0, -7.4], max: [6, 5.2, -5], hollow: true };
function muffled(boxes: Box[], from: V3, ground?: Ground): number {
  const h = new Hearing({ boxes, ground }, Infinity);
  h.frame(EAR, 0);
  return h.occlusion("them", from);
}
/** A seeded stream, so a test's world is the same each run. */
function seeded(seed: number) {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

describe("what stands between a sound and the ears", () => {
  it("muffles a shot behind a container, and not one in clear view", () => {
    const behind = muffled([CONTAINER], [0, 1.4, -12]);
    expect(behind).toBeGreaterThanOrEqual(WALL);
    expect(muffled([CONTAINER], [16, 1.4, -12]), "past its end").toBe(0);
    const m = muffleOf(behind);
    expect(m.hz).toBeLessThan(THIN_HZ);
    expect(m.hz, "two thin skins keep the crack").toBeGreaterThan(5000);
    expect(m.gain).toBeLessThan(muffleOf(WALL).gain);
    expect(m.gain).toBeGreaterThan(0.75);
    expect(muffleOf(0)).toEqual({ gain: 1, hz: 20000 });
    expect(THIN_HZ).toBe(6000);
    expect(muffleOf(WALL).hz, "a thin wall").toBeCloseTo(THIN_HZ, 6);
    expect(muffleOf(WALL).gain, "a thin wall: as loud as past a hill").toBeCloseTo(muffleOf(LAND).gain, 6);
    expect(muffleOf(1).hz, "the thickest wall").toBeCloseTo(3000, 6);
    expect(muffleOf(1).gain, "the thickest wall").toBeCloseTo(0.6, 6);
  });

  it("muffles a shot through a wall with no way round at 6 kHz and 0.775 or lighter, and never past 3 kHz", () => {
    const wall = muffleOf(amountOf(0, true));
    expect(wall.hz, "the darkest a thin wall makes a shot").toBeGreaterThanOrEqual(6000 - 1e-6);
    expect(wall.gain, "the darkest a thin wall makes a shot").toBeGreaterThanOrEqual(0.775);
    expect(muffleOf(amountOf(1000, true)).hz, "the deepest solid").toBeGreaterThanOrEqual(3000 - 1e-6);
    expect(wall.hz, "a thin wall: its corner above a hill's, with two stages to its one").toBeGreaterThan(
      muffleOf(LAND).hz,
    );
  });

  it("dulls past a hill exactly as tuned, and more with every step from a thin wall to the thickest", () => {
    for (let i = 0; i <= 30; i++) {
      const a = (LAND * i) / 30;
      expect(muffleOf(a), `a hill at ${a}`).toEqual({ gain: 1 - 0.75 * a, hz: 20000 * 0.125 ** Math.sqrt(a / 0.55) });
    }
    let last = muffleOf(WALL);
    for (let i = 1; i <= 100; i++) {
      const m = muffleOf(WALL + ((1 - WALL) * i) / 100);
      expect(m.gain).toBeLessThan(last.gain);
      expect(m.hz).toBeLessThan(last.hz);
      last = m;
    }
  });

  it("never makes a sound louder or lighter for a little more cover: level and darkness fall all the way", () => {
    let gain = Infinity,
      dark = Infinity;
    for (let i = 0; i <= 500; i++) {
      const a = i / 500,
        m = muffleOf(a),
        d = darkness(a);
      expect(m.gain, `level at ${a}`).toBeLessThanOrEqual(gain + 1e-12);
      expect(d, `3 dB point at ${a}`).toBeLessThanOrEqual(dark * (1 + 1e-9));
      gain = m.gain;
      dark = d;
    }
    expect(darkness(LAND), "past a hill, as tuned").toBeCloseTo(darkness(LAND - 1e-9), 3);
    expect(darkness(WALL), "a thin wall: two flat stages at THIN_HZ").toBeCloseTo(
      THIN_HZ * (Math.SQRT2 - 1) ** 0.25,
      0,
    );
  });

  it("grades a line past one to eight low crates in a row with no jump, each crate a detour of its own", () => {
    const ear: V3 = [0, EYE.crouch, 0],
      shot: V3 = [0, 1.4, -40];
    const crates = (n: number) =>
      Array.from(
        { length: n },
        (_, k) => ({ min: [-1, 0, -3.3 - 4 * k], max: [1, 1.6, -2.7 - 4 * k], mat: "wood" }) as Box,
      );
    const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => heardAndThrough(crates(n), ear, shot));
    console.log(
      "a shot 40 m off past 1-8 low crates in a row, crouched: " +
        rows.map((r, k) => `${k + 1} ${r.heard.toFixed(3)}`).join(" "),
    );
    for (let k = 1; k < rows.length; k++) {
      expect(rows[k].heard, `${k + 1} crates: no lighter than ${k}`).toBeGreaterThanOrEqual(rows[k - 1].heard - 1e-9);
      expect(rows[k].heard - rows[k - 1].heard, `${k + 1} crates: no jump from ${k}`).toBeLessThan(0.08);
    }
    expect(rows[7].heard, "eight low crates: still graded, not as through them").toBeLessThan(rows[7].through - 0.1);
    const posts = Array.from(
      { length: 200 },
      (_, k) => ({ min: [-0.05, 0, -1 - 1.2 * k], max: [0.05, 1.5, -0.9 - 1.2 * k] }) as Box,
    );
    expect(
      new Hearing({ boxes: posts }, Infinity).solids.detour([0.02, 1.2, 0], [0.02, 1.0, -239]).legs,
      "a check walks at most CHECK_LEGS",
    ).toBeLessThanOrEqual(CHECK_LEGS);
  });

  it("grades a line past 1 to 20 low crates with no cliff where a check stops walking them", () => {
    const ear: V3 = [0, EYE.crouch, 0];
    const crates = (n: number) =>
      Array.from(
        { length: n },
        (_, k) => ({ min: [-1, 0, -3.3 - 4 * k], max: [1, 1.6, -2.7 - 4 * k], mat: "wood" }) as Box,
      );
    for (const far of [40, 60]) {
      const shot: V3 = [0, 1.4, -far],
        rows = Array.from({ length: 20 }, (_, k) => heardAndThrough(crates(k + 1), ear, shot).heard);
      console.log(
        `a shot ${far} m off past 1-20 low crates, crouched: ` +
          rows.map((r, k) => `${k + 1} ${r.toFixed(3)}`).join(" "),
      );
      for (let k = 1; k < rows.length; k++) {
        const s = new Hearing({ boxes: crates(k + 1) }, Infinity).solids,
          t = s.through(ear, shot),
          d = s.detour(ear, shot, s.hits(ear, shot), Infinity);
        expect(rows[k], `${far} m, ${k + 1} crates: no lighter than ${k}`).toBeGreaterThanOrEqual(rows[k - 1] - 1e-9);
        expect(rows[k], `${far} m, ${k + 1} crates: as a check walking every crate`).toBeCloseTo(
          amountOf(t.metres, t.blocked, 0, d.metres, d.floor),
          9,
        );
      }
    }
  });

  it("adds for each group a check does not walk what walking it adds: never lighter for more cover, a wall's floor held whatever stands before it", () => {
    const crate = (z: number) => slab(-1, 1, 0, 1.6, z - 0.6, z, "wood"),
      post = (z: number) => slab(-0.05, 0.05, 0, 1.5, z - 0.1, z);
    const wall = (z: number) => slab(-20, 20, 0, 4, z - 0.3, z);
    const crates = (n: number, from: number, apart: number) =>
      Array.from({ length: n }, (_, k) => crate(from - apart * k));
    const scenes: [string, Box[], number][] = [
      ["a wall behind 12 crates", [...crates(12, -1.5, 2.2), wall(-40)], 12],
      ["a wall behind a fence", [...Array.from({ length: 25 }, (_, k) => post(-1 - 1.2 * k)), wall(-40)], 25],
      ["12 crates behind a wall", [wall(-3), ...crates(12, -6, 2.8)], 0],
    ];
    const bad: string[] = [];
    let most = -Infinity;
    for (const [name, boxes, wallAt] of scenes)
      for (const [stance, eye] of [
        ["crouched", EYE.crouch],
        ["standing", EYE.stand],
      ] as const)
        for (const far of [50, 100]) {
          const ear: V3 = [0, eye, 0],
            shot: V3 = [0, 1.4, -far],
            heard = (b: Box[]) => heardAndThrough(b, ear, shot).heard;
          const tag = `${name}, ${stance}, ${far} m`,
            alone = heard([boxes[wallAt]]);
          if (heard(boxes) < alone - 1e-9)
            bad.push(`${tag}: ${heard(boxes).toFixed(3)} under the wall alone ${alone.toFixed(3)}`);
          // As heard, and with a check that walks every group (no cap on its legs).
          const walked = (b: Box[]) => {
            const s = new Hearing({ boxes: b }, Infinity).solids,
              t = s.through(ear, shot),
              d = s.detour(ear, shot, s.hits(ear, shot), Infinity);
            return amountOf(t.metres, t.blocked, 0, d.metres, d.floor);
          };
          // Groups added one at a time, outward from the ears and inward toward them.
          for (const order of [boxes.map((_, k) => k), boxes.map((_, k) => boxes.length - 1 - k)]) {
            let was = 0,
              wasAll = 0;
            for (let n = 1; n <= order.length; n++) {
              const some = order.slice(0, n).map((k) => boxes[k]),
                now = heard(some),
                all = walked(some),
                own = heard([boxes[order[n - 1]]]);
              if (now < was - 1e-9) bad.push(`${tag}, ${n} groups: ${now.toFixed(3)}, lighter than ${was.toFixed(3)}`);
              if (now - was > all - wasAll + 1e-9)
                bad.push(
                  `${tag}, ${n} groups: one adds ${(now - was).toFixed(3)}, walked ${(all - wasAll).toFixed(3)}`,
                );
              if (order.slice(0, n).includes(wallAt) && now < alone - 1e-9)
                bad.push(`${tag}, ${n} groups: ${now.toFixed(3)} under the wall alone ${alone.toFixed(3)}`);
              if (order[n - 1] !== wallAt) most = Math.max(most, now - was - own);
              was = now;
              wasAll = all;
            }
          }
        }
    console.log(`past the legs a check walks, a small group adds at most ${most.toFixed(3)} more than it alone`);
    expect(bad.slice(0, 12), `${bad.length} faults`).toEqual([]);
  });

  it("hears a group whose way takes more than LEGS legs the same whatever was walked before it", () => {
    // A wide mound of 40 steps 20 m long, its top a gentle arch: the way over it bends at every step, over LEGS legs.
    const mound = Array.from({ length: 40 }, (_, k) =>
      slab(-15, 15, 0, 2.5 - 0.3 * ((k + 0.5 - 20) / 20) ** 2, -30.5 - 0.5 * k, -30 - 0.5 * k, "brick"),
    );
    const ear: V3 = [0, EYE.crouch, 0],
      shot: V3 = [0, 1.4, -60],
      heard = (b: Box[]) => heardAndThrough(b, ear, shot).heard;
    const bend = (b: Box[]) => new Hearing({ boxes: b }, Infinity).solids.detour(ear, shot).metres;
    expect(
      new Hearing({ boxes: mound }, Infinity).solids.detour(ear, shot).legs,
      "the mound alone runs out of legs",
    ).toBe(LEGS);
    const alone = heard(mound),
      rows: string[] = [];
    for (let n = 0; n <= 12; n++) {
      const before = Array.from({ length: n }, (_, k) => slab(-1, 1, 0, 1.6, -2.1 - 2.2 * k, -1.5 - 2.2 * k, "wood")),
        both = heard([...before, ...mound]);
      rows.push(`${n} ${both.toFixed(3)}`);
      expect(
        both,
        `${n} crates before it: no lighter than the mound alone (${alone.toFixed(3)})`,
      ).toBeGreaterThanOrEqual(alone - 1e-9);
      expect(bend([...before, ...mound]) - bend(before), `${n} crates before it: the mound's own detour`).toBeCloseTo(
        bend(mound),
        9,
      );
    }
    console.log(`a mound needing over LEGS legs, ${alone.toFixed(3)} alone, behind n crates: ${rows.join(" ")}`);
  });

  it("hears a shooter in a roofed shelter or a shut room behind 0-12 crates never lighter for a crate added, nor than a check walking every group", () => {
    const crate = (z: number) => slab(-1, 1, 0, 1.6, z - 0.6, z, "wood"),
      front = slab(-3, 3, 0, 3, -37.2, -37);
    const places: [string, Box[]][] = [
      [
        "a roofed shelter",
        [front, slab(-3.2, -3, 0, 3, -43, -37), slab(3, 3.2, 0, 3, -43, -37), slab(-3.2, 3.2, 3, 3.2, -43, -37)],
      ],
      [
        "a room with no door",
        [
          front,
          slab(-3, 3, 0, 3, -43.2, -43),
          slab(-3.2, -3, 0, 3, -43.2, -37),
          slab(3, 3.2, 0, 3, -43.2, -37),
          slab(-3.2, 3.2, 3, 3.2, -43.2, -37),
        ],
      ],
    ];
    const shot: V3 = [0, 1.4, -40],
      bad: string[] = [],
      rows: string[] = [];
    for (const [name, place] of places)
      for (const [stance, eye] of [
        ["crouched", EYE.crouch],
        ["standing", EYE.stand],
      ] as const) {
        const ear: V3 = [0, eye, 0],
          row: string[] = [];
        let was = -Infinity;
        for (let n = 0; n <= 12; n++) {
          const boxes = [...Array.from({ length: n }, (_, k) => crate(-1.5 - 2.2 * k)), ...place],
            now = heardAndThrough(boxes, ear, shot).heard;
          const s = new Hearing({ boxes }, Infinity).solids,
            t = s.through(ear, shot),
            d = s.detour(ear, shot, s.hits(ear, shot), Infinity);
          const all = amountOf(t.metres, t.blocked, 0, d.metres, d.floor),
            tag = `${name}, ${stance}, ${n} crates`;
          if (n === 12) expect(s.detour(ear, shot).legs, `${tag}: the check runs out of legs`).toBe(CHECK_LEGS);
          if (now < was - 1e-9) bad.push(`${tag}: ${now.toFixed(4)}, lighter than ${was.toFixed(4)}`);
          if (now < all - 1e-9)
            bad.push(`${tag}: ${now.toFixed(4)}, lighter than walking every group ${all.toFixed(4)}`);
          row.push(`${n} ${now.toFixed(3)}`);
          was = now;
        }
        rows.push(`${name}, ${stance}: ${row.join(" ")}`);
      }
    console.log(`a shooter 40 m off, behind n crates:\n${rows.join("\n")}`);
    expect(bad.slice(0, 12), `${bad.length} faults`).toEqual([]);
  });

  it("counts a hollow piece two skins however many overlapping cells make it, and a neighbour standing in its outline as its own", () => {
    const cell = (min: [number, number, number], max: [number, number, number]): Box => ({
      min,
      max,
      mat: "wood",
      hollow: true,
    });
    // A turned crate: three overlapping cells inside its body-only outline, which reaches past it to z = 2.
    const crate = [
      cell([-0.5, 0, -0.5], [0.5, 2, 0.1]),
      cell([-0.5, 0, -0.1], [0.5, 2, 0.5]),
      cell([-0.4, 0, -0.4], [0.4, 2, 0.4]),
    ];
    // A small crate beside it, its two cells overlapping each other but not the first crate's, their centres in both outlines.
    const small = [cell([-0.3, 0, 1.2], [0.3, 2, 1.45]), cell([-0.3, 0, 1.4], [0.3, 2, 1.8])];
    const outlines: Box[] = [
      { min: [-1, 0, -1], max: [1, 2, 2], mat: "wood" },
      { min: [-0.3, 0, 1.2], max: [0.3, 2, 1.8], mat: "wood" },
    ];
    const boxes = [...outlines, ...crate, ...small],
      h = new Hearing({ boxes, bodyOnly: [0, 1] }, Infinity);
    expect(h.solids.through([0, 1, -3], [0, 1, 1]).metres, "the crate alone").toBeCloseTo(0.2, 9);
    expect(h.solids.through([0, 1, -3], [0, 1, 4]).metres, "both crates").toBeCloseTo(0.4, 9);
    const apart = new Hearing(
      {
        boxes: [...outlines, ...crate.map((b) => ({ ...b, mat: "plate_metal" as const })), ...small],
        bodyOnly: [0, 1],
      },
      Infinity,
    );
    expect(
      apart.solids.through([0, 1, -3], [0, 1, 1]).metres,
      "cells outside any outline of their material count each",
    ).toBeCloseTo(0.6, 9);
  });

  it("counts a wall by its thickness, a hollow box by its skins, and the land between", () => {
    const thin: Box = { min: [-20, 0, -5.1], max: [20, 8, -4.9] },
      thick: Box = { min: [-20, 0, -8], max: [20, 8, -5] };
    const from: V3 = [0, 1.4, -12];
    const [one, two, solid] = [
      muffled([thin], from),
      muffled([thin, { min: [-20, 0, -9.1], max: [20, 8, -8.9] }], from),
      muffled([thick], from),
    ];
    expect(one).toBeGreaterThanOrEqual(WALL);
    expect(two).toBeGreaterThan(one);
    expect(solid, "3 m of solid").toBeCloseTo(WALL + 3 / 10, 3);
    expect(muffled([{ ...CONTAINER, hollow: undefined }], from), "the same container, solid").toBeGreaterThan(
      muffled([CONTAINER], from),
    );
    expect(muffled([thin, thin], from), "two boxes in one place are one wall").toBeCloseTo(one, 9);
    const ridge: Ground = (_, z) => (z < -10 && z > -20 ? 4 : 0);
    const over = muffled([], [0, 1.4, -30], ridge);
    expect(over, "over a rise of land 2.5 m above the line").toBeCloseTo((LAND * 2.5) / RISE, 2);
    expect(
      muffled([], [0, 1.4, -30], (_, z) => (z < -10 && z > -20 ? 30 : 0)),
      "a hill, however high, dulls less than a thin wall",
    ).toBeCloseTo(LAND, 9);
    expect(muffleOf(LAND).hz, "past a hill a far shot keeps its crack").toBeGreaterThan(4000);
    expect(
      muffleOf(muffled([], [0, 1.4, -200], (_, z) => (z < -20 && z > -180 ? 1.8 : 0))).hz,
      "a long low rise the line just grazes",
    ).toBeGreaterThan(8000);
    expect(muffled([thin], [0, 1.4, -30], ridge), "a wall and the rise").toBeCloseTo(muffled([thin], from) + over, 2);
    expect(
      muffled([], [0, 1.4, -30], () => 0),
      "over flat land",
    ).toBe(0);
    expect(muffled([{ min: [-1, 0, -6], max: [1, 0.3, -5] }], from), "a kerb below the line").toBe(0);
  });

  it("muffles a shot just over low cover or beside a narrow prop lightly, and one with a building or a wall over the head between as through it", () => {
    const ear: V3 = [0, EYE.crouch, 0],
      shot: V3 = [0, 1.4, -30];
    const heard = (boxes: Box[]) => {
      const h = new Hearing({ boxes }, Infinity);
      h.frame(ear, 0);
      return h.occlusion("them", shot);
    };
    const today = (boxes: Box[]) => {
      const t = new Hearing({ boxes }, Infinity).solids.through(ear, shot);
      return amountOf(t.metres, t.blocked);
    };
    const show = (a: number) => {
      const m = muffleOf(a);
      return `${m.hz.toFixed(0)} Hz at ${m.gain.toFixed(2)}`;
    };
    // Each piece's top stands over the crouched ears by a set height, whatever the eye's height is.
    const low: Box[] = [{ min: [-3, 0, -0.8], max: [3, EYE.crouch + 0.15, -0.5], mat: "concrete" }];
    const stack: Box[] = [{ min: [-0.55, 0, -1.4], max: [0.55, EYE.crouch + 0.55, -0.5], mat: "wood", hollow: true }];
    const house: Box[] = [
      [-5, 5, -1.3, -1],
      [-5, 5, -11, -10.7],
      [-5, -4.7, -11, -1],
      [4.7, 5, -11, -1],
    ].map(([x0, x1, z0, z1]) => ({ min: [x0, 0, z0], max: [x1, 6, z1], mat: "plaster" }) as Box);
    house.push({ min: [-5, 6, -11], max: [5, 6.3, -1], mat: "concrete" });
    const high: Box[] = [{ min: [-20, 0, -1.3], max: [20, 4, -1], mat: "concrete" }];
    // A terrace: the house on the line, its neighbours built on to it; the way round its corners goes through them.
    const terrace: Box[] = [
      [-1.5, 1.5],
      [1.5, 10],
      [-10, -1.5],
    ].map(([x0, x1]) => ({ min: [x0, 0, -7], max: [x1, 8, -1], mat: "brick" }) as Box);
    const rows = { low, stack, house, high, terrace };
    console.log(
      "a shot 30 m off, heard crouched behind cover, today and now: " +
        Object.entries(rows)
          .map(([k, b]) => `${k} ${show(today(b))} -> ${show(heard(b))}`)
          .join("; "),
    );
    expect(today(low), "low wall: today it muffles as a wall").toBeGreaterThanOrEqual(WALL);
    expect(muffleOf(heard(low)).hz, "low wall: the sound bends over it").toBeGreaterThan(8000);
    expect(muffleOf(heard(low)).gain, "low wall").toBeGreaterThan(0.9);
    // The stack stands 0.55 m over crouched ears, 0.5 m from them: a detour of about a quarter metre, a corner of about 5 kHz,
    // darker than its two skins leave it.
    expect(today(stack), "crate stack: today it muffles as a wall").toBeGreaterThanOrEqual(WALL);
    expect(heard(stack), "crate stack: never darker than through it").toBeLessThanOrEqual(today(stack));
    expect(muffleOf(heard(stack)).hz, "crate stack").toBeGreaterThan(5000);
    expect(muffleOf(heard(stack)).gain, "crate stack").toBeGreaterThan(0.8);
    for (const [name, b] of [
      ["a house", house],
      ["a wall over the head", high],
      ["a terrace", terrace],
    ] as const)
      expect(heard(b), `${name} fully between`).toBeCloseTo(today(b), 9);
    const solids = new Hearing({ boxes: terrace.slice(0, 1) }, Infinity).solids;
    expect(solids.detour(ear, shot).metres, "the same house alone: round its corner").toBeLessThan(Infinity);
    expect(
      new Hearing({ boxes: terrace }, Infinity).solids.detour(ear, shot).metres,
      "with its neighbours: no way round is clear",
    ).toBeGreaterThanOrEqual(DEEP);
  });

  /** What a fresh listener at `ear` hears of a shot from `from`, and what the line through alone gives. */
  const heardAndThrough = (boxes: Box[], ear: V3, from: V3) => {
    const h = new Hearing({ boxes }, Infinity),
      t = h.solids.through(ear, from);
    h.frame(ear, 0);
    return { heard: h.occlusion("them", from), through: amountOf(t.metres, t.blocked) };
  };
  const slab = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    mat: Box["mat"] = "concrete",
  ): Box => ({ min: [x0, y0, z0], max: [x1, y1, z1], mat });

  it("muffles a shot through a floor, a roof or a deck as through it: no way over a slab runs back through it", () => {
    // A shed 6 m square: four walls 3 m high and a roof on them.
    const shed = [
      slab(-3, 3, 0, 3, -3, -2.8),
      slab(-3, 3, 0, 3, 2.8, 3),
      slab(-3, -2.8, 0, 3, -3, 3),
      slab(2.8, 3, 0, 3, -3, 3),
      slab(-3, 3, 3, 3.2, -3, 3, "plate_metal"),
    ];
    const deck = [slab(-4, 4, 4.7, 5, -4, 4, "wood")],
      floor = [slab(-10, 10, 3, 3.3, -10, 10)];
    const cases: [string, Box[], V3, V3][] = [
      ["on the shed roof, the shooter inside", shed, [0.5, 4.8, 0.5], [1, 1.4, -1.5]],
      ["inside the shed, the shooter on its roof", shed, [1, 1.6, -1.5], [0.5, 4.6, 0.5]],
      ["under a tower deck, the shooter on it", deck, [0, 1.6, 0], [2.5, 6.4, -2.5]],
      ["on a tower deck, the shooter under it", deck, [0, 6.6, 0], [2.5, 1.4, -2.5]],
      ["on the ground floor, the shooter upstairs", floor, [0, 1.6, 0], [6, 4.7, -5]],
      ["upstairs, the shooter on the ground floor", floor, [0, 4.9, 0], [6, 1.4, -5]],
    ];
    const rows = cases.map(([name, boxes, ear, from]) => ({ name, ...heardAndThrough(boxes, ear, from) }));
    console.log(
      "through a slab, heard and through it: " +
        rows.map((r) => `${r.name} ${r.heard.toFixed(2)} / ${r.through.toFixed(2)}`).join("; "),
    );
    for (const r of rows) {
      expect(r.through, `${r.name}: the line meets the slab`).toBeGreaterThanOrEqual(WALL);
      expect(r.heard, r.name).toBeCloseTo(r.through, 9);
    }
  });

  it("keeps a tall long wall muffled with both players standing back from it, and grades by the detour, not the metres inside", () => {
    const wall = [slab(-20, 20, 0, 4, -0.15, 0.15)],
      cut = (d: number) => {
        const amount = heardAndThrough(wall, [0, 1.6, d], [0, 1.4, -d]).heard;
        return { amount, ...muffleOf(amount) };
      };
    const at = [1, 10, 20, 50, 75, 100].map((d) => ({ d, ...cut(d) }));
    console.log(
      "a 4 m by 40 m wall, both players d m from it: " +
        at.map((r) => `${r.d} m ${r.hz.toFixed(0)} Hz at ${r.gain.toFixed(2)}`).join("; "),
    );
    expect(at[0].hz, "1 m: as through it").toBeLessThan(THIN_HZ);
    expect(at[1].hz, "10 m: as through it").toBeLessThan(THIN_HZ);
    expect(at[2].hz, "20 m: clearly").toBeLessThan(9000);
    for (const r of at.slice(3)) expect(r.hz, `${r.d} m: in its shadow, never clear`).toBeLessThan(9000);
    for (let i = 1; i < at.length; i++)
      expect(at[i].amount, "lighter the further back").toBeLessThanOrEqual(at[i - 1].amount);
    // A cable reel 1.3 m high a crouched player hides right behind: the sound barely bends.
    const reel = muffleOf(
      heardAndThrough([slab(-0.65, 0.65, 0, 1.3, -1.7, -0.5, "wood")], [0, EYE.crouch, 0], [0, 1.4, -30]).heard,
    );
    expect(reel.hz, "right behind a cable reel").toBeGreaterThan(15000);
    expect(
      amountOf(0.3, true, 0, 0.1),
      "a grazing line through metres of low cover, as a square one with the same detour",
    ).toBe(amountOf(5, true, 0, 0.1));
    expect(amountOf(0.3, true, 0, Infinity), "never more than through it").toBeCloseTo(WALL + 0.3 / 10, 9);
    // A detour's corner is read as one stage at Web Audio's default Q: its amount is as dark (3 dB point) as that stage.
    const one = darkness(LAND) / muffleOf(LAND).hz;
    for (let i = 0; i <= 40; i++) {
      const a = i / 40;
      expect(amountAt(darkness(a) / one), `the curve inverted at ${a}`).toBeCloseTo(a, 4);
    }
    for (let hz = 20000; hz > 2000; hz *= 0.98)
      expect(amountAt(hz * 0.98), `darker below ${hz.toFixed(0)} Hz`).toBeGreaterThan(amountAt(hz));
    expect(cornerOf(DEEP) * one, "past a detour of DEEP the thickest wall").toBeCloseTo(darkness(1), 0);
  });

  it("hears a strike on the far face of a narrow post as a shot just behind it, with no jump a centimetre off the face", () => {
    const post = [slab(-0.15, 0.15, 0, 6, -5.3, -5)],
      ear: V3 = [0, 1.6, 0],
      at = (z: number) => heardAndThrough(post, ear, [0, 1.4, z]).heard;
    const face = at(-5.3),
      off = [0.005, 0.01, 0.02, 0.03, 0.05].map((e) => at(-5.3 - e)),
      behind = at(-5.35);
    console.log(
      `a strike on a post's far face ${face.toFixed(3)}, ${off.map((a) => a.toFixed(3)).join(" ")} off it, 5 cm behind ${behind.toFixed(3)}`,
    );
    expect(face, "lightly").toBeLessThan(LAND);
    expect(face, "as a shot just behind").toBeLessThan(behind + 0.05);
    for (const a of off) expect(Math.abs(a - face), "a centimetre or two off the face").toBeLessThan(0.03);
  });

  it("bends past boxes under GAP apart along the line at once, and past ones further apart one after the other", () => {
    const ear: V3 = [0, 1, 0],
      shot: V3 = [0, 1, -30];
    const two = (gap: number) =>
      new Hearing(
        { boxes: [slab(-20, 20, 0, 2, -10.1, -10), slab(-20, 20, 0, 2, -10.1 - gap - 0.1, -10.1 - gap)] },
        Infinity,
      ).solids.detour(ear, shot).metres;
    const one = new Hearing({ boxes: [slab(-20, 20, 0, 2, -10.1, -10)] }, Infinity).solids.detour(ear, shot).metres;
    expect(two(GAP - 0.05), "just under GAP apart: one way over both").toBeLessThan(1.2 * one);
    expect(two(GAP + 0.05), "just over: each its own detour").toBeGreaterThan(1.8 * one);
  });

  it("muffles a shot past a single 2.6 m container as through it right behind it, and lighter from a few metres back", () => {
    const box = (near: number) => [
      { min: [-6.1, 0, -near - 2.44], max: [6.1, 2.6, -near], mat: "plate_metal", hollow: true } as Box,
    ];
    const close = heardAndThrough(box(0.4), [0, EYE.crouch, 0], [0, 1.4, -30]),
      back = heardAndThrough(box(4), [0, EYE.stand, 0], [0, 1.4, -30]);
    console.log(
      `a 2.6 m container, a shot 30 m off: crouched 0.4 m behind ${muffleOf(close.heard).hz.toFixed(0)} Hz, standing 4 m back ${muffleOf(back.heard).hz.toFixed(0)} Hz, through it ${muffleOf(close.through).hz.toFixed(0)} Hz`,
    );
    expect(close.heard, "crouched right behind: a bend of over a metre").toBeCloseTo(close.through, 9);
    expect(back.heard, "standing 4 m back").toBeGreaterThan(0);
    expect(muffleOf(back.heard).hz, "standing 4 m back: the top cut only").toBeGreaterThan(8000);
  });

  it("eases a source walking behind cover over a fraction of a second, but checks a new one at once", () => {
    const h = new Hearing({ boxes: [CONTAINER] }, Infinity);
    h.frame(EAR, 0);
    expect(h.occlusion("new", [0, 1.4, -12])).toBeGreaterThanOrEqual(WALL);
    expect(h.muffling("walker", [16, 1.4, -12])).toBe(0);
    h.frame(EAR, 1 / 60);
    expect(h.muffling("walker", [0, 1.4, -12]), "the step behind it").toBe(0);
    const heard: number[] = [];
    for (let f = 2; f < 40; f++) {
      h.frame(EAR, f / 60);
      heard.push(h.muffling("walker", [0, 1.4, -12]));
    }
    expect(heard[1]).toBeGreaterThan(0);
    expect(heard[1]).toBeLessThan(WALL / 2);
    expect(heard.at(-1)).toBeGreaterThan(0.95 * WALL);
    expect(heard.every((a, i) => i === 0 || a >= heard[i - 1])).toBe(true);
  });

  it("hears a moved shooter's shot with the muffling where it is now, and never with one checked metres away", () => {
    const h = new Hearing({ boxes: [CONTAINER] }, Infinity);
    h.frame(EAR, 0);
    expect(h.occlusion("seat1", [16, 1.4, -12])).toBe(0);
    h.frame(EAR, 1 / 60);
    expect(h.occlusion("seat1", [0, 1.4, -12]), "stepped behind it").toBeGreaterThanOrEqual(WALL);
    // The frame's rays spent: the nearest fresh check stands in.
    const tight = new Hearing({ boxes: [CONTAINER] }, 3);
    tight.frame(EAR, 0);
    tight.occlusion("a", [0, 1.4, -12]);
    tight.occlusion("b", [16, 1.4, -12]);
    tight.occlusion("c", [17, 1.4, -14]);
    expect(tight.occlusion("b", [0.2, 1.4, -12]), "b, now beside a behind it").toBeGreaterThanOrEqual(WALL);
    expect(tight.occlusion("a", [17, 1.4, -13.7]), "a, now beside c in clear view").toBe(0);
  });

  /** A house wall 8 m high running to a corner at x = 6.9, 11.2 m ahead. */
  const CORNER: Box = { min: [-30, 0, -11.5], max: [6.9, 8, -11.2] };
  it("checks a body that moved under 2 m again where it now is", () => {
    const h = new Hearing({ boxes: [CORNER] }, Infinity),
      steps = h.walled("seat1");
    h.frame(EAR, 0);
    expect(steps(EAR, [7.6, 0.8, -12])).toBeNull();
    let heard = false;
    for (let f = 1; f < 60; f++) {
      h.frame(EAR, f / 60);
      heard = !!steps(EAR, [6.4, 0.8, -12]);
    }
    expect(heard, "1.2 m on, behind the corner").toBe(true);
  });

  it("keeps a body's steps and shots apart: a shooter leaning out past a corner is clear, its steps behind it muffled", () => {
    const h = new Hearing({ boxes: [CORNER] }, Infinity),
      steps = h.walled("seat4");
    for (let f = 0; f < 30; f++) {
      h.frame(EAR, f / 60);
      expect(steps(EAR, [6.4, 0.8, -12]), `its step, frame ${f}`).toBeTruthy();
      expect(h.occlusion("seat4", [7.6, 1.5, -12]), `its shot, frame ${f}`).toBe(0);
    }
  });

  it("hears a strike on a wall's face toward the ears as in the open, and one on its far face through it", () => {
    const wall: Box = { min: [-3, 0, -5.3], max: [3, 3, -5] };
    expect(muffled([wall], [0, 1.4, -5.000001]), "the near face, a rounding inside it").toBe(0);
    expect(muffled([CONTAINER], [0, 1.4, -5.000001]), "a container's near face").toBe(0);
    expect(muffled([wall], [0, 1.4, -5.3]), "the far face").toBeGreaterThanOrEqual(WALL);
  });

  it("forgets what it heard from the old ears when the listener is cut elsewhere, and reads the new surroundings at once", () => {
    const h = new Hearing({ boxes: [CONTAINER] }),
      from: V3 = [0, 1.4, -3],
      shut: V3 = [0, 1.6, -6.2];
    for (let f = 0; f < 60; f++) h.frame(EAR, f / 60);
    expect(h.occlusion("seat1", from)).toBe(0);
    expect(h.weights.open).toBe(1);
    h.jump();
    h.frame(shut, 1);
    h.frame(shut, 1 + 1 / 60);
    expect(h.spent).toBeLessThanOrEqual(RAYS);
    expect(h.occlusion("seat1", from), "from inside the container").toBeGreaterThanOrEqual(WALL);
    expect(h.weights.inside, "the reverb cut to the container").toBe(1);
  });

  it("walks at most CHECK_LEGS legs a check: six shooters far along a fence", () => {
    const boxes = town(),
      h = new Hearing({ boxes }),
      ear: V3 = [0.02, 1.2, 0],
      detour = h.solids.detour.bind(h.solids);
    const times: number[] = [];
    let legs = 0,
      walked = 0;
    h.solids.detour = (...args) => {
      const bend = detour(...args);
      walked += bend.legs;
      return bend;
    };
    for (let f = 0; f < 220; f++) {
      const start = performance.now();
      walked = 0;
      h.frame(ear, f / 60);
      for (let k = 0; k < 6; k++) h.occlusion(`f${f}s${k}`, [0.02, 1.0, 60 + 30 * k + (f % 7) * 0.3]);
      const ms = performance.now() - start;
      if (f >= 20) {
        times.push(ms);
        legs = Math.max(legs, walked);
      }
    }
    const at = (q: number) => (times.sort((p, r) => p - r)[Math.floor(q * (times.length - 1))] * 1000).toFixed(0);
    console.log(
      `six shooters 60-210 m along a fence, 12,600 boxes, ${times.length} frames: median ${at(0.5)} µs, 95% ${at(0.95)} µs, worst ${at(1)} µs; ${legs} legs at most`,
    );
    expect(legs, "legs a frame").toBeLessThanOrEqual(RAYS * CHECK_LEGS);
  });

  it("hears no shot or step lighter than an unlimited budget would when the frame runs out: shooters along a fence, one behind a wall", () => {
    const boxes = [...town(), { min: [-20, 0, -10.5], max: [20, 6, -10] } as Box],
      ear: V3 = [0.02, 1.2, 0];
    const h = new Hearing({ boxes }),
      all = new Hearing({ boxes }, Infinity);
    let lighter = 0,
      shots = 0,
      worst = 0;
    const hear = (key: string, from: V3) => {
      const got = h.occlusion(key, from),
        want = all.occlusion(key, from);
      shots++;
      worst = Math.max(worst, want - got);
      if (got < want - 0.02) lighter++;
    };
    for (let f = 0; f < 40; f++) {
      h.frame(ear, f / 60);
      all.frame(ear, f / 60);
      for (let k = 0; k < 8; k++) hear(`f${f}s${k}`, [0.02, 1.0, 60 + 20 * k + (f % 7) * 0.3]);
      if (f === 10 || f === 30) hear(`behind${f}`, [0, 1.4, -20]);
    }
    console.log(
      `eight shooters along a fence and one behind a wall, ${shots} shots: ${lighter} lighter than an unlimited budget, by ${worst.toFixed(3)} at most`,
    );
    expect(lighter, `${lighter} of ${shots} shots lighter, by ${worst.toFixed(3)} at most`).toBe(0);
    expect(h.walled("new")(ear, [0, 0.8, -20]), "a first step behind the wall with the budget spent").not.toBeNull();
  });

  it("holds its ray budget each frame with 16 players firing in a town of 12,600 boxes, at under a millisecond", () => {
    // A fence of posts 1.2 m apart along the listener's walk, 300 m of it: a far shot's line runs along it past many.
    const boxes = town(),
      ground: Ground = (x, z) => 3 * Math.sin(x / 40) * Math.cos(z / 55);
    const h = new Hearing({ boxes, ground });
    // One check of a shot 150 m on, its line clipping the posts all the way.
    const along = new Hearing({ boxes }, Infinity);
    along.frame([0.02, 1.2, 0], 0);
    let check = 0;
    for (let n = 0; n < 20; n++) along.occlusion(`warm${n}`, [0.02, 1.0, 140 + n * 0.6]);
    for (let n = 0; n < 50; n++) {
      const t0 = performance.now();
      along.occlusion(`far${n}`, [0.02, 1.0, 150 + n * 0.6]);
      check = Math.max(check, performance.now() - t0);
    }
    console.log(`one check of a line 150 m along a fence of 125 posts: ${(check * 1000).toFixed(0)} µs at worst`);
    const fence = along.solids.through([0.02, 1.2, 0], [0.02, 1.0, 150]);
    const far = along.occlusion("far0", [0.02, 1.0, 150]);
    expect(
      far,
      "too many ways to try: the posts past CHECK_LEGS each as a walked one, no lighter than a few",
    ).toBeGreaterThanOrEqual(along.occlusion("near", [0.02, 1.0, 8]) - 1e-9);
    expect(far, "and never darker than through them all").toBeLessThanOrEqual(
      amountOf(fence.metres, fence.blocked) + 1e-9,
    );
    const shooters = Array.from({ length: 16 }, (_, k) => ({ a: (k / 16) * Math.PI * 2, r: 10 + k * 12 }));
    let most = 0,
      worst = 0,
      total = 0;
    const frames = 600,
      used = process.cpuUsage();
    for (let f = 0; f < frames; f++) {
      const t = f / 60,
        ear: V3 = [Math.sin(t) * 30, 1.6, t * 4];
      const start = performance.now();
      h.frame(ear, t);
      most = Math.max(most, h.spent);
      for (const [k, s] of shooters.entries()) {
        const a = s.a + t * 0.2,
          from: V3 = [ear[0] + Math.cos(a) * s.r, 1.4, ear[2] + Math.sin(a) * s.r];
        h.occlusion(`seat${k}`, from);
        if (f % 3 === k % 3) h.walled(`seat${k}`)(ear, [from[0], 0.8, from[2]]);
      }
      h.occlusion("fence", [0.02, 1.0, ear[2] + 150]);
      const ms = performance.now() - start;
      total += ms;
      worst = Math.max(worst, ms);
    }
    expect(most, "the budget held").toBeLessThanOrEqual(RAYS);
    expect(most, "the budget is used").toBeGreaterThanOrEqual(RAYS);
    console.log(
      `occlusion and surroundings, 16 players firing every frame, 12,600 boxes: ${((total / frames) * 1000).toFixed(0)} µs a frame on average, ${(worst * 1000).toFixed(0)} µs at worst, ${most} rays a frame`,
    );
    // Its own time on the processor: by the clock, a busy computer's other programs count too.
    const { user, system } = process.cpuUsage(used);
    expect((user + system) / 1000 / frames, "milliseconds a frame").toBeLessThan(1);
  });

  it("hears every new sound in a frame by its own place past the guess budget: 20 in the open clear, 20 past a 4 m hill as the land", () => {
    const hill: Ground = (_, z) => (z < -18 && z > -22 ? 4 : 0);
    for (const ground of [undefined, hill]) {
      const h = new Hearing({ boxes: [], ground }),
        all = new Hearing({ boxes: [], ground }, Infinity);
      h.frame(EAR, 0);
      all.frame(EAR, 0);
      const got = Array.from({ length: 20 }, (_, k) => h.occlusion(`s${k}`, [-50 + 5 * k, 1.4, -40]));
      expect(h.guessed, "past the guess budget").toBeGreaterThan(RAYS);
      got.forEach((a, k) => {
        const want = all.occlusion(`s${k}`, [-50 + 5 * k, 1.4, -40]);
        expect(want, ground ? "the hill muffles" : "the open is clear").toBeCloseTo(
          ground ? amountOf(0, false, underground(ground, EAR, [-50 + 5 * k, 1.4, -40])) : 0,
          9,
        );
        expect(a, `sound ${k + 1}`).toBeCloseTo(want, 9);
      });
    }
  });

  it("costs a guess for each new sound past the budget: 16 new shooters a frame in a town of 12,600 boxes, a death-cam jump each second", () => {
    const boxes = town(),
      ground: Ground = (x, z) => 3 * Math.sin(x / 40) * Math.cos(z / 55),
      h = new Hearing({ boxes, ground });
    const frames = 600,
      times: number[] = [];
    let most = 0;
    for (let f = 0; f < frames; f++) {
      const t = f / 60,
        ear: V3 = [Math.sin(t) * 30, 1.6, t * 4],
        start = performance.now();
      if (f % 60 === 59) h.jump();
      h.frame(ear, t);
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2 + t,
          r = 10 + k * 12;
        h.occlusion(`f${f}k${k}`, [ear[0] + Math.cos(a) * r, 1.4, ear[2] + Math.sin(a) * r]);
      }
      most = Math.max(most, h.guessed);
      times.push(performance.now() - start);
    }
    const at = (q: number) =>
      ([...times].sort((p, q2) => p - q2)[Math.min(frames - 1, Math.floor(q * frames))] * 1000).toFixed(0);
    console.log(
      `16 new shooters a frame, a jump each second, 12,600 boxes: median ${at(0.5)} µs, 95% ${at(0.95)} µs, worst ${at(1)} µs; ${most} guesses a frame at most`,
    );
    expect(most, "a guess for each new sound with no ray left, and no more").toBeLessThanOrEqual(16);
  });
});

describe("the surroundings", () => {
  /** What the ears at `ear` read once every ray has been cast. */
  function read(boxes: Box[], ear: V3, ground?: Ground): Space {
    const h = new Hearing({ boxes, ground }, Infinity);
    for (let f = 0; f < 9; f++) h.frame(ear, f / 60);
    return h.space;
  }
  // A container open at one end (z = 0), 2.6 m wide inside.
  const ROOM: Box[] = [
    { min: [-1.3, 2.6, -6], max: [1.3, 2.8, 0] },
    { min: [-1.4, 0, -6], max: [-1.3, 2.6, 0] },
    { min: [1.3, 0, -6], max: [1.4, 2.6, 0] },
    { min: [-1.4, 0, -6.1], max: [1.4, 2.6, -6] },
  ];
  const ROW: Box[] = [
    { min: [-4.2, 0, -10], max: [-1.8, 2.6, 10], hollow: true },
    { min: [1.8, 0, -10], max: [4.2, 2.6, 10], hollow: true },
  ];

  it("reads inside a container, between containers, in the open and by the sea", () => {
    expect(read(ROOM, [0, 1.6, -3]), "inside, its door open").toBe("inside");
    expect(read(ROOM, [0, 1.6, 8]), "out in front of it").toBe("open");
    expect(read(ROW, [0, 1.6, 0]), "in the lane between two").toBe("between");
    expect(
      read([{ min: [-2, 0, -2], max: [2, 2.6, 2], hollow: true }], [0.5, 1.6, 0.5]),
      "shut inside a closed one",
    ).toBe("inside");
    expect(read([], EAR)).toBe("open");
    expect(read([{ min: [2, 0, -50], max: [2.3, 3, 50] }], EAR), "beside one long wall in the open").toBe("open");
    expect(
      read([], EAR, (x) => (x > 20 ? SEA - 5 : 0)),
      "the shore 20 m off",
    ).toBe("sea");
    expect(readSpace([2, 2, 30, 2, 2, 2, 2, 2], 1, 0)).toBe("inside");
    expect(readSpace([2, 2, 30, 2, 2, 2, 2, 2], Infinity, 0), "no roof").toBe("between");
  });

  it("crossfades from one space to the next as the listener walks", () => {
    const h = new Hearing({ boxes: ROOM }, Infinity);
    for (let f = 0; f < 60; f++) h.frame([0, 1.6, 8], f / 60);
    expect(h.weights.open).toBeGreaterThan(0.99);
    const shares: number[] = [];
    for (let f = 60; f < 240; f++) {
      h.frame([0, 1.6, -3], f / 60);
      shares.push(h.weights.inside);
    }
    expect(shares[9]).toBeLessThan(0.5);
    expect(shares.at(-1)).toBeGreaterThan(0.95);
    expect(Object.values(h.weights).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
  });
});

describe("the reverbs", () => {
  it("sends more of a shot in a container than between containers, little in the open, and rolls far gunfire into a long tail", () => {
    expect(SEND.inside).toBeGreaterThan(SEND.between);
    expect(SEND.between).toBeGreaterThan(SEND.sea);
    expect(SEND.sea).toBeGreaterThan(SEND.open);
    expect(ROOMS.inside.decay).toBeLessThan(ROOMS.between.decay);
    for (const r of Object.values(ROOMS)) expect(FAR_TAIL.decay).toBeGreaterThan(2 * r.decay);
    expect([farSend(5), farSend(20), farSend(85), farSend(150), farSend(400)]).toEqual([
      0,
      0,
      FAR_SEND / 2,
      FAR_SEND,
      FAR_SEND,
    ]);
  });

  it("makes each impulse in code: silent before its delay, 60 dB down by its end", () => {
    const rate = 48000,
      [l, r] = impulse(ROOMS.between, rate, seeded(3)),
      pre = Math.round(ROOMS.between.pre * rate);
    expect(l.length).toBe(pre + Math.round(ROOMS.between.decay * rate));
    expect(l.subarray(0, pre).every((v) => v === 0)).toBe(true);
    const energy = (a: Float32Array) => a.reduce((s, v) => s + v * v, 0);
    const tenth = Math.round(l.length / 10);
    expect(energy(l.subarray(l.length - tenth)) / energy(l.subarray(pre, pre + tenth))).toBeLessThan(1e-4);
    expect(
      l.some((v, i) => v !== r[i]),
      "two ears apart",
    ).toBe(true);
    expect(energy(l), "the energy of one click").toBeCloseTo(1, 4);
  });
});

// The play world as play builds it (playWorld), when its build files are here.
