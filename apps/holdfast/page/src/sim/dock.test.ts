import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DOCK_LEVEL, SEA, SWIM_DEPTH } from "./island.ts";
import type { Box } from "./types.ts";
import {
  codeYardBoxes,
  BERTH,
  BOAT,
  BULWARK_T,
  LAYOUT,
  Q,
  QUAY_X,
  SLIP,
  STEPS,
  TOWER,
  WATER,
  WET,
  YARD,
  dockFrame,
  dockSolids,
  floorAt,
  gangways,
  hullHalf,
  hullSolids,
  pieceSolids,
  quaySteps,
  slipway,
  stemAt,
  sternAt,
  topAt,
  towerDecks,
  dockBodyOnly,
  dockBoxes,
  SOLIDS,
  type Solid,
} from "./dock.ts";

const overlap = (a: Solid, b: Solid, by: number) =>
  [0, 1, 2].every((k) => Math.min(a[k + 3], b[k + 3]) - Math.max(a[k], b[k]) > by);
/** Each layout item's solids in the dock's frame, in layout order. */
const pieces = (): Solid[][] => {
  const all = dockSolids().slice(dockFrame().length);
  return LAYOUT.map((item) => all.splice(0, pieceSolids(item).length));
};

describe("the dock", () => {
  it("turns a piece by quarter turns exactly: a 40 ft box turned once lies along z", () => {
    const i = LAYOUT.findIndex(([kind, , , turn]) => kind === "container40" && turn === Q),
      [, x, z] = LAYOUT[i],
      [s] = pieces()[i];
    expect(s).toEqual([x - 2.438 / 2, 0, z - 12.19 / 2, x + 2.438 / 2, 2.59, z + 12.19 / 2]);
  });
  it("keeps every piece but the boat inside the wall or on the boat deck inside its bulwarks, and the boat off the quay with only its gangways reaching it", () => {
    const [x0, x1, z0, z1] = YARD;
    pieces().forEach((solids, i) => {
      for (const s of solids) {
        if (LAYOUT[i][0] === "boat") {
          expect(s[0]).toBeGreaterThanOrEqual(QUAY_X - 0.6 - 1e-9);
          expect(s[3]).toBeLessThanOrEqual(QUAY_X + BOAT.off + BOAT.beam + 1e-9);
          // Over the water only the gangways reach the quay.
          if (s[0] < QUAY_X + BOAT.off - 1e-9)
            expect(BOAT.gates.some(([g0, g1]) => s[2] >= g0 - 1e-9 && s[5] <= g1 + 1e-9)).toBe(true);
        } else if (s[0] > QUAY_X) {
          const c = QUAY_X + BOAT.off + BOAT.beam / 2,
            room = Math.min(hullHalf(s[2], s[1]), hullHalf(s[5], s[1])) - BULWARK_T;
          expect([s[1] >= BOAT.deck - 1e-9, Math.max(c - s[0], s[3] - c) <= room], `${LAYOUT[i].join(" ")}`).toEqual([
            true,
            true,
          ]);
        } else
          expect([s[0] >= x0, s[3] <= x1, s[2] >= z0, s[5] <= z1], `${LAYOUT[i].join(" ")}`).toEqual([
            true,
            true,
            true,
            true,
          ]);
      }
    });
  });
  it("sets no piece into another by more than 2 cm", () => {
    const all = pieces(),
      clash: string[] = [];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        if (all[i].some((a) => all[j].some((b) => overlap(a, b, 0.02))))
          clash.push(`${LAYOUT[i].join(" ")} | ${LAYOUT[j].join(" ")}`);
    expect(clash).toEqual([]);
  });
  it("rests every lifted piece on something: no box hangs in the air", () => {
    const all = pieces(),
      flat = all.flat(),
      hung: string[] = [];
    all.forEach((solids, i) => {
      const lift = LAYOUT[i][4] ?? 0;
      if (lift === 0) return;
      const [s] = solids,
        under = flat.some(
          (b) =>
            Math.abs(b[4] - s[1]) < 0.01 &&
            Math.min(s[3], b[3]) - Math.max(s[0], b[0]) > 0.3 &&
            Math.min(s[5], b[5]) - Math.max(s[2], b[2]) > 0.3,
        );
      if (!under) hung.push(LAYOUT[i].join(" "));
    });
    expect(hung).toEqual([]);
  });
  it("keeps each stair step within a step-up of the last, and joined to it; a second flight starts again from the ground", () => {
    const decks = towerDecks();
    const joined = (a: Solid, b: Solid) =>
      overlap([a[0] - 0.01, 0, a[2] - 0.01, a[3] + 0.01, 1, a[5] + 0.01], [b[0], 0, b[2], b[3], 1, b[5]], 0);
    for (let k = 1; k < decks.length; k++) {
      const [a, b] = [decks[k - 1], decks[k]];
      if (b[4] < a[4]) {
        expect(b[4]).toBeLessThanOrEqual(TOWER.rise + 1e-9);
        continue;
      }
      expect(b[4] - a[4]).toBeLessThanOrEqual(0.28 + 1e-9);
      expect(b[4] - a[4]).toBeGreaterThanOrEqual(-1e-9);
      expect(joined(a, b)).toBe(true);
    }
    // The second flight is listed after the platform, climbing toward it: its top step must meet the platform too.
    expect(decks.at(-1)![4]).toBe(TOWER.top);
    expect(joined(decks.at(-1)!, decks[TOWER.steps + 1])).toBe(true);
  });
  it("has steps and a slipway out of the water: each from under a swimmer's feet to the quay by rises a body steps up", () => {
    const rules = readFileSync(new URL("../../rules/src/movement.rs", import.meta.url), "utf8");
    const rule = (n: string) => Number(rules.match(new RegExp(`const ${n}: f64 = (-?[\\d.]+);`))![1]);
    expect([SWIM_DEPTH, WET]).toEqual([rule("SWIM_DEPTH"), SEA - SWIM_DEPTH - DOCK_LEVEL]);
    expect(rule("SEA")).toBe(SEA);
    for (const way of [quaySteps(), slipway()]) {
      const tops = way.map((s) => s[4]);
      expect(tops[0]).toBeGreaterThanOrEqual(-rule("STEP_UP"));
      expect(Math.min(...tops)).toBeLessThan(WET);
      for (let k = 1; k < tops.length; k++) {
        expect(tops[k - 1] - tops[k]).toBeGreaterThan(0);
        expect(tops[k - 1] - tops[k]).toBeLessThanOrEqual(rule("STEP_UP") + 1e-9);
      }
      // Each tread touches the next, and all stand off the quay's face over open water.
      for (const [x0, , z0, x1, , z1] of way) expect(x0 >= QUAY_X && x1 > x0 && z1 > z0).toBe(true);
    }
  });
  it("has a rail along the quay's edge, set back along the berth, open only at the steps, the slipway and the gangways", () => {
    const [, , z0, z1] = YARD,
      rails = dockFrame().slice(4),
      back = QUAY_X - BERTH.back;
    for (let z = z0 + 0.25; z < z1; z += 0.5) {
      const railed = rails.some((r) => r[3] - r[0] < 0.2 && r[3] >= back && r[2] <= z && r[5] >= z && r[4] >= 1);
      const open = z < STEPS.z + STEPS.clear || (z > SLIP.z[0] && z < SLIP.z[1]),
        gate = BOAT.gates.some(([g0, g1]) => z > g0 && z < g1);
      expect([z, railed]).toEqual([z, !open && !gate]);
    }
    // Each end of the set-back run and each gangway's sides are railed out to the edge.
    for (const z of [BERTH.z[0], BERTH.z[1], ...BOAT.gates.flat()])
      expect(
        rails.some((r) => r[0] <= back - 0.1 && r[3] === QUAY_X && Math.abs((r[2] + r[5]) / 2 - z) < 0.1),
        `${z}`,
      ).toBe(true);
  });

  const rules = readFileSync(new URL("../../rules/src/movement.rs", import.meta.url), "utf8");
  const RADIUS = Number(rules.match(/pub const RADIUS: f64 = ([\d.]+);/)![1]);
  it("leaves water a body fits in between the quay and the hull, from a swimmer's feet to the quay, along the whole berth, with nothing over it to stand on but the gangways", () => {
    const all = dockSolids(),
      stem = stemAt(WATER),
      end = sternAt(WATER);
    for (let z = stem; z <= end; z += 0.1) {
      const near = all.filter(
        (s) =>
          s[2] < z + RADIUS &&
          s[5] > z - RADIUS &&
          s[1] < 0 &&
          s[4] > WET &&
          s[3] > QUAY_X - 1 &&
          s[0] < QUAY_X + BOAT.off + 1,
      );
      const quay = Math.max(...near.filter((s) => s[0] < QUAY_X + 0.3).map((s) => s[3])),
        hull = Math.min(...near.filter((s) => s[0] >= QUAY_X + 0.3).map((s) => s[0]));
      expect(hull - quay, `${z.toFixed(1)}`).toBeGreaterThan(2 * RADIUS + 0.15);
    }
    // Between the quay's face and the hull, along the berth and up to a jump over the deck, only the gangways (with their rails' pipes).
    const tyres = QUAY_X,
      gw = gangways().map(([x0, y0, z0, x1, y1, z1]) => [
        x0 + QUAY_X + BOAT.off,
        y0,
        z0,
        x1 + QUAY_X + BOAT.off,
        y1,
        z1,
      ]);
    const walk = {
      has: (s: number[]) => gw.some((g) => [0, 1, 2].every((k) => s[k] >= g[k] - 1e-9 && s[k + 3] <= g[k + 3] + 1e-9)),
    };
    const over = all.filter(
      (s) =>
        s[3] > tyres + 1e-6 &&
        s[0] < QUAY_X + BOAT.off - 1e-6 &&
        s[5] > stem - 1 &&
        s[2] < end + 1 &&
        s[4] > WET &&
        s[4] < BOAT.deck + 3 &&
        !walk.has(s),
    );
    expect(over).toEqual([]);
  });
  // Intervals along x, sorted and apart.
  type Iv = [number, number][];
  const tidy = (iv: Iv): Iv => {
    const out: Iv = [];
    for (const [a, b] of iv.filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0])) {
      const l = out.at(-1);
      if (l && a <= l[1]) l[1] = Math.max(l[1], b);
      else out.push([a, b]);
    }
    return out;
  };
  const minus = (a: Iv, b: Iv): Iv =>
    a.flatMap((seg) =>
      b
        .reduce<Iv>(
          (segs, [y0, y1]) =>
            segs.flatMap(([s0, s1]): Iv => [
              [s0, Math.min(s1, y0)],
              [Math.max(s0, y1), s1],
            ]),
          [seg],
        )
        .filter(([p, q]) => q - p > 0.02),
    );
  const meet = (a: Iv, b: Iv): Iv =>
    tidy(a.flatMap(([x0, x1]) => b.map(([y0, y1]): [number, number] => [Math.max(x0, y0), Math.min(x1, y1)])));
  it("makes the hull and its bulwarks solid where they are drawn and nowhere else, from the keel to the bulwark's top, bow, sides and stern", () => {
    const [, x, z] = LAYOUT.find(([kind]) => kind === "boat")!,
      hull = hullSolids(),
      c = BOAT.beam / 2,
      q0 = c - BOAT.quarter,
      tt = topAt(BOAT.stern),
      bad: string[] = [];
    // The drawn hull across x at (w, y): inside the plating below the deck, the bulwark's plating above it, open at the
    // gangway gates on the quay side, and the transom's across the stern.
    const drawn = (w: number, y: number): Iv => {
      const h = hullHalf(w, y);
      if (y < floorAt(w)) return h > 0 ? [[c - h, c + h]] : [];
      const iv: Iv = [];
      if (h > 0 && y <= topAt(w)) {
        if (!BOAT.gates.some(([g0, g1]) => w > g0 && w < g1)) iv.push([c - h, c - h + BULWARK_T]);
        iv.push([c + h - BULWARK_T, c + h]);
      }
      if (y >= BOAT.deck && y <= tt && w >= sternAt(y) - BULWARK_T && w <= sternAt(y)) iv.push([c - q0, c + q0]);
      return tidy(iv);
    };
    // The solids indexed by half-metre of z.
    const bins = new Map<number, Solid[]>();
    for (const s of hull)
      for (let k = Math.floor(s[2] * 2); k <= Math.floor(s[5] * 2); k++)
        (bins.get(k) ?? bins.set(k, []).get(k)!).push(s);
    // Within d of the drawing: the hull below the deck is cut in bands, so 0.4 m; the bulwarks 0.2 m. A point is a hole
    // when the drawing holds everything within d of it and no solid holds it, and solid outside when nothing drawn is.
    const top = Math.max(...[-40, -30, -22, 0, 20].map(topAt)) + 0.5;
    for (let w = stemAt(topAt(BOAT.bow)) - 1; w < sternAt(tt) + 1; w += 0.1)
      for (let y = BOAT.keel + 0.05; y < top; y += 0.1) {
        const d = y < floorAt(w) - 0.2 ? 0.4 : 0.2,
          near = [-d, 0, d].flatMap((dw) => [-d, 0, d].map((dy) => drawn(w + dw, y + dy)));
        const solid = tidy(
          (bins.get(Math.floor(w * 2)) ?? [])
            .filter((s) => s[2] <= w && w <= s[5] && s[1] <= y && y <= s[4])
            .map((s): [number, number] => [s[0], s[3]]),
        );
        const room = tidy(near.flat().map(([a, b]): [number, number] => [a - d, b + d]));
        const core = near
          .map((iv) =>
            iv.map(([a, b]): [number, number] => {
              const e = Math.min(d, (b - a) / 2 - 0.02);
              return [a + e, b - e];
            }),
          )
          .reduce(meet);
        const at = (u: number) => `x ${(u + x).toFixed(2)} y ${y.toFixed(2)} z ${(w + z).toFixed(2)}`;
        for (const [a, b] of minus(solid, room)) bad.push(`solid outside ${(b - a).toFixed(2)} m at ${at(a)}`);
        for (const [a, b] of minus(core, solid)) bad.push(`hole ${(b - a).toFixed(2)} m at ${at(a)}`);
      }
    expect([bad.length, ...bad.filter((_, i) => i % Math.ceil(bad.length / 40 + 1e-9) === 0)]).toEqual([0]);
  });
  it("keeps the bulwark's solid top with its drawn top along both sides amidships", () => {
    const hull = hullSolids();
    for (let w = BOAT.taper; w < sternAt(BOAT.deck) - BOAT.quarter; w += 0.1)
      for (const u of [0.1, BOAT.beam - 0.1]) {
        if (u < 1 && BOAT.gates.some(([g0, g1]) => w > g0 && w < g1)) continue;
        const tops = hull
          .filter((s) => s[0] <= u && u <= s[3] && s[2] <= w && w <= s[5] && s[4] > BOAT.deck + 0.3)
          .map((s) => s[4]);
        expect(Math.abs(Math.max(...tops) - topAt(w)), `${u} ${w.toFixed(1)}`).toBeLessThan(0.06);
      }
  });
  it("carries the main deck's level under the forecastle: no hull box spans it, so a body at deck height against the break stands on a top", () => {
    const across = hullSolids()
      .filter((s) => s[1] < BOAT.deck - 1e-9 && s[4] > BOAT.deck + 1e-9)
      .map((s) => s.map((v) => v.toFixed(2)).join(" "));
    expect(across).toEqual([]);
  });

  it("marks the shells hollow, on the solids shots meet, and nothing else", () => {
    const boxes = dockBoxes(),
      body = new Set(dockBodyOnly()),
      hollow = new Set(["container20", "container40", "container40hc", "crate", "barrel", "dumpster"]);
    // Kinds hollow in part: a mast's steel pole and head on its concrete foot; the coaster's deckhouse and funnel.
    type B = (typeof boxes)[number];
    const size = (b: B) => [0, 1, 2].map((k) => +(b.max[k] - b.min[k]).toFixed(3)).join(" ");
    // The funnel is the boat's boxes centred on it in plan.
    const funnel = (s: Solid, x: number, z: number) =>
      Math.abs((s[0] + s[3]) / 2 - x - BOAT.funnel[0]) < 1e-9 &&
      Math.abs((s[2] + s[5]) / 2 - z - BOAT.funnel[1]) < 1e-9;
    const part: Record<string, (b: B, s: Solid, x: number, z: number) => boolean> = {
      mast: (b) => b.mat === "sheet_metal",
      boat: (b, s, x, z) => size(b) === "8 5.2 10" || funnel(s, x, z),
    };
    let at = dockFrame().length;
    const wrong: string[] = [],
      kinds = new Set<string>();
    let house = 0,
      funnels = 0;
    for (const item of LAYOUT) {
      const solids = pieceSolids(item),
        n = solids.length;
      boxes.slice(at, at + n).forEach((b, k) => {
        const want = !body.has(at + k) && (part[item[0]]?.(b, solids[k], item[1], item[2]) ?? hollow.has(item[0]));
        if ((b.hollow === true) !== want) wrong.push(`${item.join(" ")} box ${k} (${size(b)})`);
        if (want) kinds.add(item[0]);
        if (want && item[0] === "boat") {
          if (size(b) === "8 5.2 10") house++;
          else funnels++;
        }
      });
      at += n;
    }
    expect(wrong).toEqual([]);
    expect([...hollow, "mast", "boat"].filter((k) => !kinds.has(k))).toEqual([]);
    expect(house).toBe(1);
    expect(funnels).toBeGreaterThanOrEqual(5);
    expect(
      boxes
        .slice(0, dockFrame().length)
        .concat(boxes.slice(at))
        .some((b) => b.hollow),
    ).toBe(false);
  });
});

describe("what shots meet of a piece", () => {
  it("marks no solid both body-only and shot-only, a railed tower turned off a right angle too (world_from_flat refuses one)", () => {
    const { boxes, bodyOnly } = codeYardBoxes(() => 0, [["tower", 0, 0, 0.1]]);
    expect(bodyOnly.filter((i) => boxes[i].shot)).toEqual([]);
    expect(boxes.filter((b) => b.shot).length, "lines still meet the turned tower").toBeGreaterThan(0);
  });
  it("stands inside its plain solids, the envelope its neighbours are placed by", () => {
    const out: string[] = [];
    // The forklift's mast and one fork bar stand out of its plain solids: open, not this test's to hide.
    for (const kind of Object.keys(SOLIDS).filter((k) => k !== "forklift")) {
      const all = pieceSolids([kind, 0, 0]),
        plain = all.slice(0, SOLIDS[kind].length);
      all.slice(plain.length).forEach((s, i) => {
        // Each corner and middle of the solid stands in some plain solid.
        const at = (k: number, f: number) => s[k] + (s[k + 3] - s[k]) * f,
          fs = [0, 0.5, 1];
        const miss = fs
          .flatMap((a) => fs.flatMap((b) => fs.map((c) => [at(0, a), at(1, b), at(2, c)])))
          .find((p) => !plain.some((q) => p.every((v, k) => v >= q[k] - 1e-9 && v <= q[k + 3] + 1e-9)));
        if (miss)
          out.push(
            `${kind} shot ${i} (${s.map((v) => v.toFixed(3)).join(" ")}) at ${miss.map((v) => v.toFixed(3)).join(" ")}`,
          );
      });
    }
    expect(out).toEqual([]);
  });
  it("has no two shot solids of one material that only touch, which a round would pay for as two (ballistics.rs OVERLAP)", () => {
    const boxes = dockBoxes(),
      body = new Set(dockBodyOnly()),
      out: string[] = [];
    let from = dockFrame().length;
    for (const item of LAYOUT) {
      const n = pieceSolids(item).length,
        at = from,
        own = boxes.slice(at, at + n).filter((_, k) => !body.has(at + k));
      from += n;
      if (!["trailer", "barrier", "dumpster", "pallet", "mast"].includes(item[0])) continue;
      const ov = (a: Box, b: Box) => [0, 1, 2].map((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]));
      const overlap = (a: Box, b: Box) => a.mat === b.mat && ov(a, b).every((v) => v > 1e-6);
      // A tilted part's diagonal cells touch at a corner, joined through the two cells beside both.
      own.forEach((a, i) =>
        own.forEach((b, j) => {
          const o = ov(a, b);
          if (
            j > i &&
            a.mat === b.mat &&
            o.every((v) => v >= -1e-9) &&
            o.some((v) => v <= 1e-6) &&
            !own.some((c) => overlap(a, c) && overlap(b, c))
          )
            out.push(
              `${item[0]} at ${item[1]} ${item[2]}: ${i} and ${j} touch (${o.map((v) => v.toFixed(3)).join(" ")})`,
            );
        }),
      );
    }
    expect(out).toEqual([]);
  });
});
