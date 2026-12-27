import { describe, expect, it } from "vitest";
import { TICK } from "../sim/numbers.ts";
import * as THREE from "three/webgpu";
import {
  windowProjection,
  foregroundSize,
  markerGain,
  markFootprint,
  MARK_STRETCH,
  foregroundFrame,
  projectReticle,
  fromZero,
  returned,
  roundsAt,
  stanceFlourish,
  aimMove,
} from "./infimaView.ts";
import { viewByGun, type Viewmodel } from "./viewmodel.ts";

it("a refit of the gun in hand binds it in the view already shown, neither reset nor hidden, so its aim is kept", () => {
  const did: string[] = [];
  const view = (name: string): Viewmodel => ({
    root: new THREE.Group(),
    fittings: true,
    update() {},
    equip: () => did.push(`${name} equip`),
    show: (on) => did.push(`${name} ${on ? "shown" : "hidden"}`),
    muzzle: () => new THREE.Vector3(),
    reset: () => did.push(`${name} reset`),
  });
  const views = viewByGun(view("first"), { b: view("b") });
  const equip = (file: string) => views.equip({} as Parameters<Viewmodel["equip"]>[0], file, { dot: true });
  equip("a");
  equip("a");
  expect(did).toEqual(["first equip", "first equip"]);
  did.length = 0;
  equip("b");
  equip("b");
  expect(did).toEqual(["first hidden", "b hidden", "b equip", "b equip"]);
});

const F = 1 / 30;
// Laid out as the served files are: the arms' clips from 0, the gun's and the magazine's from one source frame in.
const clip = (keys: number, from: number, name = "c") =>
  new THREE.AnimationClip(name, -1, [
    new THREE.NumberKeyframeTrack(
      "Bullet_001.position[z]",
      Array.from({ length: keys }, (_, k) => from + k * F),
      Array.from({ length: keys }, (_, k) => k),
    ),
  ]);

describe("appearance changes on a raised foreground", () => {
  it("starts at the selected size on a new view and preserves the last drawn frame on a refit", () => {
    const size = foregroundSize();
    size.reset(1.55);
    expect(size.step(1.55, 1 / 60)).toBe(1.55);
    expect(size.step(1, 1 / 60)).toBe(1.55);
    const drawn = size.step(1, 1 / 60);
    expect(drawn).toBeLessThan(1.55);
    expect(size.step(1.72, 1 / 60)).toBe(drawn);
    size.reset(1);
    expect(size.step(1, 1 / 60)).toBe(1);
  });

  it("settles in the same time at each refresh rate without exceeding the selected scale", () => {
    for (const hz of [30, 60, 120, 144]) {
      const size = foregroundSize();
      for (const target of [1.72, 1, 1.519, 1]) {
        let previous = size.step(target, 1 / hz);
        for (let i = 0; i < Math.ceil(0.14 * hz); i++) {
          const shown = size.step(target, 1 / hz);
          expect(shown).toBeGreaterThanOrEqual(Math.min(target, previous));
          expect(shown).toBeLessThanOrEqual(Math.max(target, previous));
          if (hz >= 60) expect(Math.abs(shown / previous - 1)).toBeLessThan(0.15);
          previous = shown;
        }
        expect(previous).toBe(target);
      }
    }
  });
});

describe("foreground centring", () => {
  it("loses the graphic progressively when the window moves off screen on a reload", () => {
    const radius = 0.011;
    expect(markerGain(0, true, 1)).toBe(1);
    expect(markerGain(radius * 0.775, true, 1)).toBeCloseTo(0.5, 8);
    expect(markerGain(radius, true, 1)).toBe(0);
    expect(markerGain(radius * 2, false, 1)).toBe(1);
    expect(markerGain(0, true, 0.8)).toBe(0);
  });
  it("grows a window further from the eye to the size of the nearest one, up to a limit", () => {
    expect(windowProjection(0.1)).toBe(1);
    const scale = windowProjection(0.21);
    expect(scale).toBeGreaterThan(1);
    expect(scale / 0.21).toBeCloseTo(windowProjection(0.17) / 0.17, 10);
    expect(windowProjection(8)).toBe(1.72);
  });
  it("moves both displayed points onto the centre without changing the rig or world camera", () => {
    const root = new THREE.Group(),
      socket = new THREE.Object3D(),
      camera = new THREE.PerspectiveCamera(53, 16 / 9, 0.02, 200);
    root.add(socket);
    camera.position.set(15, 3, 65);
    camera.rotation.set(0.1, -0.34, 0.8);
    camera.updateMatrixWorld();
    const pose = new THREE.Matrix4().makeRotationY(0.04).setPosition(0.01, -0.006, -0.21);
    root.matrixAutoUpdate = false;
    root.matrix
      .copy(camera.matrixWorld)
      .multiply(new THREE.Matrix4().makeScale(0.72, 0.72, 1))
      .multiply(pose);
    socket.position.set(0.02, 0.01, 0.03);
    root.updateMatrixWorld(true);
    const initial = root.matrix.clone(),
      bone = socket.matrix.clone(),
      view = camera.matrixWorld.clone();
    const centre = foregroundFrame();
    const tip = new THREE.Vector3(0.005, -0.01, -0.28);
    centre(root, camera, socket, tip, 0.72, 0);
    expect(root.matrix.equals(initial)).toBe(true);
    centre(root, camera, socket, tip, 0.72, 1);
    for (const point of [new THREE.Vector3(), tip]) {
      const p = point.clone().applyMatrix4(socket.matrixWorld).project(camera);
      expect(Math.hypot(p.x, p.y)).toBeLessThan(1e-9);
    }
    expect(socket.matrix.equals(bone)).toBe(true);
    expect(camera.matrixWorld.equals(view)).toBe(true);
  });
  it.each([0, 0.3, 1])("places a window at partial blend %s under a transformed parent", (mix) => {
    const parent = new THREE.Group(),
      root = new THREE.Group(),
      socket = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(57, 16 / 9, 0.02, 100);
    camera.position.set(13, 0.7, -23);
    camera.rotation.set(0.1, -0.5, -0.09);
    camera.updateMatrixWorld();
    parent.position.set(-2, 3, 4);
    parent.rotation.set(0.3, -0.2, 0.1);
    parent.scale.set(1.7, 0.9, 0.6);
    parent.add(root);
    root.add(socket);
    parent.updateMatrixWorld(true);
    const k = 0.82;
    root.matrixAutoUpdate = false;
    root.matrix
      .copy(parent.matrixWorld)
      .invert()
      .multiply(camera.matrixWorld)
      .multiply(new THREE.Matrix4().makeScale(k, k, 1))
      .multiply(new THREE.Matrix4().makeRotationX(0.11).setPosition(0.007, 0.008, -0.3));
    parent.updateMatrixWorld(true);
    const position = () => socket.getWorldPosition(new THREE.Vector3()).applyMatrix4(camera.matrixWorldInverse);
    const start = position(),
      before = parent.matrixWorld.clone();
    foregroundFrame()(root, camera, socket, undefined, k, mix);
    const end = position();
    expect(end.x).toBeCloseTo(start.x * (1 - mix), 8);
    expect(end.y).toBeCloseTo(start.y * (1 - mix), 8);
    expect(end.z).toBeCloseTo(start.z, 8);
    expect(parent.matrixWorld.equals(before)).toBe(true);
    if (mix === 1) {
      const axis = new THREE.Vector3(0, 0, 1)
        .transformDirection(socket.matrixWorld)
        .transformDirection(camera.matrixWorldInverse);
      expect(axis.angleTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(1e-6);
    }
  });

  it.each([30, 60, 120])(
    "preserves the last drawn correction at action boundaries and interruptions at %i Hz",
    (rate) => {
      const root = new THREE.Group(),
        camera = new THREE.PerspectiveCamera();
      root.matrixAutoUpdate = false;
      const apply = foregroundFrame();
      const next = (action: boolean, x = 0.018) => {
        root.matrix.makeTranslation(x, -0.012, -0.19);
        root.updateMatrixWorld(true);
        apply(root, camera, root, undefined, 1, 1, 1 / rate, action);
        return root.matrix.elements[12];
      };
      expect(next(false)).toBeCloseTo(0, 9);
      expect(next(true)).toBeCloseTo(0, 9);
      const moving = next(true);
      expect(moving).toBeGreaterThan(0);
      expect(moving).toBeLessThan(0.009);
      expect(next(false)).toBeCloseTo(moving, 9);
      expect(next(true)).toBeCloseTo(moving, 9);
      let last = moving;
      for (let i = 0; i < Math.ceil(0.18 * rate); i++) {
        const p = next(true);
        expect(p).toBeGreaterThanOrEqual(last - 1e-9);
        expect(p - last).toBeLessThan(0.2 / rate);
        last = p;
      }
      expect(last).toBeCloseTo(0.018, 9);
      expect(next(false)).toBeCloseTo(last, 9);
      for (let i = 0; i < Math.ceil(0.18 * rate); i++) next(false);
      expect(next(false)).toBeCloseTo(0, 9);
      expect(next(true, 0.025)).toBeCloseTo(0.007, 9);
      apply.reset();
      expect(next(true)).toBeCloseTo(0.018, 9);
    },
  );
});

describe("the gun's clips", () => {
  it("the gun's clips start where the arms' do: key k at k/30 s in both", () => {
    const arms = clip(19, 0),
      gun = fromZero(clip(20, F));
    expect(gun.tracks[0].times[0]).toBe(0);
    for (let k = 0; k < 19; k++) expect(gun.tracks[0].times[k]).toBeCloseTo(arms.tracks[0].times[k], 6);
    expect(gun.duration).toBeCloseTo(19 * F, 6);
    // Already from 0: untouched.
    expect(fromZero(clip(3, 0)).tracks[0].times[0]).toBe(0);
  });

  it("a clip whose tracks share one list of key times, as the served gun's 51 do, moves by one frame, not one a track", () => {
    const times = new Float32Array(Array.from({ length: 20 }, (_, k) => F + k * F)),
      values = Array.from({ length: 20 }, (_, k) => k);
    const tracks = ["a", "b", "c"].map((n) => {
      const t = new THREE.NumberKeyframeTrack(`${n}.position[z]`, [0], [0]);
      t.times = times;
      t.values = new Float32Array(values);
      return t;
    });
    const gun = fromZero(new THREE.AnimationClip("g", -1, tracks));
    expect(gun.tracks[2].times[0]).toBe(0);
    expect(gun.tracks[0].times[19]).toBeCloseTo(19 * F, 6);
    expect(gun.duration).toBeCloseTo(19 * F, 6);
  });

  it("the magazine shows the rounds left on a key of its own, never between two: full, one fired, half, empty", () => {
    // 15 rounds, 17 keys from 1/30 s: key n has n fired, the last two the same.
    const depletion = fromZero(clip(17, F)),
      track = depletion.tracks[0],
      value = (t: number) =>
        new THREE.LinearInterpolant(track.times, track.values, 1, new Float32Array(1)).evaluate(t)[0];
    for (const [left, fired] of [
      [15, 0],
      [14, 1],
      [7, 8],
      [0, 15],
    ]) {
      const t = roundsAt(depletion, 15, left);
      expect(t).toBeCloseTo(fired * F, 6);
      expect(value(t)).toBeCloseTo(fired, 6);
    }
    // More than a magazine holds, or fewer than none, stays on the ends.
    expect(roundsAt(depletion, 15, 20)).toBe(0);
    expect(roundsAt(depletion, 15, -3)).toBeCloseTo(16 * F, 6);
  });

  it("a crouch flourish plays only between standing and crouching, the aimed one when aimed", () => {
    expect(stanceFlourish("stand", "crouch", false)).toBe("Start");
    expect(stanceFlourish("crouch", "stand", true)).toBe("End_Aimed");
    expect(stanceFlourish("crouch", "crouch", false)).toBe("");
  });
});

describe("returned", () => {
  const s = { speed: 0, grounded: true, lowered: 0, reload: -1, stance: "stand" as const };
  it("starts still and at the hold for a body standing still", () => {
    expect(returned(s)).toEqual({ walk: 0, raise: 0, rest: 1 });
  });
  it("starts on the walk, the sprint raise and a reload under way, with nothing to ease in", () => {
    expect(returned({ ...s, speed: 2.3 }).walk).toBe(1);
    expect(returned({ ...s, speed: 6, lowered: 1 })).toEqual({ walk: 1, raise: 1, rest: 1 });
    expect(returned({ ...s, reload: 0.4 }).rest).toBe(0);
  });
  it("keeps the hold in the air", () => {
    expect(returned({ ...s, speed: 3, grounded: false }).walk).toBe(0);
  });
});

// The aim as the view is handed it: the rules' own, eased each tick at 12 a second, drawn between ticks and eased again at 40.
function aimSeen(
  hz: number,
  press: number,
  release: number,
  seconds: number,
): { t: number; ads: number; dir: number }[] {
  const out = [],
    dt = 1 / hz;
  let was = 0,
    now = 0,
    acc = 0,
    ticks = 0,
    view = 0;
  for (let f = 1; f * dt <= seconds; f++) {
    for (acc += dt; acc >= TICK; acc -= TICK) {
      ticks++;
      was = now;
      now += ((ticks * TICK > press && ticks * TICK <= release ? 1 : 0) - now) * Math.min(1, TICK * 12);
    }
    const last = view;
    view += (was + (now - was) * Math.min(1, acc / TICK) - view) * Math.min(1, dt * 40);
    out.push({ t: f * dt, ads: view, dir: aimMove(last, view, dt) });
  }
  return out;
}

describe("the aim in the view", () => {
  it("reads a press and a release as one move each, begun within two ticks, and holds still once the aim has all but arrived", () => {
    for (const hz of [60, 144, 250]) {
      const rows = aimSeen(hz, 1, 2, 20),
        up = rows.filter((r) => r.dir > 0),
        down = rows.filter((r) => r.dir < 0);
      expect(up[0].t - 1, `${hz}: press seen`).toBeLessThan(2 * TICK + 1 / hz);
      expect(down[0].t - 2, `${hz}: release seen`).toBeLessThan(2 * TICK + 1 / hz);
      // One run of frames each way: never a turn back part-way.
      expect(up.every((r) => r.t > 1 && r.t < 2) && down.every((r) => r.t > 2), `${hz}: one move each`).toBe(true);
      // The eased value still falls for seconds (11 s at 60 a second); the move is over well inside one.
      expect(rows[rows.length - 1].ads, `${hz}: still creeping`).toBeGreaterThan(0);
      expect(up[up.length - 1].t - 1, `${hz}: press over`).toBeLessThan(0.7);
      expect(down[down.length - 1].t - 2, `${hz}: release over`).toBeLessThan(0.7);
      expect(rows.find((r) => r.t > 1.7 && r.t < 2)!.ads, `${hz}: aimed by then`).toBeGreaterThan(0.99);
    }
  });

  it("a frame of no time is no move", () => {
    expect([aimMove(0, 1, 0), aimMove(0.2, 0.5, 1 / 60), aimMove(0.5, 0.2, 1 / 60), aimMove(0.5, 0.5, 1 / 60)]).toEqual(
      [0, 1, -1, 0],
    );
  });
});

it("centres an aimed marker in the current frame while its animated parent translates and rolls", () => {
  const point = new THREE.Vector3();
  for (const dx of [0.003, -0.005, 0.002]) {
    const matrix = new THREE.Matrix4()
      .makeRotationFromEuler(new THREE.Euler(0.15, -0.4, 0.4))
      .setPosition(dx, 0.004, -0.2);
    projectReticle(matrix, point, 1);
    const camera = point.clone().applyMatrix4(matrix);
    expect(camera.x).toBeCloseTo(0, 10);
    expect(camera.y).toBeCloseTo(0, 10);
    expect(point.z).toBe(0);
  }
  expect(projectReticle(new THREE.Matrix4().makeTranslation(1, 0, 0), point, 1).length()).toBeCloseTo(0.014);
  expect(projectReticle(new THREE.Matrix4(), point, 0).length()).toBe(0);
  expect(projectReticle(new THREE.Matrix4().makeRotationX(Math.PI / 2), point, 1).length()).toBe(0);
});

describe("the fitted mark on screen", () => {
  // The mark's quad, scaled by markFootprint, as screen extents across and up per unit of focal length.
  const onScreen = (pitch: number, yaw: number) => {
    const plane = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0, -0.3),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")),
      new THREE.Vector3(1, 1, 1),
    );
    const [sx, sy] = markFootprint(plane, new THREE.Vector3(), 2, 1);
    const axis = (x: number, y: number) => {
      const v = new THREE.Vector3(x, y, 0).transformDirection(plane).multiplyScalar(Math.hypot(x, y));
      return Math.hypot(v.x, v.y) / 0.3;
    };
    return [axis(sx, 0), axis(0, sy)];
  };
  const deg = Math.PI / 180,
    [w0, h0] = onScreen(0, 0);
  it("keeps one round size with the sight square on, pitched 60 degrees and turned 60", () => {
    expect(w0).toBeCloseTo(h0, 9);
    for (const [p, y] of [
      [60, 0],
      [-60, 0],
      [0, 60],
      [0, -60],
    ]) {
      const [w, h] = onScreen(p * deg, y * deg);
      expect([w / w0, h / h0], `${p} ${y}`).toEqual([expect.closeTo(1, 9), expect.closeTo(1, 9)]);
    }
  });
  it("at 80 degrees stretches the tilted axis no more than MARK_STRETCH and leaves the other as it was", () => {
    const [w, h] = onScreen(80 * deg, 0),
      [w2, h2] = onScreen(0, 80 * deg);
    expect([w / w0, h / h0]).toEqual([expect.closeTo(1, 9), expect.closeTo(Math.cos(80 * deg) * MARK_STRETCH, 9)]);
    expect([w2 / w0, h2 / h0]).toEqual([expect.closeTo(Math.cos(80 * deg) * MARK_STRETCH, 9), expect.closeTo(1, 9)]);
  });
});
