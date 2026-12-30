import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as THREE from "three/webgpu";
import { cameraPosition, cameraProjectionMatrixInverse, positionLocal, positionView } from "three/tsl";
import { loadSim, type SimExports } from "../../rules/js/sim-wasm.ts";
import { weaponById } from "../sim/weapons.ts";
import { CASES, type CasePort } from "./spentCase.ts";
import type { Box, World } from "../sim/types.ts";
import { random } from "../core/random.ts";
import { TEST_HILLS, terrainHeight, terrainSlope, type TerrainSpec } from "../sim/terrain.ts";
import { SEA } from "../sim/island.ts";
import type { Sfx } from "../audio/sfx.ts";
import {
  blocked,
  boxStep,
  createRange,
  DENT,
  HOLE_LOOK,
  HOLE_ROWS,
  markOf,
  OWN,
  passedMask,
  UNMARKED,
  type Range,
} from "./range.ts";
import { MATERIALS } from "../sim/material.ts";
import { streamWater } from "../world/surface.ts";
import { FAR, heldScale } from "../render/engine.ts";
import { runNode } from "../render/runNode.fixture.ts";

// Some cases step thousands of frames: a busy machine needs more than the usual five seconds.
vi.setConfig({ testTimeout: 60_000 });

// The range on its own wasm, without a browser: the page furniture is a stub that keeps what is written to it.
type El = {
  style: Record<string, string>;
  textContent: string;
  innerHTML: string;
  append: (e: El) => void;
  remove: () => void;
  querySelector: (s: string) => El;
};
const said: string[] = [],
  made: El[] = [],
  found = new Map<string, El>();
const el = (): El => {
  const e: El = {
    style: {},
    textContent: "",
    innerHTML: "",
    append: (c) => {
      said.push(c.textContent);
    },
    remove: () => {},
    querySelector: (s) => found.get(s) ?? found.set(s, el()).get(s)!,
  };
  made.push(e);
  return e;
};
Object.assign(globalThis, {
  document: { createElement: el, body: { append: () => {} } },
  innerWidth: 1280,
  innerHeight: 720,
});

// A box drawn `w` by `h` by `d` round (x, y, z), for setup's `drawn`.
const shape = (w: number, h: number, d: number, x: number, y: number, z: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
  m.position.set(x, y, z);
  return m;
};
// `drawn`: what the world draws there, the surfaces a hole is laid on.
function setup(sim: SimExports, world: World = { floor: 0, boxes: [] }, drawn: THREE.Mesh[] = []) {
  const heard = { thud: 0, impact: [] as number[], confirmed: [] as string[] };
  const sfx = {
    confirmed: (k: string) => {
      heard.confirmed.push(k);
    },
    shot: () => {},
    thud: () => {
      heard.thud++;
    },
    impact: (m: number) => {
      heard.impact.push(m);
    },
  } as unknown as Sfx;
  said.length = 0;
  made.length = 0;
  found.clear();
  const scene = new THREE.Scene();
  for (const m of drawn) {
    m.userData.fixed = true;
    scene.add(m);
  }
  scene.updateMatrixWorld(true);
  const range = createRange(scene, world, sfx, sim, new THREE.Texture(), new THREE.Texture(), new THREE.Texture());
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const shoot = (from: THREE.Vector3, def = weaponById("warden")) => range.fire(from, v(0, 0, -1), from, def);
  return { range, heard, shoot, v, scene };
}
const TICK = 1 / 64;

describe("bullet-hole marks", () => {
  it("gives every surface a bullet marks a row of the hole atlas, brick and steel their own", () => {
    const marked = MATERIALS.filter((_, i) => !UNMARKED.includes(i));
    expect(marked.length).toBeGreaterThan(5);
    for (const m of marked) expect(HOLE_LOOK[MATERIALS.indexOf(m)], m).toBeLessThan(HOLE_ROWS);
    expect(
      Object.fromEntries(
        (["concrete", "brick", "wood", "sheet_metal", "plate_metal", "earth"] as const).map((m) => [
          m,
          HOLE_LOOK[MATERIALS.indexOf(m)],
        ]),
      ),
    ).toEqual({ concrete: 0, brick: 4, wood: 1, sheet_metal: 2, plate_metal: 2, earth: 3 });
  });

  it("leaves no two marks alike among ten rounds a few centimetres apart, and the same mark for the same place", () => {
    const kept: { variant: number; turn: number }[] = [];
    for (let i = 0; i < 10; i++) {
      const at = new THREE.Vector3(0.025 * (i % 4), 1.2 + 0.025 * Math.floor(i / 4), 3.1),
        m = markOf(at, kept, { seed: 0, variant: 0, turn: 0 });
      for (const k of kept) {
        const d = Math.abs(k.turn - m.turn) % (2 * Math.PI);
        expect(k.variant !== m.variant || Math.min(d, 2 * Math.PI - d) >= 0.6, `round ${i}`).toBe(true);
      }
      expect(markOf(at, kept, { seed: 0, variant: 0, turn: 0 })).toEqual(m);
      kept.push({ variant: m.variant, turn: m.turn });
    }
    expect(new Set(kept.map((k) => k.variant)).size).toBe(4);
  });

  it("leaves no two glancing marks alike among eight a few centimetres apart: each variant both ways along the path", () => {
    const kept: { variant: number; turn: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const m = markOf(new THREE.Vector3(0.025 * i, 1.2, 3.1), kept, { seed: 0, variant: 0, turn: 0 }, true);
      expect([0, Math.PI], `round ${i}`).toContain(m.turn);
      expect(
        kept.some((k) => k.variant === m.variant && k.turn === m.turn),
        `round ${i}`,
      ).toBe(false);
      kept.push({ variant: m.variant, turn: m.turn });
    }
  });
});

describe("the range on the wasm", () => {
  it("draws every strike particle in one instanced draw from a fixed pool: a full magazine on a wall and blood off a body add no object and grow no pool", async () => {
    const scene = new THREE.Scene(),
      range = createRange(
        scene,
        { floor: 0, boxes: [{ min: [10, 0, -8], max: [30, 4, -7.6], mat: "brick" }] },
        { confirmed: () => {}, shot: () => {}, thud: () => {}, impact: () => {} } as unknown as Sfx,
        await loadSim(),
        new THREE.Texture(),
        new THREE.Texture(),
        new THREE.Texture(),
      );
    const draws = range.parts().draws,
      objects = scene.children.length,
      pool = range.parts().pool;
    expect([draws.isInstancedMesh, draws.count, draws.visible]).toEqual([true, pool, true]);
    // The first frames over: put away until something is thrown.
    const camera = new THREE.PerspectiveCamera();
    for (let f = 0; f < 5; f++) range.update(TICK, camera);
    expect(draws.visible).toBe(false);
    range.bleed(new THREE.Vector3(-2.2, 1.3, -5), new THREE.Vector3(0, 0, -1), 30);
    expect(range.parts().length).toBeGreaterThan(0);
    expect(range.parts().every((p) => p.what === "blood")).toBe(true);
    // The splash on the ground takes the sky's light, as the ground does: three gives a Lambert material none, and it is black in shade.
    expect(
      scene.children
        .filter((o) => o.name === "blood")
        .every(
          (o) => (o as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.isMeshStandardMaterial,
        ),
    ).toBe(true);
    // Thirty rounds into the wall at the warden's rate: dust only, the pool and the scene as they were.
    for (let i = 0; i < 30; i++) {
      const from = new THREE.Vector3(12 + i * 0.3, 1.5, -2);
      range.fire(from, new THREE.Vector3(0, 0, -1), from, weaponById("warden"));
      for (let t = 0; t < 6; t++) {
        range.tick(TICK);
        range.update(TICK, camera);
      }
    }
    expect(range.parts().some((p) => p.what === "dust")).toBe(true);
    expect([scene.children.length, range.parts().pool, draws.count, draws.visible]).toEqual([
      objects,
      pool,
      pool,
      true,
    ]);
  });

  it("passes the moment of the tick that struck to the strike's sound, so it is placed after its shot", async () => {
    const sim = await loadSim(),
      v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z),
      wall = { min: [-50, 0, -40.1], max: [50, 5, -40] };
    const sims: (number | undefined)[] = [];
    const sfx = {
      shot() {},
      impact: (_m: number, _w: unknown, t?: number) => {
        sims.push(t);
      },
    } as unknown as Sfx;
    const range = createRange(
        new THREE.Scene(),
        { floor: -10, boxes: [wall] } as unknown as World,
        sfx,
        sim,
        new THREE.Texture(),
        new THREE.Texture(),
        new THREE.Texture(),
      ),
      from = v(0, 1.5, 0);
    range.fire(from, v(0, 0, -1), from, weaponById("warden"));
    let struck = -1;
    for (let t = 0; t < 64 && struck < 0; t++) {
      range.tick(TICK, (t + 7) * TICK);
      if (sims.length) struck = t;
    }
    expect(sims).toEqual([(struck + 7) * TICK]);
  });

  it("passes no moment for another shooter's strike, or a replayed one: heard after its distance from now alone", async () => {
    const sim = await loadSim(),
      v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z),
      wall = { min: [-50, 0, -40.1], max: [50, 5, -40] };
    for (const [who, marks] of [
      ["seat1", true],
      ["own", false],
    ] as const) {
      const sims: (number | undefined)[] = [];
      const sfx = {
        confirmed() {},
        shot() {},
        ping() {},
        thud() {},
        impact: (_m: number, _w: unknown, t?: number) => {
          sims.push(t);
        },
      } as unknown as Sfx;
      const range = createRange(
        new THREE.Scene(),
        { floor: -10, boxes: [wall] } as unknown as World,
        sfx,
        sim,
        new THREE.Texture(),
        new THREE.Texture(),
        new THREE.Texture(),
      );
      range.fire(v(0, 1.5, 0), v(0, 0, -1), v(0, 1.5, 0), weaponById("warden"), who, null, undefined, 0, marks);
      for (let t = 0; t < 64 && !sims.length; t++) range.tick(TICK, (t + 7) * TICK);
      expect(sims, who).toEqual([undefined]);
    }
  });

  it("300 shots over time, three a tick, through a 256-slot ring: every one strikes", async () => {
    const { range, heard, shoot, v } = setup(await loadSim(), {
      floor: 0,
      boxes: [{ min: [-5, 0, -125], max: [5, 4, -119], mat: "concrete" }],
    });
    for (let t = 0; t < 100; t++) {
      for (let k = 0; k < 3; k++) shoot(v(-1.1, 1.3, -50));
      range.tick(TICK);
    }
    for (let t = 0; t < 64; t++) range.tick(TICK);
    expect(heard.impact).toHaveLength(300);
  });

  it("a hit the server confirms plays one thud and the confirmation over it", async () => {
    const { range, heard } = setup(await loadSim());
    range.marked(false, "head");
    range.marked(true, null);
    expect([heard.thud, heard.confirmed]).toEqual([2, ["head"]]);
  });

  it("a round stopped by the cover of a player just back shows its own mark: no hit marker, no hit sound, and none over a hit", async () => {
    const { range, heard } = setup(await loadSim()),
      camera = new THREE.PerspectiveCamera(),
      up = (id: string) => Number(found.get(id)?.style.opacity ?? 0);
    range.blocked();
    range.update(TICK, camera, 1);
    expect([up("#hf-block"), up("#hf-mark"), heard.thud], "shown through the sights").toEqual([1, 0, 0]);
    range.marked(false);
    range.update(TICK, camera);
    expect([up("#hf-block"), up("#hf-mark")], "a hit takes its place").toEqual([0, 1]);
    for (let t = 0; t < 0.5; t += TICK) range.update(TICK, camera);
    expect([up("#hf-block"), up("#hf-mark")]).toEqual([0, 0]);
  });

  it("a hit marker or a stopped round's mark still up when the view cuts to a replay is gone in that frame", async () => {
    const { range } = setup(await loadSim()),
      camera = new THREE.PerspectiveCamera(),
      up = () => ["#hf-mark", "#hf-block"].map((id) => Number(found.get(id)?.style.opacity ?? 0));
    for (const [show, shown] of [
      [() => range.marked(true), [1, 0]],
      [() => range.blocked(), [0, 1]],
    ] as const) {
      show();
      range.update(TICK, camera);
      expect(up()).toEqual(shown);
      range.clearStreaks();
      range.update(TICK, camera);
      expect(up()).toEqual([0, 0]);
    }
  });

  it("a hit while fully aimed shows the hit marker; the aim fades only the crosshair's lines, which do not hold the marker", async () => {
    const { range, heard } = setup(await loadSim()),
      camera = new THREE.PerspectiveCamera();
    range.marked(false);
    expect(heard.thud).toBe(1);
    range.update(TICK, camera, 1);
    expect(found.get("#hf-lines")!.style.opacity).toBe("0");
    expect(found.get("#hf-mark")!.style.opacity).toBe("1");
    const page = made.find((e) => e.innerHTML.includes("hf-mark"))!.innerHTML,
      lines = /<span id="hf-lines"[\s\S]*?<\/span>/.exec(page);
    expect(lines?.[0]).not.toContain("hf-mark");
    expect(found.get("#hf-cross")?.style.opacity).toBeUndefined();
  });

  // A wall of `mat` 6 m ahead, `shots` rounds fired into it at once, ticked until they strike.
  // `shown`: the wall drawn as well, so its holes have a surface to lie on.
  async function struck(mat: Box["mat"], shots = 1, shown = false) {
    const wall = shown ? [shape(40, 6, 0.4, 0, 3, -8.2)] : [];
    const sim = await loadSim(),
      { range, v } = setup(sim, { floor: 0, boxes: [{ min: [-20, 0, -8.4], max: [20, 6, -8], mat }] }, wall);
    const camera = new THREE.PerspectiveCamera();
    for (let f = 0; f < 5; f++) range.update(TICK, camera);
    for (let k = 0; k < shots; k++)
      range.fire(v((k % 9) * 0.05, 1.5, -2), v(0, 0, -1), v(0, 1.5, -2), weaponById("warden"));
    for (let t = 0; t < 32 && range.parts().length === 0; t++) range.tick(TICK);
    const draws = range.parts().draws,
      m = new THREE.Matrix4();
    const drawn = () => {
      let n = 0;
      for (let i = 0; i < draws.count; i++)
        if (m.fromArray(draws.instanceMatrix.array, i * 16).getMaxScaleOnAxis() > 0) n++;
      return n;
    };
    return { range, camera, draws, drawn };
  }
  it("throws by surface: sparks off steel and none off brick, wood or earth, each its own count and dust colour", async () => {
    const seen: Record<string, [number, number, number[]]> = {};
    for (const mat of ["plate_metal", "brick", "wood", "earth"] as const) {
      const { range, draws } = await struck(mat),
        ps = range.parts();
      seen[mat] = [
        ps.filter((p) => p.what === "spark").length,
        ps.filter((p) => p.what === "dust").length,
        Array.from(draws.instanceColor!.array.slice(0, 3)),
      ];
    }
    expect(
      Object.values(seen).map(([sparks, dust]) => [sparks === 2 || sparks === 3 ? "two or three" : sparks, dust]),
    ).toEqual([
      ["two or three", 1],
      [0, 10],
      [0, 12],
      [0, 9],
    ]);
    const colours = new Set(Object.values(seen).map(([, , c]) => c.map((x) => x.toFixed(3)).join()));
    expect(colours.size).toBe(4);
  });
  it("holes plate steel as metal", async () => {
    const { range } = await struck("plate_metal", 1, true);
    expect(range.holes().length).toBeGreaterThan(0);
    expect(range.holes().every((h) => h.look === HOLE_LOOK[MATERIALS.indexOf("sheet_metal")] || h.look === DENT)).toBe(
      true,
    );
  });
  it("leaves no hole on a struck box with nothing drawn near, but still throws its sparks and dust; hidden earth, which the hills draw, is marked", async () => {
    const seen: Record<string, [number, number | string, number]> = {};
    for (const mat of ["plate_metal", "brick", "earth"] as const) {
      const { range } = await struck(mat),
        ps = range.parts(),
        sparks = ps.filter((p) => p.what === "spark").length;
      seen[mat] = [
        range.holes().length,
        sparks === 2 || sparks === 3 ? "two or three" : sparks,
        ps.filter((p) => p.what === "dust").length,
      ];
    }
    expect(seen).toEqual({ plate_metal: [0, "two or three", 1], brick: [0, 0, 10], earth: [1, 0, 9] });
  });
  it("draws every spark at 20 frames a second: each fresh particle is drawn once, however long its first frame", async () => {
    const { range, camera, drawn } = await struck("plate_metal");
    const sparks = () => range.parts().filter((p) => p.what === "spark").length;
    const thrown = sparks(),
      all = range.parts().length;
    expect(thrown).toBeGreaterThan(0);
    range.update(0.05, camera);
    expect([sparks(), drawn()]).toEqual([thrown, all]);
    for (let f = 0; f < 2; f++) range.update(0.05, camera);
    expect(sparks()).toBe(0);
  });
  // Shapes in range.ts's particle shader.
  const FLAKE = 9,
    SOOT = 10;
  // Each spark as the material draws it: its tail, head and width, m.
  const streaks = (range: Range, camera: THREE.PerspectiveCamera, shape = 2, spent = false) => {
    const draws = range.parts().draws,
      m = new THREE.Matrix4(),
      corner = new THREE.Vector3(),
      look = draws.geometry.getAttribute("partLook"),
      origin = draws.geometry.getAttribute("partOrigin");
    const node = (draws.material as THREE.MeshBasicNodeMaterial).positionNode as THREE.Node,
      out: { tail: THREE.Vector3; head: THREE.Vector3; long: number; wide: number }[] = [];
    for (let i = 0; i < draws.count; i++) {
      m.fromArray(draws.instanceMatrix.array, i * 16);
      if ((m.getMaxScaleOnAxis() === 0) !== spent || (!spent && Math.floor(look.getY(i)) !== shape)) continue;
      const nodes = new Map<unknown, number[] | THREE.Matrix4>([[cameraPosition, camera.position.toArray()]]);
      node.traverse((n) => {
        const { value } = n as unknown as { value?: unknown };
        if (value === look)
          nodes.set(
            n,
            [0, 1, 2, 3].map((k) => look.getComponent(i, k)),
          );
        if (value === origin)
          nodes.set(
            n,
            [0, 1, 2].map((k) => origin.getComponent(i, k)),
          );
      });
      const [a, b, c, d] = [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
      ].map(([u, w]) => {
        nodes.set(
          positionLocal,
          corner
            .set(u - 0.5, w - 0.5, 0)
            .applyMatrix4(m)
            .toArray(),
        );
        return new THREE.Vector3().fromArray(runNode(node, { uv: [u, w], nodes }) as number[]);
      });
      const tail = a.clone().lerp(b, 0.5),
        head = c.clone().lerp(d, 0.5);
      out.push({ tail, head, long: tail.distanceTo(head), wide: a.distanceTo(b) });
    }
    return out;
  };
  // Struck once and drawn for one frame by an eye `away` off the face, square to it.
  const sparked = async (away: number, fov = 73, dt = 1 / 60) => {
    const s = await struck("plate_metal"),
      from = s.range
        .parts()
        .find((p) => p.what === "spark")!
        .at.clone();
    s.camera.fov = fov;
    s.camera.aspect = 16 / 9;
    s.camera.updateProjectionMatrix();
    s.camera.position.set(from.x, from.y, from.z + away);
    s.camera.lookAt(from);
    s.camera.updateMatrixWorld();
    s.range.update(dt, s.camera);
    return {
      ...s,
      from,
      tall: (p: THREE.Vector3) => s.camera.position.distanceTo(p) * 2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2),
    };
  };
  it("draws a spark's first frame at 20 frames a second from where it struck, as the eye sees it, not clear of it", async () => {
    const { range, camera } = await struck("plate_metal");
    const from = range
      .parts()
      .find((p) => p.what === "spark")!
      .at.clone();
    // From the side, where a spark's flight off the face is seen across the screen.
    camera.position.set(from.x + 5, from.y, from.z + 2);
    camera.lookAt(from);
    camera.updateMatrixWorld();
    range.update(0.05, camera);
    const seen = (p: THREE.Vector3) => {
        const q = p.clone().project(camera);
        return new THREE.Vector2(q.x, q.y);
      },
      hit = seen(from),
      drawn = streaks(range, camera);
    expect(drawn).toHaveLength(range.parts().filter((p) => p.what === "spark").length);
    for (const s of drawn) {
      const tail = seen(s.tail),
        run = seen(s.head).sub(tail),
        along = THREE.MathUtils.clamp(hit.clone().sub(tail).dot(run) / run.lengthSq(), 0, 1);
      expect(tail.clone().addScaledVector(run, along).distanceTo(hit) / run.length()).toBeLessThan(0.1);
    }
  });
  it.each([
    ["from the hip", 73],
    ["down a red dot", 55],
  ])("keeps one spark a thread on screen at touching range %s", async (_, fov) => {
    const { range, camera, tall } = await sparked(0.3, fov),
      drawn = streaks(range, camera);
    expect(drawn).toHaveLength(range.parts().filter((p) => p.what === "spark").length);
    for (const s of drawn) {
      const view = tall(s.head);
      expect((s.long * s.wide) / (view * view * camera.aspect)).toBeLessThan(0.0003);
      expect(s.wide / view).toBeGreaterThan(0.0015);
    }
  });
  it.each([5, 8])("draws a spark %s m off wide enough to see", async (away) => {
    const { range, camera, tall } = await sparked(away, 60);
    for (const s of streaks(range, camera)) expect((1080 * s.wide) / tall(s.head)).toBeGreaterThan(1.5);
  });
  it("a strike's smoke fades from its middle to nothing at its rim, with no edge", async () => {
    const { range } = setup(await loadSim()),
      draws = range.parts().draws,
      node = (draws.material as THREE.MeshBasicNodeMaterial).opacityNode as THREE.Node,
      held: unknown[] = [];
    node.traverse((n) => {
      if ((n as unknown as { value?: unknown }).value === draws.geometry.getAttribute("partLook")) held.push(n);
    });
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.02, FAR);
    camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    camera.updateProjectionMatrix();
    for (const a of [0, 0.8, 2.1, 4]) {
      const across = Array.from({ length: 51 }, (_, i) => {
        const nodes = new Map<unknown, number[] | THREE.Matrix4>([
          [positionView, [0, 0, -1]],
          [cameraProjectionMatrixInverse, camera.projectionMatrixInverse],
        ]);
        for (const n of held) nodes.set(n, [1, SOOT + 0.3, 0.2, 1.5]);
        // A metre off, the wall 5 m off, the sheet's smoke at its thickest.
        return (
          runNode(node, {
            pixel: [800, 450],
            size: [1600, 900],
            uv: [0.5 + (i / 100) * Math.cos(a), 0.5 + (i / 100) * Math.sin(a)],
            texture: [(FAR / (FAR - 0.02)) * (1 - 0.02 / 5), 0, 0, 1],
            nodes,
          }) as number[]
        )[0];
      });
      expect(across[0]).toBeCloseTo(1, 2);
      expect(across[50]).toBeLessThan(0.001);
      for (let i = 1; i < 51; i++) {
        expect(across[i]).toBeLessThanOrEqual(across[i - 1] + 1e-9);
        expect(across[i - 1] - across[i]).toBeLessThan(0.05);
      }
    }
  });
  it("a strike's smoke stays about its hit, off the wall and a little up, never sideways", async () => {
    const { range, camera, from } = await sparked(1),
      smoke = () => range.parts().find((p) => p.what === "dust");
    let last = 0;
    for (let f = 0, p = smoke(); p; f++, range.update(1 / 60, camera), p = smoke()) {
      const off = p.at.clone().sub(from);
      expect(Math.abs(off.x)).toBeLessThan(1e-6);
      expect(off.y).toBeGreaterThanOrEqual(0);
      expect(off.y).toBeLessThan(0.12);
      expect(off.z).toBeGreaterThan(0.02);
      expect(off.z).toBeLessThan(0.08);
      last = f;
    }
    expect(last).toBeGreaterThan(35);
  });
  const FAR_AWAY = [25, 50, 100, 300];
  it.each(FAR_AWAY)(
    "one strike on steel %s m off covers no body: its smoke under half a metre and thin, its flakes a few centimetres",
    async (away) => {
      const { range, camera } = await sparked(away),
        look = range.parts().draws.geometry.getAttribute("partLook");
      let seen = 0;
      for (let f = 0; f < 60; f++, range.update(1 / 60, camera)) {
        for (const s of streaks(range, camera, SOOT)) {
          expect(s.wide).toBeLessThan(0.46);
          seen++;
        }
        for (const s of streaks(range, camera, FLAKE)) expect(s.wide).toBeLessThan(0.065);
        for (let i = 0; i < look.count; i++)
          if (Math.floor(look.getY(i)) === SOOT) expect(look.getX(i)).toBeLessThan(0.18);
      }
      expect(seen).toBeGreaterThan(35);
    },
  );
  it.each(FAR_AWAY)(
    "a whole magazine on automatic into one spot of steel %s m off leaves a body behind its smoke seen",
    async (away) => {
      const s = await struck("plate_metal"),
        look = s.range.parts().draws.geometry.getAttribute("partLook"),
        v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z),
        warden = weaponById("warden");
      s.camera.position.set(0, 1.4, -8 + away);
      s.camera.updateMatrixWorld();
      let through = 1,
        live = 0;
      const every = Math.round(3600 / warden.rpm);
      for (let f = 0; f < 30 * every; f++) {
        if (f % every === 0) s.range.fire(v(0, 1.4, -2), v(0, 0, -1), v(0, 1.4, -2), warden);
        s.range.tick(1 / 60);
        s.range.update(1 / 60, s.camera);
        // Every puff at its thickest, one over the other.
        let now = 1,
          n = 0;
        for (let i = 0; i < look.count; i++)
          if (Math.floor(look.getY(i)) === SOOT) {
            now *= 1 - look.getX(i);
            n++;
          }
        through = Math.min(through, now);
        live = Math.max(live, n);
      }
      expect(live).toBeGreaterThan(5);
      expect(through).toBeGreaterThan(0.5);
    },
  );
  it("a spark is shorter on screen at 25 m than at 8 m", async () => {
    const longest = async (away: number) => {
      const { range, camera, tall } = await sparked(away);
      for (let f = 0; f < 2; f++) range.update(1 / 60, camera);
      return Math.max(...streaks(range, camera).map((s) => s.long / tall(s.head)));
    };
    expect(await longest(25)).toBeLessThan(0.7 * (await longest(8)));
  });
  it("a strike's sparks are never all behind the crosshair or a sight: at 8 m one flies well clear above the hit", async () => {
    const s = await struck("plate_metal"),
      v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    s.camera.fov = 73;
    s.camera.aspect = 16 / 9;
    s.camera.updateProjectionMatrix();
    for (let k = 0; k < 40; k++) {
      s.camera.position.set(k * 0.03, 1.4, 0);
      s.camera.updateMatrixWorld();
      for (let f = 0; f < 90; f++) s.range.update(TICK, s.camera);
      s.range.fire(v(k * 0.03, 1.4, -2), v(0, 0, -1), v(0, 1.4, -2), weaponById("warden"));
      for (let t = 0; t < 32 && s.range.parts().length === 0; t++) s.range.tick(TICK);
      for (let f = 0; f < 4; f++) s.range.update(1 / 60, s.camera);
      const px = streaks(s.range, s.camera).map(({ head }) => {
        const q = head.clone().project(s.camera);
        return [540 * q.x * s.camera.aspect, 540 * q.y];
      });
      // Between the arms, not along one.
      expect(
        px.some(([x, y]) => Math.hypot(x, y) > 14 && y > 0.3 * Math.abs(x) && Math.abs(x) > 0.3 * y),
        `${k}: ${px}`,
      ).toBe(true);
    }
  });
  it.each([25, 100, 300])("shows a spark %s m off without its covering a body there", async (away) => {
    const { range, camera, tall } = await sparked(away),
      drawn = streaks(range, camera);
    for (const s of drawn) {
      expect(s.long).toBeLessThan(0.3);
      expect(s.wide).toBeLessThan(0.08);
      if (away === 25) expect((1080 * s.wide) / tall(s.head)).toBeGreaterThan(1.5);
    }
  });
  it.each([2, 25])("leaves nothing drawn of a spent strike %s m off", async (away) => {
    const { range, camera } = await sparked(away);
    for (let f = 0; f < 60; f++) range.update(1 / 60, camera);
    const spent = streaks(range, camera, 2, true);
    expect(spent).toHaveLength(512);
    for (const s of spent) expect([s.long, s.wide]).toEqual([0, 0]);
  });
  it.each([30, 60, 144, 240])("a spark is seen for about 115 ms at %s frames a second", async (hz) => {
    const { range, camera } = await sparked(2, 73, 1 / hz),
      shown = streaks(range, camera).map(() => 0);
    for (let f = 0; f < hz; f++) {
      for (let k = 0; k < streaks(range, camera).length; k++) shown[k] += 1000 / hz;
      range.update(1 / hz, camera);
    }
    // Each its own life, 85 to 140 ms, within a frame of it, however long a frame is.
    for (const ms of shown) {
      expect(ms).toBeGreaterThan(80 - 1000 / hz / 2);
      expect(ms).toBeLessThan(140 + 1000 / hz);
    }
  });
  it.each([30, 60, 144, 240])(
    "a hit's sparks fly out from it as separate pieces, off the face, at %s frames a second",
    async (hz) => {
      const { range, camera, from } = await sparked(2, 73, 1 / hz),
        off = (p: THREE.Vector3) => {
          const q = p.clone().project(camera),
            h = from.clone().project(camera);
          return Math.hypot((q.x - h.x) * camera.aspect, q.y - h.y);
        };
      let last = streaks(range, camera).map((s) => off(s.head));
      const first = last;
      for (let t = 1 / hz; t < 0.08; t += 1 / hz) {
        range.update(1 / hz, camera);
        const now = streaks(range, camera);
        if (now.length < last.length) break;
        now.forEach((s, k) => {
          expect(off(s.head), "never back").toBeGreaterThan(0.99 * last[k]);
          expect(Math.min(s.tail.z, s.head.z), "off the face").toBeGreaterThan(from.z - 1e-3);
          if (t + 1 / hz > 0.033) expect(off(s.tail), "clear of the hit").toBeGreaterThan(0.15 * off(s.head));
        });
        last = now.map((s) => off(s.head));
      }
      last.forEach((d, k) => expect(d, "outward").toBeGreaterThan(1.5 * first[k]));
      // No two leave the same way.
      const ways = streaks(range, camera).map((s) => s.head.clone().sub(from).setZ(0).normalize());
      for (let i = 0; i < ways.length; i++) for (let j = 0; j < i; j++) expect(ways[i].dot(ways[j])).toBeLessThan(0.95);
    },
  );
  it("takes a free slot before a live one, and one never drawn only when every slot holds one", async () => {
    const { range, camera } = await struck("plate_metal", 50);
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z),
      kinds = () => new Set(range.parts().map((p) => p.what));
    expect([...kinds()].sort()).toEqual(["chip", "dust", "spark"]);
    // The sparks die first; the flakes and smoke live on in slots strewn among theirs.
    for (let f = 0; f < 20 && kinds().has("spark"); f++) range.update(TICK, camera);
    const live = range.parts().length;
    expect(live).toBeGreaterThan(100);
    for (let k = 0; k < 10; k++) range.fire(v(k * 0.05, 1.5, -2), v(0, 0, -1), v(0, 1.5, -2), weaponById("warden"));
    for (let t = 0; t < 32 && range.parts().every((p) => p.drawn); t++) range.tick(TICK);
    expect(range.parts().filter((p) => p.drawn).length).toBe(live);
    // A pool of drawn and fresh past its size: every fresh one is kept, the drawn ones give way.
    const full = await struck("earth", 60),
      thrown = full.range.parts().length;
    full.range.update(TICK, full.camera);
    for (let k = 0; k < 60; k++)
      full.range.fire(v((k % 9) * 0.05, 1.5, -2), v(0, 0, -1), v(0, 1.5, -2), weaponById("warden"));
    for (let t = 0; t < 32 && full.range.parts().every((p) => p.drawn); t++) full.range.tick(TICK);
    const fresh = full.range.parts().filter((p) => !p.drawn).length;
    expect([full.range.parts().length, fresh]).toEqual([512, Math.min(512, thrown)]);
  });
  it("a full pool gives way the drawn particle furthest through its life: the sparks before all thrown with them", async () => {
    const { range, camera } = await struck("plate_metal", 60);
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z),
      drawn = (spark: boolean) => range.parts().filter((p) => p.drawn && (p.what === "spark") === spark).length;
    range.update(TICK, camera);
    const sparks = drawn(true),
      rest = drawn(false);
    expect(sparks).toBeGreaterThan(6);
    for (let k = 0; k < 15; k++)
      range.fire(v((k % 9) * 0.05, 1.5, -2), v(0, 0, -1), v(0, 1.5, -2), weaponById("warden"));
    for (let t = 0; t < 32 && range.parts().every((p) => p.drawn); t++) range.tick(TICK);
    expect(range.parts().length).toBe(512);
    expect(drawn(true)).toBeLessThan(sparks);
    expect(drawn(true)).toBeGreaterThan(0);
    expect(drawn(false)).toBe(rest);
  });
  // The pieces of `shots` rounds into steel, a list a shot, each fired `apart` m from the last.
  const strikes = async (shots: number, apart: number) => {
    const s = await struck("plate_metal"),
      v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z),
      out: { what: string; v: string; speed: number }[][] = [];
    for (let k = 0; k < shots; k++) {
      s.range.update(TICK, s.camera);
      s.range.fire(v(k * apart, 1.4, -2), v(0, 0, -1), v(0, 1.4, -2), weaponById("warden"));
      for (let t = 0; t < 32 && s.range.parts().every((p) => p.drawn); t++) s.range.tick(TICK);
      out.push(
        s.range
          .parts()
          .filter((p) => !p.drawn)
          .map((p) => ({
            what: p.what,
            v: p.v
              .toArray()
              .map((x) => x.toFixed(4))
              .join(),
            speed: p.v.length(),
          })),
      );
    }
    return out;
  };
  it.each([
    ["a hand apart", 0.03],
    ["into one place", 0],
  ])(
    "no two strikes on steel %s match: two or three sparks, each its own way and speed, and a page stepped the same way repeats them",
    async (_, apart) => {
      const hits = await strikes(24, apart),
        sparks = hits.map((h) => h.filter((p) => p.what === "spark"));
      expect(new Set(sparks.map((s) => s.length))).toEqual(new Set([2, 3]));
      expect(new Set(hits.map((h) => JSON.stringify(h))).size).toBe(24);
      const speeds = sparks.flat().map((p) => p.speed);
      expect(Math.max(...speeds) / Math.min(...speeds)).toBeGreaterThan(1.8);
      for (const h of hits) expect(h.filter((p) => p.what === "chip").length).toBeGreaterThan(1);
      expect(await strikes(24, apart)).toEqual(hits);
    },
  );
  it("two spots of steel struck in turn throw a new burst each time, and so do the way in and the way out of a sheet", async () => {
    const steel = (z: number): Box => ({ min: [-20, 0, z], max: [20, 6, z + 0.002], mat: "sheet_metal" });
    const { range, v } = setup(await loadSim(), {
        floor: 0,
        boxes: [steel(-8), { min: [-20, 0, -9], max: [20, 6, -8.6], mat: "plate_metal" }],
      }),
      camera = new THREE.PerspectiveCamera(),
      bursts: string[] = [];
    let least = Infinity;
    for (let k = 0; k < 12; k++) {
      for (let f = 0; f < 90; f++) range.update(TICK, camera);
      range.fire(v((k % 2) * 0.1, 1.4, -2), v(0, 0, -1), v(0, 1.4, -2), weaponById("warden"));
      for (let t = 0; t < 32; t++) range.tick(TICK);
      const sparks = range.parts().filter((p) => p.what === "spark"),
        hits = new Map<string, string>();
      for (const p of sparks) {
        const at = p.at.z.toFixed(3);
        hits.set(at, `${hits.get(at) ?? ""} ${p.v.x.toFixed(3)},${p.v.y.toFixed(3)}`);
      }
      bursts.push(...hits.values());
      least = Math.min(least, hits.size);
    }
    expect(least).toBeGreaterThan(1);
    expect(new Set(bursts).size).toBe(bursts.length);
  });
  it.each([0.3, 1])("a strike on steel %s m off keeps its flakes and smoke small in the picture", async (away) => {
    const { range, camera, tall, from } = await sparked(away),
      wide = (shape: number) => streaks(range, camera, shape).map((s) => s.wide / tall(from));
    // The biggest flake is held to 52 of 1080, however near the wall; one flown nearer than the wall looks a little bigger.
    for (const w of wide(FLAKE)) expect(w).toBeLessThan(0.055);
    // The smoke's quad, faded to nothing at its rim: it reads as about two thirds of it.
    for (const w of wide(SOOT)) expect(w).toBeLessThan(0.33);
    expect(wide(FLAKE).length).toBeGreaterThan(1);
    expect(wide(SOOT)).toHaveLength(1);
  });
});

/** The gun's port, 0.135 m behind a muzzle held level down -z, the gun drawn at `scale`. */
const portAt = (muzzle: THREE.Vector3, scale = 1): CasePort => ({
  at: muzzle.clone().add(new THREE.Vector3(0.011, 0.004, 0.135)),
  dir: new THREE.Vector3(0.98, 0.17, 0).normalize(),
  barrel: new THREE.Vector3(0, 0, -1),
  scale,
  row: CASES.warden,
});
/** A case's length and width as drawn, mm. */
const sizeOf = (c: THREE.Object3D) => {
  const g = (c as THREE.Mesh).geometry;
  g.computeBoundingBox();
  const b = g.boundingBox!.getSize(new THREE.Vector3()).multiply(c.scale);
  return [1000 * b.y, 1000 * b.x];
};
/** The way a case points, base to mouth. */
const alongOf = (c: THREE.Object3D) => new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion);

describe("whose shot it is", () => {
  // Past the warm-up, which draws every piece once; then what each shot shows. Their eye is 0.3 m behind their muzzle.
  async function shots() {
    const { range, v, scene } = setup(await loadSim()),
      warden = weaponById("warden"),
      dir = v(0, 0, -1),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    const own = scene.getObjectByName("flash:own")!,
      light = scene.children.find((o): o is THREE.SpotLight | THREE.PointLight => o instanceof THREE.Light)!;
    const theirs = () => scene.children.filter((o) => o.name === "flash:other" && o.scale.x > 0);
    const cases = () => scene.children.filter((o) => o.name === "case" && o.visible);
    const mine = (at: THREE.Vector3) => range.fire(at.clone().add(v(0, 0, 0.35)), dir, at, warden, OWN, portAt(at));
    const other = (seat: number, at: THREE.Vector3) =>
      range.fire(at.clone().add(v(0, 0, 0.3)), dir, at, warden, `seat${seat}`, portAt(at));
    return { range, v, own, light, theirs, cases, mine, other };
  }
  // A rifle's flash at full size: 0.7 at the least random draw, 0.85.
  const FULL = 0.7 * 0.85;

  it("another player's shot, then the player's muzzle placed: nothing at the player's gun; their flash just ahead of their muzzle, full size, and no light", async () => {
    const { range, v, own, light, theirs, other } = await shots(),
      there = v(20, 1.5, -20),
      here = v(0, 1.5, 0);
    other(1, there);
    range.muzzleNow(here, v(0, 0, -1));
    expect(own.visible, "the player's flash").toBe(false);
    // 28 m out it is grown about sixfold, and stands 0.04 m ahead for each step of that.
    const ahead = theirs().map((f) => f.position.clone().sub(there));
    expect(ahead.length).toBe(1);
    expect([ahead[0].x, ahead[0].y]).toEqual([0, 0]);
    expect(-ahead[0].z).toBeGreaterThan(0.15);
    expect(-ahead[0].z).toBeLessThan(0.3);
    expect(theirs()[0].scale.x).toBeGreaterThanOrEqual(FULL);
    expect(light.intensity, "their shot lights nothing").toBe(0);
    // Gone after its life, parked at zero scale.
    for (let i = 0; i < 4; i++) range.update(TICK, new THREE.PerspectiveCamera());
    expect(theirs()).toEqual([]);
  });

  it("another player's far flash whose muzzle is behind cover is drawn at its true size at the muzzle, not grown past the cover", async () => {
    const { range, scene, v } = setup(await loadSim(), {
        floor: -10,
        boxes: [{ min: [-5, 0, 10], max: [5, 3, 10.3] }],
      }),
      there = v(0, 1.5, 40),
      open = v(30, 1.5, 40);
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(0, 1.5, 0);
    range.update(TICK, cam);
    for (const m of [there, open]) range.fire(m, v(0, 0, 1), m, weaponById("warden"), "seat1");
    const at = (m: THREE.Vector3) =>
      scene.children
        .filter((o) => o.name === "flash:other" && o.scale.x > 0)
        .reduce((a, b) => (b.position.distanceTo(m) < a.position.distanceTo(m) ? b : a));
    expect(at(there).position.distanceTo(there), "covered").toBeLessThan(1e-9);
    expect(at(there).scale.x).toBeLessThan(1);
    expect(at(open).scale.x, "in the open, grown").toBeGreaterThan(2);
  });

  it("another player's far flash follows their muzzle as far ahead of it as it was grown; gone behind cover it is its true size there", async () => {
    const { range, scene, v } = setup(await loadSim(), {
        floor: -10,
        boxes: [{ min: [-5, 0, 10], max: [5, 1, 10.3] }],
      }),
      cam = new THREE.PerspectiveCamera();
    cam.position.set(0, 1.2, 0);
    for (let i = 0; i < 4; i++) range.update(TICK, cam);
    const body = new THREE.Group(),
      muzzle = new THREE.Object3D();
    muzzle.position.set(0, 1.5, 20);
    body.add(muzzle);
    scene.add(body);
    range.fire(
      v(0, 1.5, 19.7),
      v(1, 0, 0),
      v(0, 1.5, 20),
      weaponById("warden"),
      "seat1",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      muzzle,
    );
    const flash = scene.children.find((o) => o.name === "flash:other" && o.scale.x > 0)!,
      size = flash.scale.x,
      off = () => flash.position.clone().sub(muzzle.getWorldPosition(v(0, 0, 0)));
    const ahead = off();
    expect(ahead.x).toBeGreaterThan(0.1);
    body.position.set(0.5, 0, 0);
    range.update(TICK, cam);
    expect(off().distanceTo(ahead), "in the open").toBeLessThan(1e-9);
    expect(flash.scale.x).toBe(size);
    body.position.set(0.5, -1.2, 0);
    range.update(TICK, cam);
    expect(off().length(), "behind the wall").toBeLessThan(1e-9);
    expect(flash.scale.x).toBeLessThan(1);
  });

  it("another player's flash up when the view cuts to a replay is gone, not carried to where the replay has them", async () => {
    const { range, v, theirs, other } = await shots();
    other(1, v(20, 1.5, -20));
    range.clearStreaks();
    expect(theirs()).toEqual([]);
  });

  it("a hit the server reports bleeds where it is told, straight away", async () => {
    const { range, v } = setup(await loadSim(), { floor: 0, boxes: [] });
    range.bleed(v(3, 1.4, -8), v(0, 0, -1), 30);
    const blood = range.parts().filter((p) => p.what === "blood");
    expect(blood.length).toBe(9);
    for (const p of blood) expect(p.at.distanceTo(v(3, 1.4, -8))).toBeLessThan(0.1);
  });

  it("at 20 frames a second a flash is still drawn for one frame: the player's and another's", async () => {
    const { range, v, own, theirs, other } = await shots(),
      cam = new THREE.PerspectiveCamera();
    range.fire(v(0, 1.5, 0), v(0, 0, -1), v(0, 1.4, -0.5), weaponById("warden"));
    other(1, v(20, 1.5, -20));
    range.muzzleNow(v(0, 1.4, -0.5), v(0, 0, -1));
    range.update(0.05, cam);
    expect(own.visible, "the player's flash on the frame drawn").toBe(true);
    expect(theirs()).toHaveLength(1);
    range.update(0.05, cam);
    expect(own.visible).toBe(false);
    expect(theirs()).toEqual([]);
  });

  it("aimed, the player's shot lights the gun but draws no flash over the sight; from the hip it draws one", async () => {
    const { range, v, own, light, mine } = await shots(),
      cam = new THREE.PerspectiveCamera();
    range.update(TICK, cam, 1, 1);
    mine(v(0, 1.5, 0));
    range.update(TICK, cam, 1, 1);
    expect(own.visible, "aimed").toBe(false);
    expect(light.intensity).toBeGreaterThan(0);
    range.update(TICK, cam, 0, 0);
    mine(v(0, 1.5, 0));
    range.update(TICK, cam, 0, 0);
    expect(own.visible, "from the hip").toBe(true);
  });

  it("the player's flash is whiter only when its muzzle is at the eye: from behind, as others see it, and another's never", async () => {
    const { range, v, own, theirs, mine, other } = await shots(),
      cam = new THREE.PerspectiveCamera(),
      muzzle = v(0, 1.5, -0.5);
    const hot = () => own.children[0].userData.hot;
    cam.position.set(0, 1.6, 0);
    range.update(TICK, cam);
    mine(muzzle);
    expect(hot(), "first person").toBe(1);
    cam.position.set(0.6, 2.2, 3);
    range.update(TICK, cam);
    mine(muzzle);
    expect(hot(), "third person").toBe(0);
    other(1, v(20, 1.5, -20));
    expect(theirs()[0].children[0].userData.hot ?? 0).toBe(0);
  });

  it("the player's light is at full strength on the first frame drawn at 20, 60 and 300 a second, and fades after", async () => {
    for (const fps of [20, 60, 300]) {
      const { range, v, light, mine } = await shots(),
        cam = new THREE.PerspectiveCamera();
      mine(v(0, 1.5, 0));
      const full = light.intensity;
      range.update(1 / fps, cam);
      expect(light.intensity, `${fps} a second`).toBe(full);
      range.update(1 / fps, cam);
      expect(light.intensity).toBeLessThan(full);
    }
  });

  // What the light puts on a point, as three's lights shade it (no surface term): falloff to its reach, and a spot's cone.
  const lux = (light: THREE.SpotLight | THREE.PointLight, p: THREE.Vector3) => {
    const d = p.distanceTo(light.position),
      reach = light.distance > 0 ? Math.max(0, 1 - (d / light.distance) ** 4) ** 2 : 1;
    let cone = 1;
    if (light instanceof THREE.SpotLight) {
      const c = p
        .clone()
        .sub(light.position)
        .normalize()
        .dot(light.target.position.clone().sub(light.position).normalize());
      const lo = Math.cos(light.angle),
        hi = Math.cos(light.angle * (1 - light.penumbra));
      cone = THREE.MathUtils.smoothstep(c, lo, hi);
    }
    return (light.intensity * reach * cone) / Math.max(d ** light.decay, 0.01);
  };
  // The sun is 6.5 (src/render/engine.ts).
  const SUN = 6.5;

  it("the player's light on automatic falls on the world ahead, and next to nothing on their own gun, hands and body", async () => {
    const { range, v, light } = await shots(),
      cam = new THREE.PerspectiveCamera(),
      warden = weaponById("warden"),
      dir = v(0, 0, -1),
      up = v(0, 1, 0);
    const muzzle = v(0, 1.4, -0.5);
    // The receiver and sights, the gun hand, the support hand beside it, and the chest a third-person shooter holds it from.
    const own = [
      v(0, 0.03, 0.05),
      v(0, 0.04, 0.12),
      v(0, -0.06, 0.16),
      v(0.05, -0.04, 0.14),
      v(-0.05, -0.04, 0.14),
      v(0, -0.1, 0.45),
    ].map((o) => muzzle.clone().add(o));
    const ahead = muzzle.clone().addScaledVector(dir, 1.5).addScaledVector(up, -0.4);
    let onOwn = 0,
      onWorld = 0,
      next = 0;
    for (let f = 0; f < 60; f++) {
      const t = f / 60;
      if (t >= next) {
        range.fire(muzzle.clone().add(v(0, 0.1, 0.35)), dir, muzzle, warden);
        next += 60 / warden.rpm;
      }
      range.muzzleNow(muzzle, dir);
      for (const p of own) onOwn = Math.max(onOwn, lux(light, p));
      onWorld = Math.max(onWorld, lux(light, ahead));
      range.update(1 / 60, cam);
    }
    expect(onOwn / SUN, "the most it puts on the shooter, against the sun").toBeLessThan(0.05);
    expect(onWorld / SUN, "on the ground 1.5 m ahead: seen").toBeGreaterThan(0.1);
    expect(onWorld / SUN, "and modest").toBeLessThan(0.5);
  });

  it("the player's shot and another's in one frame: both flash and both throw a case", async () => {
    const { range, v, own, theirs, cases, mine, other } = await shots(),
      here = v(0, 1.5, 0);
    mine(here);
    other(1, v(20, 1.5, -20));
    range.muzzleNow(here, v(0, 0, -1));
    expect([own.visible, theirs().length, cases().length]).toEqual([true, 1, 2]);
  });

  it("a case has its gun's size, shrunk as far as the gun is drawn, and leaves the way its port throws, along the barrel as it lay in the chamber, from the one pool", async () => {
    const { range, v, cases } = await shots(),
      at = v(0, 1.5, 0),
      random = vi.spyOn(Math, "random"),
      camera = new THREE.PerspectiveCamera();
    const was = new THREE.Vector3(),
      eye = v(0, 1.5, 0.01);
    camera.position.copy(eye);
    // More throws than the pool holds: the last ones reuse cases that have tumbled.
    for (let n = 0; n < 12; n++)
      for (const scale of [0.3, 0.6, 1]) {
        const port = {
            ...portAt(at, scale),
            at,
            dir: new THREE.Vector3(...CASES.warden.out).normalize(),
            barrel: v(0.3, 0.2, -1).normalize(),
          },
          what = `throw ${n} at ${scale}`;
        range.clearStreaks();
        // Its speed and way at their middles, then a tumble.
        random.mockReturnValue(0.9).mockReturnValueOnce(0.5).mockReturnValueOnce(0.5);
        range.eject(v(0, 0, -1), port);
        const [c] = cases();
        expect(sizeOf(c), what).toEqual([47.2, 9.5].map((mm) => expect.closeTo(mm * scale, 3)));
        expect(alongOf(c).distanceTo(port.barrel), what).toBeLessThan(1e-6);
        was.copy(c.position);
        range.update(0.001, camera);
        const way = c.position
          .clone()
          .sub(was)
          .divideScalar(0.001)
          .add(v(0, 0.0098, 0));
        expect(way.distanceTo(port.dir.clone().multiplyScalar(3.5 * scale)), what).toBeLessThan(1e-6);
        for (let i = 0; i < 9; i++) range.update(TICK, camera);
        expect(alongOf(c).angleTo(port.barrel), `${what}: it tumbles`).toBeGreaterThan(0.1);
      }
    random.mockRestore();
  });

  it("the player's case in the chase view leaves the port given, wherever the eye given is", async () => {
    const { range, v, cases } = await shots(),
      muzzle = v(0, 1.4, -0.6),
      port = portAt(muzzle);
    // The chase view's shot leaves the camera's line: off to the side level with the eye, and 0.5 m from the muzzle.
    for (const eye of [v(0.45, 1.75, 0), v(0.4, 1.7, -0.6)])
      range.fire(eye, v(0, 0, -1), muzzle, weaponById("warden"), OWN, port);
    expect(cases().map((c) => c.position.distanceTo(port.at))).toEqual([0, 0]);
  });

  it("a case carries its shooter's speed: strafing right at 5 m/s, it leaves the gun to the right as fast as standing", async () => {
    const { range, v, cases } = await shots(),
      random = vi.spyOn(Math, "random").mockReturnValue(0.5),
      eye = v(0, 1.5, 0),
      muzzle = v(0, 1.4, -0.8);
    range.fire(
      eye,
      v(0, 0, -1),
      muzzle,
      weaponById("warden"),
      "seat1",
      { ...portAt(muzzle), at: muzzle, dir: v(1, 0, 0) },
      undefined,
      undefined,
      undefined,
      v(5, 0, 0),
    );
    random.mockRestore();
    const was = cases()[0].position.x;
    range.update(0.02, new THREE.PerspectiveCamera());
    // Thrown right at 3.5 m/s from the gun, plus the shooter's 5.
    expect((cases()[0].position.x - was) / 0.02).toBeCloseTo(8.5, 6);
  });

  it("a case in flight when the view cuts to a replay is gone; one at rest stays", async () => {
    const { range, v, cases } = await shots(),
      camera = new THREE.PerspectiveCamera(),
      warden = weaponById("warden");
    range.fire(v(0, 1.5, 0.3), v(0, 0, -1), v(0, 1.5, 0), warden, "seat1", portAt(v(0, 1.5, 0)));
    for (let i = 0; i < 128; i++) range.update(TICK, camera);
    range.fire(v(20, 1.5, 0.3), v(0, 0, -1), v(20, 1.5, 0), warden, "seat1", portAt(v(20, 1.5, 0)));
    range.clearStreaks();
    expect(cases().map((c) => c.position.x < 10)).toEqual([true]);
  });

  it("the player's light sits 0.1 m past the muzzle along the aim for as long as it is lit, however the gun moves and turns", async () => {
    const { range, v, light, mine } = await shots(),
      camera = new THREE.PerspectiveCamera();
    mine(v(0, 1.5, 0));
    // A jog forward between the tick and the frame, then a quarter turn while it fades.
    const path: [THREE.Vector3, THREE.Vector3][] = [
      [v(0, 1.5, -0.07), v(0, 0, -1)],
      [v(0.02, 1.5, -0.1), v(-1, 0, 0)],
      [v(0.05, 1.45, -0.12), v(0, 0.6, -0.8)],
    ];
    for (const [at, dir] of path) {
      range.muzzleNow(at, dir);
      expect(light.position.distanceTo(at.clone().addScaledVector(dir, 0.1))).toBeLessThan(1e-9);
      range.update(TICK, camera);
    }
    // Another's shot leaves the light alone: it still follows the player's gun while it fades.
    const there = v(20, 1.5, -20);
    range.fire(there.clone().add(v(0, 0, 0.3)), v(0, 0, -1), there, weaponById("warden"), "seat1");
    range.muzzleNow(v(0, 1.5, 0), v(0, 0, -1));
    expect(light.intensity).toBeGreaterThan(0);
    expect(light.position.distanceTo(v(0, 1.5, -0.1))).toBeLessThan(1e-9);
  });

  it("two other players' shots in one frame: both show, each at its own muzzle", async () => {
    const { v, theirs, cases, other } = await shots();
    other(1, v(20, 1.5, -20));
    other(2, v(-20, 1.5, -20));
    expect(
      theirs()
        .map((f) => f.position.x)
        .sort((a, b) => a - b),
    ).toEqual([-20, 20]);
    expect(cases().length).toBe(2);
    // A case of theirs is thrown at world scale.
    expect(cases().every((c) => c.scale.x === 9.5 / 9.8 && c.scale.y === 47.2 / 28)).toBe(true);
  });

  it("a case is drawn at the scale its gun is, however far the muzzle stands from the eye", async () => {
    const { range, v, cases } = await shots(),
      dir = v(0, 0, -1),
      here = v(0, 1.5, 0);
    for (const far of [0.1, 0.35, 2])
      for (const scale of [0.3, 0.6, 1])
        range.fire(here.clone().add(v(0, 0, far)), dir, here, weaponById("warden"), OWN, portAt(here, scale));
    expect(cases().map((c) => +(sizeOf(c)[0] / 47.2).toFixed(6))).toEqual([0.3, 0.6, 1, 0.3, 0.6, 1, 0.3, 0.6, 1]);
  });
});

describe("a spent case", () => {
  it("is turned back by a wall and comes to rest on the crate it falls on, not on the ground under it", async () => {
    const crate: Box = { min: [-1, 0, -1], max: [1, 1, 1] },
      wall: Box = { min: [0.6, 0, -1], max: [0.8, 3, 1] };
    const { range, v, scene } = setup(await loadSim(), { floor: 0, boxes: [crate, wall] }),
      camera = new THREE.PerspectiveCamera(),
      at = v(0, 1.6, -0.3);
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    range.fire(at.clone().add(v(0, 0, 0.3)), v(0, 0, -1), at, weaponById("warden"), "seat1", portAt(at));
    const c = scene.children.find((o) => o.name === "case" && o.visible)!;
    let right = -Infinity;
    for (let i = 0; i < 128; i++) {
      range.update(TICK, camera);
      right = Math.max(right, c.position.x);
    }
    expect(right, "never inside the wall").toBeLessThanOrEqual(0.6);
    expect(c.position.y, "at its own radius").toBeCloseTo(1 + 0.0095 / 2, 6);
  });

  it("the player's, thrown at half size from a gun drawn at half, grows as it leaves and lies on the floor at full size", async () => {
    const { range, v, scene } = setup(await loadSim(), { floor: 0, boxes: [] }),
      camera = new THREE.PerspectiveCamera(),
      at = v(0, 1.5, -0.35);
    camera.position.set(0, 1.5, 0);
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    range.fire(at.clone().add(v(0, 0, 0.35)), v(0, 0, -1), at, weaponById("warden"), OWN, portAt(at, 0.5));
    const c = scene.children.find((o) => o.name === "case" && o.visible)!,
      sizes = [c.scale.x];
    for (let i = 0; i < 128; i++) {
      range.update(TICK, camera);
      sizes.push(c.scale.x);
    }
    expect(sizes[0]).toBeCloseTo((0.5 * 9.5) / 9.8, 6);
    expect(
      sizes.every((s, i) => i === 0 || s >= sizes[i - 1]),
      "never shrinks back",
    ).toBe(true);
    expect([c.position.y, c.scale.x, c.scale.y]).toEqual([expect.closeTo(0.0095 / 2, 6), 9.5 / 9.8, 47.2 / 28]);
  });
  it("the player's, thrown while strafing, stays at the gun's scale while near the moving eye", async () => {
    const { range, v, scene } = setup(await loadSim(), { floor: 0, boxes: [] }),
      camera = new THREE.PerspectiveCamera(),
      speed = v(4, 0, 0);
    camera.position.set(0, 1.5, 0);
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    range.fire(
      camera.position.clone(),
      v(0, 0, -1),
      v(0, 1.5, -0.35),
      weaponById("warden"),
      OWN,
      portAt(v(0, 1.5, -0.35), 0.5),
      undefined,
      0,
      true,
      speed,
    );
    const c = scene.children.find((o) => o.name === "case" && o.visible)!,
      near: number[] = [];
    for (let i = 0; i < 20; i++) {
      camera.position.addScaledVector(speed, TICK);
      range.update(TICK, camera);
      if (c.position.distanceTo(camera.position) < 0.5) near.push(c.scale.x);
    }
    expect(near.length, "frames near the eye").toBeGreaterThan(3);
    expect(Math.max(...near), "scale while within 0.5 m of the moving eye").toBeLessThan(0.75);
  });

  // One other player's case thrown from `at` with the shooter moving at `moving`, run `frames` frames of `dt`; its heights and places.
  async function thrown(boxes: Box[], at: THREE.Vector3, dt: number, frames: number, moving?: THREE.Vector3) {
    const { range, v, scene } = setup(await loadSim(), { floor: 0, boxes }),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    range.fire(
      at.clone().add(v(0, 0, 0.3)),
      v(0, 0, -1),
      at,
      weaponById("warden"),
      "seat1",
      portAt(at),
      undefined,
      undefined,
      undefined,
      moving,
    );
    const c = scene.children.find((o) => o.name === "case" && o.visible)!,
      path: THREE.Vector3[] = [];
    for (let i = 0; i < frames; i++) {
      range.update(dt, camera);
      path.push(c.position.clone());
    }
    return path;
  }

  it("lands on a 0.15 m deck at 20 frames a second, every one of 40", async () => {
    const deck: Box = { min: [-5, 2, -5], max: [5, 2.15, 5] };
    let on = 0;
    for (let i = 0; i < 40; i++) {
      const path = await thrown([deck], new THREE.Vector3(0, 2.6, 0), 0.05, 40);
      if (Math.abs(path[path.length - 1].y - 2.15475) < 1e-6 && path.every((p) => p.y > 2.15)) on++;
    }
    expect(on).toBe(40);
  });

  it("thrown up under a ceiling comes back down and rests on the floor below", async () => {
    const ceiling: Box = { min: [-5, 1.7, -5], max: [5, 1.9, 5] };
    const path = await thrown([ceiling], new THREE.Vector3(0, 1.6, 0), TICK, 160);
    expect(Math.max(...path.map((p) => p.y)), "never into the ceiling").toBeLessThanOrEqual(1.7);
    expect(path[path.length - 1].y).toBeCloseTo(0.0095 / 2, 6);
  });

  it("comes to rest on its side at its own radius above the floor, turned as it happened to be, over its last bounce and not in a snap", async () => {
    // The cases are thrown to one side, so they lean that way, and by chance now and then past the limit below.
    const chance = vi.spyOn(Math, "random").mockImplementation(random(1));
    onTestFinished(() => chance.mockRestore());
    // Out in the open, on a crate, let go level just over one, where it never bounces, and on a slope.
    const hill = (x: number, z: number) => terrainHeight(TEST_HILLS, x, z),
      level = new THREE.Vector3(0, 1, 0),
      crate: Box = { min: [-1, 0, -1], max: [1, 1, 1] };
    const places: [string, World, THREE.Vector3][] = [
      ["floor", { floor: 0, boxes: [] }, new THREE.Vector3(0, 1.5, 0)],
      ["crate", { floor: 0, boxes: [crate] }, new THREE.Vector3(0, 1.9, 0)],
      ["just over", { floor: 0, boxes: [crate] }, new THREE.Vector3(0, 1, 0)],
      [
        "slope",
        { floor: 0, boxes: [], ground: hill, terrain: TEST_HILLS },
        new THREE.Vector3(85, hill(85, -25) + 1.5, -25),
      ],
    ];
    const headings: number[] = [];
    for (const [where, world, at] of places)
      for (const fps of [30, 60, 300]) {
        const { range, v, scene } = setup(await loadSim(), world),
          camera = new THREE.PerspectiveCamera();
        for (let i = 0; i < 4; i++) range.update(TICK, camera);
        for (let n = 0; n < 18; n++)
          range.eject(v(0, 0, -1), { ...portAt(at), ...(where === "just over" && { dir: v(1, 0, 0) }) });
        const all = scene.children.filter((o) => o.name === "case" && o.visible),
          was = all.map((c) => c.quaternion.clone());
        let most = 0;
        for (let i = 0; i < 2.2 * fps; i++) {
          range.update(1 / fps, camera);
          all.forEach((c, k) => {
            most = Math.max(most, c.quaternion.angleTo(was[k]));
            was[k].copy(c.quaternion);
          });
        }
        // A quarter turn in the 0.08 s the shortest turn onto its side takes, and the fastest tumble.
        expect(most, `${where} at ${fps}: its largest turn in a frame`).toBeLessThan(
          Math.max(Math.PI / 2 / (0.08 * fps), (Math.sqrt(3) * 15) / fps) * 1.01,
        );
        all.forEach((c, k) => {
          const what = `${where} at ${fps}, case ${k}`,
            { x, z } = c.position,
            [dx, dz] = terrainSlope(hill, x, z),
            sloped = where === "slope",
            up = sloped ? new THREE.Vector3(-dx, 1, -dz).normalize() : level,
            ground = sloped ? hill(x, z) : c.position.y > 0.9 ? 1 : 0;
          expect(Math.abs(alongOf(c).dot(up)), `${what}: on its side`).toBeLessThan(sloped ? 0.03 : 1e-6);
          if (sloped) expect(up.y, "steep enough to tell").toBeLessThan(0.97);
          expect(c.position.y - ground, `${what}: on the surface`).toBeCloseTo(0.0095 / 2, 5);
          if (where === "floor") headings.push(Math.atan2(alongOf(c).x, alongOf(c).z));
        });
      }
    const oneWay =
      Math.hypot(
        headings.reduce((s, h) => s + Math.cos(h), 0),
        headings.reduce((s, h) => s + Math.sin(h), 0),
      ) / headings.length;
    expect(oneWay, "every way round, not all one way").toBeLessThan(0.6);
  });

  it("is not thrown from inside a wall a gun pokes into; a tree's stem, which bullets pass, does not stop it", async () => {
    const wall: Box = { min: [-1, 0, -1], max: [1, 3, 1] },
      stem: Box = { min: [19, 0, -1], max: [21, 3, 1] };
    const { range, v, scene } = setup(await loadSim(), { floor: 0, boxes: [wall, stem], bodyOnly: [1] }),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    for (const x of [0, 20])
      range.fire(v(x, 1.5, 0.3), v(0, 0, -1), v(x, 1.5, 0), weaponById("warden"), "seat1", portAt(v(x, 1.5, 0)));
    expect(scene.children.filter((o) => o.name === "case" && o.visible).map((c) => Math.round(c.position.x))).toEqual([
      20,
    ]);
  });

  it("meets a box wider than 64 cells, and one lying only in the cell next to where its step starts", () => {
    const floor: Box = { min: [-100, -1, -100], max: [100, 0, 100] },
      post: Box = { min: [4.5, 0, 1], max: [5.5, 3, 2] },
      back: Box = { min: [-5.5, 0, 1], max: [-4.5, 3, 2] };
    const { step, inside } = boxStep([floor, post, back]),
      n = new THREE.Vector3(),
      v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    expect([step(v(30, 5, 30), v(30, -5, 30), n), ...n.toArray()]).toEqual([0.5, 0, 1, 0]);
    expect([inside(v(30, -0.5, 30)), inside(v(30, 0.5, 30))]).toEqual([true, false]);
    expect([step(v(3, 1, 1.5), v(6, 1, 1.5), n), ...n.toArray()]).toEqual([0.5, -1, 0, 0]);
    expect([step(v(-3, 1, 1.5), v(-6, 1, 1.5), n), ...n.toArray()]).toEqual([0.5, 1, 0, 0]);
    expect([inside(v(5, 1, 1.5)), inside(v(-5, 1, 1.5)), inside(v(3, 1, 1.5))]).toEqual([true, true, false]);
  });

  it("glancing off a wall keeps its motion along the wall", async () => {
    const wall: Box = { min: [0.3, 0, -10], max: [0.5, 3, 10] };
    const path = await thrown([wall], new THREE.Vector3(0, 1.5, 0), TICK, 160, new THREE.Vector3(0, 0, -4));
    expect(Math.max(...path.map((p) => p.x)), "never inside the wall").toBeLessThanOrEqual(0.3);
    for (let i = 1; i < path.length; i++) expect(path[i].z, `frame ${i}`).toBeLessThanOrEqual(path[i - 1].z);
    expect(path[path.length - 1].z).toBeLessThan(-1);
  });
});

describe("a line of sight", () => {
  const ridge = (x: number) => Math.max(0, 3 - Math.abs(x - 20));
  it("is cut by ground that stands between, and by nothing on level ground", () => {
    expect(blocked([], [0, 1.5, 0], [40, 1.2, 0], ridge)).toBe(true);
    expect(blocked([], [0, 1.5, 0], [40, 1.2, 0], () => 0)).toBe(false);
    // Over the ridge from above it.
    expect(blocked([], [0, 6, 0], [40, 6, 0], ridge)).toBe(false);
  });
  it("is cut by a trunk between, and not by one beside the line", () => {
    const trunk = {
      a: [20, 0, 0.5] as [number, number, number],
      b: [20.5, 8, 0.5] as [number, number, number],
      r: 0.4,
    };
    expect(blocked([], [0, 1.5, 0], [40, 1.5, 0], () => 0, [trunk])).toBe(false);
    expect(blocked([], [0, 1.5, 0.2], [40, 1.5, 0.2], () => 0, [trunk])).toBe(true);
    expect(blocked([], [0, 1.5, -0.5], [40, 1.5, 0.9], () => 0, [trunk])).toBe(true);
    expect(blocked([], [0, 1.5, 1.2], [40, 1.5, 1.2], () => 0, [trunk])).toBe(false);
  });
  it("passes body-only boxes from a mask made once a list, the same on every later call", () => {
    const wall = { min: [10, 0, -1], max: [11, 3, 1] } as Box,
      only = [1];
    expect(blocked([wall, wall], [0, 1.5, 0], [20, 1.5, 0], undefined, undefined, only)).toBe(true);
    expect(
      blocked(
        [{ ...wall, min: [30, 0, -1], max: [31, 3, 1] }, wall],
        [0, 1.5, 0],
        [20, 1.5, 0],
        undefined,
        undefined,
        only,
      ),
    ).toBe(false);
    const mask = passedMask(only);
    expect([...mask]).toEqual([0, 1]);
    expect(passedMask(only)).toBe(mask);
  });
  it("is not cut by a trunk either end is inside or on, nor by a body-only box, as in the rules", () => {
    const trunk = { a: [20, 0, 0] as [number, number, number], b: [20, 8, 0] as [number, number, number], r: 0.5 };
    expect(blocked([], [20.2, 1.5, 0], [40, 1.5, 0], () => 0, [trunk])).toBe(false);
    expect(blocked([], [0, 1.5, 0], [20.2, 1.5, 0], () => 0, [trunk])).toBe(false);
    expect(blocked([], [19.5, 1.5, 0], [40, 1.5, 0], () => 0, [trunk])).toBe(false);
    expect(blocked([], [0, 1.5, 0], [40, 1.5, 0], () => 0, [trunk])).toBe(true);
    // Inside one trunk, the next along still cuts the line.
    expect(
      blocked([], [20.2, 1.5, 0], [40, 1.5, 0], () => 0, [trunk, { ...trunk, a: [30, 0, 0], b: [30, 8, 0] }]),
    ).toBe(true);
    const wall = { min: [10, 0, -2] as [number, number, number], max: [11, 3, 2] as [number, number, number] };
    expect(blocked([wall], [0, 1.5, 0], [40, 1.5, 0])).toBe(true);
    expect(blocked([wall], [0, 1.5, 0], [40, 1.5, 0], undefined, [], [0])).toBe(false);
  });
  it("is not cut by the ground its own two ends stand on", () => {
    expect(blocked([], [0, 0, 0], [10, 0, 0], () => 0)).toBe(false);
    expect(blocked([], [0, 1.5, 0], [0.4, 1.5, 0], () => 5)).toBe(false);
  });
});

describe("the death cam's fatal shot", () => {
  it("struck where the replay marks it: one sound for the hit, the marker's, and no bullet left to strike again", async () => {
    const { range, heard, v } = setup(await loadSim()),
      eye = v(0, 1.5, 0),
      at = v(0, 1.3, -6);
    range.fire(eye, v(0, 0, -1), eye.clone().add(v(0.1, -0.1, -0.6)), weaponById("warden"), "seat1", null, at);
    range.marked(true);
    for (let i = 0; i < 64; i++) range.tick(TICK);
    expect(heard.thud).toBe(1);
  });
  it("a round with a flight bleeds and is marked when it gets there, not when fired", async () => {
    const { range, heard, v } = setup(await loadSim()),
      eye = v(0, 1.5, 0),
      at = v(0, 1.3, -150);
    range.fire(
      eye,
      v(0, 0, -1),
      eye.clone().add(v(0.1, -0.1, -0.6)),
      weaponById("warden"),
      "seat1",
      null,
      at,
      16 * TICK,
    );
    for (let i = 0; i < 15; i++) range.tick(TICK);
    expect(heard.thud, "in flight").toBe(0);
    range.tick(TICK);
    expect(heard.thud, "there on its 16th tick").toBe(1);
  });
});

describe("a bullet striking the world", () => {
  it("sounds by its distance from the listener, not by how far the bullet flew", async () => {
    const wall = { min: [-5, 0, -3.5], max: [5, 5, -3] } as unknown as World["boxes"][number];
    const { range, heard, v } = setup(await loadSim(), { floor: 0, boxes: [wall] });
    // The listener stands 80 m from a shooter who fires into a wall 3 m in front of the gun.
    range.update(0, { position: v(80, 1.5, 0) } as unknown as THREE.Camera);
    range.fire(v(0, 1.5, 0), v(0, 0, -1), v(0, 1.4, -0.6), weaponById("warden"), "seat1");
    for (let i = 0; i < 8; i++) range.tick(TICK);
    expect(heard.impact).toHaveLength(1);
    expect(heard.impact[0]).toBeGreaterThan(79);
  });
});

describe("what a shot leaves on sloped land", () => {
  const hill = (): World => ({
    floor: 0,
    boxes: [],
    ground: (x, z) => terrainHeight(TEST_HILLS, x, z),
    terrain: TEST_HILLS,
  });
  // The knoll's east flank: its face tilts toward the east.
  const at = (x: number, z: number) => new THREE.Vector3(x, terrainHeight(TEST_HILLS, x, z), z);
  const faceOf = (x: number, z: number) => {
    const [dx, dz] = terrainSlope((a, b) => terrainHeight(TEST_HILLS, a, b), x, z);
    return new THREE.Vector3(-dx, 1, -dz).normalize();
  };

  it("a hole lies on the hillside's face, and its dust is thrown off that face, not straight up", async () => {
    const { range, v } = setup(await loadSim(), hill()),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    const from = at(186, -45).add(v(0, 10, 0)),
      face = faceOf(186, -45);
    expect(face.y, "a steep flank").toBeLessThan(0.9);
    // Seeded: the specks' random jitter can outweigh the face's tilt.
    let seed = 7;
    const random = vi
      .spyOn(Math, "random")
      .mockImplementation(() => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    try {
      range.fire(from, v(0, -1, 0), from, weaponById("warden"));
      for (let t = 0; t < 8; t++) range.tick(TICK);
    } finally {
      random.mockRestore();
    }
    const holes = range.holes();
    expect(holes).toHaveLength(1);
    expect(holes[0].n.dot(face)).toBeGreaterThan(0.999);
    // Dust flies off the face: on average downhill as much as up it is lifted off the slope.
    const dust = range.parts().filter((p) => p.what === "dust");
    expect(dust.length).toBeGreaterThan(0);
    const start = dust.map((p) => p.at.clone());
    range.update(0.05, camera);
    const thrown = dust.reduce((s, p, i) => s.add(p.at.clone().sub(start[i])), v(0, 0, 0)).normalize();
    expect(thrown.x).toBeGreaterThan(0.1);
  });

  it("a blood blot lies on the hillside's face, just off it, not level and half sunk", async () => {
    const { range, scene, v } = setup(await loadSim(), hill()),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    // Another player's shot meeting a body over the flank: it bleeds onto the land behind.
    const body = at(186, -45).add(v(0, 1.2, 0));
    range.fire(
      body.clone().add(v(-5, 0, 0)),
      v(1, 0, 0),
      body.clone().add(v(-4.7, 0, 0)),
      weaponById("warden"),
      "seat1",
      null,
      body,
    );
    const blots = scene.children.filter(
      (m): m is THREE.Mesh => m instanceof THREE.Mesh && m.visible && m.name === "blood",
    );
    expect(blots).toHaveLength(1);
    const p = blots[0].position,
      face = faceOf(p.x, p.z),
      up = v(0, 0, 1).applyQuaternion(blots[0].quaternion);
    expect(up.dot(face)).toBeGreaterThan(0.999);
    const off = p.clone().sub(at(p.x, p.z)).dot(face);
    expect(off).toBeGreaterThan(0.01);
    expect(off).toBeLessThan(0.02);
  });

  it("a shot into the stream leaves no hole, throws no dust off its bed and is not heard striking it; one on the bank beside it is", async () => {
    const { range, v, heard } = setup(await loadSim(), hill()),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    const dust = () => range.parts().filter((p) => p.what === "dust").length;
    const down = (x: number, z: number) => {
      const from = at(x, z).add(v(0, 10, 0));
      range.fire(from, v(0, -1, 0), from, weaponById("warden"));
      for (let t = 0; t < 8; t++) range.tick(TICK);
    };
    // The stream's middle at z 0 is x 122: its bed lies under the water there.
    expect(at(122, 0).y).toBeLessThan(streamWater(TEST_HILLS, 122, 0)!);
    down(122, 0);
    expect([range.holes().length, dust(), heard.impact.length]).toEqual([0, 0, 0]);
    down(130, 0);
    expect([range.holes().length, heard.impact.length]).toEqual([1, 1]);
    expect(dust()).toBeGreaterThan(0);
  });

  // The island's grid under the hills: land falling west of x 0 into the sea, 14 m down at x -300, 10 m at x -500.
  const sea: TerrainSpec = {
    ...TEST_HILLS,
    grid: { minX: -1000, minZ: -1000, cell: 2000, nx: 2, nz: 2, h: [0, -40, 0, -40] },
  };
  const shore = (): World => ({ floor: 0, boxes: [], ground: (x, z) => terrainHeight(sea, x, z), terrain: sea });
  const specks = (range: Range, what: string) => range.parts().filter((p) => p.what === what).length;

  it("a shot into the sea leaves no hole and throws no dust off its bed; one on the shore above it does", async () => {
    const { range, v } = setup(await loadSim(), shore()),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    const down = (x: number) => {
      const from = v(x, terrainHeight(sea, x, 0) + 10, 0);
      range.fire(from, v(0, -1, 0), from, weaponById("warden"));
      for (let t = 0; t < 8; t++) range.tick(TICK);
    };
    expect(terrainHeight(sea, -300, 0)).toBeLessThan(-12);
    down(-300);
    expect([range.holes().length, specks(range, "dust")]).toEqual([0, 0]);
    expect(terrainHeight(sea, -500, 0)).toBeGreaterThan(-12);
    down(-500);
    expect(range.holes()).toHaveLength(1);
    expect(specks(range, "dust")).toBeGreaterThan(0);
  });

  it("a box under the stream's water takes no hole and throws no dust; a board through its surface throws dust only above it", async () => {
    // Each slab drawn as well, so what keeps its hole away is the water, not a box with nothing drawn on it.
    const bed = at(122, 0).y,
      water = streamWater(TEST_HILLS, 122, 0)!,
      down = (world: World) => {
        const [{ min, max }] = world.boxes,
          slab = shape(2, max[1] - min[1], 2, 122, (min[1] + max[1]) / 2, 0);
        const { range, v } = setup(sim, world, [slab]),
          camera = new THREE.PerspectiveCamera();
        for (let i = 0; i < 4; i++) range.update(TICK, camera);
        const from = v(122, water + 10, 0);
        range.fire(from, v(0, -1, 0), from, weaponById("warden"));
        for (let t = 0; t < 8; t++) range.tick(TICK);
        return [range.holes().length, specks(range, "dust"), specks(range, "spark")];
      };
    const sim = await loadSim(),
      slab = (lo: number, hi: number, mat: Box["mat"]): World => ({
        ...hill(),
        boxes: [{ min: [121, lo, -1], max: [123, hi, 1], mat }],
      });
    expect(down(slab(bed - 0.5, (bed + water) / 2, "concrete"))).toEqual([0, 0, 0]);
    expect(down(slab(bed - 0.5, (bed + water) / 2, "plate_metal"))).toEqual([0, 0, 0]);
    // A board floating through the surface: dust where the round goes in, none where it comes out under the water.
    const [, board] = down(slab(water - 0.03, water + 0.02, "wood")),
      [, both] = down(slab(water + 0.5, water + 0.55, "wood"));
    expect([board > 0, board * 2]).toEqual([true, both]);
    expect(down(slab(water - 0.5, water + 0.3, "concrete"))[0]).toBe(1);
  });

  it("a round entering a board under the stream's water throws no dust there; its exit above the water does", async () => {
    const sim = await loadSim(),
      bed = at(122, 0).y,
      water = streamWater(TEST_HILLS, 122, 0)!;
    const { range, v } = setup(sim, {
        ...hill(),
        boxes: [{ min: [121, water - 0.03, -1], max: [123, water + 0.02, 1], mat: "wood" }],
      }),
      camera = new THREE.PerspectiveCamera();
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    const from = v(122, bed + 0.2, 0);
    range.fire(from, v(0, 1, 0), from, weaponById("warden"));
    for (let t = 0; t < 8; t++) range.tick(TICK);
    // One wood strike's dust: two puffs and ten chips.
    expect(specks(range, "dust")).toBe(12);
  });

  it("a shot into the water throws one splash a strike, broken on the surface where the round went in: a column, froth and a ring standing on it and drops up from it", async () => {
    const { range, v } = setup(await loadSim(), hill()),
      camera = new THREE.PerspectiveCamera(),
      water = streamWater(TEST_HILLS, 122, 0)!;
    camera.position.set(115, water + 1.75, 0);
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    // Slanting down into the stream from the bank: the round meets the bed beyond where it broke the surface.
    const from = v(119, water + 2, 0),
      dir = v(1, -0.6, 0).normalize();
    range.fire(from, dir, from, weaponById("warden"));
    for (let t = 0; t < 8; t++) range.tick(TICK);
    const wet = range.parts().filter((p) => p.what === "water"),
      standing = wet.filter((p) => p.v.lengthSq() === 0);
    // A column, froth and a ring, and a second, lower column one strike in two.
    expect([range.holes().length, specks(range, "dust"), standing.length >= 3 && standing.length <= 4]).toEqual([
      0,
      0,
      true,
    ]);
    const broke = from.clone().addScaledVector(dir, (water - from.y) / dir.y);
    for (const p of wet) expect(p.at.distanceTo(broke) + Math.abs(p.at.y - water)).toBeLessThan(0.05);
    expect(wet.filter((p) => p.v.y > 2).length).toBeGreaterThan(8);
    range.fire(from, dir, from, weaponById("warden"));
    for (let t = 0; t < 8; t++) range.tick(TICK);
    const both = range.parts().filter((p) => p.what === "water" && p.v.lengthSq() === 0).length;
    expect(both - standing.length >= 3 && both - standing.length <= 4).toBe(true);
  });
  it("a splash rises as a column and falls back to the water: nothing over 1.2 m up, nothing left floating", async () => {
    const { range, v } = setup(await loadSim(), hill()),
      camera = new THREE.PerspectiveCamera(),
      water = streamWater(TEST_HILLS, 122, 0)!;
    // Near enough for the near splash, whose spray is thrown up; a far one is columns standing on the water.
    camera.position.set(115, water + 1.75, 0);
    for (let i = 0; i < 4; i++) range.update(TICK, camera);
    const from = v(119, water + 2, 0),
      dir = v(1, -0.6, 0).normalize();
    range.fire(from, dir, from, weaponById("warden"));
    for (let t = 0; t < 8; t++) range.tick(TICK);
    let top = -Infinity,
      low = Infinity;
    for (let f = 0; f < 90; f++) {
      range.update(1 / 60, camera);
      for (const p of range.parts())
        if (p.what === "water") {
          top = Math.max(top, p.at.y - water);
          low = Math.min(low, p.at.y - water);
        }
    }
    expect([top > 0.3, top < 1.2, low > -0.15]).toEqual([true, true, true]);
    expect(range.parts().filter((p) => p.what === "water")).toHaveLength(0);
  });
  it("a round falling shallowly into the water splashes where its line crosses the surface, not over where it stopped on the bed", async () => {
    const water = streamWater(TEST_HILLS, 122, 0)!;
    let edge = 110;
    while (at(edge, 0).y > water - 0.05) edge += 0.1;
    for (const fall of [-0.04, -0.01]) {
      const { range, v } = setup(await loadSim(), hill()),
        camera = new THREE.PerspectiveCamera();
      for (let i = 0; i < 4; i++) range.update(TICK, camera);
      // Low over the water from its near edge, as from a bank or lying down: the round runs on under it for metres.
      const dir = v(1, fall, 0).normalize(),
        cross = v(edge + 1, water, 0),
        from = cross.clone().addScaledVector(dir, -0.6);
      range.fire(from, dir, from, weaponById("warden"));
      for (let t = 0; t < 8; t++) range.tick(TICK);
      const wet = range.parts().filter((p) => p.what === "water");
      expect(wet.length, `dir.y ${fall}`).toBeGreaterThan(0);
      for (const p of wet)
        expect(p.at.distanceTo(cross) + Math.abs(p.at.y - water), `dir.y ${fall}`).toBeLessThan(0.05);
    }
  });

  it("a shot from a stand on the shore into open sea splashes at every distance, on the tick the round gets there", async () => {
    const sim = await loadSim();
    // Deep water, and a shelf a few decimetres under it that the round strikes.
    for (const bed of [-40, SEA - 0.4])
      for (const reach of [8, 33, 49, 60, 120, 240]) {
        const open: TerrainSpec = {
          ...TEST_HILLS,
          grid: { minX: -1000, minZ: -1000, cell: 2000, nx: 2, nz: 2, h: [bed, bed, bed, bed] },
        };
        const { range, v } = setup(sim, {
            floor: 0,
            boxes: [],
            ground: (x, z) => terrainHeight(open, x, z),
            terrain: open,
          }),
          camera = new THREE.PerspectiveCamera();
        // 1.75 m over the water, looking west over it: the line goes under `reach` m out.
        const from = v(-300, SEA + 1.75, 0);
        camera.position.copy(from);
        for (let i = 0; i < 4; i++) range.update(TICK, camera);
        const dir = v(-reach, -1.75, 0).normalize(),
          cross = from.clone().addScaledVector(dir, from.distanceTo(v(-300 - reach, SEA, 0)));
        range.fire(from, dir, from, weaponById("warden"));
        let tick = -1;
        for (let t = 0; t < 40 && tick < 0; t++) {
          range.tick(TICK);
          if (specks(range, "water") > 0) tick = t;
        }
        // The first 50 m land in the tick fired; past that a tick flies at most 420 m/s.
        expect(tick, `${reach} m, bed ${bed}`).toBeGreaterThanOrEqual(0);
        expect(tick, `${reach} m, bed ${bed}`).toBeLessThanOrEqual(Math.max(0, Math.ceil((reach - 50) / (380 * TICK))));
        // On the water, beside the line: past its first 50 m the round falls, and meets the water a little short of `cross`.
        // (a near splash's second column a little to one side).
        const wet = range.parts().filter((p) => p.what === "water");
        for (const p of wet)
          expect(
            [Math.abs(p.at.y - SEA) < 0.05, Math.abs(p.at.z) < 0.15, p.at.x > cross.x - 0.15],
            `${reach} m, bed ${bed}`,
          ).toEqual([true, true, true]);
        // The near splash (8 m: spray and drops thrown) and the far one (columns, froth and a ring standing on the water).
        expect(
          wet.some((p) => p.v.lengthSq() > 0),
          `${reach} m, bed ${bed}`,
        ).toBe(reach < 20);
      }
  });

  it("a splash at sea is the near one (spray thrown) up to about 18 m off and the far one (standing columns) past it", async () => {
    const open: TerrainSpec = {
      ...TEST_HILLS,
      grid: { minX: -1000, minZ: -1000, cell: 2000, nx: 2, nz: 2, h: [-40, -40, -40, -40] },
    };
    // A shot from 1.75 m over open sea into it `reach` m out, watched for the next second from the shooter's eye.
    const spray = async (reach: number) => {
      const { range, v } = setup(await loadSim(), {
        floor: 0,
        boxes: [],
        ground: (x, z) => terrainHeight(open, x, z),
        terrain: open,
      });
      const camera = new THREE.PerspectiveCamera(58.7, 16 / 9),
        from = v(-300, SEA + 1.75, 0);
      camera.position.copy(from);
      for (let i = 0; i < 4; i++) range.update(TICK, camera);
      range.fire(from, v(-reach, -1.75, 0).normalize(), from, weaponById("warden"));
      for (let t = 0; t < 40 && specks(range, "water") === 0; t++) range.tick(TICK);
      expect(specks(range, "water")).toBeGreaterThan(0);
      let thrown = false;
      for (let f = 0; f < 60; f++) {
        range.update(1 / 60, camera);
        thrown ||= range.parts().some((p) => p.what === "water" && p.v.lengthSq() > 0);
      }
      return thrown;
    };
    expect([await spray(15), await spray(20)]).toEqual([true, false]);
  });

  it("the held gun hides a spark nearer than it truly is; a wall behind the spark shows it, seen past the gun", async () => {
    const { range } = setup(await loadSim()),
      draws = range.parts().draws,
      near = 0.02,
      camera = new THREE.PerspectiveCamera(60, 16 / 9, near, FAR);
    camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    camera.updateProjectionMatrix();
    const at = (d: number) => (FAR / (FAR - near)) * (1 - near / d),
      SPARK = 2,
      nodes = new Map<unknown, number[] | THREE.Matrix4>([
        [positionView, [0, 0, -0.3]],
        [cameraProjectionMatrixInverse, camera.projectionMatrixInverse],
      ]);
    const shown = (raw: number) => {
      const look = (draws.material as THREE.MeshBasicNodeMaterial).opacityNode as THREE.Node;
      look.traverse((n) => {
        if ((n as unknown as { value?: unknown }).value === draws.geometry.getAttribute("partLook"))
          nodes.set(n, [1, SPARK, 0, 1]);
      });
      return (
        runNode(look, {
          pixel: [800, 450],
          size: [1600, 900],
          uv: [0.5, 0.5],
          texture: [raw, 0, 0, 1],
          nodes,
        }) as number[]
      )[0];
    };
    heldScale.value = 0.3;
    try {
      // The spark 0.3 m off; the gun 0.9 m off in truth, drawn at 0.3 of that.
      expect(shown(at(0.27) / 16), "on the gun").toBe(0);
      expect(shown(at(0.5)), "before a wall").toBeGreaterThan(0.5);
      expect(shown(at(0.2)), "behind a wall").toBe(0);
    } finally {
      heldScale.value = 1;
    }
  });

  it("a round falling shallowly into the sea splashes on the tick it met the surface, where the rules have it meet it", async () => {
    let edge = -500;
    while (terrainHeight(sea, edge, 0) > SEA - 0.05) edge += 0.1;
    for (const fall of [-0.03, -0.01]) {
      const { range, v } = setup(await loadSim(), shore()),
        camera = new THREE.PerspectiveCamera();
      for (let i = 0; i < 4; i++) range.update(TICK, camera);
      // Low over the sea from the shore: the round runs on under it, spent by the water or stopped on the bed.
      const dir = v(1, fall, 0).normalize(),
        cross = v(edge + 1, SEA, 0),
        from = cross.clone().addScaledVector(dir, -0.6);
      range.fire(from, dir, from, weaponById("warden"));
      range.tick(TICK);
      const wet = range.parts().filter((p) => p.what === "water");
      expect(wet.length, `dir.y ${fall}`).toBeGreaterThan(0);
      for (const p of wet) expect(p.at.distanceTo(cross), `dir.y ${fall}`).toBeLessThan(0.05);
      for (let t = 0; t < 12; t++) range.tick(TICK);
      expect(
        range.parts().filter((p) => p.what === "water" && p.v.lengthSq() === 0),
        `dir.y ${fall}`,
      ).toHaveLength(4);
    }
  });

  it("a body shot in the sea or the stream bleeds no blot onto the bed, nor specks under the water; one on the bank does", async () => {
    const blots = (scene: THREE.Scene) =>
      scene.children.filter((m) => m instanceof THREE.Mesh && m.visible && m.name === "blood").length;
    const shot = async (world: World, body: THREE.Vector3) => {
      const { range, scene, v } = setup(await loadSim(), world),
        camera = new THREE.PerspectiveCamera();
      for (let i = 0; i < 4; i++) range.update(TICK, camera);
      range.fire(
        body.clone().add(v(0, 0, -5)),
        v(0, 0, 1),
        body.clone().add(v(0, 0, -4.7)),
        weaponById("warden"),
        "seat1",
        null,
        body,
      );
      return [blots(scene), specks(range, "blood")];
    };
    // Waist deep in the sea, hit at the hip: under the water.
    expect(await shot(shore(), new THREE.Vector3(-300, terrainHeight(sea, -300, 0) + 1, 0))).toEqual([0, 0]);
    // Standing in the stream, hit in the chest above the water: its specks fly, its blot would lie on the bed.
    const [inStream, chestSpecks] = await shot(
      hill(),
      new THREE.Vector3(122, streamWater(TEST_HILLS, 122, -1.2)! + 0.5, -1.2),
    );
    expect(inStream).toBe(0);
    expect(chestSpecks).toBeGreaterThan(0);
    expect(await shot(hill(), at(130, 0).add(new THREE.Vector3(0, 1.2, 0)))).toEqual([1, 9]);
  });
});
