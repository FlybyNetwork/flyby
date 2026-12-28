// The support hand on the grip (bindSupport) as play drives it, on the player's own body (fittedSupport) and on other
// players' (sceneBodies).
import { loadSim } from "../../rules/js/sim-wasm.ts";
import * as THREE from "three/webgpu";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EYE } from "../sim/numbers.ts";
import { FLAGS } from "../net/protocol.ts";
import type { Pose } from "../net/view.ts";
import type { Fit, Sockets } from "./armoury.ts";
import type { SupportArt } from "./armourySupport.ts";
import { Locomotion } from "../anim/locomotion.ts";
import { ArmContinuity } from "../anim/armContinuity.ts";

const log: string[] = [];
const bindSupport = vi.hoisted(() => vi.fn());
vi.mock("./armouryBraced.ts", () => ({ bindSupport }));
const { fittedSupport, othersDrawn, othersFits } = await import("./fittedSupport.ts");
const { sceneBodies } = await import("./onlinePlay.ts");

let binds = 0;
const applied: { reload: number; empty: boolean; weight: number }[] = [];
beforeEach(() => {
  log.length = 0;
  applied.length = 0;
  binds = 0;
  bindSupport.mockReset();
  bindSupport.mockImplementation((_root, _sockets, option: SupportArt) => {
    const n = ++binds;
    log.push(`bind${n} ${(option as unknown as { id: string }).id}`);
    return {
      restore: () => log.push(`restore${n}`),
      reset: () => log.push(`reset${n}`),
      release: () => log.push(`release${n}`),
      apply: (_dt: number, reload: number, empty: boolean, weight: number) => {
        log.push(`apply${n}`);
        applied.push({ reload, empty, weight });
      },
    };
  });
});

const sockets = (): Sockets => ({ muzzle: new THREE.Object3D(), aim: new THREE.Object3D(), fore: null, mags: [] });
const grip = (id = "vertical"): Fit => ({ dot: false, layers: { support: { id } as unknown as SupportArt } });
const BARE: Fit = { dot: false };

describe("the player's own support hand", () => {
  it("binds on equip with a grip, anew for each, and not without one", () => {
    const own = fittedSupport(new THREE.Object3D());
    own.bind(sockets(), BARE);
    own.apply(1 / 60, -1, false, 1);
    expect(log).toEqual([]);
    own.bind(sockets(), grip());
    own.bind(sockets(), grip("angled"));
    expect(log).toEqual(["bind1 vertical", "release1", "bind2 angled"]);
  });

  it("releases before a gun or fit change and on letting go, and resets on a respawn", () => {
    const own = fittedSupport(new THREE.Object3D());
    own.bind(sockets(), grip());
    own.bind(sockets(), BARE);
    own.bind(sockets(), grip());
    own.reset();
    own.release();
    own.restore();
    own.apply(1 / 60, -1, false, 1);
    expect(log).toEqual(["bind1 vertical", "release1", "bind2 vertical", "reset2", "release2"]);
  });

  it("keeps the magazine empty or not as it was when the reload began, through to its end", () => {
    const own = fittedSupport(new THREE.Object3D());
    own.bind(sockets(), grip());
    for (const [reload, empty] of [
      [-1, true],
      [0, true],
      [0.5, false],
      [1, false],
      [-1, false],
      [0, false],
      [0.5, true],
    ] as const) {
      own.restore();
      own.apply(1 / 60, reload, empty, 1);
    }
    expect(applied.map((a) => a.empty)).toEqual([true, true, true, true, false, false, false]);
    expect(applied.map((a) => a.reload)).toEqual([-1, 0, 0.5, 1, -1, 0, 0.5]);
  });

  it("a reload begun straight after another takes the magazine's state again", () => {
    const own = fittedSupport(new THREE.Object3D());
    own.bind(sockets(), grip());
    for (const [reload, empty] of [
      [0, true],
      [0.5, false],
      [1, false],
      [0, false],
      [0.5, true],
    ] as const) {
      own.restore();
      own.apply(1 / 60, reload, empty, 1);
    }
    expect(applied.map((a) => a.empty)).toEqual([true, true, true, false, false]);
  });

  it("parked out of the scene, binds the same gun again when drawn", () => {
    const own = fittedSupport(new THREE.Object3D());
    own.unpark();
    own.bind(sockets(), grip());
    own.park();
    own.park();
    own.unpark();
    own.unpark();
    expect(log).toEqual(["bind1 vertical", "release1", "bind2 vertical"]);
  });
});

describe("another player's prepared fit", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("a failed load is asked again after a pause, one page error for the run, and the bodies waiting are armed when it lands", async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((f) => {
      try {
        f();
      } catch (e) {
        errors.push(e);
      }
    });
    const prepare = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(grip());
    const fits = othersFits(prepare, (id, f) => (f ? [`${id}-grip`] : null)),
      again = vi.fn();
    expect(fits("warden", 0, again)).toBeUndefined();
    expect(fits("warden", 4, again)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect([prepare.mock.calls.length, errors.length, again.mock.calls.length]).toEqual([1, 1, 0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect([prepare.mock.calls.length, errors.length]).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(1000);
    expect([prepare.mock.calls.length, errors.length, again.mock.calls.length]).toEqual([3, 1, 1]);
    expect(fits("warden", 4, again)).toEqual(grip());
  });
});

describe("another player's support hand", () => {
  const KIT = 1 << 16,
    WITH_GRIP = 0,
    NO_GRIP = 1;
  // Weapon 0 carries a grip when its kit says so; `loading` holds the fit back as a prepare still under way.
  let loading = false,
    again: (() => void) | null = null,
    arms = 0;
  const arm = (root: THREE.Object3D, w: number, fit: number, rearm: () => void) => {
    arms++;
    const gun = new THREE.Group(),
      muzzle = new THREE.Object3D();
    gun.add(muzzle);
    root.add(gun);
    again = rearm;
    const s = sockets();
    return {
      gun,
      muzzle,
      hold: "rifle" as const,
      fore: null,
      reload: null,
      reloadTime: () => 1,
      support: w === WITH_GRIP && fit & KIT && !loading ? { sockets: s, fit: grip() } : undefined,
    };
  };
  // A body of a few bones with no clips: what is watched is the order things are done in, not the pose.
  const actor = () => {
    const root = new THREE.Group();
    let at: THREE.Object3D = root;
    for (const name of ["pelvis", "spine_03", "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l"]) {
      const bone = Object.assign(new THREE.Bone(), { name });
      at.add(bone);
      at = bone;
    }
    return root;
  };
  const make = async () =>
    sceneBodies(
      new THREE.Scene(),
      actor(),
      new Map(),
      await loadSim(),
      arm,
      () => {},
      [],
      () => 0,
    );
  const alive: Pose = {
    pos: [0, 0, 0],
    vel: [0, 0, 0],
    yaw: 0,
    pitch: 0,
    stance: 0,
    flags: FLAGS.grounded,
    weapon: WITH_GRIP,
    fit: KIT,
    shots: 0,
    lean: 0,
    eye: EYE.stand,
    swim: 0,
    swimPitch: 0,
    climb: null,
  };
  const spies: { mockRestore(): void }[] = [];
  beforeEach(() => {
    loading = false;
    for (const [proto, name] of [
      [Locomotion.prototype, "update"],
      [Locomotion.prototype, "support"],
      [ArmContinuity.prototype, "apply"],
    ] as const) {
      const target = proto as unknown as Record<string, (...a: unknown[]) => unknown>,
        was = target[name];
      spies.push(
        vi.spyOn(target, name).mockImplementation(function (this: unknown, ...a: unknown[]) {
          log.push(name);
          return was.apply(this, a);
        }),
      );
    }
  });
  afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore();
  });

  it("joins with a grip: bound once shown, restored before each update and applied straight after its support pass", async () => {
    const b = (await make())(3);
    b.pose(1 / 60, alive);
    b.pose(1 / 60, alive);
    expect(log).toEqual([
      "bind1 vertical",
      "update",
      "support",
      "apply1",
      "apply",
      "restore1",
      "update",
      "support",
      "apply1",
      "apply",
    ]);
    expect(applied.every((a) => a.reload === -1 && !a.empty)).toBe(true);
  });

  it("a body with no grip binds nothing; a fit still loading binds when it is ready", async () => {
    const b = (await make())(4);
    b.pose(1 / 60, { ...alive, weapon: NO_GRIP });
    b.pose(1 / 60, { ...alive, fit: 0 });
    loading = true;
    b.pose(1 / 60, alive);
    expect(log.filter((l) => l.startsWith("bind"))).toEqual([]);
    loading = false;
    again!();
    b.pose(1 / 60, alive);
    expect(log.filter((l) => /^(bind|release)/.test(l))).toEqual(["bind1 vertical"]);
  });

  it("releases on a fit change, a gun change and leaving; parks while hidden and binds again when drawn", async () => {
    const b = (await make())(5);
    b.pose(1 / 60, alive);
    b.pose(1 / 60, { ...alive, fit: KIT | 1 });
    b.pose(1 / 60, { ...alive, weapon: NO_GRIP });
    b.pose(1 / 60, alive);
    b.hide!(alive);
    b.pose(1 / 60, alive);
    b.remove();
    expect(log.filter((l) => /^(bind|release)/.test(l))).toEqual([
      "bind1 vertical",
      "release1",
      "bind2 vertical",
      "release2",
      "bind3 vertical",
      "release3",
      "bind4 vertical",
      "release4",
    ]);
  });

  it("a reload passes its share and the record's empty flag; a next life resets", async () => {
    const b = (await make())(6);
    b.pose(1 / 60, alive);
    b.pose(1 / 60, { ...alive, flags: FLAGS.grounded | FLAGS.reloading | FLAGS.empty });
    b.pose(1 / 60, { ...alive, flags: FLAGS.grounded | FLAGS.dead });
    b.pose(1 / 60, alive);
    expect(applied[1].reload).toBeGreaterThan(0);
    expect(applied[1].empty).toBe(true);
    expect(log).toContain("reset1");
  });

  it("a fit that lands mid-reload arms the body once the reload ends, and only for the gun it loaded for", async () => {
    const b = (await make())(7),
      reloading = { ...alive, flags: FLAGS.grounded | FLAGS.reloading };
    loading = true;
    b.pose(1 / 60, alive);
    b.pose(1 / 60, reloading);
    loading = false;
    again!();
    arms = 0;
    b.pose(1 / 60, reloading);
    expect([arms, log.filter((l) => l.startsWith("bind"))]).toEqual([0, []]);
    b.pose(1 / 60, alive);
    expect([arms, log.filter((l) => l.startsWith("bind"))]).toEqual([1, ["bind1 vertical"]]);
    loading = true;
    b.pose(1 / 60, { ...alive, fit: KIT | 1 });
    const old = again!;
    b.pose(1 / 60, { ...alive, weapon: NO_GRIP });
    arms = 0;
    old();
    b.pose(1 / 60, { ...alive, weapon: NO_GRIP });
    expect(arms).toBe(0);
  });

  it("a bind that throws is tried again on the next frame, one page error for the body and fit", async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((f) => {
      try {
        f();
      } catch (e) {
        errors.push(e);
      }
    });
    bindSupport
      .mockImplementationOnce(() => {
        throw new Error("no grip bone");
      })
      .mockImplementationOnce(() => {
        throw new Error("no grip bone");
      });
    const b = (await make())(8);
    b.pose(1 / 60, alive);
    b.pose(1 / 60, alive);
    b.pose(1 / 60, alive);
    spy.mockRestore();
    expect([errors.length, log.filter((l) => l.startsWith("bind"))]).toEqual([1, ["bind1 vertical"]]);
  });
});

describe("another player's gun while its fit loads", () => {
  it("is drawn with the red dot alone, or as the plain gun without one", () => {
    expect(othersDrawn(0, undefined)).toBeNull();
    expect(othersDrawn(2, undefined)).toEqual({ dot: true });
    expect(othersDrawn(2, grip())).toEqual(grip());
  });
});
