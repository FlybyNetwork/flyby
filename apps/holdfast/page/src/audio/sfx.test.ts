import { describe, expect, it, vi } from "vitest";
import { TICK } from "../sim/numbers.ts";
import { WEAPONS, weaponById, type WeaponDef } from "../sim/weapons.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CUE_GAP,
  CUES,
  DRY,
  DUCK,
  RETRY_MS,
  SOUND_SPEED,
  Sfx,
  SHOT_REACH,
  VOICES,
  farCut,
  farGain,
  foldLift,
  freshTake,
  impactGain,
  loader,
  nextTake,
  preloadPaths,
} from "./sfx.ts";
import { MUFFLED, STEP_COUNT, TWIG_TAKES, leftAt, packOf, packTakes } from "./steps.ts";
import { madePack } from "./madePack.ts";
import { GUN_SOUND, VARIATIONS, soundFiles } from "./gunSounds.ts";
import { OUTPUTS, levels } from "./mix.ts";
import { defaults } from "../core/settings.ts";
import { Hearing, OWN_SEND, SEND, SPACES, muffleOf } from "./space.ts";
import type { Box } from "../sim/types.ts";

// Enough of the Web Audio graph to see what was started and stopped, and when.
class Param {
  value = 1;
  cancelled = NaN;
  target = NaN;
  setTargetAtTime(v: number) {
    this.target = v;
    return this;
  }
  cancelScheduledValues(t: number) {
    this.cancelled = t;
    return this;
  }
  setValueAtTime() {
    return this;
  }
  linearRampToValueAtTime() {
    return this;
  }
  exponentialRampToValueAtTime() {
    return this;
  }
}
class Node {
  to: unknown[] = [];
  connect<T>(n: T) {
    this.to.push(n);
    return n;
  }
  disconnect() {
    this.to = [];
  }
}
class Source extends Node {
  buffer: { duration: number; path?: string } | null = null;
  playbackRate = new Param();
  loopStart = 0;
  startAt = NaN;
  stopAt = Infinity;
  loop = false;
  constructor(private readonly ctx: FakeContext) {
    super();
  }
  start(t = 0) {
    this.startAt = t;
  }
  /** As Web Audio: a time already past means now. */
  stop(t = 0) {
    this.stopAt = Math.min(this.stopAt, Math.max(t, this.ctx.currentTime));
  }
  sounding(t: number) {
    return (
      this.startAt <= t &&
      t < Math.min(this.stopAt, this.loop ? Infinity : this.startAt + this.buffer!.duration / this.playbackRate.value)
    );
  }
}
class FakeContext {
  currentTime = 0;
  state = "running";
  sampleRate = 48000;
  destination = new Node();
  sources: Source[] = [];
  gains: { gain: Param }[] = [];
  createBufferSource() {
    const s = new Source(this);
    this.sources.push(s);
    return s;
  }
  createGain() {
    const g = Object.assign(new Node(), { gain: new Param() });
    this.gains.push(g);
    return g;
  }
  panners: { positionX: Param; positionY: Param; positionZ: Param; rolloffFactor: number }[] = [];
  listener = {
    positionX: new Param(),
    positionY: new Param(),
    positionZ: new Param(),
    forwardX: new Param(),
    forwardY: new Param(),
    forwardZ: new Param(),
    upX: new Param(),
    upY: new Param(),
    upZ: new Param(),
  };
  createPanner() {
    const p = Object.assign(new Node(), {
      positionX: new Param(),
      positionY: new Param(),
      positionZ: new Param(),
      refDistance: 1,
      rolloffFactor: 1,
      distanceModel: "",
      panningModel: "",
    });
    this.panners.push(p);
    return p;
  }
  shapers: { curve: Float32Array | null; to: unknown[] }[] = [];
  createWaveShaper() {
    const s = Object.assign(new Node(), { curve: null });
    this.shapers.push(s);
    return s;
  }
  compressors: { threshold: Param; knee: Param; ratio: Param; attack: Param; release: Param; to: unknown[] }[] = [];
  createDynamicsCompressor() {
    const c = Object.assign(new Node(), {
      threshold: new Param(),
      knee: new Param(),
      ratio: new Param(),
      attack: new Param(),
      release: new Param(),
    });
    this.compressors.push(c);
    return c;
  }
  filters: { type: string; frequency: Param }[] = [];
  createBiquadFilter() {
    const f = Object.assign(new Node(), { type: "", Q: new Param(), frequency: new Param() });
    this.filters.push(f);
    return f;
  }
  createConvolver() {
    return Object.assign(new Node(), { buffer: null });
  }
  oscs: (Node & { startAt: number })[] = [];
  createOscillator() {
    const o = Object.assign(new Node(), {
      type: "",
      frequency: new Param(),
      startAt: NaN,
      start(t = 0) {
        o.startAt = t;
      },
      stop() {},
    });
    this.oscs.push(o);
    return o;
  }
  createBuffer(_: number, len: number) {
    return { duration: len / 48000, getChannelData: () => new Float32Array(len) };
  }
  resume() {
    return Promise.resolve();
  }
}
const settle = () => new Promise((r) => setTimeout(r, 0));
/** An Sfx on the fake graph whose recordings have all arrived, each `seconds` long. */
async function loaded<T extends Sfx = Sfx>(
  guns: WeaponDef[],
  seconds = 0.7,
  Make: new (...a: ConstructorParameters<typeof Sfx>) => T = Sfx as never,
) {
  const ctx = new FakeContext();
  const sfx = new Make(
    () => ctx as unknown as AudioContext,
    (_, path) => Promise.resolve({ duration: seconds, path } as unknown as AudioBuffer),
  );
  sfx.wake();
  for (const g of guns) sfx.prime(g);
  await settle();
  ctx.sources.length = 0;
  return { ctx, sfx };
}

type V = readonly [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => {
  const l = Math.hypot(...a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : a;
};

/** Each ear's share of a source as the Web Audio spec's equal-power panner gives it one channel, heard by ears at `ear`
 *  facing the listener's forward; a path to the output with no panner on it reaches both ears alike. */
function ears(ctx: FakeContext, src: Source, ear: V): [left: number, right: number] {
  const panners = new Set<unknown>(ctx.panners);
  let pan: FakeContext["panners"][number] | undefined;
  for (let n: { to: unknown[] } | undefined = src; n && !pan; n = n.to[0] as { to: unknown[] } | undefined)
    if (panners.has(n)) pan = n as never;
  if (!pan) return [1, 1];
  const l = ctx.listener,
    forward = unit([l.forwardX.value, l.forwardY.value, l.forwardZ.value]);
  const right = unit(cross(forward, [l.upX.value, l.upY.value, l.upZ.value])),
    up = cross(right, forward);
  const to = unit(sub([pan.positionX.value, pan.positionY.value, pan.positionZ.value], ear)),
    along = dot(to, up);
  const flat = unit(sub(to, [up[0] * along, up[1] * along, up[2] * along]));
  let az = (Math.acos(Math.max(-1, Math.min(1, dot(flat, right)))) * 180) / Math.PI;
  if (dot(flat, forward) < 0) az = 360 - az;
  az = az <= 270 ? 90 - az : 450 - az;
  if (az > 90) az = 180 - az;
  else if (az < -90) az = -180 - az;
  const x = ((az + 90) / 180) * (Math.PI / 2);
  return [Math.cos(x), Math.sin(x)];
}

describe("the body's own steps", () => {
  // Play mode's ears, from the body's feet by its facing (right, up, back): the eye in first person; the chase camera,
  // 0.45 m right of the eye, 0.25 m over it and 3 m back, in third. The drawn camera trails the newest tick by up to one.
  const VIEWS = { first: [0, 1.6, 0.1], third: [0.45, 1.85, 3] } as const;
  const MOVES = {
    "strafing right": [6, 0],
    "strafing left": [-6, 0],
    "turning right": [0, 3],
    "turning left": [0, -3],
  } as const;

  /** The widest gap between the ears, dB (left over right), over a second of steps; heard by ears where they are set and by
   *  ears a centimetre to either side of that, as a browser can hold the listener a step apart from the sound's place. */
  async function gap(view: keyof typeof VIEWS, [speed, turn]: readonly [number, number]) {
    const { ctx, sfx } = await loaded([]),
      [r, u, b] = VIEWS[view],
      gaps: number[] = [];
    await sfx.preload([]);
    let x = 120.3,
      yaw = 0;
    for (let frame = 0; frame < 60; frame++) {
      x += speed / 60;
      yaw += turn / 60;
      const fx = Math.sin(yaw),
        fz = -Math.cos(yaw),
        rx = Math.cos(yaw),
        rz = Math.sin(yaw),
        drawn = x - speed * TICK * 0.5;
      const ear: V = [drawn + r * rx - b * fx, u, -40.7 + r * rz - b * fz],
        body: V = [x, 0, -40.7];
      sfx.hear([...ear], [fx, 0, fz], [...body]);
      if (frame % 15 === 0) sfx.step("grass", 1);
      for (const s of ctx.sources.filter((s) => s.buffer!.path!.startsWith("steps/"))) {
        for (const off of [-0.01, 0, 0.01]) {
          const [left, right] = ears(ctx, s, [ear[0] + off * rx, ear[1], ear[2] + off * rz]);
          gaps.push(20 * Math.log10(left / right));
        }
      }
    }
    return gaps.reduce((a, g) => (Math.abs(g) > Math.abs(a) ? g : a), 0);
  }

  for (const view of ["first", "third"] as const) {
    it(`are heard alike in both ears, ${view} person, strafing either way and turning either way`, async () => {
      const gaps = Object.fromEntries(
        await Promise.all(Object.entries(MOVES).map(async ([k, m]) => [k, Number((await gap(view, m)).toFixed(1))])),
      );
      expect(gaps).toEqual({ "strafing right": 0, "strafing left": 0, "turning right": 0, "turning left": 0 });
    });
  }
});

describe("the first shot", () => {
  it("is the recording, not the stand-in, once the gun has been held", async () => {
    const gun = WEAPONS[0],
      made = () => {
        const ctx = new FakeContext();
        return {
          ctx,
          sfx: new Sfx(
            () => ctx as unknown as AudioContext,
            (_, path) => Promise.resolve({ duration: 0.7, path } as unknown as AudioBuffer),
          ),
        };
      };
    const cold = made(),
      held = made();
    cold.sfx.shot(gun);
    held.sfx.hold(gun);
    await settle();
    held.sfx.shot(gun);
    const fired = (c: FakeContext) =>
      c.sources.some((s) => String((s.buffer as { path?: string } | null)?.path).includes("fire"));
    expect([fired(cold.ctx), fired(held.ctx)]).toEqual([false, true]);
  });

  it("is not what starts the sound: the click into the game resumes a context the loading screen left suspended", async () => {
    const gun = WEAPONS[0],
      ctx = new FakeContext();
    ctx.state = "suspended";
    ctx.resume = () => {
      ctx.state = "running";
      return Promise.resolve();
    };
    const sfx = new Sfx(
      () => ctx as unknown as AudioContext,
      (_, path) => Promise.resolve({ duration: 0.7, path } as unknown as AudioBuffer),
    );
    const resume = ctx.resume;
    ctx.resume = () => Promise.resolve();
    await sfx.preload([gun]);
    ctx.resume = resume;
    sfx.hold(gun);
    expect(ctx.state).toBe("running");
  });

  it("a start the browser refuses outside a gesture is no error, and the gesture itself starts it", async () => {
    const ctx = new FakeContext(),
      sfx = new Sfx(
        () => ctx as unknown as AudioContext,
        () => new Promise<AudioBuffer>(() => {}),
      ),
      refused: unknown[] = [];
    const note = (e: unknown) => refused.push(e);
    process.on("unhandledRejection", note);
    try {
      ctx.state = "suspended";
      ctx.resume = () => Promise.reject(new DOMException("not allowed", "NotAllowedError"));
      sfx.hold(WEAPONS[0]);
      await settle();
      expect(refused).toEqual([]);
      ctx.resume = () => {
        ctx.state = "running";
        return Promise.resolve();
      };
      sfx.wake();
      expect(ctx.state).toBe("running");
    } finally {
      process.off("unhandledRejection", note);
    }
  });
});

describe("footstep sounds", () => {
  it("never plays a take that was one of the last three, so nothing comes twice running or round in twos or threes", () => {
    for (const n of [6, 5, 4, 3, 2]) {
      const bar = n === 2 ? 1 : Math.min(3, n - 2),
        played: number[] = [];
      for (let k = 0; k < 600; k++) {
        const take = freshTake(played.slice(-3), n);
        expect(played.slice(-bar)).not.toContain(take);
        played.push(take);
      }
      expect(new Set(played).size).toBe(n);
    }
    expect(freshTake([], 1)).toBe(0);
  });

  it("plays a recording of the surface, never the same take twice running, louder for a louder step", async () => {
    const { ctx, sfx } = await loaded([]);
    sfx.step("stone", 1);
    sfx.step("wood", 1);
    await settle();
    ctx.sources.length = 0;
    const gains: number[] = [],
      all: number[] = [];
    const real = ctx.createGain.bind(ctx);
    ctx.createGain = () => {
      const g = real();
      gains.push(0);
      Object.defineProperty(g.gain, "value", {
        set: (v: number) => {
          gains[gains.length - 1] = v;
          all.push(v);
        },
        get: () => 1,
      });
      return g;
    };
    for (let k = 0; k < 40; k++) sfx.step(k % 2 ? "stone" : "wood", k < 20 ? 1 : 0.25);
    const paths = ctx.sources.map((s) => s.buffer!.path!);
    expect(paths).toHaveLength(40);
    // Which takes come up is chance: all are of the surface's set, and more than two of each are heard.
    expect(paths.every((q) => /^steps\/(floor-drive|wood-kirk)-[1-6]$/.test(q))).toBe(true);
    expect(new Set(paths).size).toBeGreaterThan(5);
    for (const on of ["floor-drive", "wood-kirk"]) {
      const mine = paths.filter((q) => q.startsWith(`steps/${on}-`));
      expect(mine.every((q, i) => i === 0 || q !== mine[i - 1])).toBe(true);
    }
    expect(gains[0]).toBeGreaterThan(gains[39]);
    expect(gains[39]).toBeGreaterThan(0);
    sfx.wake();
    expect(ctx.sources).toHaveLength(40);
    // The second foot of a landing starts a moment later.
    sfx.step("grass", 1);
    await settle();
    const n = ctx.sources.length;
    sfx.step("grass", 1, 0.045);
    expect(ctx.sources[n].startAt).toBeCloseTo(ctx.currentTime + 0.045, 6);
    expect(ctx.sources[n].buffer!.path).toMatch(/^steps\/dirt-drive-/);
    // Told where the ears and the body are, a step is turned down by the ears' distance from the body, and centred.
    sfx.hear([0, 6, 8], [0, -0.6, -0.8], [0, 0, 0]);
    sfx.step("grass", 1);
    expect([ctx.listener.positionY.value, ctx.listener.forwardZ.value]).toEqual([6, -0.8]);
    expect(ctx.panners).toHaveLength(0);
    // 10 m off, a sprint's step (it carries 48 m) is a fifth of itself less a little; a crouched one (12 m) is nearly gone.
    expect(all[all.length - 2]).toBeCloseTo(0.2 * (1 - (10 / 48) ** 2), 6);
    sfx.step("grass", 0.18);
    expect(all[all.length - 2]).toBeCloseTo(0.2 * (1 - (10 / 12) ** 2), 6);
    // Nothing is left at a sound's reach or past it, and all of it within 2 m.
    expect([leftAt(48, 48), leftAt(100, 48), leftAt(1.6, 48) > 0.99, leftAt(4, 4), leftAt(3, 4) > 0]).toEqual([
      0,
      0,
      true,
      0,
      true,
    ]);
  });
  it("keeps the last good pose when told a non-finite one, so no audio parameter is set to NaN", async () => {
    const { ctx, sfx } = await loaded([weaponById("g17")], 0.7);
    sfx.hear([1, 2, 3], [0, 0, -1], [1, 0, 3]);
    sfx.step("grass", 1);
    const sets: number[] = [];
    for (const k of ["positionX", "positionY", "positionZ", "forwardX", "forwardY", "forwardZ"] as const) {
      Object.defineProperty(ctx.listener[k], "value", { set: (v: number) => sets.push(v), get: () => 1 });
    }
    const real = ctx.createGain.bind(ctx);
    ctx.createGain = () => {
      const g = real();
      Object.defineProperty(g.gain, "value", { set: (v: number) => sets.push(v), get: () => 1 });
      return g;
    };
    sfx.hear([NaN, 2, 3], [0, 0, -1], [1, 0, 3]);
    sfx.hear([1, 2, 3], [0, NaN, 0], [1, 0, 3]);
    sfx.hear([1, 2, 3], [0, 0, -1], [1, Infinity, 3]);
    expect(sets).toEqual([]);
    sfx.hear([1, 2, 4], [0, 0, -1], [1, 0, 3]);
    expect(sets.length).toBeGreaterThan(0);
    expect(sets.every(Number.isFinite)).toBe(true);
  });
});

describe("gun sound choice and mixing", () => {
  it("never plays the same take twice running, and uses every take", () => {
    let last = -1;
    const used = new Set<number>();
    for (let i = 0; i < 10000; i++) {
      const k = nextTake(last, VARIATIONS);
      expect(k).not.toBe(last);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(VARIATIONS);
      used.add(k);
      last = k;
    }
    expect(used.size).toBe(VARIATIONS);
  });
  it(`keeps no more than ${VOICES} shots of one gun sounding through a 30-round burst`, async () => {
    const vesper = weaponById("warden"),
      { ctx, sfx } = await loaded([vesper], 0.7),
      gap = 60 / vesper.rpm;
    for (let i = 0; i < 30; i++) {
      ctx.currentTime = i * gap;
      sfx.shot(vesper, i * gap);
    }
    const shots = ctx.sources;
    expect(shots).toHaveLength(30);
    // Each shot a recorded take of the gun, never the one before it.
    expect(shots.every((s) => /^guns\/warden\/fire-\d$/.test(s.buffer!.path!))).toBe(true);
    for (let i = 1; i < 30; i++) expect(shots[i].buffer!.path).not.toBe(shots[i - 1].buffer!.path);
    for (const s of shots)
      for (const t of [s.startAt, s.startAt + 0.001, s.startAt + gap / 2])
        expect(shots.filter((x) => x.sounding(t)).length).toBeLessThanOrEqual(VOICES);
  });
  it("keeps another shooter with the same gun out of the player's voices and takes", async () => {
    const kestrel = weaponById("warden"),
      { ctx, sfx } = await loaded([kestrel]);
    const stops: number[] = [],
      ducks: number[] = [];
    for (let i = 0; i < 12; i++) {
      ctx.currentTime = i * 0.1;
      sfx.shot(kestrel, i * 0.1);
      const own = ctx.sources[ctx.sources.length - 1];
      // A sentry fires in the same frame, at the audio clock's now: before the player's shot, which is a lead ahead.
      for (let k = 0; k < 4; k++) sfx.shot(kestrel, undefined, "sentry");
      stops.push(own.stopAt);
      ducks.push(own.startAt);
    }
    const own = ctx.sources.filter(
      (s) => s.startAt > ctx.currentTime || (stops.includes(s.stopAt) && ducks.includes(s.startAt)),
    );
    // No shot of the player's is stopped before it starts, and their takes still never repeat twice running.
    for (const s of own) expect(s.stopAt).toBeGreaterThan(s.startAt);
    const mine = ctx.sources.filter((_, i) => i % 5 === 0);
    for (let i = 1; i < mine.length; i++) expect(mine[i].buffer!.path).not.toBe(mine[i - 1].buffer!.path);
    for (const s of mine) expect(s.stopAt).toBeGreaterThan(s.startAt);
  });
  it("turns another player's shot down by its distance on the world sounds' curve: one at 300 m against one at 5 m", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden]);
    const level = (metres: number | undefined, who: string) => {
      sfx.shot(warden, undefined, who, metres);
      return ctx.gains[ctx.gains.length - 1].gain.value;
    };
    const near = level(5, "seat1"),
      far = level(300, "seat2");
    expect(level(undefined, "own"), "the player's own").toBe(1);
    expect(near / far).toBeCloseTo(farGain(5) / farGain(300, SHOT_REACH), 9);
    expect(near / far).toBeGreaterThan(3);
  });

  it("dips the ambience under each shot by how loud it is heard, and lets the dips go on hush", async () => {
    const warden = weaponById("warden"),
      { sfx } = await loaded([warden]);
    const duck = vi.spyOn(sfx.ambience, "duck"),
      hush = vi.spyOn(sfx.ambience, "hush");
    sfx.shot(warden, undefined, "seat1", 300);
    expect(duck).toHaveBeenCalledTimes(1);
    expect(duck.mock.calls[0][1]).toBeCloseTo(farGain(300, SHOT_REACH), 9);
    sfx.hush();
    expect(hush).toHaveBeenCalledTimes(1);
  });

  it("schedules each reload part at its fraction of the rules' reload time", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden]);
    sfx.reload(warden, warden.reloadEmpty, true);
    const parts = [...GUN_SOUND.warden.reload, ...GUN_SOUND.warden.empty];
    expect(ctx.sources.map((s) => s.startAt)).toEqual(parts.map(([, at]) => at * warden.reloadEmpty));
  });
});

describe("the packed steps", () => {
  // The real loader over files made up here: the packs whole, and no packed take at an address of its own.
  const made = (path: string) => new TextEncoder().encode(`the recording ${path}`);
  const served = async (url: string): Promise<ArrayBuffer> => {
    const pack = /^\/audio\/packs\/(.+)\.pack$/.exec(url)?.[1],
      path = url.slice("/audio/".length, -".m4a".length);
    if (pack) return madePack(packTakes(pack).map((p) => [p, made(p)]));
    if (packOf(path)) throw new Error(`${url} is not served`);
    return made(path).buffer;
  };

  it("counts the sounds stage up take by take to every take, packed or not", async () => {
    const { sfx } = counted(true),
      counts: [number, number][] = [];
    await sfx.preload([], (done, of) => counts.push([done, of]));
    const of = counts[0][1];
    expect(counts.map(([d]) => d)).toEqual(Array.from({ length: of }, (_, k) => k + 1));
    expect(counts.every(([, n]) => n === of)).toBe(true);
    expect(of).toBeGreaterThanOrEqual(Object.values(STEP_COUNT).reduce((n, c) => n + c, 0) + TWIG_TAKES);
  });

  const settle = () => new Promise((r) => setTimeout(r, 20));
  /** The served files, but the first `bad` fetches of the steps pack fail with `how`; counts the pack's fetches. */
  function flaky(bad: number, how: "reject" | "html") {
    let t = 0,
      asked = 0;
    const get = async (url: string) => {
      if (url !== "/audio/packs/steps.pack" || ++asked > bad) return served(url);
      if (how === "reject") throw new Error("offline");
      return new TextEncoder().encode("<!doctype html><title>Not here</title>").buffer as ArrayBuffer;
    };
    return {
      get,
      now: () => t,
      wait: (ms: number) => {
        t += ms;
      },
      asked: () => asked,
    };
  }

  it("plays a packed surface again after the first fetch of its pack failed, asking at most once a wait", async () => {
    const net = flaky(1, "reject"),
      ctx = Object.assign(new FakeContext(), { decodeAudioData: async () => ({ duration: 0.3 }) });
    const sfx = new Sfx(() => ctx as unknown as AudioContext, loader(net.get, net.now));
    await sfx.preload([]);
    expect(net.asked()).toBe(1);
    // Steps within the wait ask nothing of the server.
    for (let k = 0; k < 5; k++) {
      sfx.step("grass", 1);
      await settle();
    }
    expect(net.asked()).toBe(1);
    net.wait(RETRY_MS);
    sfx.step("grass", 1);
    sfx.step("leaves", 1);
    await settle();
    expect(net.asked()).toBe(2);
    for (const on of ["grass", "leaves", "gravel", "wood"] as const)
      for (let k = 0; k < 6; k++) {
        ctx.sources.length = 0;
        sfx.step(on, 1);
        expect(ctx.sources, on).toHaveLength(1);
      }
    expect(net.asked()).toBe(2);
  });

  it("fetches a pack again at once when its early fetch failed", async () => {
    const net = flaky(1, "reject"),
      load = loader(net.get, net.now),
      c = { decodeAudioData: async (b: ArrayBuffer) => b } as unknown as BaseAudioContext;
    load.early("steps/gravel-kirk-1");
    await settle();
    expect(net.asked()).toBe(1);
    await load(c, "steps/gravel-kirk-1");
    expect(net.asked()).toBe(2);
  });

  it("fetches a pack again, after the wait, when what arrived was not a pack", async () => {
    const net = flaky(1, "html"),
      load = loader(net.get, net.now),
      c = { decodeAudioData: async (b: ArrayBuffer) => b } as unknown as BaseAudioContext;
    await expect(load(c, "steps/gravel-kirk-1")).rejects.toThrow(/not a whole pack/);
    await expect(load(c, "steps/gravel-kirk-2")).rejects.toThrow();
    expect(net.asked()).toBe(1);
    net.wait(RETRY_MS);
    const [a, b] = await Promise.all([load(c, "steps/gravel-kirk-1"), load(c, "steps/wood-kirk-1")]);
    expect(new Uint8Array(a as unknown as ArrayBuffer)).toEqual(made("steps/gravel-kirk-1"));
    expect(new Uint8Array(b as unknown as ArrayBuffer)).toEqual(made("steps/wood-kirk-1"));
    expect(net.asked()).toBe(2);
  });

  /** The packs as served and a few bytes for any other file, fetches counted by URL; decodes counted, each failing
   *  unless `decodes`; `t` the loader's clock; `paths` every recording asked for. */
  function counted(
    decodes: boolean,
    get: (url: string) => Promise<ArrayBuffer> = async (url) =>
      url.endsWith(".pack") ? served(url) : new ArrayBuffer(8),
  ) {
    const urls = new Map<string, number>(),
      paths = new Set<string>(),
      net = { t: 0, decoded: 0 };
    const ctx = Object.assign(new FakeContext(), {
      decodeAudioData: async () => {
        net.decoded++;
        if (!decodes) throw new Error("no decoder");
        return { duration: 0.3 };
      },
    });
    const load = loader(
      (url) => {
        urls.set(url, (urls.get(url) ?? 0) + 1);
        return get(url);
      },
      () => net.t,
    );
    return {
      ctx,
      urls,
      net,
      paths,
      sfx: new Sfx(
        () => ctx as unknown as AudioContext,
        (c, p) => {
          paths.add(p);
          return load(c, p);
        },
      ),
    };
  }
  const gun = WEAPONS[0];

  it("fetches each recording once when preload follows an early fetch of what it asks for", async () => {
    const urls = new Map<string, number>(),
      ctx = Object.assign(new FakeContext(), { decodeAudioData: async () => ({ duration: 0.3 }) });
    const load = loader(
      async (url) => {
        urls.set(url, (urls.get(url) ?? 0) + 1);
        return url.endsWith(".pack") ? served(url) : new ArrayBuffer(8);
      },
      () => 0,
    );
    const sfx = new Sfx(() => ctx as unknown as AudioContext, load);
    for (const p of preloadPaths([gun])) load.early(p);
    const early = new Set(urls.keys());
    await sfx.preload([gun]);
    expect(early.size).toBeGreaterThan(2);
    // Music is opened with the sound and is not preload's.
    expect([...urls.keys()].filter((u) => !u.startsWith("/audio/music/"))).toEqual([...early]);
    expect([...urls.values()].every((n) => n === 1)).toBe(true);
  });

  it("downloads and decodes a gun's recording once across ten shots when it cannot be decoded", async () => {
    const { sfx, urls, net } = counted(false);
    for (let k = 0; k < 10; k++) {
      sfx.shot(gun);
      await settle();
      net.t += RETRY_MS;
    }
    expect(urls.size).toBeGreaterThan(0);
    expect([...urls.values()].every((n) => n === 1)).toBe(true);
    expect(net.decoded).toBe(urls.size);
  });

  it("fetches a pack once and decodes each take once across ten steps when its takes cannot be decoded", async () => {
    const { sfx, urls, net, paths } = counted(false);
    for (let k = 0; k < 10; k++) {
      sfx.step("leaves", 1);
      await settle();
      net.t += RETRY_MS;
    }
    expect(urls.get("/audio/packs/steps.pack")).toBe(1);
    expect([...urls.values()].every((n) => n === 1)).toBe(true);
    for (const p of packTakes("steps")) expect(paths.has(p), p).toBe(true);
    expect(net.decoded).toBe(paths.size);
  });

  it("does not download a gun's recording again after its download failed", async () => {
    const { sfx, urls, net } = counted(true, async () => {
      throw new Error("offline");
    });
    for (let k = 0; k < 10; k++) {
      sfx.shot(gun);
      await settle();
      net.t += RETRY_MS;
    }
    expect(urls.size).toBeGreaterThan(0);
    expect([...urls.values()].every((n) => n === 1)).toBe(true);
  });

  it("keeps a recording one load stored when another load of it fails later", async () => {
    const ctx = new FakeContext(),
      asked = new Set<string>();
    const sfx = new Sfx(
      () => ctx as unknown as AudioContext,
      (_, p) => {
        if (asked.has(p)) return Promise.resolve({ duration: 0.3 } as unknown as AudioBuffer);
        asked.add(p);
        return new Promise((_, no) => setTimeout(() => no(new Error("late")), 10));
      },
    );
    sfx.hold(gun);
    await sfx.preload([gun]);
    await settle();
    const recorded = (sfx as unknown as { recorded: Map<string, unknown> }).recorded;
    for (const p of soundFiles(gun.id)) expect(recorded.get(p), p).toBeTruthy();
  });
});

describe("gunfire by distance", () => {
  it("is full within 2 m, then 3 to 4 dB down each doubling out to 25 m: a shot beside the player is nearer than one 5 m off", () => {
    const db = (m: number) => 20 * Math.log10(farGain(m));
    expect(farGain(1)).toBe(1);
    expect(farGain(2)).toBeCloseTo(1, 9);
    expect(db(2) - db(5)).toBeGreaterThan(4);
    for (const [a, b] of [
      [2, 5],
      [5, 10],
      [10, 25],
    ]) {
      const perDoubling = (db(a) - db(b)) / Math.log2(b / a);
      expect(perDoubling).toBeGreaterThanOrEqual(3);
      expect(perDoubling).toBeLessThanOrEqual(4);
    }
  });
  it("an impact is gone at 35 m", () => {
    expect(impactGain(0)).toBe(1);
    expect(impactGain(20)).toBeLessThan(0.2);
    expect(impactGain(35)).toBe(0);
    expect(impactGain(200)).toBe(0);
  });
});

describe("sounds from a place in the world", () => {
  it("another player's shot is played from where it was fired, the player's own from no place", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden]);
    sfx.shot(warden, undefined, "own");
    expect(ctx.panners).toHaveLength(0);
    sfx.shot(warden, undefined, "seat3", 40, [12, 1.5, -38]);
    expect(ctx.panners.map((p) => [p.positionX.value, p.positionY.value, p.positionZ.value, p.rolloffFactor])).toEqual([
      [12, 1.5, -38, 0],
    ]);
  });
  it("a stereo recording is folded to one channel before it is placed, keeping its energy", async () => {
    const n = 4800,
      left = new Float32Array(n),
      right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = Math.sin(i * 0.3);
      right[i] = Math.sin(i * 0.3 + 1.2);
    }
    const stereo = (path: string) =>
      ({
        duration: 0.1,
        path,
        numberOfChannels: 2,
        getChannelData: (k: number) => (k ? right : left),
      }) as unknown as AudioBuffer;
    const ctx = new FakeContext(),
      sfx = new Sfx(
        () => ctx as unknown as AudioContext,
        (_, path) => Promise.resolve(stereo(path)),
      );
    const g17 = weaponById("g17");
    sfx.wake();
    sfx.prime(g17);
    await settle();
    const gains = ctx.gains.length;
    sfx.shot(g17, undefined, "seat1", 2, [2, 1.6, 0]);
    expect(
      ctx.panners.map((p) => [
        (p as unknown as PannerNode).channelCount,
        (p as unknown as PannerNode).channelCountMode,
      ]),
    ).toEqual([[1, "explicit"]]);
    const lift = ctx.gains[ctx.gains.length - 1].gain.value;
    expect(ctx.gains.length - gains).toBe(2);
    expect(lift).toBeCloseTo(foldLift(stereo("x")), 9);
    // Energy kept: the folded channel times the lift carries the mean of the two sides' energy.
    let both = 0,
      folded = 0;
    for (let i = 0; i < n; i++) {
      both += (left[i] ** 2 + right[i] ** 2) / 2;
      folded += ((left[i] + right[i]) / 2) ** 2;
    }
    expect(folded * lift ** 2).toBeCloseTo(both, 3);
  });
  it("the fold lift is 1 for a recording whose sides are alike, 3 dB for unalike sides and at most 6 dB", () => {
    const of = (l: number[], r: number[]) =>
      foldLift({ getChannelData: (k: number) => Float32Array.from(k ? r : l) } as unknown as AudioBuffer);
    expect(of([0.5, -0.2, 0.1], [0.5, -0.2, 0.1])).toBeCloseTo(1, 9);
    expect(of([1, 0, 1, 0], [0, 1, 0, 1])).toBeCloseTo(Math.SQRT2, 9);
    expect(of([1, -1], [-0.99, 0.99])).toBe(2);
  });
  it("with directional sound off, a placed shot ahead is as loud in each ear as with it on, and the own step unchanged", async () => {
    // The equal-power panner gives a one-channel input cos 45° in each ear when ahead; the HRTF one about all of it.
    const sounds = async (hrtf: boolean) => {
      vi.spyOn(Math, "random").mockReturnValue(0.3);
      const g17 = weaponById("g17"),
        { ctx, sfx } = await loaded([g17]);
      sfx.hrtf = hrtf;
      sfx.hear([0, 1.6, 0], [0, 0, -1], [0, 0, 0]);
      sfx.step("grass", 1);
      await settle();
      const level = (make: () => void) => {
        const from = ctx.gains.length;
        make();
        return ctx.gains.length > from ? ctx.gains.slice(from).reduce((p, g) => p * g.gain.value, 1) : NaN;
      };
      const out = [level(() => sfx.shot(g17, undefined, "seat1", 2, [0, 1.6, -2])), level(() => sfx.step("grass", 1))];
      vi.restoreAllMocks();
      return out;
    };
    const on = await sounds(true),
      off = await sounds(false);
    expect(
      on.every((g) => g > 0),
      "each sound made its gains",
    ).toBe(true);
    expect(off[0] * Math.SQRT1_2).toBeCloseTo(on[0], 9);
    // The body's own step meets no panner, so the setting leaves it as it is.
    expect(off[1]).toBeCloseTo(on[1], 9);
  });
  it("another's shot arrives after the time sound takes to cross the distance: 500 m off, about a second and a half late", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden]);
    ctx.currentTime = 2;
    sfx.shot(warden, undefined, "seat1", 500, [500, 1.5, 0]);
    expect(ctx.sources[ctx.sources.length - 1].startAt).toBeCloseTo(2 + 500 / SOUND_SPEED, 9);
    sfx.shot(warden, undefined, "own");
    expect(ctx.sources[ctx.sources.length - 1].startAt, "the player's own at once").toBe(2);
  });
  it("a near shot is neither cut nor turned down by far shooters firing with it", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden]);
    sfx.shot(warden, undefined, "sentry0", 2, [2, 1.5, 0]);
    const near = ctx.sources[ctx.sources.length - 1],
      level = ctx.gains[ctx.gains.length - 1];
    const ducked = vi.spyOn(level.gain, "setTargetAtTime");
    for (let k = 1; k <= 2 * VOICES; k++) sfx.shot(warden, undefined, `sentry${k}`, 40 + k, [40 + k, 1.5, 0]);
    expect(near.stopAt).toBe(Infinity);
    expect(ducked).not.toHaveBeenCalled();
    expect(level.gain.value).toBe(1);
  });
  it("a Warden shot is faded before its recording's echo, and a later shot does not bring that tail back up", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden]),
      dry = DRY.warden;
    const fired = (at: number) => {
      ctx.currentTime = at;
      sfx.shot(warden);
      return vi.spyOn(ctx.gains[ctx.gains.length - 1].gain, "setTargetAtTime") as unknown as {
        mock: { calls: number[][] };
      };
    };
    const first = fired(1);
    fired(1 + dry.from / 2);
    expect(first.mock.calls.map(([to, , over]) => [to, over])).toEqual([[DUCK, 0.015]]);
    const second = fired(1.5);
    fired(1.5 + dry.from + 0.2);
    expect(second.mock.calls).toEqual([]);
    expect(dry.from).toBeGreaterThanOrEqual(0.1);
    for (const d of Object.values(DRY)) expect(20 * Math.log10(Math.exp(-(0.4 - d.from) / d.over))).toBeLessThan(-30);
  });
  it("a bullet striking the world is played from where it struck", async () => {
    const { ctx, sfx } = await loaded([]);
    sfx.impact(10, [3, 0, 9]);
    expect(ctx.panners.map((p) => [p.positionX.value, p.positionY.value, p.positionZ.value])).toEqual([[3, 0, 9]]);
  });
  it("a strike by the player is heard through the gap a far one leaves, and a far one or a burst into one wall is not", async () => {
    const placed = async (strikes: [metres: number, after: number][]) => {
      const { ctx, sfx } = await loaded([]);
      ctx.currentTime = 1;
      for (const [metres, after] of strikes) {
        ctx.currentTime += after;
        sfx.impact(metres, [0, 0, -metres]);
      }
      return ctx.panners.map((p) => -p.positionZ.value);
    };
    expect(
      await placed([
        [29, 0],
        [1, 0.02],
      ]),
    ).toEqual([29, 1]);
    // The player's own wall 8 m off, then a round past the head.
    expect(
      await placed([
        [8, 0],
        [0.5, 0.02],
      ]),
    ).toEqual([8, 0.5]);
    expect(
      await placed([
        [1, 0],
        [29, 0.02],
      ]),
    ).toEqual([1]);
    // Twelve rounds, 70 ms apart, scattered over 1 m of one wall: every other one, as thinned.
    expect(await placed(Array.from({ length: 12 }, (_, i): [number, number] => [20 + (i % 3) / 2, 0.07]))).toHaveLength(
      6,
    );
  });
  it("a bullet striking a body or the world near the player is heard after the shot that fired it", async () => {
    const g17 = weaponById("g17"),
      tick = 64 * TICK;
    const strikes: Record<string, (sfx: Sfx) => void> = {
      thud: (sfx) => sfx.thud(8 / SOUND_SPEED, false, tick + TICK),
      impact: (sfx) => sfx.impact(8, [0, 0, -8], tick + TICK),
    };
    for (const [what, strike] of Object.entries(strikes)) {
      const { ctx, sfx } = await loaded([g17]);
      ctx.currentTime = 1;
      // The shot late in its tick, on the audio clock a lead ahead of now; the strike on the tick's end, as play gives it.
      sfx.shot(g17, tick + 0.9 * TICK);
      const shot = ctx.sources[ctx.sources.length - 1].startAt,
        from = ctx.sources.length;
      strike(sfx);
      expect(Math.min(...ctx.sources.slice(from).map((s) => s.startAt)), what).toBeGreaterThan(shot);
    }
  });
  it("after a frame hitch caught up in one frame, no strike is heard before the shot that fired it", async () => {
    const g17 = weaponById("g17");
    // Steady frames, then a hitch of nine ticks, then steady again; a shot every 6 ticks, at a body 10 m off struck the
    // tick after, or a wall 2 m off struck on its own tick. Each phase of the shots against the hitch.
    for (let phase = 0; phase < 6; phase++) {
      const { ctx, sfx } = await loaded([g17]),
        shots = new Map<number, number>(),
        early: string[] = [];
      let ticked = 0,
        owed = 0;
      ctx.currentTime = 1;
      const strike = (k: number, what: string, play: () => void) => {
        const from = ctx.sources.length;
        play();
        const at = ctx.sources.slice(from).map((s) => s.startAt);
        if (at.length && Math.min(...at) < shots.get(k)!)
          early.push(`${what} of tick ${k}: ${((shots.get(k)! - Math.min(...at)) * 1000).toFixed(1)} ms early`);
      };
      const step = () => {
        const k = ticked;
        if ((k + phase) % 6 === 0) {
          sfx.shot(g17, (k + 0.6) * TICK);
          shots.set(k, ctx.sources[ctx.sources.length - 1].startAt);
        }
        if ((k + phase) % 12 === 0) strike(k, "the wall", () => sfx.impact(2, [0, 0, -2], (k + 1) * TICK));
        if ((k - 1 + phase) % 12 === 6)
          strike(k - 1, "the body", () => sfx.thud(10 / SOUND_SPEED, false, (k + 1) * TICK));
        ticked++;
      };
      const frame = (dt: number) => {
        ctx.currentTime += dt;
        owed += dt;
        while (owed >= TICK - 1e-9) {
          owed -= TICK;
          step();
        }
      };
      for (let f = 0; f < 60; f++) frame(1 / 60);
      frame(9 * TICK);
      for (let f = 0; f < 60; f++) frame(1 / 60);
      expect(early, `phase ${phase}`).toEqual([]);
    }
  });
  it("with the rules' ticks run ahead of the audio clock, the player's own strike is heard within the lead and never before its shot", async () => {
    const g17 = weaponById("g17");
    for (const ahead of [8, 30]) {
      const { ctx, sfx } = await loaded([g17]),
        delay = 10 / SOUND_SPEED;
      ctx.currentTime = 1;
      sfx.shot(g17, 64 * TICK);
      const shot = ctx.sources[ctx.sources.length - 1].startAt,
        from = ctx.sources.length;
      // Online the predicted ticks gain on the audio clock with no time passing: the strike told a moment `ahead` ticks on.
      sfx.thud(delay, false, (64 + ahead) * TICK);
      const at = Math.min(...ctx.sources.slice(from).map((s) => s.startAt));
      expect(at, `${ahead} ahead`).toBeGreaterThanOrEqual(shot);
      expect(at, `${ahead} ahead`).toBeLessThanOrEqual(1 + 0.05 + 0.1 + delay + 1e-9);
      // Another's strike, told no moment, is heard after its distance alone whatever the clock holds.
      const theirs = ctx.sources.length;
      sfx.thud(delay);
      expect(Math.min(...ctx.sources.slice(theirs).map((s) => s.startAt))).toBeCloseTo(1 + delay, 9);
    }
  });
  it("the death cam's replay beginning leaves the fade of a shot cut by the voice cap, so it stops with no click", async () => {
    const warden = weaponById("warden"),
      { ctx, sfx } = await loaded([warden], 2);
    for (let k = 0; k <= VOICES; k++) {
      ctx.currentTime = k * 0.1;
      sfx.shot(warden, undefined, "seat1", 80, [0, 1.6, -80]);
    }
    const [cut, kept] = ctx.sources,
      fade = (s: Source) => (s.to[0] as { gain: Param }).gain;
    // The second has begun, and the shot that cuts the first is still on its way.
    ctx.currentTime = 0.45;
    expect(cut.stopAt).toBeGreaterThan(ctx.currentTime);
    sfx.hush();
    expect([fade(cut).target, fade(cut).cancelled]).toEqual([0, NaN]);
    expect([kept.stopAt, fade(kept).cancelled]).toEqual([Infinity, ctx.currentTime]);
  });
  it("the death cam's replay beginning stops another's report still on its way and leaves one already sounding", async () => {
    const warden = weaponById("warden"),
      other = weaponById("g17"),
      { ctx, sfx } = await loaded([warden, other], 2);
    sfx.shot(warden, undefined, "seat1", 0.1 * SOUND_SPEED, [0, 1.6, -0.1 * SOUND_SPEED]);
    const sounding = ctx.sources[ctx.sources.length - 1],
      from = ctx.sources.length;
    // The same shooter again, and another, both heard 0.9 s on; the replay begins at 0.5 s.
    sfx.shot(warden, undefined, "seat1", 0.9 * SOUND_SPEED, [0, 1.6, -0.9 * SOUND_SPEED]);
    sfx.shot(other, undefined, "seat2", 0.9 * SOUND_SPEED, [0, 1.6, -0.9 * SOUND_SPEED]);
    const owed = ctx.sources.slice(from);
    expect(owed.length).toBeGreaterThanOrEqual(2);
    ctx.currentTime = 0.5;
    sfx.hush();
    for (const t of [0.5, 0.9, 1, 1.5, 3])
      expect(
        owed.filter((s) => s.sounding(t)),
        `at ${t} s`,
      ).toEqual([]);
    expect(sounding.stopAt).toBe(Infinity);
    // The replay's own shot from that shooter, heard at once: the one still sounding is neither cut nor turned down by it.
    const ducked = vi.spyOn((sounding.to[0] as { gain: Param }).gain, "setTargetAtTime");
    sfx.shot(warden, undefined, "seat1", 30, [0, 1.6, -30], false);
    expect(ctx.sources[ctx.sources.length - 1].startAt).toBe(0.5);
    expect([sounding.stopAt, ducked.mock.calls.length]).toEqual([Infinity, 0]);
  });
});

describe("another body's step", () => {
  it("is played from where its foot came down, through a low pass and quieter when a wall is between; the player's own is not", async () => {
    const { ctx, sfx } = await loaded([]);
    sfx.hear([0, 1.7, 0], [0, 0, -1], [0, 0, 0]);
    sfx.step("stone", 1);
    await settle();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const at = [6, 0, -8] as const,
      left = leftAt(10, 40),
      chain = (s: { to: unknown[] }): { type?: string; frequency?: { value: number } }[] => {
        const out: { to: unknown[] }[] = [];
        for (let n = s.to[0] as { to: unknown[] } | undefined; n; n = n.to[0] as { to: unknown[] } | undefined)
          out.push(n);
        return out as never;
      };
    try {
      sfx.step("stone", 0.6, 0, undefined, { where: at, left, muffled: null });
      sfx.step("stone", 0.6, 0, undefined, { where: at, left: left * MUFFLED.cover.level, muffled: MUFFLED.cover });
      sfx.step("stone", 0.6);
    } finally {
      random.mockRestore();
    }
    const [open, walled, own] = ctx.sources.slice(-3);
    expect(ctx.panners.map((p) => [p.positionX.value, p.positionY.value, p.positionZ.value])).toEqual([
      [6, 0, -8],
      [6, 0, -8],
    ]);
    expect(chain(own).some((n) => (ctx.panners as unknown[]).includes(n))).toBe(false);
    const lows = (s: Source) =>
      chain(s)
        .filter((n) => n.type === "lowpass")
        .map((n) => n.frequency!.value);
    expect([lows(open), lows(walled), lows(own)]).toEqual([[], [MUFFLED.cover.hz], []]);
    const level = (s: Source) => (s.to[0] as { gain: Param }).gain.value;
    expect(level(walled) / level(open)).toBeCloseTo(MUFFLED.cover.level, 9);
    expect(level(open) / level(own)).toBeCloseTo(left, 9);
  });
});

describe("the mix", () => {
  const g17 = weaponById("g17");
  /** Whether `from` reaches `to` along the graph's connections. */
  const reaches = (from: unknown, to: unknown, seen = new Set<unknown>()): boolean =>
    from === to || (!seen.has(from) && (seen.add(from), ((from as Node).to ?? []).some((n) => reaches(n, to, seen))));
  const lv = (patch = {}, hidden = false) => levels({ ...defaults().audio, ...patch }, hidden);
  /** A gain's level: the one it ramps to, or the one set outright. */
  const at = (g: { gain: unknown }) => {
    const p = g.gain as Param;
    return Number.isNaN(p.target) ? p.value : p.target;
  };
  const fresh = () => {
    const ctx = new FakeContext();
    return {
      ctx,
      sfx: new Sfx(
        () => ctx as unknown as AudioContext,
        (_, path) => Promise.resolve({ duration: 0.7, path } as unknown as AudioBuffer),
      ),
    };
  };

  it("sends effects and hits through the output stage, then the master, then the limiter, and headphones past the compressor", async () => {
    const { ctx, sfx } = fresh();
    sfx.mix(lv({ output: "speakers" }));
    sfx.wake();
    const b = sfx.buses!,
      [squeeze] = ctx.compressors,
      [limiter] = ctx.shapers;
    expect(ctx.compressors).toHaveLength(1);
    expect(reaches(b.hits, b.effects)).toBe(true);
    expect((b.effects as unknown as Node).to).toEqual([squeeze]);
    expect(reaches(squeeze, b.master)).toBe(true);
    expect((b.master as unknown as Node).to).toEqual([limiter]);
    expect(limiter.to).toEqual([ctx.destination]);
    sfx.mix(lv({ output: "headphones" }));
    expect((b.effects as unknown as Node).to).toEqual([b.master]);
    expect(reaches(b.effects, squeeze)).toBe(false);
    sfx.mix(lv({ output: "night" }));
    expect((b.effects as unknown as Node).to).toEqual([squeeze]);
  });

  it("plays every recording through the effects bus, and the hit marker's thud through the hit sounds' bus", async () => {
    const { ctx, sfx } = await loaded([g17]);
    sfx.shot(g17);
    sfx.step("grass", 1);
    sfx.impact(3, [0, 0, 3]);
    expect(ctx.sources.length).toBeGreaterThanOrEqual(2);
    for (const s of ctx.sources) expect(reaches(s, sfx.buses!.effects)).toBe(true);
    const before = ctx.sources.length;
    sfx.thud(0);
    const hit = ctx.sources.slice(before);
    expect(hit.length).toBe(1);
    for (const s of hit) expect(reaches(s, sfx.buses!.hits)).toBe(true);
    const fall = ctx.sources.length;
    sfx.thud(0, true);
    for (const s of ctx.sources.slice(fall)) expect(reaches(s, sfx.buses!.hits)).toBe(false);
  });

  it("sets each bus at once when sound starts, ramps it after, and sets the output stage only when the output changes", async () => {
    const { ctx, sfx } = fresh();
    sfx.mix(lv({ master: 0.5, sfx: 0.25, hitVolume: 0.4, output: "night" }));
    expect(sfx.buses).toBeNull();
    sfx.wake();
    const b = sfx.buses!,
      [c] = ctx.compressors,
      night = OUTPUTS.night!;
    expect([b.master.gain.value, b.effects.gain.value, b.hits.gain.value]).toEqual([0.5, 0.25, 0.4]);
    expect([
      c.threshold.value,
      c.ratio.value,
      c.knee.value,
      c.attack.value,
      c.release.value,
      b.makeup.gain.value,
    ]).toEqual([night.threshold, night.ratio, night.knee, night.attack, night.release, night.makeup]);
    c.ratio.value = 99;
    sfx.mix(lv({ master: 0.9, output: "night" }));
    expect([(b.master.gain as unknown as Param).target, b.master.gain.value, c.ratio.value]).toEqual([0.9, 0.5, 99]);
    sfx.mix(lv({ master: 0.9, muteOnBlur: true }, true));
    expect(at(b.master)).toBe(0);
  });

  it("scales what reaches the limiter by the master alone under every output", async () => {
    for (const output of ["headphones", "speakers", "night"] as const) {
      const { ctx, sfx } = fresh();
      sfx.mix(lv({ master: 0.1, output }));
      sfx.wake();
      const b = sfx.buses!;
      expect(
        ctx.gains.filter((g) => (g as unknown as Node).to.includes(ctx.shapers[0])),
        output,
      ).toEqual([b.master]);
      expect(at(b.master), output).toBe(0.1);
      expect(reaches(b.effects, b.master), output).toBe(true);
    }
  });
});

describe("the interface cues and hit confirmations", () => {
  const reaches = (from: unknown, to: unknown, seen = new Set<unknown>()): boolean =>
    from === to || (!seen.has(from) && (seen.add(from), ((from as Node).to ?? []).some((n) => reaches(n, to, seen))));
  const rig = () => {
    const ctx = new FakeContext(),
      sfx = new Sfx(() => ctx as unknown as AudioContext);
    let clock = 0;
    sfx.heardClock = () => clock;
    return {
      ctx,
      sfx,
      tick: (s: number) => {
        clock += s;
        ctx.currentTime += s;
      },
    };
  };

  it("plays each cue once on its call, through the interface bus to the master and not through the effects", () => {
    const { ctx, sfx, tick } = rig();
    for (const c of Object.keys(CUES) as (keyof typeof CUES)[]) {
      const from = ctx.oscs.length;
      sfx.cue(c);
      const made = ctx.oscs.slice(from);
      expect(made.length, c).toBe(CUES[c].length);
      for (const o of made) {
        expect(reaches(o, sfx.buses!.interface), c).toBe(true);
        expect(reaches(o, sfx.buses!.effects), c).toBe(false);
      }
      tick(1);
    }
    expect((sfx.buses!.interface as unknown as Node).to).toEqual([sfx.buses!.master]);
    expect(ctx.panners).toEqual([]);
  });

  it("sounds hovers and slider steps closer than CUE_GAP once, clicks every time", () => {
    const { ctx, sfx, tick } = rig();
    sfx.cue("hover");
    sfx.cue("hover");
    sfx.cue("step");
    tick(CUE_GAP / 2);
    sfx.cue("step");
    sfx.cue("click");
    sfx.cue("click");
    tick(CUE_GAP);
    sfx.cue("hover");
    sfx.cue("step");
    // One note each: hover, step, two clicks, hover, step.
    expect(ctx.oscs).toHaveLength(6);
  });

  it("scales the interface by its own volume under the master", () => {
    const { sfx } = rig();
    sfx.mix(levels({ ...defaults().audio, master: 0.5, sfx: 0.9, interface: 0.3 }, false));
    sfx.cue("click");
    expect([sfx.buses!.master.gain.value, sfx.buses!.effects.gain.value, sfx.buses!.interface.gain.value]).toEqual([
      0.5, 0.9, 0.3,
    ]);
  });

  it("plays a head's or a kill's confirmation through the hit sounds' bus, and none with hit sounds off", () => {
    const { ctx, sfx } = rig();
    for (const k of ["head", "kill", "headKill"] as const) {
      const from = ctx.oscs.length;
      sfx.confirmed(k);
      expect(ctx.oscs.length, k).toBeGreaterThan(from);
      for (const o of ctx.oscs.slice(from)) expect(reaches(o, sfx.buses!.hits), k).toBe(true);
    }
    const head = 3,
      kill = 3;
    expect(ctx.oscs.length).toBe(head + kill + head + kill);
    sfx.hits = false;
    sfx.confirmed("kill");
    expect(ctx.oscs.length).toBe(12);
  });
});

describe("the world between and around the ears", () => {
  const EAR: [number, number, number] = [0, 1.6, 0],
    AHEAD: [number, number, number] = [0, 0, -1];
  /** Two 40 ft containers stacked across the line, 5 m ahead: too high and wide for a sound to bend round. */
  const CONTAINER: Box = { min: [-6, 0, -7.4], max: [6, 5.2, -5], hollow: true };
  const reaches = (from: unknown, to: unknown, seen = new Set<unknown>()): boolean =>
    from === to || (!seen.has(from) && (seen.add(from), ((from as Node).to ?? []).some((n) => reaches(n, to, seen))));
  /** An Sfx in a world of one container stack ahead; `recorded` false: no recording ever arrives, so shots are made up. */
  async function placed(recorded = true) {
    const g17 = weaponById("g17")!,
      { ctx, sfx } = recorded
        ? await loaded([g17])
        : (() => {
            const ctx = new FakeContext();
            const sfx = new Sfx(
              () => ctx as unknown as AudioContext,
              () => new Promise<AudioBuffer>(() => {}),
            );
            sfx.wake();
            return { ctx, sfx };
          })();
    sfx.hearing = new Hearing({ boxes: [CONTAINER] }, Infinity);
    sfx.heardClock = () => 0;
    sfx.hear(EAR, AHEAD, EAR);
    const before = ctx.filters.length,
      lows = () =>
        ctx.filters
          .slice(before)
          .filter((f) => f.type === "lowpass")
          .map((f) => f.frequency.value);
    const sends = () =>
      ctx.gains.filter((g) => (g as unknown as Node).to.includes(sfx.reverb!.room)).map((g) => g.gain.value);
    return { ctx, sfx, g17, lows, sends };
  }

  it("muffles another's shot behind a container and not one in clear view", async () => {
    const { sfx, g17, lows } = await placed();
    sfx.shot(g17, undefined, "seat2", 12, [16, 1.4, -12]);
    expect(lows(), "in clear view").toEqual([]);
    sfx.shot(g17, undefined, "seat3", 12, [0, 1.4, -12]);
    expect(lows().length, "two stages at one corner behind a wall").toBe(2);
    expect(lows()[0]).toBe(lows()[1]);
    expect(lows()[0], "a thin wall keeps its crack").toBeLessThan(6000);
    expect(lows()[0]).toBeGreaterThan(5500);
  });

  it("brings the second stage in by degrees as the muffle grows, with no step at any amount", async () => {
    const { ctx, sfx, g17 } = await placed(),
      corners: [number, number][] = [];
    for (let i = 0; i <= 80; i++) {
      const a = 0.25 + i * 0.005,
        before = ctx.filters.length;
      sfx.hearing!.occlusion = () => a;
      sfx.shot(g17, undefined, `seat${i}`, 12, [0, 1.4, -12]);
      const lows = ctx.filters
        .slice(before)
        .filter((f) => f.type === "lowpass")
        .map((f) => f.frequency.value)
        .sort((p, q) => p - q);
      corners.push([lows[0], lows[1] ?? 20000]);
    }
    for (let i = 1; i < corners.length; i++)
      for (const k of [0, 1])
        expect(corners[i][k] / corners[i - 1][k], `stage ${k + 1} at ${(0.25 + i * 0.005).toFixed(3)}`).toBeGreaterThan(
          0.9,
        );
    expect(corners.at(-1)![1], "behind a wall, two stages at one corner").toBe(corners.at(-1)![0]);
  });

  it("muffles another's shot past a hill with one gentle stage, not a wall's two", async () => {
    const { sfx, g17, lows } = await placed();
    sfx.hearing = new Hearing({ boxes: [], ground: (_, z) => (z < -10 && z > -20 ? 4 : 0) }, Infinity);
    sfx.hear(EAR, AHEAD, EAR);
    sfx.shot(g17, undefined, "seat4", 30, [0, 1.4, -30]);
    expect(lows()).toHaveLength(1);
    expect(lows()[0]).toBeGreaterThan(4000);
  });

  it("sends gunfire and impacts to the surroundings' reverb, the player's own at half, and never a footstep", async () => {
    const { sfx, g17, sends } = await placed();
    sfx.step("grass", 0.6);
    sfx.step("grass", 0.6, 0, undefined, { where: [2, 0, -3], left: 0.5, muffled: null, who: "seat2" });
    expect(sends(), "steps, own and another's").toEqual([]);
    sfx.shot(g17);
    sfx.shot(g17, undefined, "seat2", 12, [16, 1.4, -12]);
    sfx.impact(6, [3, 0.5, -5]);
    expect(sends()).toEqual([OWN_SEND, 1, 1]);
  });

  it("sends a shot or a strike heard through walls to the reverb after both its muffling filter and its level drop, recorded or made up", async () => {
    for (const recorded of [true, false]) {
      const { ctx, sfx, g17 } = await placed(recorded),
        before = ctx.filters.length;
      sfx.shot(g17, undefined, "seat3", 12, [0, 1.4, -12]);
      sfx.impact(6, [0, 0.5, -10]);
      const hz = muffleOf(sfx.hearing!.occlusion("seat3", [0, 1.4, -12])).hz,
        room = sfx.reverb!.room;
      const stages = ctx.filters.slice(before).filter((f) => f.frequency.value === hz) as unknown as Node[];
      expect(stages, recorded ? "recorded, two stages each" : "made up, two stages each").toHaveLength(4);
      const muffles = stages.filter((f) => !stages.includes(f.to[0] as Node));
      expect(muffles, recorded ? "recorded" : "made up").toHaveLength(2);
      for (const f of muffles) {
        const drop = f.to[0] as { gain: Param };
        expect(drop.gain.value).toBeLessThan(1);
        expect(reaches(drop, room), recorded ? "recorded" : "made up").toBe(true);
      }
    }
  });

  it("sends the player's own made-up shot to the reverb as the recorded one", async () => {
    const { sfx, g17, sends } = await placed(false);
    sfx.shot(g17);
    expect(sends()).toEqual([OWN_SEND]);
  });

  it("gives each space its share of the reverb as the ears move", async () => {
    const { sfx } = await placed();
    const r = sfx.reverb!,
      share = (k: (typeof SPACES)[number]) => (r.spaces[k].gain as unknown as { target: number }).target;
    for (const k of SPACES) expect(share(k)).toBeCloseTo(SEND[k] * sfx.hearing!.weights[k], 9);
    expect(share("open")).toBeCloseTo(SEND.open, 6);
    expect(share("inside"), "a space not around the ears is off, so its reverb can rest").toBe(0);
  });
});

describe("far gunshots", () => {
  /** Another's shot of `gun` fired `metres` off: the level its recording is played at and the first node after it. */
  const far = async (id: string, metres: number) => {
    const gun = weaponById(id),
      { ctx, sfx } = await loaded([gun]);
    sfx.shot(gun, undefined, "seat1", metres, [0, 1.6, -metres]);
    const src = ctx.sources.find((s) => s.buffer?.path?.includes("fire")),
      gain = src?.to[0] as { gain: Param; to: { type?: string; frequency?: Param; Q?: Param }[] } | undefined;
    return { built: ctx.sources.length, level: gain?.gain.value ?? 0, next: gain?.to[0] };
  };
  const db = (a: number, b: number) => 20 * Math.log10(a / b);

  it("plays a shot out to 25 m at the near sounds' level", async () => {
    for (const m of [1, 2, 5, 10, 25])
      expect((await far("warden", m)).level, `${m} m`).toBeCloseTo(Math.min(1, (2 / m) ** 0.55), 9);
  });
  it("falls 6 dB each doubling of distance past 25 m", async () => {
    const at = await Promise.all([25, 50, 100, 200].map(async (m) => (await far("warden", m)).level));
    for (let i = 1; i < at.length; i++)
      expect(db(at[i - 1], at[i]), `${25 * 2 ** (i - 1)} to ${25 * 2 ** i} m`).toBeGreaterThan(5.9);
    for (let i = 1; i < at.length; i++) expect(db(at[i - 1], at[i])).toBeLessThan(6.1);
  });
  it("is silent at its range, and heard just inside it", async () => {
    expect(farGain(700, SHOT_REACH)).toBe(0);
    expect((await far("warden", 700)).built, "builds nothing").toBe(0);
    expect((await far("warden", 650)).level).toBeGreaterThan(0);
  });
  it("dulls a far shot with a flat low-pass at 16 kHz × (50 / metres)^0.75, held to 2.5 to 20 kHz, and leaves a near one open", async () => {
    for (const [metres, hz] of [
      [50, 16000],
      [200, 16000 / 4 ** 0.75],
      [650, 2500],
    ]) {
      const { next } = await far("warden", metres);
      expect(next?.type, `${metres} m`).toBe("lowpass");
      expect(next!.frequency!.value, `${metres} m`).toBeCloseTo(hz, 3);
      expect(next!.Q!.value).toBeCloseTo(20 * Math.log10(Math.SQRT1_2), 9);
      expect(farCut(metres)).toBeCloseTo(hz, 3);
    }
    expect((await far("warden", 20)).next?.type, "at 20 m").not.toBe("lowpass");
    expect(farCut(20)).toBe(0);
  });
});
