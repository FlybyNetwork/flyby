// The dock: a walled container yard on a quay at the head of the east bay, with a warehouse, two stair towers and a
// coaster moored alongside. Its layout, and every solid of it as boxes for the rules. Drawn by src/play/dockYard.ts.
// Its own metres: x east toward the sea, z south, y up from the quay's level, around DOCK_AT.
import * as fm from "./fmath.ts";
import { DOCK_LEVEL, DOCK_PAD, SEA, SWIM_DEPTH } from "./island.ts";
import type { Box } from "./types.ts";
import type { Material } from "./material.ts";

export const DOCK_AT: [number, number] = [576, 140];
/** A quarter turn. */
export const Q = Math.PI / 2;

/** min x, min y, min z, max x, max y, max z in a piece's own frame, y from its base. */
export type Solid = [number, number, number, number, number, number];
/** A placed piece: kind, x, z, turn about y, height of its base over the quay, paint. Solids turn by quarter turns
 *  exactly; a small prop set at another angle takes the box around it for bodies, and cells that fit it for shots. */
export type Item = [kind: string, x: number, z: number, turn?: number, lift?: number, colour?: string];
/** Each paint an Item names, as 0xRRGGBB: the yard draws it. */
export const PAINT: Record<string, number> = {
  red: 8200729,
  blue: 2047846,
  green: 2906692,
  yellow: 12159516,
  orange: 11751962,
  white: 12172214,
  grey: 5922920,
  teal: 2055523,
};

/** The quay's east edge, the top of the perimeter wall, and the wall's thickness. */
export const QUAY_X = 60.3,
  WALL_H = 3.2,
  WALL_T = 0.3;
/** The yard inside its wall (min x, max x, min z, max z). */
export const YARD: readonly [number, number, number, number] = [
  DOCK_PAD[0] - DOCK_AT[0] + 1.5,
  QUAY_X,
  DOCK_PAD[2] - DOCK_AT[1] + 1.5,
  DOCK_PAD[3] - DOCK_AT[1] - 1.5,
];
/** Whether a world point is over the dock's concrete: the level pad, or the quay past it, whose top stays level while the
 *  land under it falls away (a height test alone takes the quay's first metre for bare land). */
export const paved = (x: number, z: number): boolean =>
  x >= DOCK_PAD[0] &&
  z >= DOCK_PAD[2] &&
  z <= DOCK_PAD[3] &&
  (x <= DOCK_PAD[1] ||
    (x <= DOCK_AT[0] + QUAY_X && z >= DOCK_AT[1] + YARD[2] - WALL_T && z <= DOCK_AT[1] + YARD[3] + WALL_T));

const box = (l: number, h: number, w: number): Solid => [-l / 2, 0, -w / 2, l / 2, h, w / 2];
/** How far a solid may stand off what is drawn. */
const AIR = 0.05;
/** A round's cross-section as rectangles about its centre, [half-width, half-height] each: together they cover the
 *  circle, and no corner stands more than `pad` outside it (each corner on the circle `pad` beyond, each inner corner on or outside the circle). */
const rounds = (r: number, pad = 0.02): [number, number][] => {
  const e = r + pad,
    q = (r * r) / (e * e),
    out: [number, number][] = [];
  for (let s = 1 - q; ; s += 1 - q) {
    const t = Math.min(s, q);
    out.push([e * Math.sqrt(1 - t), e * Math.sqrt(t)]);
    if (t >= q) return out;
  }
};
/** An upright round of radius r from y0 to y1, and a disc on its edge (axis along z) of radius r about height c from z0 to z1. */
const post = (r: number, y0: number, y1: number): Solid[] => rounds(r).map(([a, b]) => [-a, y0, -b, a, y1, b]);
const disc = (r: number, c: number, z0: number, z1: number): Solid[] =>
  rounds(r).map(([a, b]) => [-a, c - b, z0, a, c + b, z1]);
/** What each solid is made of, set where it is made and carried by `placed` to dockBoxes, which refuses a solid without. */
const MADE = new WeakMap<Solid, Material>();
const made = (m: Material, ...solids: Solid[]): Solid[] => {
  for (const s of solids) MADE.set(s, m);
  return solids;
};
/** Solids of hollow things, a shot crossing only their near and far skin; solids only bodies meet (dockBodyOnly); solids
 *  only lines meet, inside a body-only one that stands for them or out of a body's way (Box.shot). */
const SHELL = new WeakSet<Solid>(),
  BODY = new WeakSet<Solid>(),
  LINE = new WeakSet<Solid>();
const shell = (...solids: Solid[]): Solid[] => {
  for (const s of solids) SHELL.add(s);
  return solids;
};
/** A railing as dockYard's rail draws it, posts with a top and a middle pipe: bodies meet the whole of it, shots only
 *  the two pipes, the air between them and the posts' few centimetres in each 1.2 m left open. `base` is its drawn foot. */
const PIPE = 0.044;
const railing = (rails: Solid[], base?: number): Solid[] =>
  rails.flatMap((r): Solid[] => {
    const [x0, y0, z0, x1, y1, z1] = r,
      mid = ((base ?? y0) + y1) / 2;
    const pipes: Solid[] = [
      [x0, y1 - PIPE, z0, x1, y1, z1],
      [x0, mid - PIPE, z0, x1, mid, z1],
    ];
    BODY.add(r);
    for (const p of pipes) LINE.add(p);
    return [r, ...pipes];
  });
/** A stair as dockYard draws it, open treads on two square stringers: bodies meet the solid `steps` (lowest first, along
 *  `axis`), shots a slab for each tread, held in from the flight's low and high side by `inset`, and each stringer as
 *  cells about its middle line from `a` to `b` (metres along the axis, then up), covering it and at most AIR past it. */
const TREAD = 0.04,
  STRINGER = 0.1;
const stair = (
  steps: Solid[],
  axis: 0 | 2,
  [low, high]: [number, number],
  a: [number, number],
  b: [number, number],
): Solid[] => {
  const across = axis === 0 ? 2 : 0,
    foot = steps[0][1],
    s0 = steps[0][across],
    s1 = steps[0][across + 3],
    open: Solid[] = [];
  const put = (a0: number, a1: number, c0: number, c1: number, y0: number, y1: number) =>
    open.push(axis === 0 ? [a0, y0, c0, a1, y1, c1] : [c0, y0, a0, c1, y1, a1]);
  for (const s of steps) {
    BODY.add(s);
    put(s[axis], s[axis + 3], s0 + low, s1 - high, s[4] - TREAD, s[4]);
  }
  const n = 4 * steps.length,
    cell = (b[0] - a[0]) / n,
    slope = (b[1] - a[1]) / (b[0] - a[0]);
  // A cell reaches a little into the next, so a shot along the stringer meets one solid.
  const tall = (STRINGER / 2) * fm.hypot(1, slope) + Math.abs(slope * cell) / 2,
    long = Math.abs(cell) / 2 + 0.005;
  for (const c of [s0 + 0.03, s1 - 0.03])
    for (let k = 0; k < n; k++) {
      const m = a[0] + cell * (k + 0.5),
        y = a[1] + slope * (m - a[0]);
      put(m - long, m + long, c - STRINGER / 2, c + STRINGER / 2, Math.max(foot, y - tall), y + tall);
    }
  for (const s of open) LINE.add(s);
  return [...steps, ...open];
};

// The warehouse (28 x 17 m, eaves 7 m): walls with a roller door in the front (+z), a loading door in the back and an
// opening in the -x gable, under a gabled roof.
export const SHED = {
  x: 14,
  z: 8.5,
  eave: 7,
  ridge: 9.5,
  t: 0.3,
  door: 2.6,
  front: [-3, 3],
  back: [5, 9],
  gable: [-2.5, 2.5],
} as const;
/** A board or beam lying along both slopes of the warehouses' roof from the ridge to z `end`, as cells no more than AIR
 *  over or under it: only lines meet them, as a body on the roof would catch on their steps. `mid` is its middle's
 *  height over the ridge, `tall` its depth square to the slope. A cell is two thirds of a gable's course long and they
 *  start together at the eaves, so where a barge board's cell stands high the course behind it closes the slit. */
const sloped = (x0: number, x1: number, end: number, mid: number, tall: number): Solid[] => {
  const slope = (SHED.ridge - SHED.eave) / SHED.z,
    cell = SHED.z / 25,
    half = (tall / 2) * fm.hypot(1, slope),
    out: Solid[] = [];
  for (let k = 0; k * cell < end; k++) {
    const a = k * cell,
      b = Math.min(end, a + cell),
      y = mid - (slope * (a + b)) / 2;
    out.push([x0, y - half, a, x1, y + half, b], [x0, y - half, -b, x1, y + half, -a]);
  }
  for (const s of out) LINE.add(s);
  return out;
};
/** The warehouses' gabled roof as drawn: steps no more than AIR over and under its sheets, gable ends in courses under
 *  them, the barge boards over those, the frames' rafters and the ridge's cap. */
const shedRoof = (): Solid[] => {
  // The sheets' top: 9.714 over the ridge, falling 2.5 in 8.5 to their edge 9 m out; barge boards 14.4 m out. The sheets
  // are 4 cm thick, square to their slope.
  const { eave, ridge } = SHED,
    slope = (ridge - eave) / SHED.z,
    top = (z: number) => 9.714 - slope * z,
    edge = 9.006,
    rx = 14.43,
    thick = 0.04 * fm.hypot(1, slope),
    out: Solid[] = [];
  for (const s of [-1, 1]) {
    const span = (a: number, b: number): [number, number] => (s > 0 ? [a, b] : [-b, -a]),
      [x0, x1] = span(14.13, 14.19);
    for (let y: number = eave; y < ridge; y += 0.15) {
      const h = Math.min(8.69, (ridge - y) / slope);
      out.push([x0, y, -h, x1, Math.min(y + 0.15, ridge), h]);
    }
    const n = Math.ceil((edge * slope) / AIR);
    for (let k = 0; k < n; k++) {
      const [a, b] = [(edge * k) / n, (edge * (k + 1)) / n],
        [z0, z1] = span(a, b);
      out.push([-rx, top(b) - thick, z0, rx, top(a), z1]);
    }
  }
  out.push([-14.4, 9.66, -0.3, 14.4, 9.74, 0.3]);
  const over = (y: number, z: number) => (eave + ridge) / 2 + y + slope * z;
  for (const x of [-14.4, 14.4])
    out.push(...sloped(x - 0.025, x + 0.025, SHED.z + 0.5, over(0.05, (SHED.z + 0.5) / 2), 0.25));
  for (let i = 0; i <= 5; i++) {
    const x = -13.85 + i * 5.54;
    out.push(...sloped(x - 0.125, x + 0.125, SHED.z - 0.15, over(-0.3, (SHED.z - 0.15) / 2), 0.45));
  }
  return out;
};
/** What stands off the warehouses' walls: the gutters, a downpipe at each corner, and the roller door's drum on `roller`.
 *  Only lines meet a gutter: it would knock down a body climbing onto the eaves. */
const shedFittings = (roller: number): Solid[] => {
  const out: Solid[] = [[-3.2, roller, 8.65, 3.2, roller + 0.7, 9.35]];
  for (const z of [-1, 1]) {
    const gutter: Solid = [-14.4, 6.87, z * 9.15 - 0.08, 14.4, 7.03, z * 9.15 + 0.08];
    LINE.add(gutter);
    out.push(
      gutter,
      ...[-14.2, 14.2].map((x): Solid => [x - 0.05, 0, z * 9.1 - 0.05, x + 0.05, SHED.eave, z * 9.1 + 0.05]),
    );
  }
  return out;
};
const shedSolids = (): Solid[] => {
  const { x: X, z: Z, eave, t, door, front, back, gable } = SHED,
    out: Solid[] = [];
  // Each wall's outer face is the cladding's, 0.2 m outside the frame's line.
  const wallX = (z0: number, gap: readonly [number, number]) =>
    out.push(
      [-X - 0.2, 0, z0, gap[0], eave, z0 + t],
      [gap[1], 0, z0, X + 0.2, eave, z0 + t],
      [gap[0], door, z0, gap[1], eave, z0 + t],
    );
  wallX(Z + 0.2 - t, front);
  wallX(-Z - 0.2, back);
  out.push([X + 0.2 - t, 0, -Z, X + 0.2, eave, Z]);
  out.push(
    [-X - 0.2, 0, -Z, -X - 0.2 + t, eave, gable[0]],
    [-X - 0.2, 0, gable[1], -X - 0.2 + t, eave, Z],
    [-X - 0.2, door, gable[0], -X - 0.2 + t, eave, gable[1]],
  );
  // The roller door's guides stand out from the front wall.
  for (const x of [front[0] - 0.05, front[1] + 0.05]) out.push([x - 0.06, 0, Z + 0.16, x + 0.06, 5, Z + 0.34]);
  // The portal frames' columns stand in from the walls: none in the back's doorway, over the roller's drum in the front's.
  for (let i = 0; i <= 5; i++) {
    const x = -X + 0.15 + (i * (2 * X - 0.3)) / 5,
      within = ([a, b]: readonly [number, number]) => x > a - 0.2 && x < b + 0.2;
    if (!within(back)) out.push([x - 0.15, 0, -Z, x + 0.15, eave, -Z + 0.3]);
    out.push([x - 0.15, within(front) ? 5 : 0, Z - 0.3, x + 0.15, eave, Z]);
  }
  // The jambs and lintels round the loading door and the gable's opening, outside the way through.
  const frame = ([a, b]: readonly [number, number], put: (u0: number, y0: number, u1: number, y1: number) => Solid) =>
    out.push(put(a - 0.16, 0, a, door), put(b, 0, b + 0.16, door), put(a - 0.16, door, b + 0.16, door + 0.16));
  frame(back, (u0, y0, u1, y1) => [u0, y0, -Z - 0.02, u1, y1, -Z + 0.32]);
  frame(gable, (u0, y0, u1, y1) => [-X - 0.02, y0, u0, -X + 0.32, y1, u1]);
  return made("sheet_metal", ...out, ...shedFittings(5), ...shedRoof());
};

// A stair tower: a flight of twelve steps up to a landing beside a railed, roofed platform 3 m up, and a second flight
// down the platform's other side, so it is taken from two ways.
export const TOWER = { rise: 0.25, tread: 0.3, steps: 12, width: 1.2, top: 3, rail: 1.05, roof: 5.4 } as const;
/** The tower's steps and decks, each a slab whose top is walked on. */
export const towerDecks = (): Solid[] => {
  const { rise, tread, steps, width, top } = TOWER,
    out: Solid[] = [],
    run = tread * steps;
  for (let k = 0; k < steps; k++)
    out.push([-2.4, rise * k, -2.4 + tread * k, -2.4 + width, rise * (k + 1), -2.4 + tread * (k + 1)]);
  out.push([-2.4, top - 0.15, 1.2, 0, top, 2.4], [0, top - 0.15, -2.4, 2.4, top, 2.4]);
  for (let k = 0; k < steps; k++)
    out.push([0, rise * k, -2.4 - run + tread * k, width, rise * (k + 1), -2.4 - run + tread * (k + 1)]);
  return out;
};
/** The platform's rails and the landing's, open at the head of each flight. */
export const towerRails = (): Solid[] => {
  const { top, rail, width } = TOWER,
    r = 0.06,
    y = top + rail;
  return [
    [2.4 - r, top, -2.4, 2.4, y, 2.4],
    [width, top, -2.4, 2.4, y, -2.4 + r],
    [-2.4, top, 2.4 - r, 2.4, y, 2.4],
    [0, top, -2.4, r, y, 1.2],
    [-2.4, top, 1.2, -2.4 + r, y, 2.4],
    [-width, top, 1.2, 0, y, 1.2 + r],
  ];
};
/** Each leg's place and the height it stands to. */
export const TOWER_LEGS: [number, number, number][] = [
  [2.3, 2.3, TOWER.roof],
  [2.3, -2.3, TOWER.roof],
  [-2.3, 2.3, TOWER.roof],
  [1.3, -2.3, TOWER.roof],
];
const towerStair = (steps: Solid[]): Solid[] =>
  stair(steps, 2, [0, 0], [steps[0][2], -0.1], [steps[steps.length - 1][5], TOWER.top - 0.1]);
const towerSolids = (): Solid[] => {
  const decks = towerDecks(),
    n = TOWER.steps;
  return made(
    "sheet_metal",
    ...towerStair(decks.slice(0, n)),
    ...decks.slice(n, -n),
    ...towerStair(decks.slice(-n)),
    ...railing(towerRails()),
    ...TOWER_LEGS.map(([x, z, h]): Solid => [x - 0.1, 0, z - 0.1, x + 0.1, h, z + 0.1]),
    [-2.5, TOWER.roof, -2.5, 2.5, TOWER.roof + 0.1, 2.5],
  );
};

// The coaster, bow to the north (-z), its own x from the quay side, lying `off` out from the quay's face with water
// between: a deck half a metre over the quay, a raised forecastle with a stair up its break, bulwarks with two gangway
// gates on the quay side, two hatches, the house aft with a stair up its fore face to the roof. The stem rakes forward
// and the bow flares as they rise; the bulwark's top sheers up toward both ends. The transom rakes aft from a counter
// over the water, under which the run sweeps forward and down to the keel, all over rounded quarters.
export const BOAT = {
  beam: 11,
  bow: -30,
  stern: 20,
  deck: 0.5,
  bulwark: 1.2,
  keel: -5,
  taper: -20,
  off: 1.5,
  rake: 3.5,
  transom: 1,
  quarter: 2.2,
  sheer: [0.9, 0.45],
  counter: 0.7,
  run: 3,
  fenders: [-17, -11.5, 0.5, 6.5],
  fc: { z: -22, rise: 2, stair: 1.2 },
  gates: [
    [-16.4, -14.8],
    [-6.2, -4.6],
    [11.8, 13.4],
  ],
  hatches: [
    [-18.5, -11.5],
    [-3, 4],
  ],
  hatch: [1.8, 9.2, 1.1],
  house: [1.5, 9.5, 8, 18, 5.2],
  stair: [6.7, 8, 21],
  funnel: [5.5, 15.6],
  post: 7.5,
  windlass: -25.5,
  bitts: [-18.5, 18.5],
  foremast: [-27.6, 9],
  mainmast: [5.5, 11, 6],
} as const;
/** The stretches from a to b either side of the gangway gates. */
export const gateRuns = (a: number, b: number): [number, number][] =>
  [a, ...BOAT.gates.flat(), b].flatMap((v, i, all): [number, number][] => (i % 2 ? [] : [[v, all[i + 1]]]));
/** The water's level in the dock's frame. */
export const WATER = SEA - DOCK_LEVEL;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t)),
  sq = (t: number) => t * t;
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** The half-width the hull keeps at z on deck, for the bow's taper. */
const boatHalf = (z: number): number => {
  const t = clamp01((z - BOAT.bow) / (BOAT.taper - BOAT.bow));
  return (BOAT.beam / 2) * (0.03 + 0.97 * fm.pow(fm.sin((t * Math.PI) / 2), 0.8));
};
/** How far up the hull y is: 0 at the keel, 1 at the main bulwark's top. */
const upOf = (y: number) => (y - BOAT.keel) / (BOAT.deck + BOAT.bulwark - BOAT.keel);
/** The stem's z at height y. */
export const stemAt = (y: number): number => BOAT.bow - BOAT.rake * upOf(y);
/** The transom's lower edge, over the water. */
export const COUNTER = WATER + BOAT.counter;
/** The stern's z at height y: the transom raked aft above the counter; under it the run, a quarter ellipse flat at the
 *  counter and upright at the keel, `run` forward of it. */
export const sternAt = (y: number): number => {
  const top = BOAT.deck + BOAT.bulwark,
    z = BOAT.stern - BOAT.transom;
  if (y >= COUNTER) return z + (BOAT.transom * (y - COUNTER)) / (top - COUNTER);
  const s = (y - BOAT.keel) / (COUNTER - BOAT.keel);
  return z - BOAT.run * Math.sqrt(Math.max(0, 1 - s * s));
};
/** Where the stern's rounding begins, at the keel. */
export const STERN_RUN = BOAT.stern - BOAT.transom - BOAT.run - BOAT.quarter;
/** The hull's half-width at z and height y, 0 past its ends. */
export const hullHalf = (z: number, y: number): number => {
  const e = sternAt(y),
    q = BOAT.quarter,
    c = BOAT.beam / 2;
  if (z < stemAt(y) - 1e-9 || z > e + 1e-9) return 0;
  const d = Math.max(0, z - (e - q));
  return Math.min(boatHalf(z + BOAT.rake * upOf(y)), c - q + Math.sqrt(Math.max(0, q * q - d * d)));
};
/** The z at height y of the station whose z at the deck is st: toward each end it follows the stem's or the transom's
 *  rake, so a row of stations runs the hull's whole length at its own height. */
export const stationZ = (st: number, y: number): number => {
  const s0 = stemAt(BOAT.deck),
    s1 = sternAt(BOAT.deck);
  return (
    st +
    (stemAt(y) - s0) * clamp01((BOAT.taper - st) / (BOAT.taper - s0)) +
    (sternAt(y) - s1) * clamp01((st - STERN_RUN) / (s1 - STERN_RUN))
  );
};
/** The deck walked on at z: the forecastle's ahead of its break, the main deck aft of it. */
export const floorAt = (z: number): number => BOAT.deck + (z < BOAT.fc.z ? BOAT.fc.rise : 0);
/** The bulwark's top at z: it sweeps up over the forecastle's break and a little toward the stern. */
export const topAt = (z: number): number =>
  BOAT.deck +
  BOAT.bulwark +
  BOAT.fc.rise * smooth(BOAT.fc.z + 1.5, BOAT.fc.z - 0.3, z) +
  BOAT.sheer[0] * sq(clamp01((z + 8) / (BOAT.bow + 8))) +
  BOAT.sheer[1] * sq(clamp01((z - 4) / (BOAT.stern - 4)));
/** The fenders the boat hangs over its quay side on lines from the bulwark: drawn only, so nothing stands over the gap. */
export const FENDER = { r: 0.17, low: -0.95, high: 0.15 } as const;
export const boatFenders = (): Solid[] =>
  BOAT.fenders.map((z): Solid => [-0.13 - 2 * FENDER.r, FENDER.low, z - FENDER.r, -0.13, FENDER.high, z + FENDER.r]);
export const boatStairs = (): Solid[] => {
  const [z0, z1, n] = BOAT.stair,
    [hx0, , , , hh] = BOAT.house,
    rise = hh / n,
    out: Solid[] = [];
  for (let k = 0; k < n; k++)
    out.push([hx0 + 0.3 * k, BOAT.deck + rise * k, z0, hx0 + 0.3 * (k + 1), BOAT.deck + rise * (k + 1), z1]);
  return out;
};
/** The stair up the forecastle's break on the centreline: treads of 0.25 m running aft from its face. */
export const fcStairs = (): Solid[] => {
  const { z, rise, stair } = BOAT.fc,
    c = BOAT.beam / 2,
    n = Math.round(rise / 0.25),
    out: Solid[] = [];
  for (let k = 0; k < n - 1; k++)
    out.push([
      c - stair / 2,
      BOAT.deck,
      z + 0.3 * (n - 2 - k),
      c + stair / 2,
      BOAT.deck + 0.25 * (k + 1),
      z + 0.3 * (n - 1 - k),
    ]);
  return out;
};
/** The forecastle's rail along its break, either side of the stair. */
export const fcRails = (): Solid[] => {
  const { z, stair } = BOAT.fc,
    c = BOAT.beam / 2,
    y = floorAt(z - 1),
    h = hullHalf(z - 0.05, y) - 0.2;
  return [
    [c - h, y, z - 0.06, c - stair / 2, y + 1.1, z],
    [c + stair / 2, y, z - 0.06, c + h, y + 1.1, z],
  ];
};
/** Each gangway: a tread on the quay, then a plate across the water to the gate on stringers under its rails. */
export const gangways = (): Solid[] =>
  BOAT.gates.flatMap(([g0, g1]): Solid[] => {
    const o = BOAT.off;
    return [
      [-o - 0.6, 0, g0 + 0.06, -o, 0.25, g1 - 0.06],
      [-o, BOAT.deck - 0.05, g0 + 0.06, 0, BOAT.deck, g1 - 0.06],
      [-o, 0.25, g0, 0, BOAT.deck + 1.1, g0 + 0.06],
      [-o, 0.25, g1 - 0.06, 0, BOAT.deck + 1.1, g1],
    ];
  });
/** The bulwark plating's thickness. */
export const BULWARK_T = 0.2;
/** How far a bulwark box may stray from the drawn plating before its cell is split, and its top from the drawn top. */
const FIT = 0.18,
  TOP_FIT = 0.05;
/** One side's bulwark from station a to b above `floor`, in the drawn plating's own terms (station along, share of the
 *  height up): each cell is split along the run where the top sheers or the side curves in plan, and up it where the
 *  bow flares, until its box keeps within FIT of the plating. Toward the bow's ends a strip under the deck closes the
 *  gap between the deck's banded edge and the wall. */
const bulwark = (side: number, a: number, b: number, floor: number, out: Solid[]): void => {
  const c = BOAT.beam / 2;
  const pt = (st: number, v: number, o: number): [number, number, number] => {
    const zd = stationZ(st, BOAT.deck),
      y = floor + v * (topAt(zd) - floor),
      z = stationZ(st, y);
    return [c + side * (hullHalf(z, y) + o), y, z];
  };
  const bbox = (ps: [number, number, number][]): Solid =>
    [0, 1, 2, 0, 1, 2].map((k, i) => (i < 3 ? Math.min : Math.max)(...ps.map((p) => p[k]))) as Solid;
  // Whether a point is within FIT of this side's drawn plating, looking FIT along and up from it.
  const near = ([x, y, z]: number[]) =>
    [-FIT, 0, FIT].some((dz) =>
      [-FIT, 0, FIT].some((dy) => {
        const w = z + dz,
          h = hullHalf(w, y + dy),
          lo = side < 0 ? c - h : c + h - BULWARK_T;
        return (
          h > 0 && y + dy >= floor - 1e-9 && y + dy <= topAt(w) + 1e-9 && x >= lo - FIT && x <= lo + BULWARK_T + FIT
        );
      }),
    );
  const vol = (s: Solid) => (s[3] - s[0]) * (s[4] - s[1]) * (s[5] - s[2]);
  const cell = (s0: number, s1: number, v0: number, v1: number): void => {
    const S = [s0, (s0 + s1) / 2, s1],
      V = [v0, (v0 + v1) / 2, v1];
    const grid = S.map((st) => V.map((v) => [pt(st, v, 0), pt(st, v, -BULWARK_T)])),
      box = bbox(grid.flat(2));
    const tops = grid.map((r) => r[2][0][1]),
      sheer = Math.max(...tops) - Math.min(...S.map((st) => pt(st, 1, 0)[1]));
    const fits =
      sheer <= TOP_FIT &&
      [0, 0.5, 1].every((i) =>
        [0, 0.5, 1].every((j) =>
          [0, 0.5, 1].every((k) =>
            near([box[0] + i * (box[3] - box[0]), box[1] + j * (box[4] - box[1]), box[2] + k * (box[5] - box[2])]),
          ),
        ),
      );
    if (fits || (s1 - s0 < 0.02 && v1 - v0 < 0.04)) {
      out.push(...made("sheet_metal", box));
      // The deck's top band in the half-metre slice at z: where it stops short of the wall's inner face, a strip.
      const deckHalf = (z: number) => {
        const o = z < BOAT.taper ? 0 : STERN_RUN,
          m = o + 0.5 * Math.floor((z - o) * 2) + 0.25;
        return hullHalf(m, floor - 0.125);
      };
      const reach = Math.min(deckHalf(box[2] + 1e-6), deckHalf(box[5] - 1e-6)),
        inner = side < 0 ? c - box[3] : box[0] - c;
      if (
        v0 === 0 &&
        (box[2] < BOAT.taper || box[5] > STERN_RUN) &&
        hullHalf((box[2] + box[5]) / 2, floor - 0.05) > 0 &&
        reach < inner + 0.01
      )
        out.push(
          ...made(
            "plate_metal",
            side < 0
              ? [box[0], floor - 0.3, box[2], box[3] + 0.4, floor, box[5]]
              : [box[0] - 0.4, floor - 0.3, box[2], box[3], floor, box[5]],
          ),
        );
      return;
    }
    // Split where the halves' boxes hold the least between them.
    const bySt = vol(bbox(grid.slice(0, 2).flat(2))) + vol(bbox(grid.slice(1).flat(2))),
      byV = vol(bbox(grid.flatMap((r) => r.slice(0, 2)).flat())) + vol(bbox(grid.flatMap((r) => r.slice(1)).flat()));
    if (((sheer > TOP_FIT || bySt <= byV) && s1 - s0 >= 0.02) || v1 - v0 < 0.04) {
      const m = (s0 + s1) / 2;
      cell(s0, m, v0, v1);
      cell(m, s1, v0, v1);
    } else {
      const m = (v0 + v1) / 2;
      cell(s0, s1, v0, m);
      cell(s0, s1, m, v1);
    }
  };
  cell(a, b, 0, 1);
};
/** The hull and its bulwarks: what the drawn plating encloses. */
export const hullSolids = (): Solid[] => {
  const { beam, deck, keel, taper, fc } = BOAT,
    out: Solid[] = [],
    c = beam / 2;
  // The hull's ends in half-metre slices, each in bands up to its deck, as wide as the hull at the band's middle and
  // cut at the stem's or the transom's rake. Under the forecastle a band ends at the main deck's level, so a body there
  // against the break stands on a top and does not slip off the main deck's edge into the forecastle.
  const bands = [
    keel,
    WATER - 1.2,
    WATER - 0.4,
    WATER + 0.4,
    COUNTER,
    WATER + 1.2,
    WATER + 1.8,
    WATER + 2.4,
    deck,
    WATER + 3.6,
    WATER + 4.2,
  ];
  const ends = (z0: number, z1: number, n: number) => {
    for (let k = 0; k < n; k++) {
      const a = z0 + ((z1 - z0) * k) / n,
        e = z0 + ((z1 - z0) * (k + 1)) / n,
        m = (a + e) / 2,
        floor = floorAt(m);
      const ys = [...bands.filter((y) => y < floor - 0.45), floor - 0.25, floor];
      for (let i = 0; i < ys.length - 1; i++) {
        const y = (ys[i] + ys[i + 1]) / 2,
          w = hullHalf(m, y);
        if (w > 0)
          out.push(
            ...made("plate_metal", [c - w, ys[i], Math.max(a, stemAt(y)), c + w, ys[i + 1], Math.min(e, sternAt(y))]),
          );
      }
    }
  };
  const bowFrom = Math.floor(stemAt(topAt(BOAT.bow)) * 2) / 2;
  ends(bowFrom, taper, Math.round((taper - bowFrom) * 2));
  ends(STERN_RUN, BOAT.stern + 0.5, Math.round((BOAT.stern + 0.5 - STERN_RUN) * 2));
  out.push(...made("plate_metal", [0, keel, taper, beam, deck, STERN_RUN]));
  // The bulwarks, the forecastle's ahead of its break; on the quay side broken at the gangway gates.
  const s0 = stemAt(deck),
    s1 = sternAt(deck);
  for (const [side, runs] of [
    [-1, gateRuns(s0, s1)],
    [1, [[s0, s1]]],
  ] as [number, number[][]][])
    for (const [a, b] of runs)
      for (const [m, n] of [
        [a, Math.min(b, fc.z)],
        [Math.max(a, fc.z), b],
      ])
        if (n > m + 0.01) bulwark(side, m, n, floorAt((m + n) / 2), out);
  // The transom's bulwark across the stern, in bands that follow its rake.
  const q = c - BOAT.quarter,
    top = topAt(BOAT.stern),
    nt = Math.ceil((sternAt(top) - sternAt(deck)) / FIT);
  for (let k = 0; k < nt; k++) {
    const y0 = deck + ((top - deck) * k) / nt,
      y1 = deck + ((top - deck) * (k + 1)) / nt;
    out.push(...made("sheet_metal", [c - q, y0, sternAt(y0) - BULWARK_T, c + q, y1, sternAt(y1)]));
  }
  return out;
};
const boatSolids = (): Solid[] => {
  const { beam, deck, hatches, hatch, house } = BOAT,
    out: Solid[] = [...hullSolids()],
    c = beam / 2;
  const fy = floorAt(BOAT.bow),
    fs = fcStairs(),
    st = boatStairs();
  out.push(
    ...made(
      "sheet_metal",
      ...stair(fs, 2, [0.05, 0.05], [fs[0][5], deck - 0.05], [BOAT.fc.z, fy - 0.05]),
      ...railing(fcRails()),
    ),
  );
  out.push(
    ...made("plate_metal", [
      c - 0.15,
      fy,
      BOAT.foremast[0] - 0.15,
      c + 0.15,
      deck + BOAT.foremast[1],
      BOAT.foremast[0] + 0.15,
    ]),
  );
  out.push(...made("plate_metal", [c - 0.95, fy, BOAT.windlass - 0.45, c + 0.95, fy + 0.9, BOAT.windlass + 0.45]));
  for (const bz of BOAT.bitts)
    out.push(...made("plate_metal", [0.75, floorAt(bz), bz - 0.45, 1.05, floorAt(bz) + 0.45, bz + 0.45]));
  for (const [z0, z1] of hatches) out.push(...made("plate_metal", [hatch[0], deck, z0, hatch[1], deck + hatch[2], z1]));
  out.push(
    ...made(
      "sheet_metal",
      ...shell([house[0], deck, house[2], house[1], deck + house[4], house[3]]),
      ...stair(st, 0, [0.05, 0], [st[0][0], deck - 0.1], [st[st.length - 1][3], deck + house[4] - 0.1]),
    ),
  );
  // The roof's rail on three sides; the stair comes up at the fourth.
  const r = 0.06,
    y = deck + house[4];
  out.push(
    ...made(
      "sheet_metal",
      ...railing([
        [house[0], y, house[3] - r, house[1], y + BOAT.bulwark, house[3]],
        [house[0], y, house[2], house[0] + r, y + BOAT.bulwark, house[3]],
        [house[1] - r, y, house[2], house[1], y + BOAT.bulwark, house[3]],
      ]),
    ),
  );
  // The funnel and the mast on the roof, and the derrick post between the hatches. The funnel narrows from 0.85 m at
  // the roof to 0.75 m at its top: a round in five steps, each as wide as the funnel at its foot and reaching a
  // centimetre into the one below, as the mast's pole is.
  const [fx, fz] = BOAT.funnel,
    n = 5;
  out.push(
    ...made(
      "sheet_metal",
      ...shell(
        ...Array.from({ length: n }, (_, k) =>
          post(0.85 - (0.1 * k) / n, y + (3 * k) / n - (k ? 0.01 : 0), y + (3 * (k + 1)) / n),
        )
          .flat()
          .map((s): Solid => [s[0] + fx, s[1], s[2] + fz, s[3] + fx, s[4], s[5] + fz]),
      ),
    ),
  );
  const [mx, mz, mh] = BOAT.mainmast;
  out.push(...made("plate_metal", [mx - 0.13, y, mz - 0.13, mx + 0.13, y + mh, mz + 0.13]));
  const pz = (hatches[0][1] + hatches[1][0]) / 2;
  out.push(...made("plate_metal", [beam / 2 - 0.3, deck, pz - 0.3, beam / 2 + 0.3, deck + BOAT.post, pz + 0.3]));
  // Each gangway's tread and plate, then its two rails, each over a stringer drawn solid up to the plate.
  out.push(
    ...made(
      "sheet_metal",
      ...gangways().flatMap((s, i): Solid[] =>
        i % 4 < 2 ? [s] : [...railing([s], BOAT.deck), [s[0], s[1], s[2], s[3], BOAT.deck, s[5]]],
      ),
    ),
  );
  return out;
};

// The quay crane, a ship-to-shore gantry with its boom raised as it stands between ships; its own x toward the sea.
// Four legs on bogies whose rails lie flush in the quay, portal beams a truck passes under, two girders carrying the
// machinery house on the back reach and the trolley, an A-frame stayed back to the girders' end, and the raised boom.
export const CRANE = {
  leg: 7,
  bogie: 1.4,
  girder: [26, 28.4, -17, 9],
  apex: [3, 41],
  hinge: [8.4, 28.4],
  tip: [11.1, 46.1],
} as const;
/** A straight member from a to b in the crane's x-y plane at z, w across: drawn as one beam, held as boxes 0.6 m a run. */
type Strut = { a: readonly [number, number]; b: readonly [number, number]; z: number; w: number };
export const craneStruts = (): Strut[] => {
  const { apex, hinge, tip, girder } = CRANE,
    out: Strut[] = [];
  for (const z of [-CRANE.leg, CRANE.leg])
    out.push(
      { a: [5, girder[1]], b: apex, z, w: 0.9 },
      { a: [-5, girder[1]], b: apex, z, w: 0.9 },
      { a: apex, b: [girder[2] + 0.5, girder[1]], z, w: 0.3 },
      { a: apex, b: tip, z, w: 0.3 },
      { a: hinge, b: tip, z, w: 1 },
      { a: [-6.45, 14.6], b: [-0.5, girder[0]], z, w: 0.5 },
      { a: [6.45, 14.6], b: [0.5, girder[0]], z, w: 0.5 },
    );
  return out;
};
const strutSolids = ({ a, b, z, w }: Strut): Solid[] => {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    len = Math.sqrt(dx * dx + dy * dy),
    n = Math.ceil(len / 0.6),
    hx = ((w / 2) * Math.abs(dy)) / len,
    hy = ((w / 2) * Math.abs(dx)) / len,
    out: Solid[] = [];
  for (let k = 0; k < n; k++) {
    const x0 = a[0] + (dx * k) / n,
      y0 = a[1] + (dy * k) / n,
      x1 = a[0] + (dx * (k + 1)) / n,
      y1 = a[1] + (dy * (k + 1)) / n;
    out.push([
      Math.min(x0, x1) - hx,
      Math.min(y0, y1) - hy,
      z - w / 2,
      Math.max(x0, x1) + hx,
      Math.max(y0, y1) + hy,
      z + w / 2,
    ]);
  }
  return out;
};
/** The crane's square-on parts: bogies, legs, beams, girders, the house, the trolley and its cab. */
export const craneBlocks = (): Solid[] => {
  const L = CRANE.leg,
    [g0, g1, gx0, gx1] = CRANE.girder,
    out: Solid[] = [];
  for (const x of [-L, L]) {
    for (const z of [-L, L])
      out.push(
        [x - 0.55, 0, z - 2.4, x + 0.55, CRANE.bogie, z + 2.4],
        [x - 0.55, CRANE.bogie, z - 0.55, x + 0.55, g0, z + 0.55],
      );
    out.push([x - 0.5, 13, -L + 0.55, x + 0.5, 14.6, L - 0.55], [x - 0.4, 19.6, -L + 0.55, x + 0.4, 20.4, L - 0.55]);
  }
  for (const z of [-L, L])
    out.push([-L + 0.55, 13, z - 0.5, L - 0.55, 14.6, z + 0.5], [gx0, g0, z - 0.6, gx1, g1, z + 0.6]);
  for (const x of [gx0 + 0.3, -8, 0, gx1 - 0.3]) out.push([x - 0.3, g0 + 0.6, -L + 0.6, x + 0.3, g1 - 0.6, L - 0.6]);
  out.push([gx0, g1, -L - 0.6, -7.5, g1 + 0.2, L + 0.6], [gx0 + 0.5, g1 + 0.2, -6.2, -8.2, g1 + 4, 6.2]);
  out.push([CRANE.apex[0] - 0.6, CRANE.apex[1] - 0.4, -L + 0.45, CRANE.apex[0] + 0.6, CRANE.apex[1] + 0.6, L - 0.45]);
  out.push([10.4, 45.4, -L + 0.5, 11.8, 46.7, L - 0.5], [9.3, 36.9, -L + 0.5, 10.2, 37.6, L - 0.5]);
  out.push([1.5, 25.4, -L + 0.6, 6.5, g0, L - 0.6], [2.8, 24.9, -6, 4.6, 25.4, 6], [5, 23.4, 3.6, 7.2, 25.4, 5.8]);
  return out;
};

// The smaller yard kinds, each to Saltline's size for it: a light mast, a counterbalance forklift (its own x toward
// the forks), a 40 ft flatbed trailer (deck 1.3 m up, a vault from the ground), a cable reel lying on its flanges and a
// mooring bollard.
export const MAST = { h: 14, head: 13.6 } as const;
export const TRAILER = { deck: 1.3, half: 6.2, axles: [-5.2, -4.35, -3.5], leg: 3.4 } as const;
const forkliftSolids = (): Solid[] => {
  const out: Solid[] = [
    [-1.55, 0, -0.6, 0.75, 1.2, 0.6],
    [0.75, 0, -0.5, 1.08, 2.3, 0.5],
    [1.08, 0, -0.42, 2.15, 0.12, -0.28],
    [1.08, 0, 0.28, 2.15, 0.12, 0.42],
    [-1.05, 2.05, -0.58, 0.72, 2.15, 0.58],
    [-0.75, 1.2, -0.3, -0.25, 1.75, 0.3],
    [0.05, 1.2, -0.18, 0.4, 1.86, 0.18],
  ];
  for (const x of [-1.05, 0.62]) for (const z of [-0.58, 0.48]) out.push([x, 1.2, z, x + 0.1, 2.05, z + 0.1]);
  return out;
};
/** What shots meet of a forklift, part by part as dockYard draws it: the mast is two rails, a crossbar at its foot and
 *  head and the carriage plate, with air between; the guard an open frame of slats. */
const forkliftShots = (): Solid[] => {
  const out: Solid[] = [
    [-1.25, 0.275, -0.55, 0.65, 0.825, 0.55],
    [-1.545, 0.125, -0.59, -0.995, 1.075, 0.59],
    [-0.99, 0.82, -0.49, -0.01, 1.165, 0.49],
    [0.325, 0.82, -0.45, 0.675, 1.15, 0.45],
    [-0.725, 1.15, -0.25, -0.275, 1.3, 0.25],
    [-0.807, 1.245, -0.25, -0.671, 1.505, 0.25],
    [-0.769, 1.495, -0.25, -0.633, 1.755, 0.25],
    [0.83, 0.5, -0.45, 0.95, 0.6, 0.45],
    [0.83, 2.17, -0.45, 0.95, 2.27, 0.45],
    [1.005, 0.125, -0.49, 1.075, 0.875, 0.49],
  ];
  for (const [x, r] of [
    [0.4, 0.32],
    [-1.0, 0.26],
  ])
    for (const s of [-1, 1])
      out.push(
        ...rounds(r, 0.04).map(([a, b]): Solid => [
          x - a,
          Math.max(0, r - b),
          s > 0 ? 0.37 : -0.59,
          x + a,
          r + b,
          s > 0 ? 0.59 : -0.37,
        ]),
      );
  for (const s of [-1, 1]) {
    const [z0, z1] = s > 0 ? [0.37, 0.47] : [-0.47, -0.37],
      [f0, f1] = s > 0 ? [0.29, 0.41] : [-0.41, -0.29],
      [g0, g1] = s > 0 ? [0.49, 0.57] : [-0.57, -0.49];
    out.push(
      [0.82, 0.11, z0, 0.96, 2.29, z1],
      [1.025, 0.005, f0, 2.14, 0.055, f1],
      [1.025, 0.005, f0, 1.075, 0.13, f1],
      [-1.05, 2.06, g0, 0.72, 2.14, g1],
    );
    for (const x of [-1.0, 0.67]) out.push([x - 0.04, 1.2, g0, x + 0.04, 2.05, g1]);
  }
  for (let x = -0.95; x < 0.7; x += 0.3) out.push([x - 0.025, 2.07, -0.55, x + 0.025, 2.13, 0.55]);
  // The steering column and the wheel's rim, tilted toward the seat: boxes along each, short enough to keep to the tube.
  const along = (p: (t: number) => number[], n: number, t: number) =>
    Array.from({ length: n }, (_, k): Solid => {
      const q = [0, 0.5, 1].map((f) => p((k + f) / n)),
        lo = [0, 1, 2].map((i) => Math.min(...q.map((v) => v[i])) - t),
        hi = [0, 1, 2].map((i) => Math.max(...q.map((v) => v[i])) + t);
      return [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]];
    });
  const col = [-fm.sin(0.45), fm.cos(0.45)],
    u = [-fm.sin(0.6), fm.cos(0.6)];
  out.push(...along((t) => [0.27 + (t - 0.5) * 0.5 * col[0], 1.45 + (t - 0.5) * 0.5 * col[1], 0], 3, 0.025));
  out.push(
    ...along(
      (t) => {
        const a = 2 * Math.PI * t,
          w = 0.15 * fm.cos(a);
        return [0.2 + w * u[0], 1.68 + w * u[1], 0.15 * fm.sin(a)];
      },
      12,
      0.02,
    ),
  );
  return out;
};
/** A box centred on c with half-sizes h, tilted by a about x, as ny by nz cells along its own y and z, so a cell's square
 *  bounds stand little off its tilted faces. */
const tilted = ([cx, cy, cz]: number[], [hx, hy, hz]: number[], a: number, ny: number, nz: number): Solid[] => {
  const c = fm.cos(a),
    s = fm.sin(a),
    out: Solid[] = [];
  for (let i = 0; i < ny; i++)
    for (let k = 0; k < nz; k++) {
      const p = [i, i + 1].flatMap((ii) =>
        [k, k + 1].map((kk) => {
          const y = -hy + (2 * hy * ii) / ny,
            z = -hz + (2 * hz * kk) / nz;
          return [cy + y * c - z * s, cz + y * s + z * c];
        }),
      );
      out.push([
        cx - hx,
        Math.min(...p.map((v) => v[0])),
        Math.min(...p.map((v) => v[1])),
        cx + hx,
        Math.max(...p.map((v) => v[0])),
        Math.max(...p.map((v) => v[1])),
      ]);
    }
  return out;
};
/** Solids cut to a piece's plain box, where what is drawn past it would stand inside a neighbour placed by that box. */
const within = (p: Solid, solids: Solid[]): Solid[] =>
  solids.map((s): Solid => [
    Math.max(s[0], p[0]),
    Math.max(s[1], p[1]),
    Math.max(s[2], p[2]),
    Math.min(s[3], p[3]),
    Math.min(s[4], p[4]),
    Math.min(s[5], p[5]),
  ]);
/** A profile of [height, half-width] pairs, rising, swept along x from -l to l in steps whose width changes by 4 cm at most.
 *  Each step reaches a centimetre into the wider beside it: steps that only touch are two solids to a round (ballistics.rs OVERLAP). */
const swept = (prof: [number, number][], l: number): Solid[] => {
  const steps = prof.slice(1).flatMap(([y1, w1], k): number[][] => {
    const [y0, w0] = prof[k],
      n = Math.max(1, Math.ceil(Math.abs(w0 - w1) / 0.04 - 1e-9)),
      at = (i: number) => [y0 + ((y1 - y0) * i) / n, w0 + ((w1 - w0) * i) / n];
    return Array.from({ length: n }, (_, i) => {
      const [ya, wa] = at(i),
        [yb, wb] = at(i + 1);
      return [ya, yb, Math.max(wa, wb)];
    });
  });
  return steps.map(([ya, yb, w], i): Solid => [
    -l,
    i > 0 && steps[i - 1][2] >= w ? ya - 0.01 : ya,
    -w,
    l,
    i < steps.length - 1 && steps[i + 1][2] > w ? yb + 0.01 : yb,
    w,
  ]);
};
/** What shots meet of a trailer, as dockYard draws it: the deck in its frame, cross members under the planks, two
 *  I-beams with the air between, the mudguards, twin tyres as rounds, the axles, the landing legs on their shoes, their cross
 *  tube, their braces, the shaft between the gearboxes and the crank on its gearbox. */
const trailerShots = (): Solid[] => {
  const { deck, half, axles, leg } = TRAILER,
    out: Solid[] = [[-half, deck - 0.06, -1.25, half, deck, 1.25]];
  // The frame reaches a centimetre up into the deck, and the I-beams and mudguards into the frame, so a round meets them as one.
  for (const x of [-half, half - 0.08]) out.push([x, deck - 0.15, -1.25, x + 0.08, deck - 0.05, 1.25]);
  for (let x = -half + 1; x < half; x += 1.2) out.push([x - 0.04, deck - 0.15, -1.15, x + 0.04, deck - 0.05, 1.15]);
  for (const s of [-1, 1]) {
    const z = (a: number, b: number): [number, number] => (s > 0 ? [a, b] : [-b, -a]),
      [r0, r1] = z(1.17, 1.25),
      [w0, w1] = z(0.44, 0.46),
      [f0, f1] = z(0.375, 0.525);
    const [m0, m1] = z(0.61, 1.24),
      [l0, l1] = z(0.53, 0.67),
      [p0, p1] = z(0.48, 0.72),
      [t0, t1] = z(0.655, 1.215);
    out.push(
      [-half, deck - 0.15, r0, half, deck - 0.05, r1],
      [-half, 0.75, w0, half, deck - 0.14, w1],
      [-half, 0.75, f0, half, 0.77, f1],
      [-half, 1.13, f0, half, 1.16, f1],
      [axles[0] - 0.55, 1.03, m0, axles[2] + 0.55, 1.1, m1],
      [leg - 0.08, 0.03, l0, leg + 0.08, deck - 0.05, l1],
      [leg - 0.15, 0.78, w1 > 0 ? 0.45 : -0.54, leg + 0.15, 1.12, w1 > 0 ? 0.54 : -0.45],
      [leg - 0.11, 0, p0, leg + 0.11, 0.04, p1],
    );
    for (const x of axles)
      out.push(...rounds(0.5, 0.04).map(([a, b]): Solid => [x - a, Math.max(0, 0.5 - b), t0, x + a, 0.5 + b, t1]));
  }
  for (const x of axles) out.push([x - 0.08, 0.42, -0.6, x + 0.08, 0.58, 0.6]);
  out.push(
    [leg - 0.03, 0.52, -0.54, leg + 0.03, 0.58, 0.54],
    [leg - 0.08, 0.91, 0.66, leg + 0.08, 1.09, 0.75],
    [leg - 0.02, 0.7, 0.74, leg + 0.02, 1.02, 0.98],
  );
  out.push(...legBraces(3), legShaft());
  return out;
};
/** Each landing leg's brace, from low on the leg back up to the I-beam, held as `n` boxes along it. */
const legBraces = (n: number): Solid[] =>
  [-1, 1].flatMap((s) =>
    Array.from({ length: n }, (_, k): Solid => {
      const at = (f: number) => [TRAILER.leg - 0.06 - 0.34 * f, 0.6 + 0.16 * f, s * (0.6 - 0.1 * f)],
        [p, q] = [at(k / n), at((k + 1) / n)],
        r = 0.015;
      return [
        Math.min(p[0], q[0]) - r,
        Math.min(p[1], q[1]) - r,
        Math.min(p[2], q[2]) - r,
        Math.max(p[0], q[0]) + r,
        Math.max(p[1], q[1]) + r,
        Math.max(p[2], q[2]) + r,
      ];
    }),
  );
/** The shaft through both legs' gearboxes. */
const legShaft = (): Solid => [TRAILER.leg - 0.02, 0.98, -0.67, TRAILER.leg + 0.02, 1.02, 0.67];
/** A mast's head as dockYard draws it: a frame of two rails, end bars and a centre spine, under six floodlights tilted
 *  out to each side, each with its glass. */
const mastHead = (): Solid[] => {
  const y = MAST.head + 0.1,
    out: Solid[] = [[-0.1, y - 0.1, -0.48, 0.1, y + 0.1, 0.48]];
  for (const z of [-0.44, 0.44]) out.push([-1.1, y - 0.04, z - 0.04, 1.1, y + 0.04, z + 0.04]);
  for (const x of [-1.04, 1.04]) out.push([x - 0.04, y - 0.04, -0.48, x + 0.04, y + 0.04, 0.48]);
  for (const x of [-0.7, 0, 0.7])
    for (const s of [-1, 1])
      out.push(
        ...tilted([x, y + 0.36, s * 0.3], [0.21, 0.15, 0.1], s * 0.5, 3, 2),
        ...tilted([x, y + 0.24, s * 0.36], [0.18, 0.01, 0.12], s * 0.5, 1, 3),
      );
  return out;
};
/** What shots meet of a skip: casters, a body whose sides lean in toward its foot, the ribs leaning out, the lip,
 *  the lifting pockets and the two lids. */
const dumpsterShots = (): Solid[] => {
  // The body's foot chamfered in, its top a centimetre into the lip, each caster's plate into the body and wheel into the plate.
  const body = swept(
    [
      [0.2, 0.447],
      [0.23, 0.473],
      [1.27, 0.55],
    ],
    0.95,
  );
  body[body.length - 1][4] += 0.01;
  const out: Solid[] = [...body, [-0.98, 1.27, -0.58, 0.98, 1.33, 0.58]];
  for (const x of [-0.8, 0.8])
    for (const z of [-0.38, 0.38])
      out.push(
        [x - 0.06, 0.16, z - 0.06, x + 0.06, 0.21, z + 0.06],
        [x - 0.07, 0.01, z - 0.02, x + 0.07, 0.17, z + 0.02],
      );
  for (const s of [-1, 1]) {
    out.push([-0.25, 0.89, s > 0 ? 0.52 : -0.62, 0.25, 1.01, s > 0 ? 0.62 : -0.52]);
    for (const x of [-0.7, -0.25, 0.25, 0.7])
      out.push(...tilted([x, 0.76, s * 0.52], [0.03, 0.45, 0.02], s * -0.12, 3, 1));
  }
  // Each lid cell reaches a centimetre into the lip, the tilted lid's high end too.
  for (const x of [-0.48, 0.48])
    out.push(
      ...tilted([x, 1.36, 0.02], [0.47, 0.02, 0.59], 0.06, 1, 2).map((c): Solid => [
        c[0],
        Math.min(c[1], 1.32),
        c[2],
        c[3],
        c[4],
        c[5],
      ]),
    );
  return out;
};
const trailerSolids = (): Solid[] => {
  const { deck, half, axles, leg } = TRAILER,
    out: Solid[] = [
      [-half, deck - 0.15, -1.25, half, deck, 1.25],
      [-half, 0.75, -0.6, half, deck - 0.15, 0.6],
    ];
  for (const s of [-1, 1])
    out.push(
      [axles[0] - 0.55, 0, s > 0 ? 0.6 : -1.25, axles[2] + 0.55, deck - 0.2, s > 0 ? 1.25 : -0.6],
      [leg - 0.11, 0, s > 0 ? 0.48 : -0.72, leg + 0.11, 0.75, s > 0 ? 0.72 : -0.48],
    );
  for (const x of axles) out.push([x - 0.08, 0.42, -0.6, x + 0.08, 0.58, 0.6]);
  out.push(
    [leg - 0.03, 0.52, -0.53, leg + 0.03, 0.58, 0.53],
    [leg - 0.08, 0.7, 0.6, leg + 0.08, 1.1, 0.98],
    ...legBraces(1),
    legShaft(),
  );
  return out;
};

// An open 20 ft box: its sides, roof and a timber floor a body walks in on, the far end shut unless it opens at both,
// and each open end's two leaves swung square to it.
const openBox = (ends: 1 | 2): Solid[] => {
  const p = 6.06 / 2,
    w = 2.438 / 2,
    h = 2.59,
    t = 0.1,
    leaves: Solid[] = [];
  for (const e of ends === 1 ? [1] : [1, -1])
    for (const s of [-1, 1]) {
      const [a, b] = e > 0 ? [p, p + 1.16] : [-p - 1.16, -p];
      leaves.push([a, 0.18, s > 0 ? w - 0.06 : -w - 0.01, b, h - 0.12, s > 0 ? w + 0.01 : -w + 0.06]);
    }
  const shut: Solid[] = ends === 1 ? [[-p, 0, -w + t, -p + t, h - t, w - t]] : [];
  return [
    ...made(
      "sheet_metal",
      [-p, 0, -w, p, h, -w + t],
      [-p, 0, w - t, p, h, w],
      [-p, h - t, -w + t, p, h, w - t],
      ...shut,
      ...leaves,
    ),
    ...made("wood", [ends === 1 ? -p + t : -p, 0, -w + t, p, 0.15, w - t]),
  ];
};

/** Every kind's solids. */
export const SOLIDS: Record<string, Solid[]> = {
  container20: made("sheet_metal", box(6.06, 2.59, 2.438)),
  container40: made("sheet_metal", box(12.19, 2.59, 2.438)),
  container40hc: made("sheet_metal", box(12.19, 2.9, 2.438)),
  container20open: openBox(1),
  container20through: openBox(2),
  barrel: made("sheet_metal", box(0.6, 0.9, 0.6)),
  pallet: made("wood", box(1.2, 0.144, 1)),
  crate: made("wood", box(1.1, 1, 0.9)),
  dumpster: made("sheet_metal", box(1.96, 1.38, 1.16)),
  barrier: made("concrete", box(3, 0.81, 0.6)),
  shed: shedSolids(),
  tower: towerSolids(),
  boat: boatSolids(),
  crane: made("plate_metal", ...craneBlocks(), ...craneStruts().flatMap(strutSolids)),
  mast: [
    ...made("concrete", box(0.8, 0.32, 0.8)),
    ...made(
      "sheet_metal",
      [-0.17, 0.32, -0.17, 0.17, 7, 0.17],
      [-0.13, 7, -0.13, 0.13, MAST.h, 0.13],
      [-1.1, MAST.head, -0.5, 1.1, MAST.head + 0.8, 0.5],
    ),
  ],
  forklift: made("plate_metal", ...forkliftSolids()),
  trailer: made("plate_metal", ...trailerSolids()),
  reel: made("wood", box(1.3, 1.3, 0.8)),
  bollard: made("plate_metal", box(0.7, 0.08, 0.7), [-0.24, 0.08, -0.24, 0.24, 0.6, 0.24]),
};

/** The yard's pieces. Containers stand in three rows running north to south with cross lanes between; the warehouse
 *  fills the south-west; a tower watches each long diagonal; the boat lies along the quay. */
export const LAYOUT: Item[] = [
  ["shed", -28, 32, Math.PI],
  ["tower", -52, -36],
  ["tower", 46, 37, Math.PI],
  ["boat", QUAY_X + BOAT.off, 0],
  // West row.
  ["container40", -6, -32, Q, 0, "blue"],
  ["container40", -6, -32, Q, 2.59, "red"],
  ["container20", -6, -18, Q, 0, "green"],
  ["container40", -6, 4, Q, 0, "orange"],
  ["container40hc", -3.5, 4, Q, 0, "teal"],
  ["container20", -6, 20, Q, 0, "white"],
  ["container20", -6, 20, Q, 2.59, "yellow"],
  // Middle row, and the stack at the yard's centre.
  ["container20", 10, -36, Q, 0, "grey"],
  ["container40", 10, -20, Q, 0, "red"],
  ["container40", 12, 0, 0, 0, "blue"],
  ["container40", 12, 0, 0, 2.59, "white"],
  ["container20", 15, 0, 0, 5.18, "red"],
  ["container40", 12, 2.5, 0, 0, "green"],
  ["container20", 9, 2.5, 0, 2.59, "orange"],
  ["container40", 10, 22, Q, 0, "teal"],
  ["container40", 10, 22, Q, 2.59, "blue"],
  ["container20", 10, 38, Q, 0, "orange"],
  // East row.
  ["container40", 26, -30, Q, 0, "white"],
  ["container40hc", 28.5, -30, Q, 0, "green"],
  ["container20", 26, -12, Q, 0, "red"],
  ["container20", 26, -12, Q, 2.59, "grey"],
  ["container40", 30, 8, 0, 0, "yellow"],
  ["container40", 26, 26, Q, 0, "blue"],
  ["container20", 27, YARD[3] - 3.03, Q, 0, "grey"],
  ["container20", 27, YARD[3] - 3.03, Q, 2.59, "orange"],
  // The quay.
  ["container20", 44, -36, 0, 0, "teal"],
  ["container20", 44, -36, 0, 2.59, "white"],
  ["container20", 42, 14, Q, 0, "green"],
  // The crane over the forward hatch, a box on a flatbed under it with a crate up to its roof, and an empty flatbed.
  ["crane", 48, -19],
  ["trailer", 48, -19, Q],
  ["container20", 48, -22, Q, TRAILER.deck, "blue"],
  ["crate", 48, -18.4, Q, TRAILER.deck],
  ["trailer", 48, 24, Q],
  ["crate", 48, 26, Q, TRAILER.deck],
  ["container40", 50, 8, Q, 0, "white"],
  // Bollards on the berth's edge, outside its rail.
  ["bollard", QUAY_X - 0.45, -21],
  ["bollard", QUAY_X - 0.45, -3],
  ["bollard", QUAY_X - 0.45, 9],
  ["bollard", QUAY_X - 0.45, 21],
  // Blocks between the rows, some two high; a crate against a single box leads up onto it.
  ["container40", -36, -24, 0, 0, "teal"],
  ["container40", -36, -21.5, 0, 0, "red"],
  ["container40", -36, -24, 0, 2.59, "white"],
  ["container20", -39, -21.5, 0, 2.59, "blue"],
  ["container40", -34, 15, Q, 0, "orange"],
  ["container40hc", -31.5, 15, Q, 0, "grey"],
  ["container20", -34, 18, Q, 2.59, "green"],
  ["crate", -34, 8.34, Q],
  ["container20", -56, -26, Q, 0, "yellow"],
  ["container20", -56, -26, Q, 2.59, "grey"],
  ["container40", -50, -2, Q, 0, "blue"],
  ["container40", -16, -32, Q, 0, "green"],
  ["container20", -16, -35, Q, 2.59, "orange"],
  ["crate", -16, -25.34, Q],
  ["container40", -2, 32, 0, 0, "red"],
  ["container40", -2, 34.5, 0, 0, "grey"],
  ["container40", -2, 32, 0, 2.59, "blue"],
  ["crate", 4.66, 34.5, 0],
  ["container40", 18, -30, Q, 0, "orange"],
  ["container40", 18, -30, Q, 2.59, "teal"],
  ["container40", 37, -12, Q, 0, "green"],
  ["container40", 38.5, 22, Q, 0, "red"],
  ["container20", 38.5, 25, Q, 2.59, "yellow"],
  ["container40", -55, 30, Q, 0, "green"],
  ["container40hc", -52.5, 30, Q, 0, "white"],
  ["container20", -55, 33, Q, 2.59, "red"],
  ["crate", -55, 23.34, Q],
  ["container20", -24, 15, Q, 0, "teal"],
  ["container20", -21.5, 15, Q, 0, "yellow"],
  ["container20", -24, 15, Q, 2.59, "red"],
  ["crate", -24, 18.6, Q],
  ["pallet", 33, -21, 0],
  ["pallet", 33, -21, 0.05, 0.144],
  ["crate", 33, -21, 0.1, 0.288],
  // Masts lighting the lanes, forklifts at work, cable reels.
  ["mast", -12, -24],
  ["mast", 2, 8],
  ["mast", 22, -40],
  ["mast", -46, -16],
  ["mast", 31, 37],
  ["forklift", 33, -18, 0, 0, "yellow"],
  ["forklift", -28, 19.5, Q, 0, "orange"],
  ["reel", -11, -18, 0],
  ["reel", -11, -16.6, 0.4],
  ["reel", 40, 4, 0],
  // The north-west stacks and the west side.
  ["container40", -30, -36, 0, 0, "grey"],
  ["container40", -30, -33.5, 0, 0, "orange"],
  ["container20", -33, -34.7, 0, 2.59, "blue"],
  ["container40", -24, -14, 0, 0, "white"],
  ["container20", -44, -10, Q, 0, "yellow"],
  ["container20", -50, 14, 0, 0, "red"],
  // Ways up: a crate by a container's end, a skip by another.
  ["crate", 18.66, 2.5, 0],
  ["crate", -6, -25.34, Q],
  ["dumpster", 23.3, 8, Q, 0, "green"],
  ["crate", -36.66, -33.5, 0],
  ["crate", 26, -8.4, Q],
  ["dumpster", 10, 15.3, 0, 0, "blue"],
  ["crate", 47.6, -36, 0],
  ["crate", -17.34, -14, 0],
  // Up the centre stack: a crate on each level leads to the top box, 7.8 m over the yard.
  ["crate", 12.6, 2.5, 0, 2.59],
  ["crate", 11.4, 0, 0, 5.18],
  // Cover in the lanes and on the quay.
  ["barrier", 4, -9.5, 0],
  ["barrier", 18, -8, Q],
  ["barrier", 18, 14, Q],
  ["barrier", 36, 3.5, 0],
  ["barrier", 52, -26, Q],
  ["barrier", 41.6, 27, 0],
  ["barrier", -16, 14, Q],
  ["barrier", -40, 0, 0],
  ["barrier", -52, -4, Q],
  ["barrier", -20, -26, 0],
  ["barrier", 34, -38, 0],
  ["barrel", 3.2, -3, 0, 0, "blue"],
  ["barrel", 3.95, -3.2, 1, 0, "blue"],
  ["barrel", 3.5, -2.3, 2, 0, "red"],
  ["barrel", 35, 18, 0, 0, "yellow"],
  ["barrel", 35.7, 18.3, 2, 0, "green"],
  ["barrel", 55, -18, 0, 0, "red"],
  ["barrel", 55.7, -17.6, 1, 0, "red"],
  ["barrel", -46, -24, 0, 0, "blue"],
  ["barrel", -45.3, -24.4, 3, 0, "yellow"],
  ["barrel", 18.5, 32, 0, 0, "green"],
  ["pallet", -14, -4, 0.1],
  ["pallet", -14, -4, 0.15, 0.144],
  ["pallet", -14, -4, 0.05, 0.288],
  ["pallet", 38, -22, 1.3],
  ["pallet", 50, 20, 0.2],
  ["pallet", 50, 20, 0.1, 0.144],
  ["crate", -15.6, -3.6, 0.2],
  ["crate", 38.4, -20.6, 0.1],
  ["crate", 39.9, -20.9, -0.15],
  ["crate", 51.5, 20.3, 0.3],
  ["crate", 18, 20, 0],
  ["crate", 18, 20, 0.2, 1],
  ["crate", 33, 34, 0.1],
  ["crate", 33, 34, -0.1, 1],
  ["dumpster", -46, 22, 0, 0, "green"],
  ["dumpster", 56, 40, Q, 0, "blue"],
  ["dumpster", -20, -42, 0, 0, "blue"],
  // The north wall's strip in pockets: stacks end-on to the wall, an open box, a loaded flatbed, crates and a drum.
  ["container20", -46, YARD[2] + 3.03, Q, 0, "teal"],
  ["container20", -46, YARD[2] + 3.03, Q, 2.59, "orange"],
  ["container20", -17, YARD[2] + 3.03, Q, 0, "yellow"],
  ["container20", -17, YARD[2] + 3.03, Q, 2.59, "grey"],
  ["container20open", 2, YARD[2] + 3.03, -Q, 0, "blue"],
  ["container20", 2, YARD[2] + 3.03, -Q, 2.59, "red"],
  ["trailer", 31, YARD[2] + 6.3, Q],
  ["container20", 31, YARD[2] + 3.3, Q, TRAILER.deck, "green"],
  ["crate", 48, YARD[2] + 0.6, 0],
  ["crate", 48, YARD[2] + 0.6, 0.1, 1],
  ["crate", 49.2, YARD[2] + 0.6, -0.1],
  ["reel", 45.4, YARD[2] + 0.6, 0],
  // The south wall's: stacks and an open box end-on to it; behind the warehouse, crates staggered off the wall and off
  // the shed so the strip is a chicane, and a box parked along the wall.
  ["container20", -52, YARD[3] - 3.03, Q, 0, "red"],
  ["container20", -52, YARD[3] - 3.03, Q, 2.59, "blue"],
  ["crate", -40, YARD[3] - 0.6, Q],
  ["crate", -40, YARD[3] - 1.7, Q],
  ["crate", -40, YARD[3] - 0.6, Q, 1],
  ["crate", -40, YARD[3] - 1.7, Q, 1],
  ["pallet", -41.8, YARD[3] - 1.2, Q],
  ["crate", -30, 41.3, Q],
  ["crate", -30, 42.4, Q],
  ["crate", -30, 41.3, Q, 1],
  ["crate", -30, 42.4, Q, 1],
  ["container20", -18, YARD[3] - 1.22, 0, 0, "white"],
  ["container20open", 3, YARD[3] - 3.03, Q, 0, "green"],
  ["container20", 3, YARD[3] - 3.03, Q, 2.59, "yellow"],
  ["container20", 52, YARD[3] - 3.03, Q, 0, "yellow"],
  ["container20", 52, YARD[3] - 3.03, Q, 2.59, "blue"],
  // The west wall's: open boxes facing into the yard either side of a stack.
  ["container20open", YARD[0] + 3.03, -32, 0, 0, "red"],
  ["container20", YARD[0] + 3.03, -32, 0, 2.59, "grey"],
  ["container20", YARD[0] + 3.03, -3, 0, 0, "green"],
  ["container20", YARD[0] + 3.03, -3, 0, 2.59, "yellow"],
  ["container20open", YARD[0] + 3.03, 19, 0, 0, "white"],
  // The long diagonals broken: stacks in the middle, before the warehouse door and short of the berth, an open box and
  // a walk-through one.
  ["container20", -2, -11.5, 0, 0, "orange"],
  ["container20", -2, -11.5, 0, 2.59, "teal"],
  ["container20through", -14, 19, 0, 0, "red"],
  ["container20", -14, 19, 0, 2.59, "blue"],
  ["container20", 19, 9.3, Q, 0, "white"],
  ["container20", 19, 9.3, Q, 2.59, "green"],
  ["container20", -36, -17, Q, 0, "blue"],
  ["container20", -36, -17, Q, 2.59, "red"],
  ["container20open", 31, -4.47, Math.PI, 0, "yellow"],
  ["container20", 44, -4, 0, 0, "grey"],
  ["container20", 44, -4, 0, 2.59, "red"],
  ["container20", -10, -6.5, Q, 0, "yellow"],
  ["container20", -10, -6.5, Q, 2.59, "white"],
  ["container20open", 3, 11, 0, 0, "red"],
  ["container20", 2.86, 0.5, 0, 0, "teal"],
  ["container20", 22.5, -18.75, 0, 0, "blue"],
  ["container20", 22.5, -18.75, 0, 2.59, "orange"],
  ["container20", -43, 7, 0, 0, "orange"],
  ["container20", -7.5, 26.5, Q, 0, "green"],
  ["crate", 38, -1.4, Q],
  ["crate", 38, -0.3, Q],
  ["crate", 38, -1.4, Q, 1],
  ["crate", 38, -0.3, Q, 1],
  ["crate", 18.4, 27.5, Q],
  ["crate", 18.4, 28.6, Q],
  ["crate", 18.4, 27.5, Q, 1],
  ["crate", 18.4, 28.6, Q, 1],
  ["container20", 52, -1.5, Q, 0, "teal"],
  ["container20", -45.5, 26.5, Q, 0, "blue"],
  ["container20", -16, 9.5, 0, 0, "grey"],
  ["container20", -31, 5, 0, 0, "white"],
  ["container40", 28.5, -2, 0, 0, "blue"],
  ["container20", 33, 22, Q, 0, "green"],
  ["crate", 14.8, 37.6, 0],
  ["crate", 14.8, 37.6, 0.1, 1],
  ["crate", 16, 37.7, -0.1],
  ["container20", 54.6, 18, Q, 0, "grey"],
  ["container20", 24, 14.5, Q, 0, "orange"],
  ["container20", 40.5, 6.3, 0, 0, "red"],
  ["container20", -31, -28, 0, 0, "yellow"],
  ["container20", -18.5, -20, Q, 0, "teal"],
  ["crate", 49.8, -8.5, 0],
  ["crate", 49.8, -8.5, 0.1, 1],
  ["crate", 51, -8.6, -0.1],
  ["crate", 28.6, -17.8, 0],
  ["crate", 28.6, -17.8, 0.1, 1],
  ["container20", -53, -12.5, 0, 0, "white"],
  ["crate", -15.4, -15.9, 0],
  ["crate", -15.4, -15.9, 0.1, 1],
  ["crate", -11, -22.3, 0],
  ["crate", -11, -22.3, -0.1, 1],
  ["crate", 12, 12.2, 0],
  ["crate", 12, 12.2, 0.1, 1],
  ["crate", 20.3, 0, 0],
  ["crate", 20.3, 0, 0.1, 1],
  ["crate", -8.5, 12, 0],
  ["crate", -8.5, 12, -0.1, 1],
  ["crate", 10.5, 30.4, 0],
  ["crate", 10.5, 30.4, 0.1, 1],
  ["crate", -7, -10.1, 0],
  ["crate", -7, -10.1, -0.1, 1],
  ["crate", -12.2, -13, 0],
  ["crate", -12.2, -13, 0.1, 1],
  ["crate", -28.4, -18.5, 0],
  ["crate", -28.4, -18.5, 0.1, 1],
  ["crate", 7.5, -9.3, 0],
  ["crate", 7.5, -9.3, -0.1, 1],
  ["crate", -2.4, -23, 0],
  ["crate", -2.4, -23, 0.1, 1],
  ["crate", -37.3, 13, 0],
  ["crate", -37.3, 13, -0.1, 1],
  ["crate", -49.2, -16, 0],
  ["crate", -49.2, -16, 0.1, 1],
  ["crate", 59.75, -23.35, Q],
  ["crate", 59.75, -23.35, Q, 1],
  // Stacks three high on the quay, over the eye of anyone on the coaster's deck.
  ["crate", 57, 9, 0],
  ["crate", 57, 9, 0.1, 1],
  ["crate", 57, 9, -0.05, 2],
  ["crate", 54.2, -8.4, 0],
  ["crate", 54.2, -8.4, -0.1, 1],
  ["crate", 54.2, -8.4, 0.05, 2],
  ["crate", 59.4, 37, Q],
  ["crate", 59.4, 37, Q, 1],
  ["crate", 59.4, 37, Q, 2],
  ["crate", 45, -28, 0],
  ["crate", 45, -28, 0.1, 1],
  ["crate", 45, -28, -0.05, 2],
  ["crate", 57.7, -38, 0],
  ["crate", 57.7, -38, -0.1, 1],
  ["crate", 57.7, -38, 0.05, 2],
  ["crate", -25.5, -26.4, 0],
  ["crate", -25.5, -26.4, -0.1, 1],
  ["crate", -24.3, -26.5, 0.1],
  ["crate", -0.5, 19.5, 0],
  ["crate", -0.5, 19.5, 0.1, 1],
  // Pairs a body's width apart, the gap open at both ends.
  ["container20", -39.56, -10, Q, 0, "red"],
  ["container20open", -28, -2, Q, 0, "orange"],
  ["container20", -23.56, -2, Q, 0, "teal"],
  ["container20", 46.2, 13, Q, 0, "orange"],
  ["container20", 14.44, 26, Q, 0, "yellow"],
  ["container20open", 15, -18, -Q, 0, "green"],
  // The quay: boxes against its rail between the gangways (the berth's rail stands 1 m back).
  ["container20", QUAY_X - 4.13, 5, 0, 0, "blue"],
  ["container20", QUAY_X - 3.13, 25, 0, 0, "teal"],
  ["container20", QUAY_X - 3.13, 25, 0, 2.59, "white"],
  // Cargo on the coaster's open deck, clear of the gangways' landings, the hatches and the runs to the sea side.
  ["crate", 64.6, -10, 0, BOAT.deck],
  ["crate", 64.6, -10, 0.1, BOAT.deck + 1],
  ["crate", 64.6, -8.9, -0.1, BOAT.deck],
  ["pallet", 64.4, 6, 0, BOAT.deck],
  ["crate", 64.4, 6, 0.05, BOAT.deck + 0.144],
  ["crate", 64.4, 6, -0.1, BOAT.deck + 1.144],
  ["crate", 70.3, 6.2, 0.1, BOAT.deck],
  // Cover on each tower's platform.
  ["crate", -50.4, -35.7, Q, TOWER.top],
  ["crate", 44.4, 36.7, Q, TOWER.top],
  // Inside the warehouse.
  ["crate", -36, 28, 0.1],
  ["crate", -34.8, 28.2, -0.1],
  ["crate", -35.4, 28.1, 0.05, 1],
  ["pallet", -22, 36, 0],
  ["pallet", -22, 36, 0.1, 0.144],
  ["crate", -22, 36, 0.1, 0.288],
  ["barrel", -18, 27, 0, 0, "blue"],
  ["barrel", -17.3, 27.3, 1, 0, "blue"],
  ["crate", -30, 37, 0],
  ["crate", -28.8, 37, 0.15],
  ["barrier", -28, 30, 0],
];

/** A solid turned about y and moved to its place, as the box around it. */
export function placed(solid: Solid, x: number, z: number, turn: number, lift: number): Solid {
  const [x0, y0, z0, x1, y1, z1] = solid;
  const q = Math.round(turn / Q),
    exact = Math.abs(turn - q * Q) < 1e-9;
  const c = exact ? [1, 0, -1, 0][((q % 4) + 4) % 4] : fm.cos(turn),
    s = exact ? [0, 1, 0, -1][((q % 4) + 4) % 4] : fm.sin(turn);
  // three.js's turn about y: x' = x cos + z sin, z' = z cos - x sin.
  const xs = [x0, x1].flatMap((a) => [z0, z1].map((b) => a * c + b * s)),
    zs = [x0, x1].flatMap((a) => [z0, z1].map((b) => b * c - a * s));
  const out: Solid = [
    x + Math.min(...xs),
    lift + y0,
    z + Math.min(...zs),
    x + Math.max(...xs),
    lift + y1,
    z + Math.max(...zs),
  ];
  const m = MADE.get(solid);
  if (m) MADE.set(out, m);
  return out;
}

/** The quay over the water east of the pad, and the wall round the other three sides, in the dock's frame. */
const QUAY_RAIL = 1.1;
/** The ways up out of the water, each from under the line a swimmer's feet hang at (rules movement.rs SWIM_DEPTH
 *  under the sea, 2.4 m under the quay): steps down the quay's face north of the bow, running south from a gap in
 *  the rail, and a slipway running out to sea south of the stern. */
export const WET = SEA - SWIM_DEPTH - DOCK_LEVEL;
export const STEPS = { z: -43, width: 1.4, rise: 0.25, tread: 0.3, gap: 1.3, clear: 0.6 } as const;
export const SLIP = { z: [28, 34], rise: 0.1, tread: 0.4 } as const;
const flight = (rise: number): number => Math.ceil((0.3 - WET) / rise - 1e-9);
export const quaySteps = (): Solid[] =>
  made(
    "concrete",
    ...Array.from({ length: flight(STEPS.rise) }, (_, k): Solid => [
      QUAY_X,
      -8,
      STEPS.z + (k === 0 ? -STEPS.gap : (k - 1) * STEPS.tread),
      QUAY_X + STEPS.width,
      -STEPS.rise * (k + 1),
      STEPS.z + k * STEPS.tread,
    ]),
  );
export const slipway = (): Solid[] =>
  made(
    "concrete",
    ...Array.from({ length: flight(SLIP.rise) }, (_, k): Solid => [
      QUAY_X + k * SLIP.tread,
      -8,
      SLIP.z[0],
      QUAY_X + (k + 1) * SLIP.tread,
      -SLIP.rise * (k + 1),
      SLIP.z[1],
    ]),
  );
/** The berth: its rail set back from the edge so the bollards stand outside it, and tyre fenders hung on the face. */
export const BERTH = { z: [-24, 23], back: 1, fenders: [-19.5, -15.5, -11.5, -8, -1.5, 2.5, 6.5, 10, 16] } as const;
/** Where the quay's tyres hang: drawn only. Solid, each was a ledge a body falling down the quay's face stood on. */
export const quayFenders = (): Solid[] =>
  BERTH.fenders.map((z): Solid => [QUAY_X, WATER - 0.05, z - 0.55, QUAY_X + 0.22, WATER + 1.05, z + 0.55]);
/** A rail on the quay's edge, open at the head of the steps and the slipway; along the berth it stands back, and
 *  turns out to the edge either side of each gangway. */
export function quayRails(): Solid[] {
  const [, , , z1] = YARD,
    back = QUAY_X - BERTH.back;
  const rail = (a: number, b: number, x = QUAY_X): Solid => [x - 0.1, 0, a, x, QUAY_RAIL, b],
    across = (z: number): Solid => [back - 0.1, 0, z, QUAY_X, QUAY_RAIL, z + 0.06];
  return [
    rail(STEPS.z + STEPS.clear, BERTH.z[0]),
    across(BERTH.z[0]),
    ...gateRuns(BERTH.z[0], BERTH.z[1]).map(([a, b]) => rail(a, b, back)),
    ...BOAT.gates.flatMap(([a, b]) => [across(a), across(b - 0.06)]),
    across(BERTH.z[1] - 0.06),
    rail(BERTH.z[1], SLIP.z[0]),
    rail(SLIP.z[1], z1),
  ];
}
export function dockFrame(): Solid[] {
  const [x0, , z0, z1] = YARD,
    w = WALL_T;
  return [
    ...made(
      "concrete",
      [DOCK_PAD[1] - DOCK_AT[0] - 2, -6, z0 - w, QUAY_X, 0, z1 + w],
      [x0 - w, -1, z0 - w, QUAY_X, WALL_H, z0],
      [x0 - w, -1, z1, QUAY_X, WALL_H, z1 + w],
      [x0 - w, -1, z0, x0, WALL_H, z1],
    ),
    ...made("sheet_metal", ...railing(quayRails())),
  ];
}

/** What shots meet of a kind a box fits poorly, standing inside its plain solids (SOLIDS), which then only bodies meet.
 *  A round's narrower section reaches a centimetre into the wider below, so a shot through a joint meets one solid. */
const SHOT: Record<string, Solid[]> = {
  barrel: made("sheet_metal", ...post(0.3, 0, 0.9)),
  // A lighting mast's pole is a steel tube and its head a lamp housing: hollow, on a solid concrete foot.
  mast: [
    ...made("concrete", box(0.8, 0.32, 0.8)),
    ...shell(
      ...made(
        "sheet_metal",
        ...post(0.17, 0.32, 2.6),
        ...post(0.156, 2.59, 4.8),
        ...post(0.143, 4.79, 7),
        ...post(0.13, 6.99, 10.3),
        ...post(0.11, 10.29, MAST.head + 0.01),
        ...mastHead(),
      ),
    ),
  ],
  reel: made(
    "wood",
    ...disc(0.65, 0.65, -0.4, -0.325),
    ...disc(0.5, 0.65, -0.335, 0.335),
    ...disc(0.65, 0.65, 0.325, 0.4),
  ),
  bollard: made(
    "plate_metal",
    box(0.7, 0.08, 0.7),
    ...post(0.2, 0.08, 0.27),
    ...post(0.185, 0.27, 0.46),
    ...post(0.2, 0.46, 0.5),
    ...post(0.24, 0.5, 0.6),
  ),
  forklift: made("plate_metal", ...forkliftShots()),
  trailer: made("plate_metal", ...trailerShots()),
  dumpster: made("sheet_metal", ...within(SOLIDS.dumpster[0], dumpsterShots())),
  // A pallet's five top boards (each laid up to 5 mm off true, the outer two cut to the plain box), three stringer boards
  // across them, three bottom boards and nine blocks, each block and stringer a centimetre into the boards over and under it.
  pallet: made(
    "wood",
    ...within(
      SOLIDS.pallet[0],
      [-0.45, -0.225, 0, 0.225, 0.45].map((z): Solid => [-0.6, 0.122, z - 0.055, 0.6, 0.144, z + 0.055]),
    ),
    ...[-0.45, 0, 0.45].flatMap((z): Solid[] => [
      [-0.6, 0, z - 0.05, 0.6, 0.022, z + 0.05],
      ...[-0.55, 0, 0.55].map((x): Solid => [x - 0.05, 0.012, z - 0.05, x + 0.05, 0.11, z + 0.05]),
    ]),
    ...[-0.55, 0, 0.55].map((x): Solid => [x - 0.05, 0.1, -0.5, x + 0.05, 0.132, 0.5]),
  ),
  barrier: made(
    "concrete",
    ...swept(
      [
        [0, 0.3],
        [0.076, 0.3],
        [0.33, 0.2],
        [0.81, 0.075],
      ],
      1.5,
    ),
  ),
};
/** Kinds drawn round about y, whose shot solids stand as they are however the piece is turned. */
const ROUND = new Set(["barrel"]);
/** Kinds that are hollow, a shot crossing only their near and far skin: a closed container's steel, a crate's boards,
 *  a drum's thin steel, a skip's lidded bin. Every other kind (a cable reel, an open box's walls) is solid through. */
const HOLLOW = new Set(["container20", "container40", "container40hc", "crate", "barrel", "dumpster"]);
const off = (turn: number) => Math.abs(turn - Math.round(turn / Q) * Q);
/** A solid turned off a right angle, as cells small enough that none stands more than AIR off its turned sides. */
function fitted(solid: Solid, x: number, z: number, turn: number, lift: number): Solid[] {
  if (off(turn) < 1e-9) return [placed(solid, x, z, turn, lift)];
  const [x0, y0, z0, x1, y1, z1] = solid,
    cell = AIR / fm.sin(off(turn)),
    nx = Math.ceil((x1 - x0) / cell),
    nz = Math.ceil((z1 - z0) / cell),
    out: Solid[] = [];
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < nz; k++) {
      const part: Solid = [
        x0 + ((x1 - x0) * i) / nx,
        y0,
        z0 + ((z1 - z0) * k) / nz,
        x0 + ((x1 - x0) * (i + 1)) / nx,
        y1,
        z0 + ((z1 - z0) * (k + 1)) / nz,
      ];
      MADE.set(part, MADE.get(solid)!);
      out.push(placed(part, x, z, turn, lift));
    }
  return out;
}
/** One layout piece's solids, in the dock's frame (its kinds' solids by default the dock's): its plain solids, then,
 *  where shots meet something closer, those. */
export const pieceSolids = (
  [kind, x, z, turn = 0, lift = 0]: Item,
  kinds: Record<string, Solid[]> = SOLIDS,
): Solid[] => {
  const carry = (from: Solid, to: Solid) => {
    if (BODY.has(from)) BODY.add(to);
    if (SHELL.has(from)) SHELL.add(to);
    if (LINE.has(from)) LINE.add(to);
    return to;
  };
  const plain = kinds[kind].map((s) => carry(s, placed(s, x, z, turn, lift))),
    shot = SHOT[kind];
  const shots =
    !shot && off(turn) < 1e-9
      ? plain
      : (shot ?? kinds[kind].filter((s) => !BODY.has(s))).flatMap((s) =>
          fitted(s, x, z, ROUND.has(kind) ? 0 : turn, lift).map((f) => carry(s, f)),
        );
  if (HOLLOW.has(kind)) for (const s of shots) SHELL.add(s);
  if (shots === plain) return plain;
  // Where the shot solids differ, the plain ones are only bodies' (a railing's pipes too: one box both body-only and
  // shot-only would meet nothing, and world_from_flat refuses it) and the shots' carry the marks.
  for (const s of plain) {
    BODY.add(s);
    SHELL.delete(s);
    LINE.delete(s);
  }
  for (const s of shots) LINE.add(s);
  return [...plain, ...shots];
};
/** The dock's solids in its own frame: the quay and wall, each piece's, then the ways out of the water. */
export const dockSolids = (): Solid[] => [
  ...dockFrame(),
  ...LAYOUT.flatMap((item) => pieceSolids(item)),
  ...quaySteps(),
  ...slipway(),
];
/** Which of dockSolids (and dockBoxes) only bodies meet, ascending. */
export const dockBodyOnly = (): number[] => dockSolids().flatMap((s, i) => (BODY.has(s) ? [i] : []));

/** The dock's boxes in the world. */
export const dockBoxes = (): Box[] =>
  dockSolids().map((s, i) => {
    const [x0, y0, z0, x1, y1, z1] = s,
      mat = MADE.get(s);
    if (!mat) throw new Error(`dockBoxes: solid ${i} (${s.join(" ")}) was made without a material`);
    const b: Box = {
      min: [DOCK_AT[0] + x0, DOCK_LEVEL + y0, DOCK_AT[1] + z0],
      max: [DOCK_AT[0] + x1, DOCK_LEVEL + y1, DOCK_AT[1] + z1],
      mat,
    };
    if (SHELL.has(s)) b.hollow = true;
    if (LINE.has(s)) b.shot = true;
    return b;
  });

/** Where the code yard stands: flat ground east of the range lane (x 7 to 43, z -90 to -50). */
export const CODE_YARD: [number, number] = [25, -70];
/** The code yard by the range (play/codeYard.ts draws it), in its own metres around CODE_YARD: the shed on the north side, stacks east and west, props by the door. */
export const CODE_YARD_LAYOUT: Item[] = [
  ["shed", -2, -10.5],
  ["container40", 15.5, 0, Math.PI / 2, 0, "blue"],
  ["container40", 15.5, 0, Math.PI / 2, 2.59, "red"],
  ["container40hc", 18.2, -1, Math.PI / 2, 0, "green"],
  ["container20", 15.5, -11, Math.PI / 2, 0, "orange"],
  ["container20", -15.5, 4, Math.PI / 2, 0, "teal"],
  ["container20", -15.5, 4, Math.PI / 2, 2.59, "grey"],
  ["container20", -15.5, 11, Math.PI / 2, 0, "red"],
  ["container40", -11, 16.3, 0.04, 0, "white"],
  ["container20", 7, 9, 0.35, 0, "yellow"],
  ["barrel", 3.2, 1.2, 0, 0, "blue"],
  ["barrel", 3.85, 1.0, 1, 0, "blue"],
  ["barrel", 3.5, 1.75, 2, 0, "red"],
  ["barrel", 4.2, 1.6, 3, 0, "blue"],
  ["barrel", -7.4, 2.3, 0, 0, "yellow"],
  ["barrel", -6.8, 2.6, 2, 0, "green"],
  ["pallet", -4.5, 3, 0.1],
  ["pallet", -4.5, 3, 0.15, 0.144],
  ["pallet", -4.5, 3, 0.05, 0.288],
  ["pallet", 9, 2, 1.3],
  ["crate", -8.8, 6, 0.2],
  ["crate", -8.6, 6.1, 0.3, 1],
  ["crate", -7.5, 6.3, -0.1],
  ["crate", 9.2, 2.1, 1.3, 0.144],
  ["dumpster", 10.5, -1.0, Math.PI, 0, "green"],
  ["dumpster", -10.5, -1.0, Math.PI, 0, "blue"],
  ["barrier", -6, 19.5, 0],
  ["barrier", 2, 19.5, 0],
  ["barrier", 10, 19.5, 0],
  ["barrier", 12, -16, Math.PI / 2],
];
// The code yard's shed (play/codeYard.ts shed draws it): the warehouse's size, but shut where it is drawn shut: the back
// and gables closed, the side door drawn closed, the roller door half up over the 0.6 m plinth. Over the plinth the walls
// are the cladding's 6 cm, so they meet what comes from inside the shed where it is drawn too.
const codeShedSolids = (): Solid[] => {
  const xo = 14.19,
    zo = 8.69,
    xi = 13.875,
    zi = 8.375,
    xc = 14.13,
    zc = 8.63,
    plinth = 0.6,
    eave = 7;
  const ground: Solid[] = [],
    steel: Solid[] = [];
  for (const s of [-1, 1]) {
    const z = (a: number, b: number): [number, number] => (s > 0 ? [a, b] : [-b, -a]),
      x = z;
    const [pz0, pz1] = z(zi, 8.625),
      [px0, px1] = x(xi, 14.125),
      [cz0, cz1] = z(zc, zo),
      [cx0, cx1] = x(xc, xo);
    ground.push([-14.2, 0, pz0, 14.2, plinth, pz1], [px0, 0, -8.7, px1, plinth, 8.7]);
    steel.push([cx0, plinth, -zo, cx1, eave, zo]);
    if (s < 0) steel.push([-xo, plinth, cz0, xo, eave, cz1]);
    else
      steel.push(
        [-xo, plinth, cz0, -3, eave, cz1],
        [3, plinth, cz0, xo, eave, cz1],
        [-3, 5.4, cz0, 3, eave, cz1],
        // The curtain and its bottom bar, half up; the door's guides.
        [-3, 2.55, 8.68, 3, 5.4, 8.8],
        [-3.11, plinth, 8.66, -2.99, 5.4, 8.84],
        [2.99, plinth, 8.66, 3.11, 5.4, 8.84],
        // The side door's frame, proud of the cladding.
        [5.94, plinth, cz1, 7.16, 2.76, 8.74],
      );
    // Portal columns.
    for (let i = 0; i <= 5; i++) {
      const cx = -13.85 + i * 5.54;
      steel.push([cx - 0.15, plinth, s * 8.35 - 0.15, cx + 0.15, eave, s * 8.35 + 0.15]);
    }
  }
  steel.push(...shedFittings(5.4), ...shedRoof());
  return [...made("concrete", ...ground), ...made("sheet_metal", ...steel)];
};
/** The code yard's kinds: the dock's, with its own shed. */
const YARD_SOLIDS: Record<string, Solid[]> = { ...SOLIDS, shed: codeShedSolids() };

/** The code yard's boxes in the world (by default its whole layout), each piece's solids on the ground under its place,
 *  and which of them only bodies meet (by place in `boxes`). */
export function codeYardBoxes(
  ground: (x: number, z: number) => number,
  layout: Item[] = CODE_YARD_LAYOUT,
): { boxes: Box[]; bodyOnly: number[] } {
  const boxes: Box[] = [],
    bodyOnly: number[] = [],
    [cx, cz] = CODE_YARD;
  for (const item of layout) {
    const y = ground(cx + item[1], cz + item[2]);
    for (const s of pieceSolids(item, YARD_SOLIDS)) {
      const mat = MADE.get(s);
      if (!mat) throw new Error(`codeYardBoxes: a ${item[0]} solid was made without a material`);
      if (BODY.has(s)) bodyOnly.push(boxes.length);
      const b: Box = { min: [cx + s[0], y + s[1], cz + s[2]], max: [cx + s[3], y + s[4], cz + s[5]], mat };
      if (SHELL.has(s)) b.hollow = true;
      if (LINE.has(s)) b.shot = true;
      boxes.push(b);
    }
  }
  return { boxes, bodyOnly };
}
