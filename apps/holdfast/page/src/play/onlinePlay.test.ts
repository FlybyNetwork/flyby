// Online play through startOnline's core, frame() by frame(), on the NetClient test rig with the page faked: what each
// newly predicted tick reports, other players' shots and leaving, the hidden page's timer and the drawn view.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Object3D } from "three/webgpu";
import { OUT_LEN, playerViews } from "../../rules/js/host.ts";
import layout from "../../rules/js/layout.json";
import { loadSim } from "../../rules/js/sim-wasm.ts";
import type { Ask, Link, MatchEvent, NetClient } from "../net/client.ts";
import { MOVE_TICKS } from "../net/clock.ts";
import { AFTER_S, BEAT_S, type BodyShape, LEAD_S, replayPose } from "../net/deathcam.ts";
import { feedHeld } from "../net/fight.ts";
import { recordOf, type OtherRecord } from "../net/others.ts";
import * as P from "../net/protocol.ts";
import { fakeWelcome, k, oddTick, play, rig, SPAWN, wrong, type Rig } from "../net/testrig.ts";
import { ownRules } from "../net/rules.ts";
import {
  CORRECTION_SNAP,
  type EdgeSlip,
  OFFSET_LIFE,
  type Pose,
  poseAt,
  TAKE_FLOOR,
  TAKE_SHARE,
  wrapAngle,
} from "../net/view.ts";
import { buttons, IDLE, packInput, PITCH_STEP } from "../sim/input.ts";
import { SEA } from "../sim/island.ts";
import { eyeHeight } from "../sim/numbers.ts";
import type { Box, World } from "../sim/types.ts";
import { reloadLength, WEAPONS, weaponById } from "../sim/weapons.ts";
import { sourceText } from "../sourceText.ts";
import { aim, RuledPitch } from "./controls.ts";
import { IDLE_REMOVED } from "./frontDoor.ts";
import { judgedBody } from "./hitShapes.ts";
import {
  ADVANCE_EVERY_MS,
  bodyInput,
  Cover,
  cutTo,
  edgeSlip,
  JOINING,
  joinUntil,
  type LifeState,
  lifeStep,
  linkUntil,
  type NewTick,
  OnlineGame,
  type OtherBody,
  othersReload,
  ownAlive,
  rangeBodies,
  REJOIN_KEY,
  REJOINING,
  SETTLE_CAP_MS,
  SILENT_MS,
  skippedOut,
  STILL_THERE,
  TICKS_KEPT,
  UNPLACED_MS,
} from "./onlinePlay.ts";
import { fittedDef, playerSim } from "./playerSim.ts";
import { OWN } from "./range.ts";
import { AWAY_LEFT, AWAY_MS, KeptOut, RETRY_FIRST_MS, RETRY_MOST_MS, STEADY_MS, UNTAKEN_MS } from "./rejoin.ts";
import { SIDE_NOTE_MS, sideNote, toldOf } from "./sideNote.ts";

const WARDEN = WEAPONS.findIndex((w) => w.id === "warden");

const SLOT = (name: string) => layout.names.split(",").indexOf(name);
const bodyKey = new WeakMap<OtherBody, string>();

interface Body {
  /** The yaw and pitch each shot left along. */ shotAims?: number[][];
  shots: number[];
  /** The number each was told with. */ told?: (number | undefined)[];
  poses: Pose[];
  removed: number;
  /** Times taken out of the scene. */ hidden?: number;
  /** Frames of shots fired as the body the camera is in. */ viewShots?: number[];
  /** Those marked as the kill. */ kills?: number[];
  /** The body each was marked on, by key. */ killedOn?: (string | null)[];
  /** Of each view shot, whether it was marked as the kill. */ marks?: boolean[];
  /** The impacts it was given. */ impacts?: { from: number; fatal: boolean }[];
  /** The killer's count each was drawn at, and its flight, s. */ killShots?: number[];
  arrive?: number[];
  moved?: (readonly number[] | undefined)[];
  /** Of each shot drawn, whether it may leave holes. */ marked?: unknown[];
  /** Of each kill, the shot's aim (yaw, pitch) and the killer's view's then. */ killAims?: {
    shot: number[];
    view: number[] | null;
  }[];
}
interface Run {
  /** Set by a test to have every body judged as the page judges it, so rounds meet it. */
  judge?: Awaited<ReturnType<typeof loadSim>>;
  hurts?: number;
  hitShapes?: (BodyShape | null)[];
  w: Rig;
  core: OnlineGame;
  /** The tick the others were last drawn at, fractional. */
  othersAt: number;
  hidden: boolean;
  timers: (() => void)[];
  frame: number;
  /** How a new link asked for answers: opened at once, refused, or held until `open()`. */
  answer: "open" | "refuse" | "wait";
  refusal?: Error;
  open: () => void;
  connects: number;
  rejoined: number;
  closes: number;
  /** Times the host was told, where inputs are made, that the player's own life is over. */
  died?: number;
  /** The facing each of those calls gave: null while dead, the Back's heading at a placing. */
  facings?: (number | null)[];
  /** Set by a test to count the Hellos sent on new links. */
  hellos?: number;
  /** When the player last pressed a key or moved the mouse; left out, always just now. */
  acted?: number;
  /** Where in its spread each wait between joins falls; left out, the longest. */
  random?: number;
  /** Times the host was told the drawn clock jumped (into or out of a replay): its streaks dropped. */
  cuts?: number;
  /** Set by a test to read each newly predicted tick as play mode does. */
  onTick?: (t: NewTick, effects: boolean) => void;
  /** Set by a test to run after each frame, as play mode's frame does after online.frame(). */
  onFrame?: () => void;
  ticks: {
    tick: number;
    effects: boolean;
    shift: number[];
    frame: number;
    x: number;
    prevX: number;
    client: unknown;
  }[];
  /** Set by a test to have every other player's pose, shot and removal written down, frame by frame. */
  drawn?: string[];
  shifts: Map<number, number[]>;
  bodies: Map<string, Body>;
  started: { weapon: number; inputs: number }[];
  views: {
    frame: number;
    at: number;
    pos: number[];
    raw: number[];
    vel: number[];
    off: number;
    behind: boolean;
    jumped: boolean;
    stance: number;
    eye: number;
    jumps: number;
  }[];
}

/** `gated`: the page's frames run from the first, through the rig's own start, so the clock starts as online play allows.
 *  frame() is given the page's dt capped at 0.05 s, as main.ts gives it. */
/** Under why the link is down while the page joins again by itself. */
const AGAIN = `\nTrying again by itself. Press ${REJOIN_KEY} to try now`;
/** The message with the wait for the next try left out, which has a test of its own. */
const noteOf = (core: OnlineGame) =>
  core.message()?.replace(/Trying again (in \d+ s|now)/, "Trying again by itself") ?? null;
/** Has a link lose everything sent on it, or carry it again. */
const dropAll = (p: Rig["up"], on: boolean) => {
  if (on) p.push = () => {};
  else delete (p as Partial<Rig["up"]>).push;
};
/** Where each part of a packed input lies, in bytes. */
const INPUT = { tick: 0, buttons: 4, stance: 8, forward: 9, right: 10, yaw: 11, pitch: 13 };
/** What a packed input holds. */
const unpackInput = (x: Uint8Array) => {
  const v = new DataView(x.buffer, x.byteOffset, x.length);
  return {
    tick: v.getUint32(INPUT.tick, true),
    buttons: v.getUint32(INPUT.buttons, true),
    stance: (["stand", "crouch"] as const)[v.getUint8(INPUT.stance)],
    forward: v.getInt8(INPUT.forward) / 127,
    right: v.getInt8(INPUT.right) / 127,
    yaw: (v.getUint16(INPUT.yaw, true) / 65536) * 2 * Math.PI,
    pitch: v.getInt16(INPUT.pitch, true) * PITCH_STEP,
  };
};
async function start(
  sample: (t: number) => Ask = play,
  frames?: (i: number) => number,
  gated = false,
  fps = 60,
  hidden = false,
  firstFails = false,
  store?: Storage | null,
): Promise<Run> {
  const r = {
    hidden,
    timers: [],
    frame: 0,
    ticks: [],
    shifts: new Map(),
    bodies: new Map(),
    views: [],
    started: [],
    answer: "open",
    open: () => {},
    connects: 0,
    rejoined: 0,
    closes: 0,
  } as unknown as Run;
  // A new link to the same server: a new connection, so nothing in flight on the last one arrives on it.
  const connect = () => {
    r.connects++;
    if (r.answer === "refuse") return Promise.reject(r.refusal ?? new Error("refused"));
    const open = () => {
      r.w.up.q = [];
      r.w.down.q = [];
      return (r.w.link = {
        send: (b) => {
          if (r.hellos !== undefined && P.decodeClient(b).kind === "hello") r.hellos++;
          r.w.up.push(r.w.now, b);
        },
        close() {
          r.closes++;
        },
        onmessage: null,
        onclose: null,
      });
    };
    return r.answer === "wait"
      ? new Promise<Link>((res) => {
          r.open = () => res(open());
        })
      : Promise.resolve(open());
  };
  let last = 0,
    absorbed = 0;
  const page = (now: number) => {
    // A hidden page draws no frames: the rig's own start runs before a test can hide it.
    if (r.hidden) return;
    r.frame++;
    const f = r.core.frame(Math.min(0.05, (now - last) / 1000));
    last = now;
    r.shifts.set(r.frame, [...r.core.view.shift]);
    const v = r.core.view;
    // `jumped`: the view absorbed a discontinuity this frame.
    if (f)
      r.views.push({
        frame: r.frame,
        at: now,
        pos: [...v.pos],
        raw: [f.now[0], f.now[1], f.now[2]],
        vel: [f.now[3], f.now[4], f.now[5]],
        off: Math.hypot(...v.offset),
        behind: r.core.client.owedTicks < 0,
        jumped: v.absorbed !== absorbed,
        stance: f.now[SLOT("mv.stance")],
        eye: v.eye,
        jumps: r.core.client.jumps,
      });
    absorbed = v.absorbed;
    r.onFrame?.();
  };
  r.w = await rig(
    sample,
    fps,
    {},
    frames,
    0,
    (o) => {
      r.core = new OnlineGame(
        {
          store,
          instance: async () => {
            const s = await loadSim();
            s.hf_world_test();
            return s;
          },
          rejoined: () => {
            r.rejoined++;
          },
          random: () => r.random ?? 1,
          acted: () => r.acted ?? r.w?.now ?? 0,
          sample: o.sample,
          now: o.now!,
          hidden: () => r.hidden,
          every: (_ms, fn) => {
            r.timers.push(fn);
            return () => {
              r.timers = r.timers.filter((f) => f !== fn);
            };
          },
          tick: (t, effects) => {
            r.ticks.push({
              tick: t.tick,
              effects,
              shift: [...r.core.view.shift],
              frame: r.frame,
              x: t.block[0],
              prevX: t.prev[0],
              client: r.core.client,
            });
            r.onTick?.(t, effects);
          },
          start: (weapon) => {
            r.started.push({ weapon, inputs: r.core?.client.counters.inputsSent ?? 0 });
          },
          died: (facing) => {
            r.died = (r.died ?? 0) + 1;
            (r.facings ??= []).push(facing);
          },
          cut: () => {
            r.cuts = (r.cuts ?? 0) + 1;
          },
          drawn: (at) => {
            r.othersAt = at * P.TICK_RATE;
          },
          hurt: () => {
            r.hurts = (r.hurts ?? 0) + 1;
          },
          hit: (_e, _heard, shape) => {
            (r.hitShapes ??= []).push(shape);
          },
          body: (seat, generation) => {
            const b: Body = { shots: [], poses: [], removed: -1 };
            r.bodies.set(`${seat}:${generation}`, b);
            const key = `${seat}:${generation}`,
              judged = r.judge && judgedBody(r.judge);
            const made: OtherBody = {
              shape: () => ({ chains: [], chest: b.poses.at(-1)!.pos }),
              meets: judged?.meets,
              pose: (dt, p) => {
                if (!(p.flags & P.FLAGS.dead)) judged?.step(dt, p);
                b.poses.push(p);
                r.drawn?.push(`${r.frame} ${key} pose ${dt} ${JSON.stringify(p)}`);
              },
              shot: (p, view, marks) => {
                b.shots.push(r.frame);
                (b.shotAims ??= []).push(p.shot ?? [p.yaw, p.pitch]);
                (b.told ??= []).push(p.round);
                (b.marked ??= []).push(marks);
                if (view) {
                  (b.viewShots ??= []).push(r.frame);
                  (b.marks ??= []).push(!!view.kill);
                }
                if (view?.kill) {
                  const seen = r.core.killerView();
                  (b.killAims ??= []).push({ shot: [p.yaw, p.pitch], view: seen && [seen.yaw, seen.pitch] });
                  (b.kills ??= []).push(r.frame);
                  (b.killedOn ??= []).push(view.victim ? (bodyKey.get(view.victim) ?? "?") : null);
                  (b.killShots ??= []).push(p.shots);
                  (b.arrive ??= []).push(view.arrive ?? 0);
                  (b.moved ??= []).push(view.moved);
                }
                r.drawn?.push(`${r.frame} ${key} shot`);
              },
              impact: (hit, fatal) => {
                (b.impacts ??= []).push({ from: hit.from ?? NaN, fatal });
              },
              remove: () => {
                b.removed = r.frame;
                r.drawn?.push(`${r.frame} ${key} removed`);
              },
              hide: (p, dt = 0) => {
                if (!(p.flags & P.FLAGS.dead)) judged?.step(dt, p);
                b.hidden = (b.hidden ?? 0) + 1;
                r.drawn?.push(`${r.frame} ${key} hidden`);
              },
            };
            bodyKey.set(made, key);
            return made;
          },
        },
        connect,
        firstFails ? new Error("refused") : o.link,
        o.sim,
      );
      return r.core.client;
    },
    gated ? (now) => page(now) : undefined,
  );
  if (!gated) last = r.w.now;
  r.w.frame = page;
  return r;
}

/** Runs on with the page's timers, which alone go on while it is hidden. */
const runTimers = (r: Run, ms: number) =>
  r.w.run(ms, () => {
    if (r.w.now % ADVANCE_EVERY_MS === 0) for (const f of r.timers) f();
  });
const firing = (t: number): Ask => ({ ...play(t), buttons: buttons({ fire: t % 6 < 3, sprint: true }) });

describe("online play, frame by frame", () => {
  it("draws no other player before play", async () => {
    let seenBefore = 0;
    const r = await start(play, (i) => (i % 2 ? 5 : 1), true),
      w = r.w;
    w.server.others = () => [
      {
        seat: 3,
        pos: [2, 0, 2],
        yaw: 0,
        pitch: 0,
        stance: 0,
        flags: P.FLAGS.grounded,
        weapon: WARDEN,
        health: 100,
        shots: 0,
        generation: 1,
        eye: 0,
      },
    ];
    w.run(SETTLE_CAP_MS + 1000, () => {
      if (w.client.state !== "playing") seenBefore += r.bodies.size;
    });
    expect(w.client.state).toBe("playing");
    expect(seenBefore, "bodies before play").toBe(0);
    expect(r.bodies.size, "drawn once playing").toBe(1);
  });

  it("after ticks pile up unseen plays the newest TICKS_KEPT and passes the older ones on for their state", async () => {
    // A frame steps at most FRAME_CAP ticks, so ticks pile up past TICKS_KEPT while the page is hidden and its timer runs.
    const r = await start(),
      w = r.w;
    w.run(500);
    const before = r.ticks.length;
    r.hidden = w.hidden = true;
    w.run(1000, () => {
      if (w.now % ADVANCE_EVERY_MS === 0) for (const f of r.timers) f();
    });
    r.hidden = w.hidden = false;
    const f0 = r.frame;
    while (r.frame === f0) w.run(2);
    const since = r.ticks.slice(before);
    expect(since.length, "ticks predicted unseen").toBeGreaterThanOrEqual(60);
    const played = since.filter((t) => t.effects);
    expect(played.length).toBe(TICKS_KEPT);
    expect(
      played.map((t) => t.tick),
      "the newest",
    ).toEqual(since.slice(-TICKS_KEPT).map((t) => t.tick));
    expect(
      played.every((t) => t.frame === f0 + 1),
      "played by the frame",
    ).toBe(true);
    expect(
      since.slice(0, -TICKS_KEPT).every((t) => !t.effects),
      "older ones state only",
    ).toBe(true);
    const seen = r.ticks.map((t) => t.tick);
    for (let i = 1; i < seen.length; i++) expect(seen[i] - seen[i - 1], "none lost").toBe(1);
  });

  it("while hidden, playing, a timer advances the client: inputs reach the server", async () => {
    const r = await start(),
      w = r.w;
    w.run(300);
    expect(w.client.state).toBe("playing");
    const taken = w.server.taken,
      tick = w.client.tick;
    r.hidden = w.hidden = true;
    w.run(3000, () => {
      if (w.now % ADVANCE_EVERY_MS === 0) for (const f of r.timers) f();
    });
    expect(w.client.tick - tick, "stepped while hidden").toBeGreaterThan(150);
    expect(w.server.taken - taken, "inputs taken while hidden").toBeGreaterThan(30);
    r.hidden = w.hidden = false;
    w.run(500);
    expect(w.client.state).toBe("playing");
  });

  it("while hidden, every input made stands still, acts on nothing and is marked idle, on the sample's look and stance", async () => {
    // A diver's toggled crouch: kept, with the idle mark the rules float a swimmer up on.
    const diving = (t: number): Ask => ({ ...firing(t), stance: "crouch" });
    const r = await start(diving),
      w = r.w;
    w.run(300);
    const from = w.client.tick,
      made = new Map<number, ReturnType<typeof unpackInput>>();
    const send = w.link.send;
    w.link.send = (b) => {
      const m = P.decodeClient(b);
      if (m.kind === "inputs")
        for (const x of m.inputs) {
          const i = unpackInput(x);
          if (i.tick >= from) made.set(i.tick, i);
        }
      send(b);
    };
    r.hidden = w.hidden = true;
    w.run(2000, () => {
      if (w.now % ADVANCE_EVERY_MS === 0) for (const f of r.timers) f();
    });
    w.link.send = send;
    expect(made.size, "inputs made while hidden").toBeGreaterThan(100);
    expect(
      [...made.values()].filter((i) => i.buttons !== IDLE || i.forward !== 0 || i.right !== 0 || i.stance !== "crouch"),
      "any that moves, acts, is not idle or lost the stance",
    ).toEqual([]);
    expect(
      [...made.values()].every((i) => {
        const d = i.yaw - firing(i.tick).yaw;
        return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < 0.01;
      }),
      "the look kept",
    ).toBe(true);
  });

  it("a forward block load reports the ticks it moved over as one, from the last block reported", async () => {
    const r = await start(),
      w = r.w;
    w.run(500);
    const blocks = k(w).blocks;
    w.server.redirect = () => ({ tick: 0, after: Infinity });
    w.down.push(w.now, wrong(oddTick(w)));
    w.run(20);
    const b = w.client.own()!.slice();
    w.down.push(w.now, P.encodeServer({ kind: "block", tick: w.client.tick + 2, block: b }));
    w.run(500);
    expect(k(w).blocks, "the block came").toBe(blocks + 1);
    const gaps = r.ticks.flatMap((t, n) => (n > 0 && t.tick - r.ticks[n - 1].tick > 1 ? [n] : []));
    expect(gaps.length, "one gap").toBe(1);
    const [i] = gaps;
    expect(r.ticks[i].x, "the block's state").toBe(b[0]);
    expect(r.ticks[i].prevX, "from the last block reported, so edges between are seen").toBe(r.ticks[i - 1].x);
  });

  it("after a hitch of 3 s the client jumps on: no tick is reported twice, and one follows the other from there", async () => {
    const r = await start(),
      w = r.w;
    w.run(500);
    const jumps = w.client.jumps;
    w.hitch = true;
    w.run(3000);
    w.hitch = false;
    w.run(800);
    expect(w.client.jumps, "a forward resync").toBeGreaterThan(jumps);
    const i = r.ticks.findIndex((t, n) => n > 0 && t.tick - r.ticks[n - 1].tick > 1);
    expect(i, "a gap").toBeGreaterThan(0);
    const seen = r.ticks.map((t) => t.tick);
    for (let n = i + 1; n < seen.length; n++) expect(seen[n] - seen[n - 1], "one gap only").toBe(1);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("a reload begun in moved-over ticks is reported as begun, with no shot and the skipped tick's number", () => {
    const prev = new Float64Array(300),
      block = new Float64Array(300);
    block[SLOT("gun.reloading")] = 1.5;
    const out = skippedOut(prev, block, OUT_LEN, 41);
    expect(out[2]).toBe(1);
    expect(out[0]).toBe(0);
    expect(out[OUT_LEN - 1]).toBe(41);
    expect(skippedOut(block, block, OUT_LEN, 41)[2]).toBe(0);
  });

  it("the link closing after a correction arrived but before the next frame: the held frame is the last one drawn", async () => {
    const r = await start(play, undefined, true),
      w = r.w;
    w.run(1000);
    const drawn = r.core.frame(1 / 60)!,
      now = drawn.now.slice(),
      prev = drawn.prev!.slice(),
      blocks = k(w).blocks;
    // The server moves the seat 3 m at its next tick: its snapshot and block arrive with no frame drawn.
    w.server.teleportBy = 3;
    w.server.teleportAt = w.server.tick;
    const page = w.frame;
    w.frame = () => {};
    w.run(200);
    w.frame = page;
    expect(k(w).blocks, "the block came").toBe(blocks + 1);
    expect(k(w).correctionMetres.last, "and moved the player").toBeCloseTo(3, 1);
    w.link.onclose!(1006);
    const held = r.core.frame(1 / 60)!;
    expect([...held.now]).toEqual([...now]);
    expect([...held.prev!]).toEqual([...prev]);
  });

  describe("joining again once the link is lost", () => {
    /** The new link and instance are opened (or refused) off the rig's clock. */
    const joined = async (r: Run) => {
      for (let i = 0; i < 200 && r.core.joining; i++) await new Promise((res) => setTimeout(res, 2));
      expect(r.core.joining, "join settled").toBe(false);
    };
    const toPlay = (r: Run) => {
      for (let i = 0; i < 40 && r.core.client.state !== "playing"; i++) r.w.run(100);
    };
    // The page's first frame needs a browser, so its wiring is read from the source.
    it("the page's first frame of a rejoined session restarts the first-person view once, with the body", () => {
      const play = sourceText(new URL("./playMode.ts", import.meta.url));
      const first = play.match(/ if \(first\) \{([^}]*)\}/g);
      expect(first?.length, "one first-frame restart").toBe(1);
      expect(first![0].match(/view\.reset\?\.\(\)/g)?.length ?? 0).toBe(1);
      expect(first![0]).toMatch(/body\.restart\(\)/);
    });

    it("unreachable from the start, or a server that never answers: the cover with the message, never the world", async () => {
      const r = await start(play, undefined, true, 60, false, true);
      r.w.run(100);
      expect([r.core.covering(), noteOf(r.core)]).toEqual([true, `Can't reach the game server${AGAIN}`]);
      // A rejoin after a drop: the new session is let nothing back.
      const silent = await start();
      silent.w.run(800);
      silent.w.link.onclose!(1006);
      silent.w.server.stalled = true;
      expect(silent.core.rejoin()).toBe(true);
      await joined(silent);
      silent.w.run(SILENT_MS + 200);
      expect([silent.core.client.state, silent.core.covering(), noteOf(silent.core)]).toEqual([
        "hello",
        true,
        `Can't reach the game server${AGAIN}`,
      ]);
    });

    it("the cover: the first frame decides whatever the page left, so a session playing before it takes the cover away", async () => {
      const classes = new Set<string>(),
        kids: unknown[] = [];
      const el = {
        classList: {
          toggle: (c: string, on: boolean) => {
            if (on) classes.add(c);
            else classes.delete(c);
          },
        },
        replaceChildren: (...k: unknown[]) => {
          kids.splice(0, kids.length, ...k);
        },
      };
      const text = { textContent: "" },
        leave = { style: { display: "" } };
      const cover = new Cover(
        el as unknown as HTMLElement,
        text as unknown as HTMLElement,
        leave as unknown as HTMLElement,
      );
      // Hidden through the load: the session reaches play on its timer before the page draws a frame.
      const r = await start(play, undefined, false, 60, true);
      runTimers(r, 1500);
      expect(r.core.client.state).toBe("playing");
      r.hidden = r.w.hidden = false;
      r.w.run(100);
      expect(r.core.covering()).toBe(false);
      // The page left the cover up (the boot saw a session still joining); the first frame's word is to take it away.
      cover.show(r.core.covering() ? "joining the match..." : null, false);
      expect([classes.has("done"), leave.style.display]).toEqual([true, "none"]);
      cover.show("server down", true);
      expect([classes.has("done"), text.textContent, kids.length, leave.style.display]).toEqual([
        false,
        "server down",
        2,
        "",
      ]);
    });

    it("freed by the server for being idle: says so, and the key does not join again", async () => {
      const r = await start();
      r.w.run(800);
      expect([r.core.idled(), r.core.doorLeave()]).toEqual([false, null]);
      r.w.link.onclose!(P.CLOSE.IDLE);
      expect(r.core.idled()).toBe(true);
      expect([r.core.doorLeave(), r.core.doorLeave()]).toEqual(["idle", null]);
      expect(noteOf(r.core)).toBe(IDLE_REMOVED);
      expect(r.core.rejoin()).toBe(false);
      expect(r.core.joining).toBe(false);
    });

    it("a close during play, then the key: a new session from its own Welcome, nothing of the last one left", async () => {
      const r = await start(),
        w = r.w;
      w.server.others = () => [
        {
          seat: 3,
          pos: [2, 0, 2],
          yaw: 0,
          pitch: 0,
          stance: 0,
          flags: P.FLAGS.grounded,
          weapon: WARDEN,
          health: 100,
          shots: 0,
          generation: 1,
          eye: 0,
        },
      ];
      w.run(800);
      const old = r.core.client,
        oldView = r.core.view,
        oldBodies = [...r.bodies.values()];
      expect(oldBodies.length, "another player drawn").toBe(1);
      // Ticks predicted unseen are kept for the next frame, which never comes in this session.
      r.hidden = w.hidden = true;
      runTimers(r, 300);
      w.link.onclose!(1006);
      expect(noteOf(r.core)).toBe("Connection lost" + AGAIN);
      const reported = r.ticks.length;
      r.answer = "wait";
      expect(r.core.rejoin()).toBe(true);
      expect(noteOf(r.core), "while the link opens").toBe(REJOINING);
      expect(
        oldBodies.every((b) => b.removed >= 0),
        "the other player taken away",
      ).toBe(true);
      expect(r.timers.length, "the old session's timer stopped").toBe(0);
      // Frames drawn while the link opens show the old session's last frame and play none of its kept ticks.
      r.hidden = w.hidden = false;
      for (let i = 0; i < 200 && !r.connects; i++) await new Promise((res) => setTimeout(res, 2));
      w.run(200);
      expect(r.ticks.length, "no kept tick played").toBe(reported);
      r.open();
      await joined(r);
      expect([r.rejoined, r.timers.length]).toEqual([1, 1]);
      expect(noteOf(r.core), "until play starts").toBe(JOINING);
      toPlay(r);
      w.run(500);
      const c = r.core.client;
      expect(c, "a new client").not.toBe(old);
      expect(r.core.view, "a new view").not.toBe(oldView);
      expect(c.state).toBe("playing");
      expect(noteOf(r.core)).toBeNull();
      expect(
        r.ticks.slice(reported).every((t) => t.client === c),
        "no tick of the old session after the key",
      ).toBe(true);
      expect(r.ticks.length, "ticks of the new one").toBeGreaterThan(reported);
      expect(r.started.length, "the new Welcome's weapon asked for").toBe(2);
      expect(c.counters.snapshots, "counters from zero").toBeLessThan(old.counters.snapshots);
      expect(r.bodies.get("3:1")!.removed, "the other player drawn anew").toBe(-1);
    });

    it("left while a new link opens: that link is closed once it opens, and no session starts on it", async () => {
      const r = await start();
      r.w.link.onclose!(1006);
      r.hellos = 0;
      r.answer = "wait";
      expect(r.core.rejoin()).toBe(true);
      for (let i = 0; i < 200 && !r.connects; i++) await new Promise((res) => setTimeout(res, 2));
      const closes = r.closes;
      expect(r.core.dispose(), "nothing for the page to wait on").toBeUndefined();
      r.open();
      await vi.waitFor(() => expect(r.closes - closes).toBe(1));
      expect([r.hellos, r.rejoined, r.timers.length, r.core.rejoin()]).toEqual([0, 0, 0, false]);
    });

    it("left while the instance for a new link is made: no link is opened", async () => {
      const r = await start();
      r.w.link.onclose!(1006);
      expect(r.core.rejoin()).toBe(true);
      r.core.dispose();
      await joined(r);
      expect([r.connects, r.rejoined]).toEqual([0, 0]);
    });

    it("a player kept out is told why, and the page tries again by itself", async () => {
      const r = await start();
      r.w.link.onclose!(1006);
      r.answer = "refuse";
      r.refusal = new KeptOut("You are playing in another window");
      expect(r.core.rejoin()).toBe(true);
      await joined(r);
      expect(noteOf(r.core)).toBe("You are playing in another window" + AGAIN);
    });

    it.each([
      ["the region the player picked: names it", "us", "us"],
      ["the only region there is: names none", undefined, undefined],
    ])("shut out of %s", async (_, region, out) => {
      const r = await start();
      expect(r.core.shutOut(), "while playing").toBeUndefined();
      r.w.link.onclose!(1006);
      r.answer = "refuse";
      r.refusal = new KeptOut("The game is full", region);
      expect(r.core.rejoin()).toBe(true);
      await joined(r);
      expect(noteOf(r.core)).toBe("The game is full" + AGAIN);
      expect(r.core.shutOut()).toBe(out);
    });

    it("a refused join returns to the message; the key again joins", async () => {
      const r = await start(),
        w = r.w;
      w.link.onclose!(1006);
      r.answer = "refuse";
      expect(r.core.rejoin()).toBe(true);
      await joined(r);
      expect(noteOf(r.core)).toBe("Can't reach the game server" + AGAIN);
      expect(r.rejoined).toBe(0);
      r.answer = "open";
      expect(r.core.rejoin()).toBe(true);
      await joined(r);
      toPlay(r);
      expect([r.connects, r.rejoined, r.core.client.state, noteOf(r.core)]).toEqual([2, 1, "playing", null]);
    });

    it("a throw while the new session is built closes the new link and says so, not that the server is unreachable; Enter works again", async () => {
      const r = await start(),
        w = r.w;
      w.link.onclose!(1006);
      const host = (r.core as unknown as { host: { rejoined: () => void } }).host,
        was = host.rejoined;
      host.rejoined = () => {
        throw new Error("page fault");
      };
      r.core.rejoin();
      await joined(r);
      expect(r.closes, "the link just opened is closed").toBe(1);
      expect(noteOf(r.core)).toContain("The game couldn't start");
      expect(noteOf(r.core)).not.toContain("Can't reach");
      expect(r.core.failure(), "the detail is kept").toBe("could not start the game: page fault");
      host.rejoined = was;
      expect(r.core.rejoin()).toBe(true);
      await joined(r);
      toPlay(r);
      expect([r.core.client.state, noteOf(r.core)]).toEqual(["playing", null]);
    });

    it("a late close or message from the old link changes nothing in the new session", async () => {
      const r = await start(),
        w = r.w,
        oldLink = w.link,
        close = oldLink.onclose!,
        message = oldLink.onmessage!;
      close(1006);
      r.core.rejoin();
      await joined(r);
      toPlay(r);
      w.run(300);
      expect([oldLink.onclose, oldLink.onmessage], "the old link cut off").toEqual([null, null]);
      const inputs = r.core.client.counters.inputsSent;
      close(1006);
      message(wrong(w.server.tick));
      w.run(300);
      expect([r.core.client.state, r.core.failure(), noteOf(r.core)]).toEqual(["playing", null, null]);
      expect(r.core.client.counters.inputsSent, "still sending").toBeGreaterThan(inputs);
    });

    it("the note counts down a wait over 2 s, and not a shorter one", async () => {
      const r = await start(),
        next = () => /Trying again [^.]*/.exec(r.core.message()!)?.[0];
      r.w.run(800);
      r.random = 0.5;
      r.w.link.onclose!(1006);
      r.answer = "refuse";
      r.w.run(50);
      expect(next(), "1.9 s").toBe("Trying again by itself");
      r.random = 1;
      r.w.run(2000);
      await joined(r);
      const seen: string[] = [];
      for (let i = 0; i < 59; i++) {
        r.w.run(100);
        const n = next()!;
        if (seen.at(-1) !== n) seen.push(n);
      }
      expect(seen).toEqual([6, 5, 4, 3, 2, 1].map((n) => `Trying again in ${n} s`));
      r.answer = "wait";
      r.w.run(200);
      expect([r.core.joining, next()]).toEqual([true, "Trying again now"]);
    });

    describe("what a new link finds", () => {
      afterEach(() => {
        fakeWelcome.run = 7n;
        fakeWelcome.live = false;
      });
      const board = (r: Run, matchNumber: number, deaths: number, over = false, who = 1) => {
        r.w.down.push(
          r.w.now,
          P.encodeServer({
            kind: "matchState",
            over,
            ticksLeft: 640,
            teams: null,
            killLimit: 30,
            matchNumber,
            scores: [{ who, seat: 0, name: "Ann", kills: 2, deaths, assists: 0, team: 0 }],
          } as unknown as P.ServerMsg),
        );
        r.w.run(100);
      };
      /** The player's body down on the server while the link is lost. */
      const fall = (s: Rig["server"]) => {
        const b = s.rules.save();
        b[SLOT("dead")] = 1;
        b[SLOT("health")] = 0;
        s.rules.load(b);
      };
      const again = async (r: Run) => {
        expect(r.core.rejoin()).toBe(true);
        await joined(r);
        toPlay(r);
        expect(r.core.client.state).toBe("playing");
      };

      it('a body not placed yet: the cover stays until it stands, and "back" is said only then', async () => {
        const r = await start();
        r.w.run(800);
        fakeWelcome.live = true;
        const s = r.w.server;
        r.w.link.onclose!(1006);
        fall(s);
        r.w.run(200);
        expect(r.core.covering(), "the last frame stays in sight while the link is down").toBe(false);
        await again(r);
        r.w.run(300);
        expect([r.core.client.own()![SLOT("dead")], noteOf(r.core), r.core.covering()]).toEqual([1, null, true]);
        const T = s.tick;
        s.changes.set(T, (b) => {
          b[SLOT("dead")] = 0;
          b[SLOT("health")] = 100;
          r.w.down.push(
            r.w.now,
            P.encodeServer({ kind: "back", seat: r.core.client.seat, tick: T + 1, at: [b[0], b[1], b[2]], yaw: 0 }),
          );
        });
        r.w.run(600);
        expect([r.core.client.own()![SLOT("dead")], r.core.covering()]).toEqual([0, false]);
      });
      it.each([
        ["nothing places it", false],
        ["the match is over", true],
      ])("a body not placed because %s: the cover does not stay for good", async (_, over) => {
        const r = await start();
        r.w.run(800);
        fakeWelcome.live = true;
        const s = r.w.server;
        r.w.link.onclose!(1006);
        fall(s);
        r.w.run(200);
        await again(r);
        r.w.run(300);
        expect(r.core.covering()).toBe(true);
        if (over) board(r, 1, 0, true);
        else r.w.run(UNPLACED_MS);
        expect(r.core.covering()).toBe(false);
      });
      it.each([
        ["the same match", 7n, 3, 1, 1, "same"],
        ["a death more in it", 7n, 3, 2, 1, "died"],
        ["another match server", 8n, 3, 0, 1, "new"],
        ["a later match", 7n, 4, 0, 1, null],
        ["the same match, joined from another address as a new player", 7n, 3, 0, 2, "newcomer"],
      ] as [string, bigint, number, number, number, string | null][])("%s", async (_, run, match, deaths, who, how) => {
        const r = await start();
        r.w.run(800);
        board(r, 3, 1);
        expect(r.core.cameBack(), "a first join").toBeNull();
        r.w.link.onclose!(1006);
        fakeWelcome.run = run;
        await again(r);
        board(r, match, deaths, false, who);
        const came = r.core.cameBack();
        expect(came?.how ?? null).toBe(how);
        // A death after the return is an ordinary one.
        board(r, match, deaths + 1, false, who);
        expect(r.core.cameBack()).toBe(came);
      });
      it.each([
        ["the same match", 7n, 3, 1, 1, "same"],
        ["a death more in it", 7n, 3, 2, 1, "died"],
        ["a new player in it", 7n, 3, 0, 2, "newcomer"],
        ["another run: only this page's first join of it", 8n, 3, 0, 1, null],
        ["a later match", 7n, 4, 0, 1, null],
      ] as const)("the page loaded again, on %s", async (_, run, match, deaths, who, how) => {
        const kept = new Map<string, string>(),
          store = {
            getItem: (k: string) => kept.get(k) ?? null,
            setItem: (k: string, v: string) => {
              kept.set(k, v);
            },
            removeItem: (k: string) => {
              kept.delete(k);
            },
          } as unknown as Storage;
        const r = await start(play, undefined, false, 60, false, false, store);
        r.w.run(800);
        board(r, 3, 1);
        expect(r.core.cameBack(), "a first join").toBeNull();
        fakeWelcome.run = run;
        const next = await start(play, undefined, false, 60, false, false, store);
        next.w.run(800);
        board(next, match, deaths, false, who);
        expect(next.core.cameBack()?.how ?? null).toBe(how);
      });
      it.each([
        ["", 1],
        [", the link lost a second time under it", 2],
      ])("the line that says it starts as the cover goes, and stays its whole time%s", async (_, drops) => {
        const r = await start(),
          el = { style: { display: "none" }, textContent: "", className: "" },
          box = { append() {} };
        vi.stubGlobal("document", { createElement: (tag: string) => (tag === "div" ? el : {}), head: box, body: box });
        const line = sideNote();
        vi.unstubAllGlobals();
        r.w.run(800);
        board(r, 3, 1);
        fakeWelcome.live = true;
        const s = r.w.server,
          seen: { at: number; cover: boolean; note: string }[] = [];
        r.onFrame = () => {
          line(toldOf(r.core, false), r.w.now);
          seen.push({
            at: r.w.now,
            cover: r.core.covering(),
            note: el.style.display === "block" ? el.textContent : "",
          });
        };
        r.w.run(SIDE_NOTE_MS + 100);
        r.w.link.onclose!(1006);
        fall(s);
        r.w.run(200);
        await again(r);
        seen.length = 0;
        board(r, 3, 2);
        if (drops > 1) {
          r.w.link.onclose!(1006);
          r.w.run(200);
          await again(r);
          seen.length = 0;
          board(r, 3, 2);
        }
        r.w.run(3000);
        expect(
          seen.every((f) => f.cover && !f.note),
          "said under the cover",
        ).toBe(true);
        const T = s.tick;
        s.changes.set(T, (b) => {
          b[SLOT("dead")] = 0;
          b[SLOT("health")] = 100;
          r.w.down.push(
            r.w.now,
            P.encodeServer({ kind: "back", seat: r.core.client.seat, tick: T + 1, at: [b[0], b[1], b[2]], yaw: 0 }),
          );
        });
        r.w.run(SIDE_NOTE_MS + 1500);
        const open = seen.filter((f) => !f.cover),
          said = open.filter((f) => f.note);
        expect(new Set(said.map((f) => f.note))).toEqual(new Set(["You died while you were away"]));
        expect(said[0].at).toBe(open[0].at);
        expect(said.at(-1)!.at - said[0].at).toBeGreaterThan(SIDE_NOTE_MS - 50);
        expect(open.at(-1)!.note).toBe("");
        // Told, it is known: the next link finds the same match.
        r.w.link.onclose!(1006);
        r.w.run(200);
        await again(r);
        board(r, 3, 2);
        expect(r.core.cameBack()?.how).toBe("same");
      });
      it("a page loaded again before a death was told finds it again", async () => {
        const kept = new Map<string, string>(),
          store = {
            getItem: (k: string) => kept.get(k) ?? null,
            setItem: (k: string, v: string) => {
              kept.set(k, v);
            },
            removeItem: (k: string) => {
              kept.delete(k);
            },
          } as unknown as Storage;
        const r = await start(play, undefined, false, 60, false, false, store);
        r.w.run(800);
        board(r, 3, 1);
        r.w.link.onclose!(1006);
        r.w.run(200);
        await again(r);
        board(r, 3, 2);
        const next = await start(play, undefined, false, 60, false, false, store);
        next.w.run(800);
        board(next, 3, 2);
        expect(next.core.cameBack()?.how).toBe("died");
      });
    });

    it("a server that never comes back: waits that grow to RETRY_MOST_MS, tried only while someone is at the keys", async () => {
      const r = await start();
      r.w.run(800);
      r.w.link.onclose!(1006);
      r.answer = "refuse";
      const at: number[] = [r.w.now];
      const tryAgain = async (ms: number) => {
        const n = r.connects;
        for (const by = r.w.now + ms; r.w.now < by && !r.core.joining;) r.w.run(20);
        if (r.core.joining) {
          at.push(r.w.now);
          await joined(r);
        }
        return r.connects > n;
      };
      for (let i = 0; i < 8; i++) expect(await tryAgain(RETRY_MOST_MS + 100), `try ${i}`).toBe(true);
      const waits = at.slice(1).map((t, i) => Math.round((t - at[i]) / 500) * 500);
      expect(waits).toEqual([RETRY_FIRST_MS, RETRY_FIRST_MS * 2, ...Array(6).fill(RETRY_MOST_MS)]);
      expect(noteOf(r.core)).toBe(`Can't reach the game server${AGAIN}`);
      r.acted = r.w.now - AWAY_MS;
      expect(await tryAgain(AWAY_MS), "nobody there").toBe(false);
      expect(noteOf(r.core)).toBe(`Can't reach the game server\n${STILL_THERE}`);
      r.acted = r.w.now;
      expect(await tryAgain(100), "back at the keys: at once").toBe(true);
    });

    it("where in its spread a wait falls is the page's own, and play that held starts the waits over", async () => {
      const r = await start();
      r.random = 0;
      const lose = async () => {
        r.w.link.onclose!(1006);
        const from = r.w.now;
        while (!r.core.joining && r.w.now - from < RETRY_MOST_MS) r.w.run(10);
        await joined(r);
        toPlay(r);
        return Math.round((r.w.now - from) / 1000) * 1000;
      };
      const first = await lose(),
        second = await lose(),
        third = await lose();
      expect(first).toBeLessThan(RETRY_FIRST_MS);
      expect([second > first, third > second], "lost again at once").toEqual([true, true]);
      r.w.run(STEADY_MS + 100);
      expect(await lose()).toBe(first);
    });

    it.each([
      ["nobody at the keys: leaves the match again and waits for the key", false],
      ["someone at the keys: stays", true],
    ] as const)("joined by itself with %s", async (_, there) => {
      const r = await start();
      r.w.run(800);
      r.acted = r.w.now;
      r.w.link.onclose!(1006);
      r.w.run(RETRY_FIRST_MS + 100);
      await joined(r);
      toPlay(r);
      if (there) {
        runTimers(r, 200);
        r.acted = r.w.now;
      }
      runTimers(r, UNTAKEN_MS - 1000);
      expect([r.core.client.state, r.closes]).toEqual(["playing", 0]);
      runTimers(r, 1500);
      expect([r.core.client.state, r.closes, noteOf(r.core)]).toEqual(
        there ? ["playing", 0, null] : ["closed", 1, `${AWAY_LEFT.said}\nPress ${REJOIN_KEY} to reconnect`],
      );
      if (there) return;
      r.acted = r.w.now;
      r.w.run(RETRY_MOST_MS);
      expect([r.core.joining, r.core.rejoin()], "only the key").toEqual([false, true]);
      await joined(r);
      toPlay(r);
      runTimers(r, UNTAKEN_MS + 1000);
      expect([r.core.client.state, r.core.joinedBack()], "asked for: stays").toEqual(["playing", false]);
    });

    describe.each([
      ["shown", false],
      ["hidden", true],
    ] as const)("a link only silent, the page %s", (_, hide) => {
      /** Playing, then nothing heard for `ms`; `run` goes on with the page as it is now, its timers with it. */
      const silent = async (ms: number) => {
        const r = await start();
        r.w.run(800);
        const old = { core: r.core.client, link: r.w.link, closes: 0 };
        old.link.close = () => {
          old.closes++;
        };
        dropAll(r.w.down, true);
        runTimers(r, ms);
        return { r, old };
      };
      const away = (r: Run) => {
        r.hidden = r.w.hidden = hide;
      };
      /** Playing on in the first session, its inputs going out. */
      const playsOn = (r: Run, old: Awaited<ReturnType<typeof silent>>["old"]) => {
        const sent = old.core.counters.inputsSent;
        dropAll(r.w.down, false);
        runTimers(r, 1000);
        expect([
          r.core.client === old.core,
          old.core.state,
          noteOf(r.core),
          r.core.failure(),
          r.core.joining,
          old.closes,
        ]).toEqual([true, "playing", null, null, false, 0]);
        expect(old.core.counters.inputsSent).toBeGreaterThan(sent);
      };

      it("back before the page tries: carries straight on", async () => {
        const { r, old } = await silent(SILENT_MS + 500);
        expect(noteOf(r.core)).toBe(`Connection lost${AGAIN}`);
        away(r);
        playsOn(r, old);
        expect(r.connects).toBe(0);
      });

      it("back after tries that failed: carries on; removed for being idle after that, it is the start page", async () => {
        const { r, old } = await silent(SILENT_MS + 500);
        r.answer = "refuse";
        for (let i = 1; i <= 3; i++) {
          for (let n = 0; n < 800 && !r.core.joining; n++) r.w.run(20);
          await joined(r);
          expect([r.connects, noteOf(r.core)]).toEqual([i, `Can't reach the game server${AGAIN}`]);
        }
        away(r);
        playsOn(r, old);
        old.link.onclose!(P.CLOSE.IDLE);
        expect([r.core.idled(), r.core.doorLeave()]).toEqual([true, "idle"]);
      });
    });

    it.each([
      [
        "dead, watching",
        (c: NetClient) => {
          const b = c.own()!.slice();
          b[SLOT("dead")] = 1;
          c.own = () => b;
          return () => {
            delete (c as Partial<NetClient>).own;
          };
        },
      ],
      [
        "reading the result in the break",
        (c: NetClient) => {
          const was = c.matchState;
          c.matchState = { ...was, over: true } as NonNullable<typeof was>;
          return () => {
            c.matchState = was;
          };
        },
      ],
    ] as const)(
      "joined by itself %s with no mouse move: left alone, and timed afresh from the next life",
      async (_, put) => {
        const r = await start();
        r.w.run(800);
        r.acted = r.w.now;
        r.w.link.onclose!(1006);
        r.w.run(RETRY_FIRST_MS + 100);
        await joined(r);
        toPlay(r);
        runTimers(r, UNTAKEN_MS - 2000);
        const c = r.core.client,
          back = put(c);
        for (const ms of [2500, UNTAKEN_MS, 60_000]) {
          runTimers(r, ms);
          expect([r.core.client === c, c.state, r.closes]).toEqual([true, "playing", 0]);
        }
        back();
        runTimers(r, UNTAKEN_MS - 1000);
        expect(c.state).toBe("playing");
        runTimers(r, 1500);
        expect([c.state, r.closes, noteOf(r.core)]).toEqual([
          "closed",
          1,
          `${AWAY_LEFT.said}\nPress ${REJOIN_KEY} to reconnect`,
        ]);
      },
    );

    it("the key while the page's own try hangs opens a fresh link beside it, once: the first to open is used, the other closed with no Hello", async () => {
      const r = await start();
      r.w.run(800);
      r.w.link.onclose!(1006);
      r.hellos = 0;
      r.answer = "wait";
      r.w.run(RETRY_FIRST_MS + 100);
      for (let i = 0; i < 200 && !r.connects; i++) await new Promise((ok) => setTimeout(ok, 2));
      const hung = r.open;
      expect([noteOf(r.core), r.core.rejoin(), noteOf(r.core), r.core.remedy()]).toEqual([
        `Connection lost${AGAIN}`,
        true,
        REJOINING,
        null,
      ]);
      expect(r.core.rejoin(), "under way").toBe(false);
      for (let i = 0; i < 200 && r.connects < 2; i++) await new Promise((ok) => setTimeout(ok, 2));
      r.open();
      await joined(r);
      const { link, up, down } = r.w,
        sent = up.q,
        due = down.q;
      hung();
      await new Promise((ok) => setTimeout(ok, 5));
      r.w.link = link;
      up.q = sent;
      down.q = due;
      toPlay(r);
      expect([
        r.connects,
        r.closes,
        r.hellos,
        r.rejoined,
        r.core.client.state,
        noteOf(r.core),
        r.core.joinedBack(),
      ]).toEqual([2, 1, 1, 1, "playing", null, false]);
    });

    it("the key while the page's own link waits for the server's answer: says it is joining, and the session is the player's", async () => {
      const r = await start();
      r.w.run(800);
      r.w.link.onclose!(1006);
      r.w.run(RETRY_FIRST_MS + 100);
      await joined(r);
      expect([noteOf(r.core), r.core.rejoin(), noteOf(r.core), r.connects]).toEqual([
        `Connection lost${AGAIN}`,
        true,
        JOINING,
        1,
      ]);
      r.acted = r.w.now;
      toPlay(r);
      runTimers(r, UNTAKEN_MS + 1000);
      expect([r.core.client.state, r.core.joinedBack()]).toEqual(["playing", false]);
    });

    it("the key does nothing while playing or while joining", async () => {
      const r = await start(),
        w = r.w,
        first = r.core.client;
      expect(r.core.rejoin(), "playing").toBe(false);
      expect([r.connects, r.core.client]).toEqual([0, first]);
      w.link.onclose!(1006);
      r.answer = "wait";
      expect(r.core.rejoin()).toBe(true);
      // The new instance is made before the link is asked for.
      for (let i = 0; i < 200 && !r.connects; i++) await new Promise((res) => setTimeout(res, 2));
      expect(r.core.rejoin(), "the link opening").toBe(false);
      expect(noteOf(r.core)).toBe(REJOINING);
      r.open();
      await joined(r);
      const second = r.core.client;
      w.run(20);
      expect(second.state, "before play").not.toBe("playing");
      expect(r.core.rejoin(), "waiting for play").toBe(false);
      toPlay(r);
      expect(r.core.rejoin(), "playing again").toBe(false);
      expect([r.connects, r.core.client === second, second.state]).toEqual([1, true, "playing"]);
    });

    it("a first connection that failed joins on the key the same way", async () => {
      const r = await start(play, undefined, true, 60, false, true),
        w = r.w;
      expect(noteOf(r.core)).toBe("Can't reach the game server" + AGAIN);
      expect(r.started.length).toBe(0);
      expect(r.core.rejoin()).toBe(true);
      await joined(r);
      toPlay(r);
      w.run(300);
      expect([r.core.client.state, noteOf(r.core), r.started.length, r.timers.length]).toEqual(["playing", null, 1, 1]);
    });
  });

  describe("other players through a late link and a hidden page", () => {
    const other = (seat: number, x: number, shots: number, flags = 0): P.Other => ({
      seat,
      pos: [x, 0, 2],
      yaw: 0,
      pitch: 0,
      stance: 0,
      flags: P.FLAGS.grounded | flags,
      weapon: WARDEN,
      health: 100,
      shots,
      generation: 1,
      eye: 0,
    });

    it("snapshots heard late and in bursts: another player's shots are each shown once, its run never drawn back", async () => {
      const r = await start(),
        w = r.w;
      const t0 = w.server.tick;
      // Running +x at 5.1 m/s, a shot every 20 ticks.
      w.server.others = (t) => [other(3, 0.08 * (t - t0), Math.floor((t - t0) / 20))];
      w.run(4000, () => {
        w.down.hold = w.now % 400 < 150;
      });
      const b = r.bodies.get("3:1")!,
        xs = b.poses.map((p) => p.pos[0]);
      for (let i = 1; i < xs.length; i++) expect(xs[i], `pose ${i}`).toBeGreaterThanOrEqual(xs[i - 1]);
      expect(b.shots.length, "shots shown").toBe(b.poses.at(-1)!.shots - b.poses[0].shots);
      expect(b.shots.length, "shots fired").toBeGreaterThan(5);
    });

    // The page hidden two minutes, its timer slowed to once a second as a browser slows a hidden page's, every snapshot
    // still heard. Seat 3 runs on throughout and fires 5 shots in its first 10 s hidden, then none; seat 4 leaves 20 s
    // in; seat 5 joins 30 s in. Then shown for a second.
    let hiddenRun:
      Promise<{ r: Run; poses: Map<string, number>; shots: Map<string, number>; shown: number }> | undefined;
    const hidden = () =>
      (hiddenRun ??= (async () => {
        const r = await start(),
          w = r.w,
          t0 = w.server.tick;
        let hideAt = Infinity;
        w.server.others = (t) => {
          const s = (t - hideAt) / P.TICK_RATE,
            list = [other(3, 0.05 * (t - t0), s > 0 ? Math.min(5, Math.ceil(s / 2)) : 0)];
          if (s < 20) list.push(other(4, 5, 0));
          if (s >= 30) list.push(other(5, -3, 0));
          return list;
        };
        w.run(1000);
        hideAt = w.server.tick;
        r.hidden = w.hidden = true;
        w.run(120_000, () => {
          if (w.now % 1000 === 0) for (const f of r.timers) f();
        });
        r.hidden = w.hidden = false;
        const shown = r.frame,
          poses = new Map<string, number>(),
          shots = new Map<string, number>();
        for (const [key, b] of r.bodies) {
          poses.set(key, b.poses.length);
          shots.set(key, b.shots.length);
        }
        w.run(1000);
        return { r, poses, shots, shown };
      })());

    it("hidden two minutes, then shown: who joined meanwhile is drawn, who left is removed, who ran on runs on, never drawn back and its legs never stopped", async () => {
      const { r, poses } = await hidden();
      expect(r.w.client.state).toBe("playing");
      expect(r.bodies.get("5:1")?.poses.length, "joined while hidden").toBeGreaterThan(30);
      expect(r.bodies.get("4:1")!.removed, "left while hidden").toBeGreaterThan(0);
      const runner = r.bodies.get("3:1")!.poses.slice(poses.get("3:1")! - 1);
      expect(runner.length, "drawn once shown").toBeGreaterThan(30);
      for (let i = 1; i < runner.length; i++) {
        expect(runner[i].pos[0], `pose ${i} back`).toBeGreaterThanOrEqual(runner[i - 1].pos[0]);
        expect(runner[i].vel[0], `pose ${i} back: legs`).toBeCloseTo(0.05 * P.TICK_RATE, 2);
      }
    });

    it("hidden two minutes, then shown: a player who left while hidden is not drawn again", async () => {
      const { r, poses } = await hidden();
      expect(r.bodies.get("4:1")!.poses.length).toBe(poses.get("4:1"));
    });

    it("hidden two minutes, then shown: shots fired long before, unseen, are not played as new", async () => {
      const { r, shots } = await hidden();
      expect(r.bodies.get("3:1")!.shots.length).toBe(shots.get("3:1"));
    });
  });

  describe("the recoil's climb", () => {
    /** A page holding fire for 40 ticks, its view following the rules as play mode's does. Gives the recoil turns added and
     *  the view's pitch after. */
    const climbed = async (fps: number) => {
      const ruled = new RuledPitch(),
        hold = { on: Infinity, off: Infinity };
      let pitch = 0,
        climb = 0;
      const r = await start(
        (t) => {
          const fire = t >= hold.on && t < hold.off;
          ruled.sent(t, pitch);
          return { stance: "stand", forward: 0, right: 0, yaw: 0, pitch, buttons: buttons({ fire }) };
        },
        undefined,
        false,
        fps,
      );
      r.onTick = (t) => {
        pitch = ruled.tick(pitch, t.tick, t.block[SLOT("pitch")]);
        const up = t.out[OUT_LEN - 2];
        climb += up;
        pitch = aim(pitch, up);
      };
      r.w.run(500);
      hold.on = r.w.client.tick + 8;
      hold.off = hold.on + 40;
      r.w.run(1500);
      return { climb, pitch };
    };
    it.each([30, 60, 144])("at %i fps is the one of the rules stepped alone, all of it in the view", async (fps) => {
      const online = await climbed(fps);
      expect(online.climb, "climbed").toBeGreaterThan(0.01);
      expect(online.pitch, "the view").toBeCloseTo(online.climb, 9);
      const sim = await loadSim();
      sim.hf_world_test();
      const rules = ownRules(sim, 11);
      rules.load(SPAWN);
      let alone = 0;
      for (let tick = 0; tick < 120; tick++) {
        const fire = tick >= 30 && tick < 70;
        rules.step(
          packInput({ tick, stance: "stand", forward: 0, right: 0, yaw: 0, pitch: 0, buttons: buttons({ fire }) }),
        );
        alone += playerViews(sim).out()[OUT_LEN - 2];
      }
      expect(online.climb).toBeCloseTo(alone, 9);
    });
  });

  describe("real corrections eased, own motion through long frames never", () => {
    const sprint = (t: number): Ask => ({
      stance: "stand",
      forward: 1,
      right: 0,
      yaw: 0,
      pitch: 0,
      buttons: buttons({ sprint: t >= 0 }),
    });
    // A block load placing the player `d` metres off the prediction on `axis` (the server moved the same: it is the truth).
    const off = (w: Rig, axis: number, d: number, then = () => {}) => {
      w.server.redirect = () => ({ tick: 0, after: Infinity });
      Object.assign(w.server, { teleportAxis: axis, teleportBy: d, teleportAt: w.server.tick + 1 });
      w.down.push(w.now, wrong(oddTick(w)));
      then();
      w.run(20);
      const b = w.client.own()!.slice(),
        T = w.client.tick + 2;
      for (let i = 0; i < 3; i++) b[i] += (b[3 + i] * (T - w.client.tick + 1)) / P.TICK_RATE;
      b[axis] += d;
      if (axis === 1 && d > 0) b[SLOT("mv.grounded")] = 0;
      w.down.push(w.now, P.encodeServer({ kind: "block", tick: T, block: b }));
    };
    const table: [string, number, number][] = [
      ["0.25 m up", 1, 0.25],
      ["0.05 m sideways", 0, 0.05],
      ["0.15 m along", 2, -0.15],
      ["0.8 m along", 2, -0.8],
    ];
    for (const [name, axis, d] of table)
      for (const fps of [30, 60, 144, 0]) {
        it(`${name} ${fps ? `at ${fps} fps` : "on a 100 ms frame"}: absorbed, then taken out no faster than the offset's own rate`, async () => {
          let long = false;
          const r = await start(sprint, () => (long ? ((long = false), 6) : 1), false, fps || 60),
            w = r.w;
          w.run(1500);
          const from = r.views.length;
          // The 100 ms frame begins before the block comes, which is handled at its end: the frame after it shows it.
          off(w, axis, d, () => {
            long = !fps;
          });
          w.run(800);
          w.server.redirect = null;
          const v = r.views.slice(from - 1);
          expect(v.some((f) => f.jumped && f.off > 0) || v.some((f) => f.jumped), "absorbed").toBe(true);
          let worst = -Infinity;
          for (let i = 1; i < v.length; i++) {
            const dt = (v[i].at - v[i - 1].at) / 1000,
              speed = Math.hypot(...v[i].vel),
              step = Math.hypot(...v[i].pos.map((x, n) => x - v[i - 1].pos[n]));
            // The clock runs up to 1.1 times real time while it steers (STEER_MAX).
            worst = Math.max(
              worst,
              step - (speed * 1.1 + Math.max(TAKE_SHARE * speed + TAKE_FLOOR, Math.abs(d) / OFFSET_LIFE)) * dt - 0.003,
            );
          }
          if (!fps)
            expect(
              v.some((f, i) => i > 0 && f.jumped && f.at - v[i - 1].at >= 90),
              "shown first on the long frame",
            ).toBe(true);
          expect(worst, "a frame past its own motion and the take-out rate").toBeLessThanOrEqual(0);
        });
      }
    for (const ms of [60, 200, 500]) {
      // The page's dt is capped at 0.05 s while the prediction runs on real time. The stall makes inputs late, and the
      // server's stand-ins for them are real corrections: the offset never exceeds what those moved the prediction.
      it(`sprinting through a ${ms} ms stall: no offset but the real corrections', none before the first`, async () => {
        let long = false;
        const r = await start(sprint, () => (long ? ((long = false), ms / (1000 / 60)) : 1)),
          w = r.w;
        w.run(2500);
        const from = r.views.length,
          metres = k(w).correctionMetres.total,
          corrected = new Map<number, number>();
        r.onFrame = () => corrected.set(r.frame, k(w).correctionMetres.total);
        long = true;
        w.run(ms + 600);
        const v = r.views.slice(from),
          moved = k(w).correctionMetres.total - metres;
        expect(
          v.some((f, i) => i > 0 && f.at - v[i - 1].at >= ms - 2),
          "the stall",
        ).toBe(true);
        for (const f of v) {
          expect(f.off, `${f.at} ms`).toBeLessThanOrEqual(moved + 0.005);
          if (corrected.get(f.frame) === metres)
            expect(f.off, `${f.at} ms, before any correction: drawn as predicted`).toBe(0);
        }
      });
    }
  });

  describe("the drawn body through every change to what is shown, sprinting and strafing", () => {
    const moveOnce = (w: Rig, by: number) => {
      const clock = w.client.clock,
        pong = clock.pong.bind(clock);
      let once = true;
      clock.pong = (...a: Parameters<typeof pong>) => {
        const m = pong(...a);
        if (once && m === null) {
          once = false;
          return { kind: "resync", by };
        }
        return m;
      };
      return () => !once;
    };
    const len = (v: number[]) => Math.hypot(...v);
    // A forward block load (the drawn moment then trails the newest tick) placed `d` metres ahead of the prediction along
    // travel, the server moved the same so it stays the truth.
    const ahead = (w: Rig, d: number, gait: string) => {
      const blocks = k(w).blocks,
        axis = gait === "sprinting" ? 2 : 0,
        by = gait === "sprinting" ? -d : d;
      w.server.redirect = () => ({ tick: 0, after: Infinity });
      Object.assign(w.server, { teleportAxis: axis, teleportBy: by, teleportAt: w.server.tick + 1 });
      w.down.push(w.now, wrong(oddTick(w)));
      w.run(20);
      const b = w.client.own()!.slice(),
        T = w.client.tick + 2;
      for (let i = 0; i < 3; i++) b[i] += (b[3 + i] * (T - w.client.tick + 1)) / P.TICK_RATE;
      b[axis] += by;
      w.down.push(w.now, P.encodeServer({ kind: "block", tick: T, block: b }));
      return () => {
        w.server.redirect = null;
        expect(k(w).blocks, "the block came").toBe(blocks + 1);
      };
    };
    for (const [gait, ask] of [
      ["sprinting", { forward: 1, right: 0 }],
      ["strafing", { forward: 0, right: 1 }],
    ] as const) {
      const cases: [string, (w: Rig) => () => void, number?][] = [
        [
          "clock move back 8",
          (w) => {
            const moved = moveOnce(w, -MOVE_TICKS);
            return () => expect(moved(), "moved").toBe(true);
          },
        ],
        [
          "clock move forward 8",
          (w) => {
            const moved = moveOnce(w, MOVE_TICKS);
            return () => expect(moved(), "moved").toBe(true);
          },
        ],
        [
          "forward block load",
          (w) => {
            const blocks = k(w).blocks;
            w.server.redirect = () => ({ tick: 0, after: Infinity });
            w.down.push(w.now, wrong(oddTick(w)));
            w.run(20);
            w.down.push(
              w.now,
              P.encodeServer({ kind: "block", tick: w.client.tick + 2, block: w.server.kept(w.server.tick - 1)! }),
            );
            return () => {
              w.server.redirect = null;
              expect(k(w).blocks, "the block came").toBe(blocks + 1);
            };
          },
        ],
        // An offset ahead is taken out at no less than its size over OFFSET_LIFE (5.6 m/s for 1.4 m), on top of the body's
        // own speed: past about 0.8 m sprinting (0.55 m strafing) a frame then moves more than 1.5 times a normal one.
        ...[0.1, 0.3, 0.6, 1.4].map((d): [string, (w: Rig) => () => void, number] => [
          `forward block load placed ${d} m ahead`,
          (w) => ahead(w, d, gait),
          d,
        ]),
        [
          "a frame of 330 ms",
          (w) => {
            const caught = k(w).caughtUp;
            w.hidden = true;
            w.run(330);
            w.hidden = false;
            return () => expect(k(w).caughtUp - caught, "ticks caught up").toBeGreaterThanOrEqual(4);
          },
        ],
      ];
      for (const [name, act, d] of cases) {
        it(`${gait}: ${name}: no frame jumps or turns back, the offset is gone within OFFSET_LIFE`, async () => {
          const r = await start((t) => ({
              stance: "stand",
              ...ask,
              yaw: 0,
              pitch: 0,
              buttons: buttons({ sprint: t >= 0 }),
            })),
            w = r.w;
          w.run(2000);
          const from = r.views.length;
          const check = act(w);
          w.run(1000);
          check();
          const before = r.views.slice(from - 30, from),
            steps = (v: typeof r.views, i: number) => v[i].pos.map((x, n) => x - v[i - 1].pos[n]);
          // A normal frame's move, per second: the frames before, whose lengths vary with the page's.
          const normal = before
            .slice(1)
            .map((_, i) => len(steps(before, i + 1)) / ((before[i + 1].at - before[i].at) / 1000))
            .sort((a, b) => a - b)[14];
          const v = r.views.slice(from - 1);
          let worst = 0,
            back = 0,
            gone = NaN,
            lastJump = -1;
          for (let i = 1; i < v.length; i++) {
            const d = steps(v, i),
              speed = len(v[i].vel);
            worst = Math.max(worst, (len(d) - 0.01) / (normal * ((v[i].at - v[i - 1].at) / 1000)));
            if (speed > 1) back = Math.min(back, (d[0] * v[i].vel[0] + d[2] * v[i].vel[2]) / speed);
            if (v[i].jumped && v[i].off > 0) {
              lastJump = v[i].at;
              gone = NaN;
            }
            if (lastJump >= 0 && Number.isNaN(gone) && v[i].off === 0) gone = v[i].at - lastJump;
          }
          expect(worst, "a frame's move over a normal frame's").toBeLessThanOrEqual(
            Math.max(1.5, 1.02 + (d ?? 0) / OFFSET_LIFE / normal),
          );
          expect(back, "moved against the direction of travel").toBeGreaterThanOrEqual(-1e-3);
          expect(
            lastJump < 0 || gone <= OFFSET_LIFE * 1000 + 1000 / 60,
            `offset gone ${gone} ms after the last jump`,
          ).toBe(true);
        });
      }
    }

    it("a forward block load placed 1.6 m ahead shows at once", async () => {
      const r = await start((t) => ({
          stance: "stand",
          forward: 1,
          right: 0,
          yaw: 0,
          pitch: 0,
          buttons: buttons({ sprint: t >= 0 }),
        })),
        w = r.w;
      w.run(3000);
      const from = r.views.length,
        check = ahead(w, 1.6, "sprinting");
      w.run(1000);
      check();
      const v = r.views.slice(from - 1),
        i = v.findIndex((f, n) => n > 0 && len(f.pos.map((x, m) => x - v[n - 1].pos[m])) > CORRECTION_SNAP);
      expect(i, "the frame shown at once").toBeGreaterThan(0);
      expect(v[i].off, "no offset kept").toBe(0);
    });

    it("a correction over CORRECTION_SNAP still shows at once", async () => {
      const r = await start((t) => ({
          stance: "stand",
          forward: 1,
          right: 0,
          yaw: 0,
          pitch: 0,
          buttons: buttons({ sprint: t >= 0 }),
        })),
        w = r.w;
      w.run(500);
      w.server.teleportBy = 3;
      w.server.teleportAt = w.server.tick + 10;
      w.run(1000);
      const i = r.views.findIndex(
        (f, n) => n > 0 && f.jumped && len(f.raw.map((x, m) => x - r.views[n - 1].raw[m])) > CORRECTION_SNAP,
      );
      expect(i, "the correction frame").toBeGreaterThan(0);
      expect(r.views[i].off, "no offset kept").toBe(0);
      expect(len(r.views[i].pos.map((x, m) => x - r.views[i - 1].pos[m])), "drawn moved with it").toBeGreaterThan(
        CORRECTION_SNAP,
      );
    });
  });
});

describe("the death cam", () => {
  const other = (seat: number, x: number): P.Other => ({
    seat,
    pos: [x, 0, 2],
    yaw: Math.round((0.5 / (2 * Math.PI)) * 65536),
    pitch: Math.round(((Math.PI / 2 - 0.1) / Math.PI) * 65535),
    stance: 0,
    flags: P.FLAGS.grounded,
    weapon: WARDEN,
    health: 100,
    shots: 0,
    generation: 1,
    eye: 205,
  });
  /** The match's wait from a death to the Back, as the Kill carries it. */
  let wait = 3.5 * P.TICK_RATE;
  /** The server kills the player on its next tick K, as the rules do: the Kill sent in that step, the player dead from
   *  the step of K + 1 on. `then` runs in the same step (a test may stall the server there). Gives K. The Kill names the
   *  round fired on `fired` (K by default) and the killer's count then (by default as served for it). */
  const kill = (
    r: Run,
    killer: number,
    then?: () => void,
    weapon = WARDEN,
    fired = r.w.server.tick,
    shot = r.w.server.others?.(fired).find((o) => o.seat === killer)?.shots ?? 0,
    ammo = 9,
  ) => {
    const s = r.w.server,
      K = s.tick;
    s.changes.set(K, (b) => {
      b[SLOT("dead")] = 1;
      b[SLOT("health")] = 0;
      r.w.down.push(
        r.w.now,
        P.encodeServer({
          kind: "kill",
          killer,
          victim: r.core.client.seat,
          weapon,
          fit: 0,
          head: false,
          fired,
          shot,
          ammo,
          back: wait,
          tick: K,
        }),
      );
      then?.();
    });
    return K;
  };
  /** Another player's death by the killer on the server's tick T, heard by everyone. */
  const killOf = (r: Run, victim: number, T: number) =>
    r.w.server.changes.set(T, () => {
      r.w.down.push(
        r.w.now,
        P.encodeServer({
          kind: "kill",
          killer: 3,
          victim,
          weapon: WARDEN,
          fit: 0,
          head: false,
          fired: T,
          shot: 0,
          ammo: 0,
          back: wait,
          tick: T,
        }),
      );
    });
  /** Whether the feed line of `victim`'s death (the player's own for null) still waits for the replay, as the page has it. */
  const waits = (r: Run, victim: "own" | "other") => {
    const l = r.core.fight.feed.find((l) => (l.mine === "victim") === (victim === "own"));
    return l ? feedHeld(l, r.core.fight.killedAt, r.core.feedTo()) : null;
  };
  /** The server places the player again on its next tick, with the Back. */
  const back = (r: Run, yaw = 0, T = r.w.server.tick) => {
    const s = r.w.server;
    s.changes.set(T, (b) => {
      b[SLOT("dead")] = 0;
      b[SLOT("health")] = 100;
      r.w.down.push(
        r.w.now,
        P.encodeServer({ kind: "back", seat: r.core.client.seat, tick: T + 1, at: [b[0], b[1], b[2]], yaw }),
      );
    });
  };
  const last = (r: Run, key: string) => r.bodies.get(key)!.poses.at(-1)!;
  /** The player's own predicted position at fractional tick t, between its blocks. */
  const ownAt = (r: Run, t: number) => {
    const c = r.core.client,
      a = c.predicted(Math.floor(t))!,
      b = c.predicted(Math.floor(t) + 1)!,
      k = t - Math.floor(t);
    return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * k);
  };

  it("a new match places the living: the host is told at the placing with no death", async () => {
    const r = await start(),
      w = r.w;
    w.run(2000);
    expect(r.died ?? 0, "alive: never told").toBe(0);
    back(r);
    w.run(500);
    expect(r.died ?? 0).toBeGreaterThan(0);
  });

  it("the player's own death is told to the host where inputs are made, so it is heard with the page hidden and no frame drawn", async () => {
    const r = await start(),
      w = r.w;
    w.run(2000);
    expect(r.died ?? 0, "alive: never told").toBe(0);
    r.hidden = true;
    const frames = r.frame;
    kill(r, 3);
    runTimers(r, 1500);
    expect(r.frame, "no frame drawn").toBe(frames);
    expect(r.died ?? 0).toBeGreaterThan(0);
  });

  it("a death is told with no facing while dead; the Back that ends it is told once, with the heading the new life faces", async () => {
    const r = await start(),
      w = r.w;
    w.run(2000);
    kill(r, 3);
    w.run(1500);
    const dead = r.facings?.length ?? 0;
    expect(dead).toBeGreaterThan(0);
    expect(r.facings!.every((f) => f === null)).toBe(true);
    back(r, 16384);
    w.run(1500);
    expect(r.facings!.slice(dead).filter((f) => f !== null)).toEqual([P.yawOf(16384)]);
  });

  it("a Back heard while the own prediction still lies dead leaves the view facing the way it fell until the player is alive again", async () => {
    const r = await start(),
      w = r.w;
    w.run(2000);
    kill(r, 3);
    w.run(1500);
    const told = r.facings!.length;
    // As play mode does: the view's heading is the last facing told, 0 before any.
    let turnedDead = 0,
      heardDead = 0,
      alive = 0;
    r.onFrame = () => {
      const yaw =
          r
            .facings!.slice(told)
            .filter((f) => f !== null)
            .at(-1) ?? 0,
        dead = r.core.client.own()?.[SLOT("dead")] === 1;
      if (dead && r.core.client.placedYaw !== null) heardDead++;
      if (dead && yaw !== 0) turnedDead++;
      if (!dead && yaw === P.yawOf(16384)) alive++;
    };
    back(r, 16384);
    w.run(1500);
    expect(heardDead, "the Back heard while the prediction is dead").toBeGreaterThan(0);
    expect(turnedDead, "frames dead and turned to the next life").toBe(0);
    expect(alive, "turned once alive").toBeGreaterThan(0);
  });

  it("killed by a player: everyone replayed from the killer's eye, the killer's body taken away, then live at once on the Back; a lost link ends it", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick,
      was = wait;
    // Seat 3 runs +x 0.05 m a tick; seat 4 runs -x. The wait holds the beat, the whole past and the run-on.
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    wait = (BEAT_S + LEAD_S + AFTER_S) * P.TICK_RATE;
    try {
      w.run(5000);
      expect(r.core.killerView()).toBeNull();
      const me = `${r.core.client.seat}:0`;
      expect(r.bodies.has(me), "the player's own body is drawn only in the death cam").toBe(false);
      const liveX = last(r, "3:1").pos[0],
        cuts = r.cuts ?? 0;
      kill(r, 3);
      // The beat on the player's own view first: no replay, no cut.
      w.run(BEAT_S * 1000 - 100);
      expect(r.core.killerView(), "the beat").toBeNull();
      expect(r.cuts ?? 0).toBe(cuts);
      w.run(600);
      const k = r.core.killerView()!;
      expect(r.cuts, "one cut where the replay begins").toBe(cuts + 1);
      // The player's own body, drawn from its own past at the same replay tick as the others: its predicted block of that tick.
      const mine = r.bodies.get(me)!,
        t1 = r.othersAt;
      expect(mine.removed).toBe(-1);
      expect(last(r, me).flags & P.FLAGS.dead).toBe(0);
      expect(
        Math.hypot(...last(r, me).pos.map((v, i) => v - ownAt(r, t1)[i])),
        "own body where its prediction had it at the replay tick",
      ).toBeLessThan(1e-3);
      expect(new Set(mine.poses.map((p) => p.pos[0])).size, "moving through the replay").toBeGreaterThan(3);
      // About LEAD_S behind the live draw, less the 500 ms run since: the killer's eyes from the replay's first frame.
      expect(liveX - k.pos[0]).toBeGreaterThan(0.05 * (LEAD_S - 0.5 - 0.25) * P.TICK_RATE);
      expect(liveX - k.pos[0]).toBeLessThan(0.05 * (LEAD_S - 0.5 + 0.1) * P.TICK_RATE);
      expect(k).toMatchObject({
        yaw: expect.closeTo(0.5, 2),
        pitch: expect.closeTo(-0.1, 2),
        eye: expect.closeTo(205 / 128, 6),
      });
      expect(k.flags & P.FLAGS.dead).toBe(0);
      // Taken out, not posed dead: a dead pose of a body drawn before plays its fall round the camera.
      const killerPoses = r.bodies.get("3:1")!.poses.length;
      expect(r.bodies.get("3:1")!.hidden, "the killer's body").toBeGreaterThan(0);
      expect(last(r, "3:1").flags & P.FLAGS.dead).toBe(0);
      expect(last(r, "4:1").flags & P.FLAGS.dead).toBe(0);
      expect(last(r, "4:1").pos[0], "the others replayed at the same moment").toBeCloseTo(-k.pos[0], 6);
      // Runs at real speed, on past the death by AFTER_S, then holds.
      const x1 = k.pos[0];
      w.run(1000);
      expect(r.core.killerView()!.pos[0] - x1).toBeCloseTo(0.05 * P.TICK_RATE, 0);
      expect(r.core.replayLeft(), "still playing").toBeGreaterThan(0);
      w.run(1700);
      const held = r.core.killerView()!.pos[0];
      const mineHeld = last(r, me).pos;
      w.run(500);
      expect(r.core.killerView()!.pos[0]).toBe(held);
      expect(r.core.replayLeft(), "played out: the killer view holds its last frame").toBeLessThan(-0.4);
      expect(held).toBeGreaterThan(liveX + 0.05 * (AFTER_S - 0.5) * P.TICK_RATE);
      expect(r.bodies.get("3:1")!.poses.length, "the killer never posed through the replay").toBe(killerPoses);
      expect(last(r, me).pos, "own body held in its last pose").toEqual(mineHeld);
      expect(last(r, me).flags & P.FLAGS.dead, "fallen: the replay ran on past the death").toBe(P.FLAGS.dead);
      back(r);
      w.run(50);
      expect(r.core.killerView()).toBeNull();
      expect(r.cuts, "and one where it ends").toBe(cuts + 2);
      expect(mine.removed, "own body gone with the death cam").toBeGreaterThan(0);
      expect(last(r, "3:1").flags & P.FLAGS.dead).toBe(0);
      expect(last(r, "3:1").pos[0], "live again").toBeGreaterThan(held + 0.05 * 2 * P.TICK_RATE);
      expect(r.bodies.get(me), "no own body without a death cam").toBe(mine);
      // A lost link ends one under way.
      kill(r, 4);
      w.run(BEAT_S * 1000 + 500);
      expect(r.core.killerView()).not.toBeNull();
      expect(r.bodies.get(me)!.removed).toBe(-1);
      const before = r.cuts;
      w.link.onclose!(1006);
      w.run(50);
      expect(r.core.killerView()).toBeNull();
      expect(r.cuts, "a lost link ends the replay's streaks once").toBe(before! + 1);
      expect(r.bodies.get(me)!.removed).toBeGreaterThan(0);
    } finally {
      wait = was;
    }
  });

  it("ended for the summary, the replay is gone at once and never comes back for that Kill; the next Kill has its own", async () => {
    const r = await start(),
      w = r.w,
      was = wait;
    w.server.others = () => [other(3, 1)];
    wait = (BEAT_S + LEAD_S + AFTER_S) * P.TICK_RATE;
    try {
      w.run(5000);
      expect(r.core.victimMark(), "alive").toBeNull();
      kill(r, 3);
      w.run(BEAT_S * 1000 + 300);
      expect(r.core.killerView()).not.toBeNull();
      expect(r.core.victimMark()!.at, "over the own body as drawn").toEqual(last(r, `${r.core.client.seat}:0`).pos);
      r.core.endReplay();
      expect([r.core.killerView(), r.core.victimMark(), r.core.replayLeft()], "the same frame").toEqual([
        null,
        null,
        NaN,
      ]);
      for (let i = 0; i < 10; i++) {
        w.run(100);
        expect(r.core.killerView(), `${i}`).toBeNull();
      }
      back(r);
      w.run(4000);
      kill(r, 3);
      w.run(BEAT_S * 1000 + 300);
      expect(r.core.killerView(), "the next death").not.toBeNull();
    } finally {
      wait = was;
    }
  });
  it("ended in the beat, before the replay has begun, it never begins", async () => {
    const r = await start(),
      w = r.w,
      was = wait;
    w.server.others = () => [other(3, 1)];
    wait = (BEAT_S + LEAD_S + AFTER_S) * P.TICK_RATE;
    try {
      w.run(5000);
      kill(r, 3);
      w.run(100);
      r.core.endReplay();
      for (let i = 0; i < 10; i++) {
        w.run(100);
        expect(r.core.killerView(), `${i}`).toBeNull();
      }
    } finally {
      wait = was;
    }
  });

  it("a death cam begun late starts its past that much later: the Back at its own time comes after the whole run-on; the feed waits for the death", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    const K = kill(r, 3);
    // The Back at its real time, the wait after the death; no frame drawn until 0.4 s past the beat.
    back(r, 0, K + wait);
    for (let i = 0; i < 100 && r.core.fight.killer !== 3; i++) w.run(2);
    const held = () => waits(r, "own");
    expect(held(), "the feed holds this Kill from the frame it is read").toBe(true);
    r.hidden = true;
    runTimers(r, (BEAT_S + 0.4) * 1000);
    r.hidden = false;
    let reached = -Infinity,
      first = Infinity,
      heldPast = 0;
    for (let i = 0; i < 400; i++) {
      w.run(10);
      if (!r.core.killerView()) {
        if (reached > -Infinity) break;
        continue;
      }
      const at = r.othersAt;
      first = Math.min(first, at);
      reached = Math.max(reached, at);
      if (held() !== at < K) heldPast++;
    }
    expect(r.core.killerView(), "ended by the Back").toBeNull();
    expect(reached, "the whole run-on played before the Back").toBeGreaterThanOrEqual(K + AFTER_S * P.TICK_RATE - 1);
    expect(K - first, "its past less the 0.4 s it began late").toBeLessThan((LEAD_S - 0.4 + 0.1) * P.TICK_RATE);
    expect(K - first).toBeGreaterThan((LEAD_S - 0.4 - 0.3) * P.TICK_RATE);
    expect(heldPast, "the feed held exactly until the replay reached the death").toBe(0);
    expect(r.core.feedTo()).toBe(Infinity);
  });

  it("the beat and the replay are counted from the death on the server's clock: one heard late cuts the beat first, then the past; the kill is shown before the Back, or there is no replay", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick,
      was = wait;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    wait = (BEAT_S + LEAD_S + AFTER_S) * P.TICK_RATE;
    try {
      for (const late of [0, 300, 1500]) {
        const K = kill(r, 3, () => {
          r.hidden = late > 0;
        });
        back(r, 0, K + wait);
        runTimers(r, late || 10);
        r.hidden = false;
        let begun = NaN,
          first = Infinity,
          shownAt = NaN;
        for (let i = 0; i < 500; i++) {
          w.run(10);
          if (!r.core.killerView()) {
            if (first < Infinity) break;
            continue;
          }
          const at = r.othersAt;
          if (first === Infinity) begun = w.server.tick - K;
          first = Math.min(first, at);
          if (Number.isNaN(shownAt) && at >= K + AFTER_S * P.TICK_RATE - 1) shownAt = w.server.tick - K;
        }
        // The beat ends BEAT_S after the death however late it was heard; past it, the replay begins at once.
        expect(begun, `${late} ms late: the replay begins on the server's clock`).toBeGreaterThanOrEqual(
          Math.max(BEAT_S * P.TICK_RATE, (late / 1000) * P.TICK_RATE) - 3,
        );
        expect(begun).toBeLessThanOrEqual(Math.max(BEAT_S * P.TICK_RATE, (late / 1000) * P.TICK_RATE) + 3);
        // Reached while the replay still stood, so before the Back ended it; the Back is heard a link's delay after its tick.
        expect(shownAt, `${late} ms late: the kill and its run-on shown before the Back`).not.toBeNaN();
        expect(shownAt, "the replay ends on the Back").toBeGreaterThanOrEqual(wait - 8);
        expect(shownAt).toBeLessThanOrEqual(wait + 4);
        const past = Math.min(
          LEAD_S * P.TICK_RATE,
          wait - Math.max(BEAT_S * P.TICK_RATE, (late / 1000) * P.TICK_RATE) - AFTER_S * P.TICK_RATE,
        );
        expect(K - first, `${late} ms late: the past shortened only once the beat is gone`).toBeGreaterThan(past - 8);
        expect(K - first).toBeLessThan(past + 8);
        expect(r.core.feedTo()).toBe(Infinity);
        w.run(300);
      }
      // Heard with less than the run-on left before the Back: no replay, and the feed let go.
      kill(r, 3, () => {
        r.hidden = true;
      });
      runTimers(r, 2800);
      r.hidden = false;
      w.run(50);
      expect(r.core.killerView()).toBeNull();
      expect(r.core.feedTo()).toBe(Infinity);
    } finally {
      wait = was;
    }
  });

  it("the own body falls away from the killer as both stood at the death, not as at the replay's start", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    // The killer runs 0.05 m a tick across the player's front: where it stood 2 s before is far from where it fired.
    const x = (t: number) => 0.05 * (t - t0) - 6;
    w.server.others = (t) => [other(3, x(t))];
    w.run(5000);
    const K = kill(r, 3);
    untilCam(r);
    w.run(100);
    const me = r.bodies.get(`${r.core.client.seat}:0`)!,
      own = r.core.client.predicted(K)!,
      kx = x(K);
    expect(me.impacts?.length).toBe(1);
    expect(me.impacts![0].fatal).toBe(true);
    expect(me.impacts![0].from).toBeCloseTo(Math.atan2(own[0] - kx, own[2] - 2), 1);
    const was = r.core.client.predicted(Math.round(K - (LEAD_S - 0.35) * P.TICK_RATE))!,
      early = Math.atan2(was[0] - kx, was[2] - 2);
    expect(Math.abs(early - me.impacts![0].from), "the start's direction is another").toBeGreaterThan(0.1);
  });

  it("the page hidden in the death cam while the killer fires on: only the fatal round of that time is played, not a later one beside it", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    let K = Infinity;
    // The fatal round, then one every 6 ticks.
    w.server.others = (t) => [
      { ...other(3, 0.05 * (t - t0)), shots: t >= K ? 1 + Math.min(3, Math.floor((t - K) / 6)) : 0 },
    ];
    w.run(5000);
    K = kill(r, 3, undefined, WARDEN, w.server.tick, 1);
    untilCam(r);
    for (let i = 0; i < 1000 && !(r.othersAt >= K - 25); i++) w.run(2);
    r.hidden = true;
    runTimers(r, 1050);
    r.hidden = false;
    const killer = r.bodies.get("3:1")!;
    for (let n = r.frame; r.frame === n;) w.run(2);
    expect(
      killer.poses.at(-1)?.shots ?? r.core.killerView()!.shots,
      "the scene: later rounds passed unseen too",
    ).toBeGreaterThan(1);
    expect(r.core.killerView(), "still in the killer's eyes").not.toBeNull();
    expect(killer.marks, "the fatal one alone").toEqual([true]);
    w.run(200);
    expect(killer.marks, "none of the old ones after").toEqual([true]);
  });

  /** How far a round runs before a body, as play mode asks the range's bodies: `who` its shooter. */
  const cast = (r: Run) =>
    rangeBodies(
      (p, u, max, skip) => r.core.bodyCast(p, u, max, skip),
      (who) => Number(who.slice(4)),
      Object.assign(new Object3D(), { visible: false }),
      () => Infinity,
    );
  const judging = async () => {
    const s = await loadSim();
    s.hf_world_test();
    return s;
  };

  it("rounds after the kill meet no body where the player last stood, as the server gives the dead none; before it they stop there, and the fatal one still finds the body drawn", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick,
      me = r.core.client.seat;
    r.judge = await judging();
    let K = Infinity;
    w.server.others = (t) => [{ ...other(3, 0.05 * (t - t0)), shots: t >= K ? 1 : 0 }, other(4, 40)];
    w.run(5000);
    K = kill(r, 3, undefined, WARDEN, w.server.tick, 1);
    untilCam(r);
    const alive: number[][] = [],
      dead: number[][] = [];
    for (let i = 0; i < 300 && r.core.killerView(); i++) {
      const mine = r.bodies.get(`${me}:0`)!.poses.at(-1)!,
        from = [mine.pos[0], mine.pos[1] + 1.2, mine.pos[2] + 6];
      (mine.flags & P.FLAGS.dead ? dead : alive).push([OWN, "seat4"].map((who) => cast(r)(from, [0, 0, -1], 12, who)));
      w.run(10);
    }
    expect(alive.length, "frames alive").toBeGreaterThan(20);
    expect(dead.length, "frames dead").toBeGreaterThan(20);
    expect(
      alive.flat().filter((m) => !(m > 5 && m < 7)),
      "alive: stopped at the body",
    ).toEqual([]);
    expect(
      dead.flat().filter((m) => m !== 12),
      "dead: run on",
    ).toEqual([]);
    expect(r.bodies.get("3:1")!.moved, "the fatal round is placed on the body as drawn").toEqual([
      [expect.any(Number), expect.any(Number), expect.any(Number)],
    ]);
  });

  it("a frame that plays the fatal shot and the next marks the fatal one, not the last", async () => {
    const r = await start(play, undefined, false, 5),
      w = r.w,
      t0 = w.server.tick;
    let K = Infinity;
    w.server.others = (t) => [{ ...other(3, 0.05 * (t - t0)), shots: t >= K + 3 ? 2 : t >= K ? 1 : 0 }];
    w.run(5000);
    while (w.server.tick % 2 === 0) w.run(2);
    // The Kill names the pull made on its own tick, the killer's first.
    K = kill(r, 3, undefined, WARDEN, w.server.tick, 1);
    untilCam(r);
    w.run(3000);
    const k = r.bodies.get("3:1")!;
    expect(k.viewShots, "both played in one frame").toHaveLength(2);
    expect(k.viewShots![0]).toBe(k.viewShots![1]);
    expect(k.marks, "the first, whose count is the fatal one").toEqual([true, false]);
  });

  it("the fatal round leaves from the crosshair: the replayed shot aims where the camera does", async () => {
    const r = await start(play, undefined, false, 5),
      w = r.w,
      t0 = w.server.tick;
    let K = Infinity;
    // Turning back and forth: the camera's curve through the records is off the straight lines between them.
    w.server.others = (t) => [
      {
        ...other(3, 0.05 * (t - t0)),
        yaw: Math.round(((0.5 * Math.sin((t - t0) / 20)) / (2 * Math.PI)) * 65536) & 0xffff,
        shots: t >= K ? 1 : 0,
      },
    ];
    w.run(5000);
    while (w.server.tick % 2 === 0) w.run(2);
    K = kill(r, 3, undefined, WARDEN, w.server.tick, 1);
    untilCam(r);
    w.run(3000);
    const aims = r.bodies.get("3:1")!.killAims;
    expect(aims, "the fatal shot played once").toHaveLength(1);
    expect(aims![0].shot, "aimed as the camera on the shot's frame").toEqual(aims![0].view);
  });

  it("a link lost in plain play drops the streaks in flight once: no tick comes to finish them", async () => {
    const r = await start(),
      w = r.w;
    w.run(3000);
    expect(r.core.client.state).toBe("playing");
    const before = r.cuts ?? 0;
    w.link.onclose!(1006);
    w.run(50);
    expect(r.core.client.state).toBe("closed");
    expect(r.cuts ?? 0, "cut on the close").toBe(before + 1);
    w.run(1000);
    expect(r.cuts ?? 0, "and only then").toBe(before + 1);
  });

  it("the death's moment is held for as long as the wait lasts, whatever arrives meanwhile", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    const me = `${r.core.client.seat}:0`;
    kill(r, 3);
    w.run(4000);
    const held = { cam: r.core.killerView()!, at: r.othersAt, k: last(r, "3:1"), o: last(r, "4:1"), me: last(r, me) };
    for (let s = 4; s < 12; s += 0.5) {
      w.run(500);
      expect(r.core.killerView(), `${s} s`).toEqual(held.cam);
      expect(r.othersAt).toBe(held.at);
      expect(last(r, "3:1"), `the killer's body at ${s} s`).toEqual(held.k);
      expect(last(r, "4:1"), `another at ${s} s`).toEqual(held.o);
      expect(last(r, me)).toEqual(held.me);
    }
    expect(held.o.flags & P.FLAGS.dead).toBe(0);
  });

  it("each body's shots play once at the replay tick they were fired, none while held; those of the wait are not played late", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    // The killer fires every 20 ticks up to the kill, the other every 30.
    let K = Infinity;
    // It stops firing for a second at the kill, past the replay's end: the kill is the last shot the replay plays.
    w.server.others = (t) => [
      { ...other(3, 0.05 * (t - t0)), shots: Math.floor((t - t0 - Math.min(Math.max(t - K, 0), 64)) / 20) },
      { ...other(4, -0.05 * (t - t0)), shots: Math.floor((t - t0) / 30) },
    ];
    w.run(5000);
    const b = (key: string) => r.bodies.get(key)!,
      keys = ["3:1", "4:1"];
    const counts = () => keys.map((key) => ({ poses: b(key).poses.length, shots: b(key).shots.length }));
    K = kill(r, 3);
    // Counted from the frame before the replay begins: until the death's tick is known the live draw runs on.
    let at = counts();
    for (let i = 0; i < 400 && !r.core.killerView(); i++) {
      at = counts();
      w.run(2);
    }
    expect(r.core.killerView()).not.toBeNull();
    w.run(3000);
    keys.forEach((key, i) => {
      const replayed = b(key).poses.slice(at[i].poses),
        shown = b(key).shots.length - at[i].shots;
      // The killer is never posed in its own replay: its shots are all fired from the eye.
      if (key === "3:1") {
        expect(replayed.length).toBe(0);
        expect(shown).toBe(b(key).viewShots!.length);
        expect(shown).toBeGreaterThan(2);
        return;
      }
      expect(shown, `${key}: the replay's shots`).toBe(replayed.at(-1)!.shots - replayed[0].shots);
      expect(shown, `${key}: some fired in the replay`).toBeGreaterThan(2);
      // Each when the replay reached it: every frame that played some had its pose's count rise by as many.
      for (let p = at[i].poses + 1; p < b(key).poses.length; p++) {
        const frame = r.frame - (b(key).poses.length - 1 - p);
        expect(b(key).shots.filter((f) => f === frame).length, `${key} pose ${p}`).toBe(
          b(key).poses[p].shots - b(key).poses[p - 1].shots,
        );
      }
    });
    expect(b("3:1").kills?.length, "of the killer's replayed shots, only the fatal one marked as the kill").toBe(1);
    expect(b("3:1").kills![0], "the last it fired").toBe(b("3:1").viewShots!.at(-1));
    const heldShots = keys.map((key) => b(key).shots.length);
    w.run(4000);
    expect(
      keys.map((key) => b(key).shots.length),
      "none while held",
    ).toEqual(heldShots);
    back(r);
    // Counted from the first live frame: the replay holds until the player's own state is alive again.
    for (let i = 0; i < 200 && r.core.killerView(); i++) w.run(2);
    expect(r.core.killerView()).toBeNull();
    const live = keys.map((key) => b(key).poses.length - 1);
    w.run(1500);
    keys.forEach((key, i) => {
      const poses = b(key).poses.slice(live[i]);
      expect(b(key).shots.length - heldShots[i], `${key}: only the live draw's own shots`).toBe(
        poses.at(-1)!.shots - poses[0].shots,
      );
      expect(b(key).shots.length - heldShots[i], `${key}: live shots play as before`).toBeGreaterThan(1);
    });
  });

  const untilCam = (r: Run) => {
    for (let i = 0; i < 400 && !r.core.killerView(); i++) r.w.run(2);
    expect(r.core.killerView()).not.toBeNull();
  };

  it("replayed shots leave no holes, whoever fired them; live shots fired while the replay plays leave nothing when the live draw comes back", async () => {
    const r = await start(firing),
      w = r.w,
      t0 = w.server.tick;
    // Seat 4 fires every 10 ticks, turning as it goes: each of its shots has an aim of its own.
    w.server.others = (t) => [
      { ...other(3, 0.05 * (t - t0)), shots: Math.floor((t - t0) / 20) },
      { ...other(4, -0.05 * (t - t0)), yaw: (t * 300) & 0xffff, shots: Math.floor((t - t0) / 10) },
    ];
    w.run(5000);
    const me = `${r.core.client.seat}:0`,
      b = (key: string) => r.bodies.get(key)!,
      keys = ["3:1", "4:1"];
    const n = (key: string) => r.bodies.get(key)?.marked?.length ?? 0;
    kill(r, 3);
    let at = keys.map(n),
      liveShots = b("4:1").poses.at(-1)!.shots;
    for (let i = 0; i < 400 && !r.core.killerView(); i++) {
      at = keys.map(n);
      liveShots = b("4:1").poses.at(-1)!.shots;
      w.run(2);
    }
    expect(r.core.killerView()).not.toBeNull();
    w.run(3000);
    back(r);
    for (let i = 0; i < 200 && r.core.killerView(); i++) w.run(2);
    expect(r.core.killerView()).toBeNull();
    const ended = keys.map(n),
      firstLive = b("4:1").poses.at(-1)!.shots;
    w.run(1500);
    keys.forEach((key, i) => {
      const m = b(key).marked!;
      expect(
        m.slice(0, at[i]).every((x) => x === true),
        `${key}: live shots before the replay leave holes`,
      ).toBe(true);
      expect(m.slice(at[i], ended[i]).length, `${key}: shots replayed`).toBeGreaterThan(2);
      expect(
        m.slice(at[i], ended[i]).every((x) => x === false),
        `${key}: replayed shots leave none`,
      ).toBe(true);
      expect(m.slice(ended[i]).length, `${key}: live again`).toBeGreaterThan(1);
      expect(
        m.slice(ended[i]).every((x) => x === true),
        `${key}: live shots after leave holes`,
      ).toBe(true);
    });
    expect(b(me).marked?.every((x) => x === false) ?? true, "the player's own replayed shots leave none").toBe(true);
    expect(firstLive - liveShots, "seat 4 fired on under the replay").toBeGreaterThan(5);
    expect(n("4:1") - ended[1], "none of those handed on once live: only the shots fired since").toBe(
      b("4:1").poses.at(-1)!.shots - firstLive,
    );
  });

  const u16 = (a: number) => Math.round((a / (2 * Math.PI)) * 65536) & 0xffff,
    C = 1e-3;
  /** The most the view's yaw strays from `turn` at the drawn tick over `n` frames of 16 ms. */
  const strayed = (r: Run, turn: (t: number) => number, n = 60) => {
    let most = 0,
      frames = 0;
    for (let i = 0; i < n; i++) {
      r.w.run(16);
      const k = r.core.killerView();
      if (!k) continue;
      frames++;
      most = Math.max(most, Math.abs(wrapAngle(k.yaw - turn(r.othersAt))));
    }
    return { most, frames };
  };

  it("the camera in the killer's eyes reads the aim's curve through the records, not the straight lines between them", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick,
      turn = (t: number) => C * (t - t0) ** 2;
    w.server.others = (t) => [{ ...other(3, 0), yaw: u16(turn(t)) }];
    w.run(5000);
    kill(r, 3);
    untilCam(r);
    const s = strayed(r, turn);
    expect(s.frames).toBeGreaterThan(50);
    expect(s.most).toBeLessThan(2.5e-4);
  });

  it("the own body falls only once the replay reaches the killer's fatal record, its records after the death yet to come", async () => {
    const r = await start(),
      w = r.w,
      me = `${r.core.client.seat}:0`;
    // The killer first seen a moment before the death, so the replay reaches it while its later records are still to come.
    let K = Infinity,
      A = Infinity;
    w.server.others = (t) => (t >= A && t <= K + 1 ? [other(3, 0)] : []);
    w.run(3000);
    A = w.server.tick;
    w.run(200);
    K = kill(r, 3);
    let seen = 0,
      early = 0;
    for (let i = 0; i < 300; i++) {
      w.run(10);
      const p = r.bodies.get(me)?.poses.at(-1);
      if (!p || !r.core.killerView()) continue;
      seen++;
      if (p.flags & P.FLAGS.dead && r.othersAt < K) early++;
    }
    expect(seen, "a replay").toBeGreaterThan(20);
    expect(early, "frames the body lay dead before the world reached the death").toBe(0);
  });

  // The killer's pull total as served (u16) began at `base` before the player first saw them: 7, or near the wrap.
  it.each([0, 7, 65530])(
    "a kill by a round that flew while the killer fired on (served total from %i): the round the Kill names is the one marked, flying until the death",
    async (base) => {
      const r = await start(),
        w = r.w,
        t0 = w.server.tick;
      // The killer pulls every 4 ticks throughout; the Kill names the round fired 16 ticks before the death.
      w.server.others = (t) => [
        { ...other(3, 0.05 * (t - t0)), shots: (base + Math.floor((t - t0) / 4)) & 0xffff },
        other(4, -0.05 * (t - t0)),
      ];
      w.run(5000);
      while (w.server.tick % 2 === 0) w.run(2);
      const fired = w.server.tick - 16,
        shot = Math.floor((fired - t0) / 4);
      // The player's count of the killer's pulls began at 0 when first seen.
      const seen = r.core.client.others.seats.get(3)!,
        counted = seen.shots - ((seen.total - base) & 0xffff);
      kill(r, 3, undefined, WARDEN, fired, (base + shot) & 0xffff);
      untilCam(r);
      w.run(3000);
      const b = r.bodies.get("3:1")!;
      expect(b.killShots, "the round fired then is the kill, not the last before the death").toEqual([shot + counted]);
      expect(b.arrive?.[0], "flying until the death's tick").toBeCloseTo(16 / 64, 6);
    },
  );

  it("a kill by a round fired before the replay begins: no round replayed is marked as the kill", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [
      { ...other(3, 0.05 * (t - t0)), shots: Math.floor((t - t0) / 4) },
      other(4, -0.05 * (t - t0)),
    ];
    w.run(5000);
    while (w.server.tick % 2 === 0) w.run(2);
    const fired = w.server.tick - LEAD_S * 64 - 40;
    kill(r, 3, undefined, WARDEN, fired, Math.floor((fired - t0) / 4));
    untilCam(r);
    w.run(3000);
    const b = r.bodies.get("3:1")!;
    expect(b.viewShots?.length, "the killer fires in the replay").toBeGreaterThan(5);
    expect(b.kills, "none marked").toBeUndefined();
  });

  it("a kill by a round fired before its shooter came back in another seat: the Kill names that seat, and no round of its is marked", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.run(5000);
    while (w.server.tick % 2 === 0) w.run(2);
    // Seat 5's player appears 60 ticks before the death, pulling every 4 ticks from a fresh count; the round that
    // kills was fired 100 ticks before the death, from their old seat, at their old count 8 (the count they reach
    // again in the replay).
    const back = w.server.tick;
    w.server.others = (t) => [
      other(4, -0.05 * (t - t0)),
      ...(t >= back ? [{ ...other(5, 0.05 * (t - t0)), shots: Math.floor((t - back) / 4) }] : []),
    ];
    w.run((60 * 1000) / 64);
    while (w.server.tick % 2 === 0) w.run(2);
    kill(r, 5, undefined, WARDEN, w.server.tick - 100, 8);
    untilCam(r);
    w.run(3000);
    const b = r.bodies.get("5:1")!;
    expect(b.viewShots?.length, "the killer fires in the replay").toBeGreaterThan(5);
    expect(b.kills, "none marked").toBeUndefined();
  });

  it("a kill whose snapshot comes a tick after the Kill, a frame read between: the fatal shot is replayed, the hold is AFTER_S past it, the own body stops at the death", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    // The killer fires once, on the death's tick.
    let K = Infinity;
    w.server.others = (t) => [{ ...other(3, 0.05 * (t - t0)), shots: t >= K ? 1 : 0 }, other(4, -0.05 * (t - t0))];
    w.run(5300);
    while (w.server.tick % 2 === 0) w.run(2);
    const me = `${r.core.client.seat}:0`,
      shots = () => r.bodies.get("3:1")!.shots.length;
    // The server stalls right after the Kill: the snapshot counting the shot comes 100 ms later.
    // The Kill's count is the total with the fatal pull, which the snapshots serve only from K on.
    K = kill(
      r,
      3,
      () => {
        w.server.stalled = true;
      },
      0,
      w.server.tick,
      1,
    );
    w.run(100);
    expect(r.core.fight.killer, "the Kill read").toBe(3);
    expect(r.core.killerView(), "not begun before the death's tick is known").toBeNull();
    w.server.stalled = false;
    untilCam(r);
    const ownK = r.core.client.predicted(K)!.slice(),
      before = shots();
    expect(r.core.killerView()!.shots).toBe(0);
    w.run(1000);
    expect(Math.hypot(...last(r, "4:1").vel), "moving in the replay").toBeGreaterThan(1);
    w.run(2100);
    expect(r.othersAt, "held AFTER_S past the death").toBe(K + AFTER_S * P.TICK_RATE);
    expect(r.core.killerView()!.shots, "the fatal shot reached").toBe(1);
    expect(shots() - before, "and played once").toBe(1);
    expect(
      r.bodies.get("3:1")!.viewShots?.length,
      "as the camera's own: from the eye, no flash or case from the hidden gun",
    ).toBe(1);
    expect(r.bodies.get("3:1")!.kills, "and marked as the kill").toEqual(r.bodies.get("3:1")!.viewShots);
    expect(r.bodies.get("4:1")!.viewShots, "another's from its gun").toBeUndefined();
    // Dead, as the server had the body at the replay's end: it slid on and came to rest, not frozen at the death.
    const ownEnd = r.core.client.predicted(K + AFTER_S * P.TICK_RATE)!;
    expect(
      last(r, me).pos.map((v) => +v.toFixed(4)),
      "own body held where the server had it at the end",
    ).toEqual([0, 1, 2].map((i) => +Math.fround(ownEnd[i]).toFixed(4)));
    expect(last(r, me).flags & P.FLAGS.dead).toBe(P.FLAGS.dead);
    expect(Math.hypot(ownEnd[0] - ownK[0], ownEnd[2] - ownK[2]), "moved on from where it died").toBeGreaterThan(0.05);
    // Held: every body at rest, none running on the spot.
    for (const [what, p] of [
      ["the killer", r.core.killerView()!],
      ["another", last(r, "4:1")],
      ["own", last(r, me)],
    ] as const)
      expect(Math.hypot(...p.vel), what).toBe(0);
    const held = last(r, me).pos;
    w.run(2000);
    expect(last(r, me).pos).toEqual(held);
    expect(Math.hypot(...last(r, "4:1").vel)).toBe(0);
  });

  it("two shots in the death's frame: both played, the last marked as the kill on the player's own body", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    let K = Infinity;
    w.server.others = (t) => [{ ...other(3, 0.05 * (t - t0)), shots: t >= K ? 2 : 0 }];
    w.run(5000);
    while (w.server.tick % 2 === 0) w.run(2);
    K = kill(r, 3, undefined, WARDEN, w.server.tick, 2);
    untilCam(r);
    w.run(3000);
    const k = r.bodies.get("3:1")!;
    expect(k.viewShots?.length, "both played").toBe(2);
    expect(k.kills, "one marked, the last").toEqual([k.viewShots!.at(-1)]);
    expect(k.killedOn, "on the player's own body as drawn").toEqual([`${r.core.client.seat}:0`]);
  });

  it("rounds of one picture are each told with their own number, the server's, however late the shooter was first seen", async () => {
    const r = await start(),
      w = r.w;
    let T = Infinity;
    // They have fired 17 before they are first seen, two in one tick at T, and one more later.
    w.server.others = (t) => [{ ...other(3, 0), shots: t >= T + 40 ? 20 : t >= T ? 19 : 17 }];
    w.run(3000);
    T = w.server.tick + 1;
    w.run(3000);
    const b = r.bodies.get("3:1")!;
    expect(b.shots, "two in the one picture").toHaveLength(3);
    expect(b.shots[0]).toBe(b.shots[1]);
    expect(b.told).toEqual([18, 19, 20]);
  });

  it("two Kills read in one burst after a stall: each feed line waits until the replay reaches the tick of its own death", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    // No frame for 0.6 s from the death: the player's Kill and another's 0.5 s after it are read in one frame.
    const K = kill(r, 3, () => {
        r.hidden = true;
      }),
      later = K + 32;
    killOf(r, 4, later);
    back(r, 0, K + wait);
    runTimers(r, 600);
    r.hidden = false;
    let before = 0,
      after = 0,
      wrong = 0;
    for (let i = 0; i < 400; i++) {
      w.run(10);
      if (!r.core.killerView()) {
        if (before + after > 0) break;
        continue;
      }
      const at = r.othersAt;
      if (at < later) before++;
      else after++;
      if (waits(r, "other") !== at < later || waits(r, "own") !== at < K) wrong++;
    }
    expect([before > 0, after > 0], "the replay seen before and after the later death").toEqual([true, true]);
    expect(wrong, "frames where a line was let go before the replay reached its death, or held past it").toBe(0);
  });

  it("the player's Kill read 1.5 s late, another death 1.56 s after the player's: its line waits out the whole replay", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    const K = kill(r, 3, () => {
      r.hidden = true;
    });
    killOf(r, 4, K + 100);
    back(r, 0, K + wait);
    runTimers(r, 1500);
    r.hidden = false;
    let replayed = 0,
      shown = 0;
    for (let i = 0; i < 400; i++) {
      w.run(10);
      if (!r.core.killerView()) {
        if (replayed > 0) break;
        continue;
      }
      if (waits(r, "other") === null) continue;
      replayed++;
      if (!waits(r, "other")) shown++;
    }
    expect(replayed, "frames of the replay with the later line heard").toBeGreaterThan(0);
    expect(shown, "frames of the replay showing a death after its end").toBe(0);
    expect(waits(r, "other"), "let go once live again").toBe(false);
  });

  it("the match ending in the wait: the match's last kill, after the replay's end, shows once the replay is played out, not at the next match", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    const K = kill(r, 3);
    killOf(r, 4, K + 90);
    // No Back: the match ends with the kill at K + 90 and the break runs on.
    w.server.changes.set(K + 92, () => {
      w.down.push(
        w.now,
        P.encodeServer({
          kind: "matchState",
          over: true,
          ticksLeft: 640,
          teams: null,
          killLimit: 30,
          matchNumber: 1,
          scores: [],
        }),
      );
    });
    for (let i = 0; i < 500 && waits(r, "other") !== false; i++) w.run(10);
    expect(waits(r, "other"), "the last kill let go in the break").toBe(false);
    // The replay is played out at the end of the wait; the break runs 10 s on.
    expect(w.server.tick - K, "at the replay's end, not after the break").toBeLessThan(wait + 8);
  });

  it("the player's death ends the match: the player's own line still waits for the replay to reach the death", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0))];
    w.run(5000);
    const K = kill(r, 3);
    // The standings come in the Kill's step: the match is over from the death on.
    w.server.changes.set(K + 1, () => {
      w.down.push(
        w.now,
        P.encodeServer({
          kind: "matchState",
          over: true,
          ticksLeft: 640,
          teams: null,
          killLimit: 30,
          matchNumber: 1,
          scores: [],
        }),
      );
    });
    let early = 0,
      replayed = 0;
    for (let i = 0; i < 400; i++) {
      w.run(10);
      const v = r.core.killerView();
      if (!v) {
        if (replayed > 0) break;
        continue;
      }
      replayed++;
      // The replay's first second is well before the death, whatever the feed's own clock says.
      if (replayed <= 100 && waits(r, "own") === false) early++;
    }
    expect(replayed, "a replay was shown").toBeGreaterThan(0);
    expect(early, "frames before the death showing the player's own line").toBe(0);
  });

  for (const reload of [false, true]) {
    it(`the killer's magazine through the replay: the Kill's count moved by the shots between${reload ? ", hidden across a reload before the fatal round" : ""}`, async () => {
      const r = await start(),
        w = r.w,
        t0 = w.server.tick,
        was = wait;
      let K = Infinity;
      // The wait holds the beat and the whole past, so the round 1.56 s before the death is replayed.
      wait = (BEAT_S + LEAD_S + AFTER_S) * P.TICK_RATE;
      onTestFinished(() => {
        wait = was;
      });
      // A round 1.56 s before the death and the fatal one on it; a reload 1.25 to 0.94 s before it.
      w.server.others = (t) => [
        {
          ...other(3, 0.05 * (t - t0)),
          shots: (t >= K - 100 ? 1 : 0) + (t >= K ? 1 : 0),
          flags: P.FLAGS.grounded | (reload && t >= K - 80 && t < K - 60 ? P.FLAGS.reloading : 0),
        },
      ];
      w.run(5000);
      // Served as it goes: the death's tick is fixed before the records leading to it are.
      K = w.server.tick + 151 + (w.server.tick % 2);
      while (w.server.tick < K) w.run(2);
      expect(kill(r, 3, undefined, WARDEN, w.server.tick, 2, 9)).toBe(K);
      untilCam(r);
      const seen = new Set<number>();
      let hiddenWrong = 0;
      for (let i = 0; i < 400 && r.core.killerView(); i++) {
        const at = r.othersAt,
          ammo = r.core.killerAmmo(),
          v = r.core.killerView()!;
        if (reload && at < K - 61) {
          if (!Number.isNaN(ammo)) hiddenWrong++;
        } else if (!reload || at > K - 59) {
          expect(ammo, `at ${at - K}`).toBe(9 + 2 - v.shots);
          seen.add(ammo);
        }
        w.run(10);
        if (at >= K + AFTER_S * P.TICK_RATE) break;
      }
      expect(hiddenWrong, "a count shown across the reload").toBe(0);
      expect([...seen].sort((a, b) => a - b)).toEqual(reload ? [9, 10] : [9, 10, 11]);
    });
  }

  it("a Kill read 2 s late, the wait long enough, still holds AFTER_S past the death's tick, not on the newest heard; too late for the wait, none", async () => {
    const r = await start(),
      w = r.w,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0)), other(4, -0.05 * (t - t0))];
    w.run(5000);
    wait = 4 * P.TICK_RATE;
    const K = kill(r, 3, () => {
      r.hidden = true;
    });
    wait = 3 * P.TICK_RATE;
    runTimers(r, 2000);
    expect(r.core.killerView()).toBeNull();
    r.hidden = false;
    untilCam(r);
    w.run(3000);
    expect(r.othersAt).toBe(K + AFTER_S * P.TICK_RATE);
    expect(r.core.killerView()!.pos[0]).toBeCloseTo(0.05 * (K + AFTER_S * P.TICK_RATE - t0), 4);
    expect(Math.hypot(...last(r, "4:1").vel)).toBe(0);
    back(r);
    w.run(1500);
    // The 3 s wait, read 2.2 s late: no room for the death and its whole run-on, so no replay, and the feed is let go.
    kill(r, 3, () => {
      r.hidden = true;
    });
    runTimers(r, 2200);
    r.hidden = false;
    w.run(300);
    expect(r.core.killerView()).toBeNull();
    expect(r.core.feedTo()).toBe(Infinity);
  });

  it("another player flinches once the draw reaches the tick its hit was heard at, never from across a hidden gap; events held at a close are not played again", async () => {
    const r = await start(),
      w = r.w;
    w.server.others = () => [other(3, 4)];
    w.run(3000);
    const hit = () => {
      const at = w.server.tick;
      w.down.push(
        w.now,
        P.encodeServer({ kind: "hit", victim: 3, zone: "chest", damage: 10, killed: false, fired: 0 }),
      );
      return at;
    };
    const impacts = () => r.bodies.get("3:1")!.impacts?.length ?? 0;
    const sent = hit();
    let drawnAt = NaN;
    for (let i = 0; i < 100 && !impacts(); i++) {
      w.run(5);
      drawnAt = r.othersAt;
    }
    expect(impacts(), "flinched").toBe(1);
    expect(drawnAt, "not before the draw reaches the shot").toBeGreaterThanOrEqual(sent - 1);
    r.hidden = true;
    hit();
    runTimers(r, 2000);
    r.hidden = false;
    w.run(500);
    expect(impacts(), "old news from a hidden tab: no flinch").toBe(1);
    // Told at once with the body as drawn, to bleed; with none for old news.
    expect(r.hitShapes?.map((s) => s?.chest[0] ?? null)).toEqual([4, null]);
    w.link.onclose!(1006);
    w.run(50);
    r.core.client.matchEvents.push({ kind: "damaged", attacker: 3, zone: "chest", damage: 5, from: 0 } as MatchEvent);
    w.run(500);
    expect(r.hurts ?? 0, "felt once, not every frame").toBeLessThanOrEqual(1);
  });

  it("back from a death it is shielded until its first shot", async () => {
    let fire = false;
    const r = await start((t) => ({ ...play(t), buttons: buttons({ fire: fire && t % 6 < 3 }) })),
      w = r.w,
      f = r.core.fight;
    w.run(3000);
    expect(f.shield, "none told of").toBe(0);
    w.server.changes.set(w.server.tick + 2, () => {
      w.down.push(
        w.now,
        P.encodeServer({ kind: "back", seat: r.core.client.seat, tick: w.server.tick + 1, at: [1, 0, 2], yaw: 0 }),
      );
    });
    w.run(1000);
    expect(f.shield, "a Back alone gives none").toBe(0);
    w.down.push(w.now, P.encodeServer({ kind: "shield", until: w.server.tick + 192 }));
    w.run(500);
    const left = f.shield;
    expect(left).toBeGreaterThan(P.TICK_RATE);
    expect(left).toBeLessThan(192);
    w.run(500);
    expect(f.shield).toBeLessThan(left - 25);
    expect(f.shield).toBeGreaterThan(0);
    fire = true;
    w.run(250);
    expect(f.shield, "shot away").toBe(0);
  });

  const hits = (w: Rig) =>
    w.down.push(w.now, P.encodeServer({ kind: "hit", victim: 3, zone: "chest", damage: 10, killed: false, fired: 0 }));

  it("a hit heard over the killer's view marks nothing; the same one back in play does", async () => {
    const r = await start(),
      w = r.w,
      f = r.core.fight,
      t0 = w.server.tick;
    w.server.others = (t) => [other(3, 0.05 * (t - t0))];
    w.run(5000);
    const heard = () => {
      hits(w);
      w.run(300);
      return f.marks;
    };
    kill(r, 3);
    untilCam(r);
    w.run(100);
    expect(heard()).toBe(0);
    expect(r.core.killerView(), "heard while it was up").not.toBeNull();
    back(r);
    for (let i = 0; i < 400 && r.core.killerView(); i++) w.run(10);
    w.run(500);
    expect(f.marks, "nor once it is over").toBe(0);
    expect(heard()).toBe(1);
  });

  it("hits on every tick from the death on mark nothing from the very frame the death cam cuts in, which cuts the marks still up", async () => {
    const r = await start(),
      w = r.w,
      f = r.core.fight,
      t0 = w.server.tick,
      seen: { cam: boolean; marks: number; cuts: number }[] = [];
    w.server.others = (t) => [other(3, 0.05 * (t - t0))];
    w.run(5000);
    r.onFrame = () => seen.push({ cam: !!r.core.killerView(), marks: f.marks, cuts: r.cuts ?? 0 });
    const K = kill(r, 3, () => hits(w));
    for (let t = K + 1; t < K + 3 * P.TICK_RATE; t++) w.server.changes.set(t, () => hits(w));
    untilCam(r);
    w.run(300);
    const at = seen.findIndex((s) => s.cam),
      before = seen[at - 1];
    expect(
      seen.slice(at).every((s) => s.cam && s.marks === before.marks),
      "none in the cut's frame or after",
    ).toBe(true);
    expect(seen[at].cuts, "the cut that clears the marks up").toBe(before.cuts + 1);
    // Until the cut the view is the player's own, if only for a frame or two: a hit does mark there.
    expect(before.marks).toBeGreaterThan(0);
  });
});

describe("a drawn body's life", () => {
  const fresh = (): LifeState => ({ died: false, deadYaw: null, replayed: false });
  it("keeps the dead facing the way they fell while the owner's mouse turns", () => {
    const s = fresh();
    expect(lifeStep(s, false, 0.2, false).yaw).toBe(0.2);
    expect(lifeStep(s, true, 0.3, false).yaw).toBe(0.3);
    expect(lifeStep(s, true, 1.9, false).yaw).toBe(0.3);
    expect(lifeStep(s, true, -2, false).yaw).toBe(0.3);
    // Back alive: the new life faces its own way, and the next death is taken afresh.
    const back = lifeStep(s, false, 1, false);
    expect(back).toMatchObject({ yaw: 1, revived: true, forget: true, settle: false });
    expect(lifeStep(s, true, 2.5, false).yaw).toBe(2.5);
  });
  it("drawn alive by a death cam, keeps its fall and lies at once when the live draw comes back", () => {
    const s = fresh();
    lifeStep(s, false, 0, false);
    lifeStep(s, true, 0.4, false);
    lifeStep(s, true, 0.4, false);
    // The replay's history has it alive: restarted for the replay, but its fall is not forgotten.
    expect(lifeStep(s, false, 0.1, true)).toMatchObject({ revived: true, forget: false, settle: false });
    expect(lifeStep(s, false, 0.15, true)).toMatchObject({ revived: false, settle: false });
    // Live again and dead: the fall it had, facing as it fell, at its end.
    expect(lifeStep(s, true, 1.7, false)).toMatchObject({ yaw: 0.4, settle: true });
    expect(lifeStep(s, true, 1.7, false)).toMatchObject({ yaw: 0.4, settle: false });
  });
  it("a death whose revive was seen only in a replay is forgotten once the live draw has it alive", () => {
    const s = fresh();
    lifeStep(s, true, 0.4, false);
    // The replay's history: dead, then back.
    lifeStep(s, true, 0.4, true);
    expect(lifeStep(s, false, 1, true)).toMatchObject({ revived: true, forget: false });
    // The live draw comes back with it alive: that death is over.
    expect(lifeStep(s, false, 1.2, false)).toMatchObject({ forget: true, settle: false });
    expect(lifeStep(s, false, 1.3, false)).toMatchObject({ forget: false });
    // Its next death faces its own way.
    expect(lifeStep(s, true, 2.5, false).yaw).toBe(2.5);
  });
  it("a body that dies inside the replay falls there, and is not settled twice", () => {
    const s = fresh();
    lifeStep(s, false, 0, true);
    expect(lifeStep(s, true, 0.8, true)).toMatchObject({ yaw: 0.8, settle: false });
    expect(lifeStep(s, true, 0.9, false)).toMatchObject({ yaw: 0.8, settle: true });
  });
});

describe("another swimmer drawn", () => {
  // As the wire carries it.
  const sent = (tick: number) => {
    const o: P.Other = {
      seat: 2,
      pos: [0, -12.3, 0],
      yaw: 0,
      pitch: 32767,
      stance: 0,
      flags: P.FLAGS.pushing,
      weapon: WARDEN,
      health: 100,
      shots: 0,
      generation: 1,
      eye: 207,
    };
    const m = P.decodeServer(P.encodeServer({ kind: "snapshot", tick, hash: 0, edited: 0, others: [o] }));
    if (m.kind !== "snapshot") throw new Error("not a snapshot");
    return recordOf(m.others[0], tick);
  };
  it("is under the water by its eye, as its breath is", () => {
    const y = SEA - eyeHeight(0, 207 / 128, 0, 0, 0);
    const at = (rise: number) => {
      const r = sent(100);
      r.pos[1] = y + rise;
      return bodyInput(poseAt([r], 100, 1)!).swim;
    };
    expect([at(0.02), at(-0.02)]).toEqual(["Surface", "Under"]);
  });
  it("keeps one treading water still upright", () => {
    const still = bodyInput(poseAt([sent(100), sent(102)], 101, 1)!);
    expect([still.swimPosture, still.swimPitch]).toEqual([0, 0]);
  });
});

describe("another body at a ledge", () => {
  type Push = { forward: number; walk?: boolean; sprint?: boolean; jump?: boolean };
  type Run = { records: OtherRecord[]; vel: number[][]; pos: number[][]; end: number; every: number };
  const ledge = (top = 2.6): World => ({ boxes: [{ min: [-5, 0, -5], max: [5, top, 5] } as Box], floor: 0 });
  // A snapshot of a body as another player's client decodes it from the wire.
  const wire = (tick: number, pos: number[], flags: number) => {
    const o: P.Other = {
      seat: 2,
      pos: [pos[0], pos[1], pos[2]],
      yaw: 0,
      pitch: 32767,
      stance: 0,
      flags,
      weapon: WARDEN,
      health: 100,
      shots: 0,
      generation: 1,
      eye: 207,
    };
    const msg = P.decodeServer(P.encodeServer({ kind: "snapshot", tick, hash: 0, edited: 0, others: [o] }));
    if (msg.kind !== "snapshot") throw new Error("not a snapshot");
    return recordOf(msg.others[0], tick);
  };
  // The body on the rules from `at`, facing +z, pushed by `push` each tick from tick `from` (a multiple of `every`) for
  // `ticks`: its records as another player gets them, one each `every` ticks, and its true velocity and place each tick.
  const play = async (
    world: World,
    at: number[],
    push: (i: number) => Push,
    ticks: number,
    from = 0,
    every: number = P.SNAPSHOT_EVERY,
  ): Promise<Run> => {
    const p = playerSim(
      await loadSim(),
      world,
      1,
      at[0],
      at[1],
      at[2],
      weaponById("warden"),
      { suppressor: false, dot: false },
      30,
    );
    const r: Run = { records: [], vel: [], pos: [], end: from + ticks - 1, every };
    for (let i = 0; i < ticks; i++) {
      const tick = from + i,
        { forward, walk = false, sprint = false, jump = false } = push(i);
      p.tick({
        move: { forward, right: 0, yaw: Math.PI, jump, mantle: false, sprint, walk, stance: "stand", lean: 0 },
        pitch: 0,
        fire: false,
        reload: false,
        ads: false,
      });
      const m = p.now;
      r.vel[tick] = [m.vx, m.vz];
      r.pos[tick] = [m.x, m.y, m.z];
      if (tick % every === 0)
        r.records.push(
          wire(tick, [m.x, m.y, m.z], (m.grounded ? P.FLAGS.grounded : 0) | (sprint ? P.FLAGS.sprinting : 0)),
        );
    }
    return r;
  };
  const airborne = (r: Run) => r.records.find((o) => !(o.flags & P.FLAGS.grounded))?.tick ?? Infinity;
  // The most (m/s) the legs drawn on the ground at `t` from `lo` to `hi` miss the body's own velocity over the move drawn
  // (the ticks into the record after `t`), in speed or way. Live from the newest 12 records, or from all of them, as
  // the death cam's replay draws them.
  const miss = (r: Run, lo: number, hi: number, slip?: EdgeSlip, replay = false) => {
    let most = 0;
    for (let t = lo; t < Math.min(hi, r.end - 2); t += 0.25) {
      const n = r.every,
        b = Math.floor(t / n) * n + n,
        kept = r.records.filter((o) => o.tick <= b).slice(-12);
      const pose = replay ? replayPose(r.records, t, undefined, false, 1, slip)! : poseAt(kept, t, 1, undefined, slip)!;
      if (!(pose.flags & P.FLAGS.grounded) || !r.vel[b - n + 1]) continue;
      const truth = [0, 1].map((i) => r.vel.slice(b - n + 1, b + 1).reduce((sum, v) => sum + v[i], 0) / n);
      most = Math.max(most, Math.hypot(pose.vel[0] - truth[0], pose.vel[2] - truth[1]));
    }
    return most;
  };
  const over = (r: Run, slip: EdgeSlip) =>
    r.pos.filter((p, tick) => p && slip(p, r.vel[tick][0] === 0 && r.vel[tick][1] === 0)?.some((v) => v)).length;
  const sprintOff = (top = 2.6) => play(ledge(top), [0, top, 1], () => ({ forward: 1, sprint: true }), 200);
  const SLACK = 0.01;

  it.each([
    ["walk", true, false],
    ["jog", false, false],
    ["sprint", false, true],
  ])("walked off at a %s, the legs keep the body's own speed", async (_gait, walk, sprint) => {
    const r = await play(
        ledge(),
        [0, 2.6, 1],
        () => ({ forward: 1, walk: walk as boolean, sprint: sprint as boolean }),
        200,
      ),
      off = airborne(r);
    expect(off, "the body went off the edge").toBeLessThan(190);
    expect(miss(r, 20, off + 4), "positions alone outrun the body").toBeGreaterThan(0.9);
    expect(miss(r, 20, off + 4, edgeSlip(ledge()))).toBeLessThanOrEqual(SLACK);
  });
  it.each([
    ["backs away", -1],
    ["stops", 0],
  ])("one that %s at the edge a tick before its fall is drawn at its own speed and way", async (_what, back) => {
    const off = airborne(await sprintOff()),
      slip = edgeSlip(ledge());
    const r = await play(
      ledge(),
      [0, 2.6, 1],
      (i) => (i < off - 1 ? { forward: 1, sprint: true } : { forward: back }),
      160,
    );
    expect(over(r, slip), "the body stood over nothing").toBeGreaterThan(0);
    expect(miss(r, 20, r.end, slip)).toBeLessThanOrEqual(SLACK);
  });
  it("one let go of short of the edge is drawn at its own speed as it drifts over", async () => {
    const off = airborne(await play(ledge(), [0, 2.6, 1], () => ({ forward: 1 }), 200)),
      slip = edgeSlip(ledge());
    const r = await play(ledge(), [0, 2.6, 1], (i) => ({ forward: i < off - 3 ? 1 : 0 }), 160);
    expect(over(r, slip), "the body slid over nothing").toBeGreaterThan(0);
    expect(miss(r, 20, r.end), "positions alone outrun the body").toBeGreaterThan(0.5);
    expect(miss(r, 20, r.end, slip)).toBeLessThanOrEqual(SLACK);
  });
  it.each([0.3, 0.45])(
    "one at rest over a %s m gap between two tops has still legs, live and in the replay",
    async (gap) => {
      const world: World = {
        boxes: [{ min: [-5, 0, -5], max: [5, 2.6, 0] } as Box, { min: [-5, 0, gap], max: [5, 2.6, 5] } as Box],
        floor: 0,
      };
      const slip = edgeSlip(world);
      let r: Run | null = null;
      for (let stop = 10; stop < 80 && !r; stop++) {
        const run = await play(world, [0, 2.6, -1], (i) => ({ forward: i < stop ? 1 : 0, walk: true }), 140),
          z = run.pos[run.end][2];
        if (
          z > 0.1 + 1e-6 &&
          z < gap - 0.1 - 1e-6 &&
          run.vel[run.end].every((v) => v === 0) &&
          run.pos[run.end - 20][2] === z
        )
          r = run;
      }
      expect(r, "the rules hold a body at rest over the gap").not.toBeNull();
      expect(miss(r!, 20, r!.end, slip)).toBeLessThanOrEqual(SLACK);
      expect(miss(r!, 20, r!.end, slip, true)).toBeLessThanOrEqual(SLACK);
    },
  );
  it("a shot-only box inside a top is no footing, as the rules have it", async () => {
    const top: Box = { min: [-5, 0, -5], max: [5, 2.6, 0], mat: "concrete" },
      inner: Box = { min: [-5, 0, -5], max: [1.9, 2.55, -0.05], mat: "concrete" };
    const plain: World = { boxes: [top], floor: 0 },
      shot: World = { boxes: [top, { ...inner, shot: true }], floor: 0 },
      solid: World = { boxes: [top, inner], floor: 0 };
    const at = [2, 2.6, 0.15];
    expect(edgeSlip(plain)(at, true)).toEqual([0, 2]);
    expect(edgeSlip(solid)(at, true), "the inner top, met by bodies, turns the slip").not.toEqual([0, 2]);
    expect(edgeSlip(shot)(at, true)).toEqual(edgeSlip(plain)(at, true));
    expect(edgeSlip(shot)(at, false)).toEqual(edgeSlip(plain)(at, false));
    const [a, b] = [await play(shot, at, () => ({ forward: 0 }), 6), await play(plain, at, () => ({ forward: 0 }), 6)];
    expect(a.pos, "the rules slip the same either way").toEqual(b.pos);
    expect(a.pos[5][0], "the rules slip square off the edge").toBe(at[0]);
    expect(a.pos[5][2]).toBeGreaterThan(at[2]);
  });
  it("one stopping at the edge of a top 37.1 m up, where snapshot heights round below it, is drawn at its own speed", async () => {
    expect(Math.fround(37.1), "the top rounds below itself").toBeLessThan(37.1 - 1e-6);
    const off = airborne(await sprintOff(37.1)),
      slip = edgeSlip(ledge(37.1));
    const r = await play(
      ledge(37.1),
      [0, 37.1, 1],
      (i) => (i < off - 1 ? { forward: 1, sprint: true } : { forward: 0 }),
      160,
    );
    expect(miss(r, 20, r.end, slip)).toBeLessThanOrEqual(SLACK);
    expect(slip([0, Math.fround(37.1), 0], false), "on the top, rounded").toEqual([0, 0]);
    expect(slip([0, Math.fround(37.1), 5.2], false)).toEqual([0, 2]);
  });
  it("a sheer box is no footing, as on the rules", async () => {
    // A post with no top 0.2 m below the feet, just past the ledge's edge.
    const world = (sheer: number[]): World => ({
      ...ledge(),
      boxes: [...ledge().boxes, { min: [-0.2, 0, 5.25], max: [0.2, 2.4, 5.45] } as Box],
      sheer,
    });
    expect([edgeSlip(world([]))([0, 2.6, 5.2], true), edgeSlip(world([1]))([0, 2.6, 5.2], true)]).toEqual([
      [0, 0],
      [0, 2],
    ]);
    for (const sheer of [[], [1]]) {
      const r = await play(world(sheer), [0, 2.6, 5.2], () => ({ forward: 0 }), 12);
      expect(r.pos[11][2] > 5.2 + 1e-3, `the rules slip it (sheer ${sheer})`).toBe(sheer.length > 0);
      expect(miss(r, 0, r.end, edgeSlip(world(sheer)))).toBeLessThanOrEqual(SLACK);
    }
  });
  it("reads the rules' slip", () => {
    const src = readFileSync(new URL("../../rules/src/movement.rs", import.meta.url), "utf8");
    const rule = (name: string) => Number(new RegExp(`const ${name}: f64 = ([0-9.]+);`).exec(src)?.[1]);
    const at = edgeSlip(ledge()),
      [foot, reach, step, speed] = ["FOOT", "RADIUS", "STEP_UP", "EDGE_SLIP"].map(rule);
    // Footing reaches FOOT past a top's edge and is met within RADIUS; a top STEP_UP below the feet is footing.
    expect([at([0, 2.6, 5 + foot - 1e-9], false), at([0, 2.6, 5 + foot + 1e-6], false)]).toEqual([
      [0, 0],
      [0, speed],
    ]);
    expect([at([0, 2.6, 5 + reach - 1e-6], false), at([0, 2.6, 5 + reach + 1e-6], false)]).toEqual([[0, speed], null]);
    expect([at([0, 2.6 + step - 1e-9, 5.2], false), at([0, 2.6 + step + 1e-6, 5.2], false)]).toEqual([
      [0, speed],
      null,
    ]);
    expect(
      /fn height\(self\) -> f64 \{\s*\[1\.8, 1\.25\]/.test(src),
      "the heights a blocked slip is judged by",
    ).toBe(true);
  });
  // The worst the legs drawn with the slip taken out miss the body by, past the old drawing's worst (m/s): never above SLACK.
  const worse = (r: Run, lo: number, hi: number, slip: EdgeSlip, replay = false) =>
    miss(r, lo, hi, slip, replay) - miss(r, lo, hi, undefined, replay);
  it.each([
    ["a wall", [{ min: [-5, 0, 5.5], max: [5, 4, 5.8] }], []],
    ["a taller box", [{ min: [-5, 0, 5.5], max: [5, 3.4, 6.5] }], []],
    ["a sheer trunk", [{ min: [-0.2, 0, 5.5], max: [0.2, 2.4, 5.8] }], [1]],
  ])(
    "one standing at an edge with %s just past it, where the rules hold it, has still legs, live and in the replay",
    async (_what, more, sheer) => {
      const world: World = { ...ledge(), boxes: [...ledge().boxes, ...(more as Box[])], sheer: sheer as number[] },
        slip = edgeSlip(world);
      const r = await play(world, [0, 2.6, 5.2], () => ({ forward: 0 }), 40);
      expect(Math.abs(r.pos[r.end][2] - r.pos[5][2]), "the rules hold it there").toBeLessThan(1e-9);
      expect(edgeSlip(ledge())(r.pos[r.end], true), "over the edge").toEqual([0, 2]);
      expect(miss(r, 4, r.end, slip)).toBeLessThanOrEqual(SLACK);
      expect(miss(r, 4, r.end, slip, true)).toBeLessThanOrEqual(SLACK);
    },
  );
  it("one jumping at the very edge is drawn no worse than from its records alone, whichever tick it jumps on", async () => {
    const plainRun = await sprintOff(),
      slip = edgeSlip(ledge());
    const into = plainRun.pos.findIndex(
      (p, tick) => p && slip(p, plainRun.vel[tick][0] === 0 && plainRun.vel[tick][1] === 0)?.some((v) => v),
    );
    expect(into, "the sprint met the slip").toBeGreaterThan(10);
    for (let jump = into - 3; jump <= into + 1; jump++) {
      const r = await play(ledge(), [0, 2.6, 1], (i) => ({ forward: 1, sprint: true, jump: i === jump }), into + 20);
      expect(worse(r, 10, r.end, slip), `jumped on tick ${jump}`).toBeLessThanOrEqual(SLACK);
    }
  });
  it("one walking along the middle of a gap between two equal tops is drawn no worse than from its records alone", async () => {
    const world: World = {
      boxes: [{ min: [-5, 0, -5], max: [0, 2.6, 5] } as Box, { min: [0.4, 0, -5], max: [5, 2.6, 5] } as Box],
      floor: 0,
    };
    const slip = edgeSlip(world);
    for (const walk of [true, false]) {
      const r = await play(world, [0.2, 2.6, -4], () => ({ forward: 1, walk }), 120);
      expect(
        r.pos.filter((p) => p && Math.abs(p[0] - 0.2) > 0.01).length,
        "the rules slipped it about",
      ).toBeGreaterThan(0);
      expect(worse(r, 4, r.end, slip), walk ? "walking" : "jogging").toBeLessThanOrEqual(SLACK);
    }
  });
  describe.each([4, 8])("with %i ticks between records (lost snapshots)", (every) => {
    it.each([
      ["walk", true, false],
      ["jog", false, false],
      ["sprint", false, true],
    ])("walked off at a %s, drawn no worse than from its records alone", async (_gait, walk, sprint) => {
      const r = await play(
          ledge(),
          [0, 2.6, 1],
          () => ({ forward: 1, walk: walk as boolean, sprint: sprint as boolean }),
          200,
          0,
          every,
        ),
        off = airborne(r);
      expect(worse(r, 20, off + every * 2, edgeSlip(ledge()))).toBeLessThanOrEqual(SLACK);
    });
    it.each([
      ["backs away", -1],
      ["stops", 0],
    ])("one that %s at the edge, drawn no worse than from its records alone", async (_what, back) => {
      const off = airborne(await sprintOff()),
        slip = edgeSlip(ledge());
      const r = await play(
        ledge(),
        [0, 2.6, 1],
        (i) => (i < off - 1 ? { forward: 1, sprint: true } : { forward: back }),
        160,
        0,
        every,
      );
      expect(worse(r, 20, r.end, slip)).toBeLessThanOrEqual(SLACK);
      expect(worse(r, 20, r.end, slip, true)).toBeLessThanOrEqual(SLACK);
    });
  });
});

it("another player's reload is timed at the fitted gun's length", async () => {
  const TICK = 1 / P.TICK_RATE,
    sim = await loadSim(),
    w = WARDEN,
    def = fittedDef(sim, WEAPONS[w], 0),
    m = P.decodeServer(
      P.encodeServer({
        kind: "snapshot",
        tick: 100,
        hash: 0,
        edited: 0,
        others: [
          {
            seat: 2,
            pos: [0, 1, 0],
            yaw: 0,
            pitch: 32767,
            stance: 0,
            flags: P.FLAGS.grounded | P.FLAGS.reloading,
            weapon: w,
            health: 100,
            shots: 0,
            generation: 1,
            eye: 207,
          },
        ],
      }),
    );
  if (m.kind !== "snapshot") throw new Error("not a snapshot");
  const input = bodyInput(poseAt([recordOf(m.others[0], 100)], 100, 1)!);
  let at = -1,
    share = -1,
    t = 0;
  while (share < 1 && t < 10) {
    ({ at, share } = othersReload(at, input, TICK, (empty) => reloadLength(def, empty)));
    t += TICK;
  }
  expect(Math.abs(t - def.reload), `${t} s against ${def.reload} s`).toBeLessThanOrEqual(TICK);
});

describe("linkUntil", () => {
  const link = () => ({ send: vi.fn(), close: vi.fn(), onmessage: null, onclose: null });
  it("opens no link once the page is left, and closes one that opens after, unused", async () => {
    const quit = new AbortController(),
      l = link();
    let open = (_: typeof l) => {};
    const late = linkUntil(
      quit.signal,
      () =>
        new Promise<typeof l>((r) => {
          open = r;
        }),
    );
    quit.abort();
    open(l);
    await expect(late).rejects.toBeInstanceOf(Error);
    expect([l.close.mock.calls, l.send.mock.calls]).toEqual([[[1000]], []]);
    const never = vi.fn(async () => link());
    await expect(linkUntil(quit.signal, never)).rejects.toBeInstanceOf(Error);
    expect(never).not.toHaveBeenCalled();
    const kept = link();
    expect(await linkUntil(new AbortController().signal, async () => kept)).toBe(kept);
    expect(kept.close).not.toHaveBeenCalled();
  });
});

describe("joinUntil", () => {
  const session = () => ({ dispose: vi.fn(async () => {}) });
  it("leaves the session when the load ends, joined already or still joining", async () => {
    for (const early of [true, false]) {
      const quit = new AbortController(),
        s = session();
      let joined = (_: typeof s) => {};
      const starting = joinUntil(
        quit.signal,
        () =>
          new Promise<typeof s>((r) => {
            joined = r;
          }),
      );
      if (early) quit.abort();
      joined(s);
      expect(await starting).toBe(s);
      if (!early) {
        expect(s.dispose).not.toHaveBeenCalled();
        quit.abort();
      }
      await Promise.resolve();
      expect(s.dispose).toHaveBeenCalledTimes(1);
    }
  });
  it("joins nothing once the load has ended", () => {
    const join = vi.fn(async () => session());
    expect(joinUntil(AbortSignal.abort(), join)).toBeNull();
    expect(join).not.toHaveBeenCalled();
  });
  it("is how play joins, ended by a failed load and a lost graphics card", () => {
    const src = (f: string) => sourceText(new URL(f, import.meta.url));
    expect(src("./playMode.ts")).toContain("joinUntil(gone, () => startOnline(");
    const game = src("../game.ts");
    expect(game).toContain("say, quit.signal, {");
    expect(game).toMatch(/leavePlay = \(\) => \{ [^}]*quit\.abort\(\); play\?\.stop\(\);/);
    expect(game).toMatch(/catch\(\(err\) => \{ console\.error\(err\); leavePlay\(\);/);
    expect(game).toMatch(/tellLost\(started, [^}]*leavePlay\(\);/);
  });
});

describe("ownAlive", () => {
  it("is null with no body of one's own: the link closed, joining again, or none sent yet", () => {
    const own = (dead: number) => {
      const b = new Float64Array(400);
      b[SLOT("dead")] = dead;
      return b;
    };
    const of = (joining: boolean, state: string, b: Float64Array | null) =>
      ownAlive({ joining, client: { state, own: () => b } });
    expect([of(false, "playing", own(0)), of(false, "playing", own(1))]).toEqual([true, false]);
    expect([of(true, "playing", own(0)), of(false, "closed", own(0)), of(false, "playing", null)]).toEqual([
      null,
      null,
      null,
    ]);
  });
});

it("a living body starts afresh where it is placed and as the draw goes to or from a replay, and at no other time", () => {
  expect(cutTo({ replayed: false }, undefined, undefined, false)).toBe(false);
  expect(cutTo({ replayed: false }, 40, 40, false)).toBe(false);
  expect(cutTo({ replayed: false }, 40, 90, false), "placed").toBe(true);
  expect(cutTo({ replayed: false }, 40, 40, true), "into a replay").toBe(true);
  expect(cutTo({ replayed: true }, 40, 40, true)).toBe(false);
  expect(cutTo({ replayed: true }, 40, 40, false), "back from it").toBe(true);
});
