import { describe, expect, it } from "vitest";
import type { MoveInput, World } from "../sim/types.ts";
import { weaponById } from "../sim/weapons.ts";
import { loadSim } from "../../rules/js/sim-wasm.ts";
import { OFFSET_LIFE, OwnView, shownAt, TAKE_FLOOR, TAKE_SHARE } from "../net/view.ts";
import {
  adsOf,
  autoFires,
  autoReloads,
  gunBusy,
  pressKept,
  fireModeShown,
  switchTurned,
  bodyY,
  cameraEye,
  checkWasm,
  playerSim,
  type PlaySim,
  type TickAsk,
} from "./playerSim.ts";
import { eyePoint, PLATE_HP, TICK } from "../sim/numbers.ts";
import { yawOf, yawU16 } from "../net/protocol.ts";
import { RuledPitch, Trigger } from "./controls.ts";
import layout from "../../rules/js/layout.json";
import type { MoveState } from "../sim/types.ts";

const flat = (): World => ({ floor: 0, boxes: [], capsules: [], ladders: [] });

const eyeOf = (m: MoveState, yaw: number, w: World) =>
  eyePoint(m.x, m.y, m.z, m.eye, 0, yaw, m.swimFlat, m.swimPitch, w.boxes);
const IDLE: MoveInput = {
  forward: 0,
  right: 0,
  yaw: Math.PI,
  jump: false,
  mantle: false,
  sprint: false,
  walk: false,
  stance: "stand",
  lean: 0,
};

describe("play mode on the wasm rules", () => {
  it("refuses a wasm built for another layout or rules version", async () => {
    const sim = await loadSim();
    expect(() => checkWasm(sim)).not.toThrow();
    expect(() => checkWasm({ ...sim, hf_rules_version: () => sim.hf_rules_version() + 1 })).toThrow(/different builds/);
    expect(() => checkWasm({ ...sim, hf_layout_version: () => sim.hf_layout_version() + 1 })).toThrow(
      /different builds/,
    );
  });

  it("takes the eye as the rules do", async () => {
    const sim = await loadSim(),
      warden = weaponById("warden"),
      plain = { suppressor: false, dot: false };
    const world = flat();
    const p = playerSim(sim, world, 1, 0.5, 0.1, 24, warden, plain, 90);
    for (let t = 0; t < 60; t++) {
      const yaw = 0.2 * Math.sin(t / 7),
        stance = t < 30 ? "stand" : "crouch";
      p.tick({ move: { ...IDLE, yaw, stance }, pitch: -0.05, fire: false, reload: false, ads: false });
      expect(p.eye, `tick ${t}`).toEqual(eyeOf(p.now, yawOf(yawU16(yaw)), world));
    }
  });

  // A walk up the tread starting at tick `start`, as blocks and move states per tick; `aimFrom` presses the sight from that tick.
  const treadWalk = async (start: number, aimFrom = Infinity) => {
    const sim = await loadSim(),
      world: World = { floor: 0, boxes: [{ min: [-2, 0, 18], max: [2, 0.25, 22] }] };
    const p = playerSim(sim, world, 1, 0, 0, 24, weaponById("warden"), { suppressor: false, dot: false }, 90);
    const blocks = [p.block().slice()],
      moves = [{ ...p.now }];
    for (let t = 0; t < 70; t++) {
      p.tick({
        move: { ...IDLE, yaw: 0, forward: t >= start ? 1 : 0 },
        pitch: -0.05,
        fire: false,
        reload: false,
        ads: t >= aimFrom,
      });
      blocks.push(p.block().slice());
      moves.push({ ...p.now });
    }
    return { blocks, moves, step: moves.findIndex((m) => m.y > 0.2) };
  };

  it("online, a correction that moves the step up a tread a tick either way moves the camera no more than the climb does", async () => {
    const [early, base, late] = await Promise.all([29, 30, 31].map((s) => treadWalk(s)));
    const T = base.step;
    expect([early.step, late.step]).toEqual([T - 1, T + 1]);
    expect(Math.min(...base.moves.map((m) => m.stepEase)), "the ease is under way").toBeLessThan(-0.1);
    for (const fps of [60, 144]) {
      const at = (f: number) => (f / fps) * 60,
        frames = Math.floor((base.blocks.length - 1) * (fps / 60));
      // The camera's height as play mode places it unaimed: the drawn feet, eye and ease.
      const run = (fix: number, to: Float64Array[]) => {
        const v = new OwnView(),
          cam: number[] = [];
        let held = 0,
          speed = 0;
        for (let f = 0; f < frames; f++) {
          const b = f < fix ? base.blocks : to,
            i = Math.floor(at(f)),
            s = shownAt(b[i + 1], b[i], at(f) - i);
          v.update(1 / fps, s, f === fix);
          cam.push(v.pos[1] + v.eye + v.ease);
          if (f === fix) held = Math.hypot(...v.offset, v.ease - s.ease!);
          speed = Math.max(speed, Math.hypot(s.vel[0], s.vel[1], s.vel[2]));
        }
        // What the view may add to the own motion in a frame while it takes a correction out.
        const take = Math.max(TAKE_SHARE * speed + TAKE_FLOOR, held / OFFSET_LIFE) / fps;
        return { moves: cam.map((c, f) => (f ? Math.abs(c - cam[f - 1]) : 0)), take };
      };
      const ordinary = Math.max(...run(Infinity, base.blocks).moves);
      for (const [name, to] of [
        ["a tick later", late.blocks],
        ["a tick earlier", early.blocks],
      ] as const) {
        for (let fix = Math.floor((T - 2) * (fps / 60)); fix <= Math.ceil((T + 3) * (fps / 60)); fix++) {
          const { moves, take } = run(fix, to);
          expect(
            moves[fix],
            `${fps} fps, corrected to step ${name} at frame ${fix}: the correction frame`,
          ).toBeLessThanOrEqual(ordinary + take + 1e-9);
          expect(
            Math.max(...moves),
            `${fps} fps, corrected to step ${name} at frame ${fix}: any frame after`,
          ).toBeLessThanOrEqual(ordinary + take + 1e-9);
        }
      }
    }
  });

  it("aiming down the sight fades the step ease out of the camera, continuously", async () => {
    const hip = await treadWalk(30),
      T = hip.step,
      aimed = await treadWalk(30, 0),
      rising = await treadWalk(30, T - 6);
    const ease = (m: { moves: MoveState[] }, t: number, a: number) =>
      m.moves[t - 1].stepEase + (m.moves[t].stepEase - m.moves[t - 1].stepEase) * a;
    let most = 0;
    for (let t = 1; t < hip.moves.length; t++)
      for (const a of [0, 0.25, 0.5, 1]) {
        const [prev, now] = [aimed.moves[t - 1], aimed.moves[t]],
          eye = prev.eye + (now.eye - prev.eye) * a;
        expect(cameraEye(prev, now, a, 1), `tick ${t} at ${a}: fully aimed, the true eye`).toBe(eye);
        expect(cameraEye(prev, now, a, 0.5) - eye, `tick ${t} at ${a}: half aimed, half the ease`).toBeCloseTo(
          ease(aimed, t, a) / 2,
          12,
        );
        most = Math.max(most, Math.abs(ease(aimed, t, a)));
      }
    expect(most, "the aimed walk eased").toBeGreaterThan(0.1);
    expect(adsOf(aimed.blocks[T]), "fully aimed up the step").toBeGreaterThan(0.999);
    // At 144 fps, the camera's height as play mode places it with the aim as drawn: rising through the ease, it moves
    // no more in a frame than the unaimed or fully aimed climb does.
    const fps = 144,
      frames = Math.floor((hip.blocks.length - 1) * (fps / 60));
    const cams = (m: typeof hip, aim: (i: number, a: number) => number) => {
      const out: number[] = [];
      for (let f = 0; f < frames; f++) {
        const x = (f / fps) * 60,
          i = Math.floor(x),
          a = x - i,
          [prev, now] = [m.moves[i], m.moves[i + 1]];
        out.push(prev.y + (now.y - prev.y) * a + cameraEye(prev, now, a, aim(i, a)));
      }
      return out.map((c, f) => (f ? Math.abs(c - out[f - 1]) : 0));
    };
    const drawnAim = (i: number, a: number) =>
      adsOf(rising.blocks[i]) + (adsOf(rising.blocks[i + 1]) - adsOf(rising.blocks[i])) * a;
    expect(adsOf(rising.blocks[T]), "the aim mid-rise at the step").toBeGreaterThan(0);
    expect(adsOf(rising.blocks[T]), "the aim mid-rise at the step").toBeLessThan(1);
    const bound = Math.max(...cams(hip, () => 0), ...cams(aimed, () => 1));
    expect(Math.max(...cams(rising, drawnAim))).toBeLessThanOrEqual(bound + 1e-9);
  });

  it("starts in the fire mode the player set: held, the trigger sprays in automatic and fires one round in single", async () => {
    for (const singleFirst of [false, true]) {
      const p = playerSim(
        await loadSim(),
        flat(),
        1,
        0.5,
        0.1,
        24,
        weaponById("warden"),
        { suppressor: false, dot: true },
        90,
      );
      let shots = 0;
      const tick = (fire: boolean) => {
        p.tick({ move: IDLE, pitch: -0.05, fire, reload: false, ads: false, singleFirst });
        shots += p.shots.length;
      };
      for (let k = 0; k < 30; k++) tick(false);
      expect([p.single, fireModeShown(p), autoFires(p.block())]).toEqual(
        singleFirst ? [true, "single", false] : [false, "auto", true],
      );
      for (let k = 0; k < 64; k++) tick(true);
      if (singleFirst) expect(shots, "a second held, one round").toBe(1);
      else expect(shots, "a second held").toBeGreaterThan(8);
    }
  });

  describe("auto-reload, driven as play mode asks", () => {
    const plain = { suppressor: false, dot: false };
    const start = async (reserve = 90) => {
      const sim = await loadSim(),
        def = weaponById("warden"),
        p = playerSim(sim, flat(), 1, 0.5, 0.1, 24, def, plain, reserve);
      let reloads = 0,
        dry = 0;
      const tick = (on: boolean, fire: boolean, reload = false) => {
        p.tick({
          move: { ...IDLE, yaw: 0 },
          pitch: -0.05,
          fire,
          reload: reload || autoReloads(on, fire, p),
          manualReload: !on,
          ads: false,
        });
        reloads += +p.startedReload;
        dry += +p.dry;
      };
      for (let k = 0; k < 30; k++) tick(true, false);
      const empty = (on: boolean) => {
        for (let k = 0; k < 64 * 10 && p.ammo > 0; k++) tick(on, true);
      };
      return { p, def, tick, empty, count: () => ({ reloads, dry }) };
    };
    it("fire held through the last round reloads once, then fires again with no loop", async () => {
      const { p, def, tick, empty, count } = await start();
      empty(true);
      for (let k = 0; k < 64 * 6 && p.ammo === 0; k++) tick(true, true);
      // Fire held, the gun shoots on the tick the reload ends.
      expect([p.ammo, count().reloads], "reloaded while held").toEqual([def.mag - 1, 1]);
      const shotsFrom = p.ammo;
      for (let k = 0; k < 8; k++) tick(true, true);
      expect(p.ammo, "fire still held shoots the new magazine").toBeLessThan(shotsFrom);
      expect(count().reloads, "no second reload").toBe(1);
    });
    it("a fresh press on empty reloads; no repeat while the reload runs", async () => {
      const { p, tick, empty, count } = await start();
      empty(true);
      tick(true, false);
      for (let k = 0; k < 20; k++) {
        tick(true, false);
        tick(true, true);
      }
      expect(p.reloading, "reload under way").toBeGreaterThan(0);
      expect(count().reloads, "started once").toBe(1);
    });
    it("the tick a reload starts tells its whole length and whether the magazine was empty", async () => {
      const { p, def, tick, empty } = await start();
      tick(true, true);
      tick(true, false, true);
      expect([p.startedReload, p.reloading, p.ammo]).toEqual([true, def.reload, def.mag - 1]);
      for (let k = 0; k < 64 * 6 && p.reloading > 0; k++) tick(true, false);
      empty(true);
      for (let k = 0; k < 64 && !p.startedReload; k++) tick(true, k % 2 === 0);
      expect([p.startedReload, p.reloading, p.ammo]).toEqual([true, def.reloadEmpty, 0]);
    });
    it("switched off: held or pressed on empty only clicks; the reload key still reloads", async () => {
      const { p, tick, empty, count } = await start();
      empty(false);
      for (let k = 0; k < 64; k++) tick(false, true);
      tick(false, false);
      tick(false, true);
      tick(false, false);
      expect([p.ammo, p.reloading, count().reloads], "no reload").toEqual([0, 0, 0]);
      expect(count().dry, "the press clicked").toBeGreaterThan(0);
      tick(false, false, true);
      expect(count().reloads, "the reload key").toBe(1);
    });
  });
});

describe("the height the player's body is drawn at", () => {
  it("is the drawn height, not the newest tick, mid step-up", () => {
    const feet = 0.25,
      ground = bodyY(0, 0.5, 0.5, null);
    expect(feet - ground).toBeGreaterThan(-0.08);
    expect(bodyY(0, 0.5, 0.5, 0.3)).toBe(0.3);
  });
});

describe("clicks between two ticks, on the rules", () => {
  type Click = number | { yaw: number; at: number };
  const MS = TICK * 1000;
  /** The ticks the gun (firing single, unless told) fired on and the way of each shot. `clicks(i)`: the aims fire
   *  was pressed at since tick i-1, made then unless they say when (ms); `live(i)`: the aim by the tick; `takes(i)`: as tapMove's. */
  const fired = async (
    ticks: number,
    clicks: (i: number) => Click[],
    held = (_: number) => false,
    {
      single = true,
      live = (_: number): number => 0,
      takes = (_: number): boolean => true,
      sprint = false,
      went = (_i: number, _at: number): void => {},
    } = {},
  ) => {
    const sim = await loadSim(),
      p = playerSim(sim, flat(), 1, 0.5, 0.1, 24, weaponById("warden"), { suppressor: false, dot: true }, 90);
    const legs = sprint ? { ...IDLE, forward: 1, sprint: true } : IDLE;
    for (let i = 0; i < 90; i++)
      p.tick({ move: { ...legs, yaw: 0 }, pitch: 0, fire: false, reload: false, ads: !sprint, singleFirst: single });
    expect(p.single).toBe(single);
    const t = new Trigger(),
      out: { tick: number; yaw: number }[] = [];
    for (let i = 0; i < ticks; i++) {
      for (const c of clicks(i))
        t.press(false, { pitch: 0, drawn: NaN, ...(typeof c === "number" ? { yaw: c, at: i * MS } : c) });
      const { fire, press } = t.next(held(i), {
        takes: takes(i),
        kept: pressKept(p.block()),
        auto: autoFires(p.block()),
        busy: gunBusy(p.block()),
      });
      if (press) went(i, press.at);
      p.tick({
        move: { ...legs, yaw: press?.yaw ?? live(i) },
        pitch: press?.pitch ?? 0,
        fire,
        reload: false,
        ads: !sprint,
        singleFirst: single,
      });
      for (const [x, , z] of p.shots) out.push({ tick: i, yaw: Math.atan2(-x, -z) });
    }
    return out;
  };

  it("a shot goes where the press was aimed, whatever the live aim is by the tick", async () => {
    const [shot, ...more] = await fired(20, (i) => (i === 0 ? [0.6] : []));
    expect([shot.tick, more.length]).toEqual([0, 0]);
    expect(Math.abs(shot.yaw - 0.6)).toBeLessThan(0.01);
  });

  it("let go and pressed again between two ticks: a second shot, at its own aim", async () => {
    const shots = await fired(
      80,
      (i) => (i === 0 ? [0.2] : i === 40 ? [0.5] : []),
      () => true,
    );
    expect(shots.map((s) => s.tick)).toEqual([0, 41]);
    expect(Math.abs(shots[1].yaw - 0.5)).toBeLessThan(0.01);
  });

  // Every tick from the shot to past the gun's wait: whichever the rules hold over, and those they spend.
  it("a second press still held as the gun may fire again goes at its own aim, none at the live one", async () => {
    const wait = Math.ceil(60 / weaponById("warden").rpm / TICK);
    let over = 0;
    for (let at = 2; at <= wait + 2; at++) {
      const shots = await fired(
        wait + 12,
        (i) => (i === 0 ? [0.1] : i === at ? [0.5] : []),
        (i) => i >= at,
        { live: (i) => (i < at ? 0.1 : 0.9) },
      );
      if (at >= wait - 1) expect(shots, `pressed on tick ${at}`).toHaveLength(2);
      if (shots.length < 2) continue;
      expect(
        Math.abs(shots[1].yaw - 0.5),
        `pressed on tick ${at}, shot on ${shots[1].tick} at ${shots[1].yaw}`,
      ).toBeLessThan(0.03);
      over += +(shots[1].tick > at);
    }
    expect(over, "one was held over").toBeGreaterThan(0);
  });

  it("an automatic held down sprays at the live aim after its first shot", async () => {
    const shots = await fired(
      40,
      (i) => (i === 0 ? [0.5] : []),
      () => true,
      { single: false, live: () => 0.9 },
    );
    expect(Math.abs(shots[0].yaw - 0.5)).toBeLessThan(0.05);
    expect(shots.length).toBeGreaterThan(4);
    for (const s of shots.slice(1)) expect(Math.abs(s.yaw - 0.9)).toBeLessThan(0.1);
  });

  it("two clicks 120 ms apart in one freeze are two shots, each at its own aim, the second as soon as the gun may", async () => {
    const gap = 120;
    for (const refused of [0, 10])
      for (let into = 0; into < MS; into += 3) {
        const shots = await fired(
          100,
          (i) =>
            i === 0
              ? [
                  { yaw: 0.2, at: into },
                  { yaw: 0.5, at: into + gap },
                ]
              : [],
          undefined,
          { takes: (i) => i >= refused },
        );
        expect(
          shots.map((s) => Math.round(s.yaw * 10)),
          `${into} ms in`,
        ).toEqual([2, 5]);
        expect(shots[1].tick - shots[0].tick).toBe(Math.ceil(60 / weaponById("warden").rpm / TICK));
      }
  });

  /** Taps (ms) at a page of `fps` that draws nothing from `from` for `froze` ms: how long after each its input was made
   *  (NaN: never), and the shots fired. */
  const tapped = async (taps: number[], fps: number, from: number, froze: number) => {
    const byTick: { at: number; takes: boolean; taps: number[] }[] = [];
    for (let f = 0, left = [...taps]; f < Math.max(...taps) + 1000; f += 1000 / fps) {
      if (f > from && f < from + froze) continue;
      const due = left.filter((t) => t <= f);
      left = left.filter((t) => t > f);
      for (let first = true; byTick.length * MS <= f; first = false)
        byTick.push({ at: f, takes: f - byTick.length * MS < MS, taps: first ? due.splice(0) : [] });
      left.unshift(...due);
    }
    const sent = taps.map(() => NaN);
    const shots = await fired(
      byTick.length,
      (i) => byTick[i].taps.map((at) => ({ yaw: taps.indexOf(at) / 10, at })),
      undefined,
      {
        takes: (i) => byTick[i].takes,
        went: (i, at) => {
          sent[taps.indexOf(at)] = byTick[i].at - at;
        },
      },
    );
    return { sent, shots };
  };

  it.each([60, 144, 240].flatMap((fps) => [100, 200, 300].map((froze) => [fps, froze] as const)))(
    "at %i frames a second a tap made well after a freeze of %i ms goes as soon  as with no freeze",
    async (fps, froze) => {
      for (const into of [3, 50]) {
        const from = 1003,
          taps = [from + into, ...[0.1, 0.4, 2, 3, 6, 20].map((s) => from + froze + s * 1000)];
        const late = await tapped(taps, fps, from, froze),
          smooth = await tapped(taps, fps, from, 0);
        // The tap in the freeze goes as it ends, and the two after it no sooner than the gun's wait lets each.
        const wait = 60000 / weaponById("warden").rpm,
          frame = 1000 / fps + MS;
        for (let i = 1; i < taps.length; i++)
          expect(late.sent[i], `tap ${i}, ${into} ms into the freeze`).toBeLessThan(
            Math.max(0, i * wait - (taps[i] - from - froze)) + 2 * frame,
          );
        const free = 2 * wait < 400 ? 2 : 3;
        expect(late.sent.slice(free), `${into} ms into the freeze`).toEqual(smooth.sent.slice(free));
        if (taps[1] - taps[0] >= 60000 / weaponById("warden").rpm)
          expect(late.shots, "every tap fired").toHaveLength(taps.length);
      }
    },
  );

  it.each([60, 144, 240])(
    "at %i frames a second quick taps in and just after a freeze all fire, each at its own aim, and the wait ends with them",
    async (fps) => {
      for (const froze of [100, 200, 300])
        for (const gap of [115, 130]) {
          const from = 1003,
            first = from + Math.max(3, froze - 1.5 * gap),
            taps = Array.from({ length: 12 }, (_, i) => first + i * gap);
          const { sent, shots } = await tapped(taps, fps, from, froze);
          expect(
            shots.map((s) => Math.round(s.yaw * 10)),
            `${froze} ms, ${gap} ms apart`,
          ).toEqual(taps.map((_, i) => i));
          expect(sent.at(-1), `${froze} ms, ${gap} ms apart`).toBeLessThan(1000 / 60 + 2 * MS);
        }
    },
  );

  it("two taps in one freeze as the gun comes up from a sprint are two shots", async () => {
    const shots = await fired(
      100,
      (i) =>
        i === 0
          ? [
              { yaw: 0.2, at: 0 },
              { yaw: 0.5, at: 340 },
            ]
          : [],
      undefined,
      { sprint: true },
    );
    expect(shots).toHaveLength(2);
    expect(shots[0].tick, "the first waited for the gun").toBeGreaterThan(1);
  });

  it("four clicks at one instant are no more shots than the gun allows", async () => {
    expect(await fired(100, (i) => (i === 0 ? [0, 0, 0, 0] : []))).toHaveLength(1);
  });

  it("clicked on every tick, no shot comes sooner than the gun allows", async () => {
    const shots = await fired(256, () => [0, 0, 0]),
      wait = Math.floor(60 / weaponById("warden").rpm / TICK);
    expect(shots.length).toBeGreaterThan(3);
    for (let i = 1; i < shots.length; i++) expect(shots[i].tick - shots[i - 1].tick).toBeGreaterThanOrEqual(wait);
  });
});
