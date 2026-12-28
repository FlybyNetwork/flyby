import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SEA } from "../sim/island.ts";
import {
  Ambience,
  BEDS,
  BED_LEVEL,
  DUCK_DEPTH,
  LOOP,
  OPEN_AIR,
  RATE,
  RMS_TARGET,
  SPOTS,
  SPOT_GAP,
  SPOT_LEVEL,
  SPOT_SPREAD,
  SpotClock,
  UNDER_WATER,
  bedMix,
  bedSamples,
  counter,
  making,
  pickSpot,
  placesOf,
  shoreDistance,
  spotSamples,
  type Job,
  type Places,
} from "./ambience.ts";
import { levels } from "./mix.ts";
import { defaults } from "../core/settings.ts";

// A strip of coast: land west of x = 200, sea east of it; the dock's pad on the shore, a town far west, woods to the south.
const ground = (x: number) => (x > 200 ? SEA - 5 : 0);
const town: [number, number][] = Array.from({ length: 30 }, (_, i) => [
  -200 + (i % 6) * 6,
  (Math.floor(i / 6) - 2) * 6,
]);
const trees: [number, number][] = Array.from({ length: 30 }, (_, i) => [(i % 6) * 5, -300 + Math.floor(i / 6) * 5]);
const houses = counter(town),
  places: Places = { ground, dock: [170, 200, -20, 20], built: (x, z) => 20 * houses(x, z), trees: counter(trees) };
const top = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1])[0][0];

describe("the ambience beds by where the listener stands", () => {
  it("the dock is harbour and sea, a town is town, the woods are woods", () => {
    const dock = bedMix([190, 1, 0], places),
      inTown = bedMix([-185, 1, 0], places),
      woods = bedMix([12, 1, -290], places);
    expect(dock.harbour).toBe(1);
    expect(dock.sea).toBeGreaterThan(0.8);
    expect(dock.town + dock.woods).toBe(0);
    expect(top(inTown)).toBe("town");
    expect(inTown.sea + inTown.harbour + inTown.woods).toBe(0);
    expect(top(woods)).toBe("woods");
    expect(woods.town + woods.sea + woods.harbour).toBe(0);
  });

  it("the sea grows louder as the shore nears, and is gone past its reach", () => {
    const at = [-100, 70, 110, 150, 190].map((x) => bedMix([x, 1, 200], places).sea);
    expect(at[0]).toBe(0);
    for (let i = 1; i < at.length; i++) expect(at[i]).toBeGreaterThan(at[i - 1]);
    expect(bedMix([250, SEA, 200], places).sea).toBe(1);
    expect(Math.abs(shoreDistance(ground, 190, 0) - 10)).toBeLessThan(5);
    expect(shoreDistance(ground, -500, 0)).toBe(140);
  });

  it("the wind rises with height and falls among buildings and trees", () => {
    const open = bedMix([-500, 1, 500], places).wind;
    expect(bedMix([-500, 60, 500], places).wind).toBeGreaterThan(open);
    expect(bedMix([-185, 1, 0], places).wind).toBeLessThan(open);
    expect(bedMix([12, 1, -290], places).wind).toBeLessThan(open);
  });

  it("counts buildings by the ground they stand on and each tree once, leaving out rocks and the dock", () => {
    const box = (x: number, h: number, mat?: "plaster" | "stone" | "sheet_metal", z = 0, w = 4) => ({
      min: [x, 0, z] as [number, number, number],
      max: [x + w, h, z + w] as [number, number, number],
      mat,
    });
    // An oak: a trunk and two limbs overlapping it in plan; a second tree apart; a container on the dock's pad.
    const oak = [
      box(20, 4, undefined, 0, 1),
      box(19, 8, undefined, 0, 2),
      box(20.5, 10, undefined, 0.5, 3),
      box(30, 6, undefined, 0, 1),
    ];
    const p = placesOf(
      {
        ground: () => 0,
        boxes: [box(0, 6, "plaster"), box(5, 1, "plaster"), box(10, 6, "stone"), ...oak, box(400, 3, "sheet_metal")],
        sheer: [3, 4, 5, 6],
      },
      [390, 420, -10, 10],
    );
    expect(p.built(5, 2)).toBe(16);
    expect(p.trees(5, 2)).toBe(2);
    expect(p.built(405, 2)).toBe(0);
  });
});

// The play world as play builds it (playWorld), when its build files are here.
const file = (path: string) => new URL(`../../${path}`, import.meta.url);
const FILES = ["public/terrain/island.bin", "public/models/italian.json", "public/models/italian.glb"].map(file);
describe.skipIf(!FILES.every(existsSync))("the beds in the play world", () => {});

describe("the spot sounds", () => {
  it("fall at the same times for the same seed, however often asked, never closer than the gap", () => {
    const a = new SpotClock(9),
      b = new SpotClock(9),
      all: number[] = [];
    for (let t = 0; t <= 600; t += 0.016) all.push(...a.due(t).map((s) => s.at));
    expect(b.due(600).map((s) => s.at)).toEqual(all);
    for (let i = 1; i < all.length; i++) expect(all[i] - all[i - 1]).toBeGreaterThanOrEqual(SPOT_GAP);
    expect(all.length).toBeGreaterThan(600 / (SPOT_GAP + SPOT_SPREAD));
    expect(all.length).toBeLessThanOrEqual(600 / SPOT_GAP);
    expect(new SpotClock(10).due(600).map((s) => s.at)).not.toEqual(all);
  });

  it("suit the place: gulls and creaks at the dock, dogs and clanks in town, birds in the woods, none in the open", () => {
    const kinds = (m: ReturnType<typeof bedMix>) => new Set(Array.from({ length: 50 }, (_, i) => pickSpot(m, i / 50)));
    expect([...kinds(bedMix([190, 1, 0], places))].sort()).toEqual(["clank", "creak", "gull"]);
    expect([...kinds(bedMix([-185, 1, 0], places))].sort()).toEqual(["clank", "dog"]);
    expect([...kinds(bedMix([12, 1, -290], places))]).toEqual(["bird"]);
    expect(pickSpot(bedMix([-500, 1, 500], places), 0.5)).toBeNull();
  });

  it("are made for every kind, short and at the target loudness", () => {
    for (const k of SPOTS) {
      const x = spotSamples(k, 0);
      expect(x.length / RATE).toBeGreaterThan(0.2);
      expect(x.length / RATE).toBeLessThan(3);
      expect(x.every(Number.isFinite)).toBe(true);
      expect(spotSamples(k, 0)).toEqual(x);
    }
  });
});

describe("the bed loops", () => {
  it("loop without a jump at the seam, the same for the same seed, at the target loudness", () => {
    for (const bed of BEDS) {
      const [l, r] = bedSamples(bed, 3);
      expect(l.length).toBe(LOOP * RATE);
      let step = 0;
      for (let i = 1; i < l.length; i++) step += Math.abs(l[i] - l[i - 1]);
      expect(Math.abs(l[0] - l[l.length - 1])).toBeLessThan(8 * (step / l.length) + 1e-3);
      const rms = Math.sqrt([...l, ...r].reduce((a, v) => a + v * v, 0) / (2 * l.length));
      expect(rms).toBeCloseTo(RMS_TARGET, 5);
      expect(bedSamples(bed, 3)[0]).toEqual(l);
    }
  });
});

// Enough of the Web Audio graph to see the gains and the filter the ambience sets.
class Param {
  value = 1;
  target = NaN;
  targets: number[] = [];
  at: number[] = [];
  cancelled: number[] = [];
  setTargetAtTime(v: number, t: number) {
    this.target = v;
    this.targets.push(v);
    this.at.push(t);
    return this;
  }
  cancelScheduledValues(t: number) {
    this.cancelled.push(t);
    return this;
  }
}
class Node {
  to: unknown[] = [];
  connect<T>(n: T) {
    this.to.push(n);
    return n;
  }
}
class FakeContext {
  currentTime = 0;
  gains: (Node & { gain: Param })[] = [];
  filters: (Node & { frequency: Param })[] = [];
  started = 0;
  createGain() {
    const g = Object.assign(new Node(), { gain: new Param() });
    this.gains.push(g);
    return g;
  }
  createBiquadFilter() {
    const f = Object.assign(new Node(), { type: "", Q: new Param(), frequency: new Param() });
    this.filters.push(f);
    return f;
  }
  createBuffer(_: number, len: number) {
    const data = [new Float32Array(len), new Float32Array(len)];
    return { duration: len / RATE, getChannelData: (c: number) => data[c] };
  }
  createBufferSource() {
    return Object.assign(new Node(), {
      buffer: null,
      loop: false,
      start: () => {
        this.started++;
      },
    });
  }
  createPanner() {
    return Object.assign(new Node(), {
      positionX: new Param(),
      positionY: new Param(),
      positionZ: new Param(),
      panningModel: "",
      rolloffFactor: 1,
    });
  }
}
const opened = (make = (j: Job) => Promise.resolve(making(j))) => {
  const c = new FakeContext(),
    out = new Node(),
    a = new Ambience(1, make);
  a.open(c as unknown as BaseAudioContext, out as unknown as AudioNode);
  // The chain's nodes in order: the muffle, the under-water level, the dip.
  return { c, a, muffle: c.filters[0], under: c.gains[0], dip: c.gains[1] };
};

describe("the ambience as it plays", () => {
  it("muffles and lowers the beds with the ears under the sea, and opens them again above it", () => {
    const { a, muffle, under, c } = opened();
    a.update([250, SEA - 2, 0], true, places);
    expect(muffle.frequency.target).toBe(UNDER_WATER.cutoff);
    expect(under.gain.target).toBe(UNDER_WATER.level);
    expect(UNDER_WATER.cutoff).toBeLessThan(500);
    c.currentTime = 0.5;
    a.update([250, SEA - 2, 0], true, places);
    expect(muffle.frequency.targets, "set again only when the ears go in or out").toHaveLength(1);
    c.currentTime = 1;
    a.update([190, 1, 0], false, places);
    expect(muffle.frequency.target).toBe(OPEN_AIR.cutoff);
    expect(under.gain.target).toBe(1);
  });

  it("sets each bed to its weight there, starting only the beds that are heard", async () => {
    const { a, c } = opened();
    a.update([190, 1, 0], false, places);
    await new Promise((r) => setTimeout(r, 0));
    expect(c.started).toBe(3); // sea, harbour, wind
    const beds = c.gains.slice(2);
    expect(beds.map((g) => g.gain.target)).toEqual([
      BED_LEVEL.sea * a.mix.sea,
      BED_LEVEL.harbour * a.mix.harbour,
      BED_LEVEL.wind * a.mix.wind,
    ]);
  });

  it("dips under a shot by its loudness and comes back; a quieter shot in the dip only holds it longer", () => {
    const { a, dip } = opened();
    a.duck(0, 1);
    expect(dip.gain.targets).toEqual([1 - DUCK_DEPTH, 1]);
    a.duck(0.1, 0.2);
    expect(dip.gain.targets.slice(2)).toEqual([1 - DUCK_DEPTH, 1]);
    expect(dip.gain.at.at(-1)).toBeCloseTo(0.4, 9);
    a.duck(0.1, 0.1);
    expect(dip.gain.targets, "inside the dip, nothing to change").toHaveLength(4);
    a.duck(5, 0.2);
    expect(dip.gain.targets.slice(4), "a shot after the dip has let go").toEqual([1 - DUCK_DEPTH * 0.2, 1]);
  });

  it("lets go of the dips for shots the death cam will never play", () => {
    const { a, c, dip } = opened();
    a.duck(2, 1);
    c.currentTime = 0.5;
    a.hush();
    expect(dip.gain.cancelled.at(-1)).toBe(0.5);
    expect(dip.gain.target).toBe(1);
    a.duck(2.1, 0.2);
    expect(dip.gain.targets.at(-2), "no old dip held over").toBe(1 - DUCK_DEPTH * 0.2);
  });

  it("makes spot sounds in the worker ahead of need and plays one when due, none under water or gone stale", async () => {
    const jobs: Job[] = [],
      { a, c } = opened((j) => {
        jobs.push(j);
        return Promise.resolve(making(j));
      }),
      due = new SpotClock(1).due(1e4).slice(0, 3),
      played = vi.spyOn(c, "createPanner");
    a.update([190, 1, 0], false, places);
    expect(
      jobs
        .filter((j) => "spot" in j)
        .map((j) => "spot" in j && j.spot)
        .sort(),
    ).toEqual(["clank", "clank", "clank", "creak", "creak", "creak", "gull", "gull", "gull"]);
    await new Promise((r) => setTimeout(r, 0));
    c.currentTime = due[0].at + 0.1;
    a.update([190, 1, 0], false, places);
    expect(played).toHaveBeenCalledTimes(1);
    const kind = pickSpot(a.mix, due[0].roll)!;
    expect(c.gains.at(-1)!.gain.value, "lifted by √2 as the step panner is").toBeCloseTo(
      Math.SQRT2 * SPOT_LEVEL[kind] * Math.min(1, 20 / due[0].metres),
      9,
    );
    c.currentTime = due[1].at + 0.1;
    a.update([250, SEA - 2, 0], true, places);
    c.currentTime = due[2].at + 5;
    a.update([190, 1, 0], false, places);
    expect(played, "under water, and late by seconds").toHaveBeenCalledTimes(1);
  });

  it("never waits on a spot not yet made", () => {
    const { a, c } = opened((j) => ("bed" in j ? Promise.resolve(making(j)) : new Promise(() => {}))),
      played = vi.spyOn(c, "createPanner");
    a.update([190, 1, 0], false, places);
    c.currentTime = new SpotClock(1).due(1e4)[0].at + 0.1;
    a.update([190, 1, 0], false, places);
    expect(played).not.toHaveBeenCalled();
  });

  it("plays on its own bus, which the ambience volume sets", () => {
    const l = levels({ ...defaults().audio, ambience: 0.3 }, false);
    expect(l.ambience).toBe(0.3);
    expect(levels({ ...defaults().audio, master: 0.8, muteOnBlur: true }, true).master).toBe(0);
  });
});

describe("the ambience worker failing", () => {
  afterEach(() => vi.unstubAllGlobals());
  const play = () => {
    const c = new FakeContext(),
      a = new Ambience();
    a.open(c as unknown as BaseAudioContext, new Node() as unknown as AudioNode);
    return { a, c };
  };

  it("a worker that cannot start is a page error, not a throw in the frame", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          throw new Error("no workers here");
        }
      },
    );
    expect(() => play().a.update([190, 1, 0], false, places)).not.toThrow();
    expect(error.mock.calls.flat().join(" ")).toMatch(/ambience worker failed.*no workers here/);
    error.mockRestore();
  });

  it("a worker that fails is a page error, ends what waited on it and is not used again", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {}),
      made: { onerror: (e: unknown) => void; terminate: () => void; ended: boolean }[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        onerror = (_: unknown) => {};
        ended = false;
        constructor() {
          made.push(this);
        }
        postMessage() {}
        terminate() {
          this.ended = true;
        }
      },
    );
    const { a, c } = play();
    a.update([190, 1, 0], false, places);
    made[0].onerror({ message: "boom", preventDefault() {} });
    expect(error.mock.calls.flat().join(" ")).toMatch(/ambience worker failed: boom/);
    expect(made[0].ended).toBe(true);
    c.currentTime = 1;
    a.update([12, 1, -290], false, places);
    expect(made, "the next sound asked for starts a fresh worker").toHaveLength(2);
    error.mockRestore();
  });
});
