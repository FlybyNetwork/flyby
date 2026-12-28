import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sourceText } from "../../sourceText.ts";
import * as THREE from "three/webgpu";
import { SunLight } from "three/addons/lights/SunLight.js";
import { dropHung } from "../../core/download.ts";
import { createYards } from "../../play/dockYard.ts";
import { float } from "three/tsl";
import { runNode } from "../runNode.fixture.ts";
import { BAKE_TICKS, bakeIn, ribsShown, saltSets } from "./bake.ts";
import type { Baked, SetPixels } from "./bakeWorker.ts";
import { SET_DEFS, SETS } from "./glsl.ts";

const sheet = (n: number) => new Uint8Array(2 * 2 * 4).fill(n);
const pixels: Record<string, SetPixels> = { paint: { size: 2, albedo: sheet(1), orm: sheet(2), normal: sheet(3) } };

class Fake {
  onmessage: ((e: { data: Baked }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  asked = 0;
  ended = false;
  postMessage() {
    this.asked++;
  }
  terminate() {
    this.ended = true;
  }
  says(data: Baked) {
    this.onmessage!({ data });
  }
}
const tick = (s = 0) => vi.advanceTimersByTimeAsync(s * 1000);

describe("the yard's texture baker", () => {
  let errors: string[];
  beforeEach(() => {
    vi.useFakeTimers();
    errors = [];
    vi.stubGlobal("reportError", (e: Error) => errors.push(e.message));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  const begin = () => {
    const made: Fake[] = [],
      said: string[] = [];
    const bake = bakeIn(
      () => {
        made.push(new Fake());
        return made.at(-1) as unknown as Worker;
      },
      (line) => said.push(line),
    );
    let sets: Record<string, SetPixels> | null | undefined;
    void bake.sets.then((s) => {
      sets = s;
    });
    return { made, said, bake, sets: () => sets };
  };

  it("starts at once, bakes on the word and is ended with its answer", async () => {
    const { made, said, bake, sets } = begin();
    made[0].says({ up: true });
    // The graphics card takes its time: a worker that waits for the word is not a silent one.
    await tick(300);
    expect(made.map((w) => w.asked)).toEqual([0]);
    bake.go();
    await tick();
    expect(made[0].asked).toBe(1);
    made[0].says({ sets: pixels });
    await tick();
    expect([sets(), made[0].ended]).toEqual([pixels, true]);
    await tick(300);
    expect([made.length, said, errors]).toEqual([1, [], []]);
  });

  it("is asked for again after 1.5 and 4.5 s when it cannot start, dies or sends what cannot be read", async () => {
    const early = (w: Fake) => w.onerror!();
    const late = (fault: (w: Fake) => void) => async (w: Fake) => {
      w.says({ up: true });
      await tick();
      fault(w);
    };
    for (const fault of [early, late((w) => w.onerror!()), late((w) => w.onmessageerror!())]) {
      const { made, bake, sets } = begin();
      bake.go();
      for (const wait of [1.5, 4.5]) {
        const n = made.length;
        await fault(made[n - 1]);
        await tick(wait - 0.1);
        expect([made.length, made[n - 1].ended]).toEqual([n, true]);
        await tick(0.1);
        expect(made.length).toBe(n + 1);
      }
      made[2].says({ up: true });
      await tick();
      made[2].says({ sets: pixels });
      await tick();
      expect([sets(), errors]).toEqual([pixels, []]);
    }
  });

  it("leaves the yard and the dock drawn plain, with a page error, when it cannot be had", async () => {
    const dies = begin();
    dies.bake.go();
    for (const wait of [1.5, 4.5, 0]) {
      dies.made.at(-1)!.onerror!();
      await tick(wait);
    }
    expect([dies.sets(), dies.made.length]).toEqual([null, 3]);
    const refused = bakeIn(() => {
      throw new Error("no workers");
    });
    await tick(6);
    // Failed before the word: told once the word comes.
    expect(errors.length).toBe(1);
    refused.go();
    expect(await refused.sets).toBeNull();
    expect(errors).toEqual(
      ["its worker could not start or stopped", "no workers"].map((why) => `code yard and dock drawn plain: ${why}`),
    );

    const scene = new THREE.Scene();
    createYards(scene, () => 0, new SunLight(), (await dies.bake.sets) as null);
    expect(scene.children.map((c) => c.name)).toEqual(["dock:plain", "codeYard:plain"]);
  });

  it("is never dropped while downloads still arrive, and holds the load two minutes after the last byte at most", async () => {
    const net = dropHung(async () => new Response("x"));
    // Each phase: the worker's script on its way, then a software card's bake.
    for (const up of [false, true]) {
      errors = [];
      const { made, bake, sets } = begin();
      bake.go();
      if (up) made[0].says({ up: true });
      for (let s = 0; s < 600; s += 20) {
        await net("/pack");
        await tick(20);
      }
      expect([made.length, made[0].ended, sets()]).toEqual([1, false, undefined]);
      await net("/pack");
      await tick(BAKE_TICKS);
      expect(sets()).toBeUndefined();
      await tick(1);
      expect([sets(), made.every((w) => w.ended), errors]).toEqual([
        null,
        true,
        ["code yard and dock drawn plain: nothing arrived for 120 s"],
      ]);
      // A script that hangs is asked for again meanwhile, and nothing is asked for once the game has gone on.
      const n = made.length;
      expect(n).toBe(up ? 1 : 2);
      await tick(600);
      expect(made.length).toBe(n);
    }
  });

  /** bakeWorker.ts itself behind a page's worker, each start with the next of `contexts`. */
  const real = (contexts: unknown[]) => {
    let started = 0;
    const bake = bakeIn(() => {
      const page = new Fake(),
        context = contexts[started++],
        scope = { onmessage: null as (() => void) | null, postMessage: (m: Baked) => page.says(m) };
      page.postMessage = () => scope.onmessage!();
      void (async () => {
        vi.resetModules();
        vi.stubGlobal(
          "OffscreenCanvas",
          class {
            getContext() {
              return context;
            }
          },
        );
        vi.stubGlobal("self", scope);
        await import("./bakeWorker.ts");
      })();
      return page as unknown as Worker;
    });
    bake.go();
    return { bake, started: () => started };
  };
  const broken = (lost: boolean) => ({
    createBuffer() {
      throw new Error("refused");
    },
    isContextLost: () => lost,
  });

  it("is started once more when its context is missing or lost, and not when a shader is refused", async () => {
    vi.useRealTimers();
    for (const [contexts, starts, why] of [
      [[null, broken(false)], 2, "refused"],
      [[broken(true), broken(false)], 2, "refused"],
      [[null, null, null], 2, "no WebGL2 context"],
      [[broken(false), broken(false)], 1, "refused"],
    ] as const) {
      errors = [];
      const { bake, started } = real([...contexts]);
      expect(await bake.sets).toBeNull();
      expect([started(), errors]).toEqual([starts, [`code yard and dock drawn plain: ${why}`]]);
    }
  });

  it("bakes with the second worker's context after a first with none", async () => {
    const { made, bake, sets } = begin();
    made[0].says({ up: true });
    bake.go();
    await tick();
    made[0].says({ failed: "no WebGL2 context", lost: true });
    await tick();
    expect([made.length, made[0].ended]).toEqual([2, true]);
    made[1].says({ up: true });
    await tick();
    made[1].says({ sets: pixels });
    await tick();
    expect([sets(), errors]).toEqual([pixels, []]);
  });

  it("lays the bytes it was sent into repeating, mipmapped textures", () => {
    const { paint } = saltSets(pixels, 4);
    expect([paint.albedo, paint.orm, paint.normal].map((t) => (t as THREE.DataTexture).image.data)).toEqual([
      pixels.paint.albedo,
      pixels.paint.orm,
      pixels.paint.normal,
    ]);
    for (const t of [paint.albedo, paint.orm, paint.normal])
      expect([t.wrapS, t.wrapT, t.minFilter, t.magFilter, t.generateMipmaps, t.anisotropy, t.version]).toEqual([
        THREE.RepeatWrapping,
        THREE.RepeatWrapping,
        THREE.LinearMipmapLinearFilter,
        THREE.LinearFilter,
        true,
        4,
        1,
      ]);
    expect(paint.tile).toEqual([2.5, 2.5]);
  });

  it("starts before the graphics card is asked for, bakes once it has answered, and is waited for where the yard is built", () => {
    const main = sourceText(new URL("../../game.ts", import.meta.url));
    const order = [
      "bakeIn(() => new Worker(",
      "await startGpu()",
      "yard?.go()",
      "Engine.create(",
      "await yard?.sets",
      "createYards(scene",
    ].map((x) => main.indexOf(x));
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe("a ribbed sheet from afar", () => {
  it("shows its ribs whole from six and a quarter pixels each, less and less as they narrow, and none under two and a half", () => {
    const shown = [20, 8, 6, 4, 3, 2.5, 1, 0.1].map((px) => (runNode(ribsShown(float(1 / px)), {}) as number[])[0]);
    expect([shown[0], shown[1]]).toEqual([1, 1]);
    for (let i = 2; i < 6; i++) expect(shown[i]).toBeLessThan(shown[i - 1]);
    for (const s of shown.slice(5)) expect(s).toBeCloseTo(0, 9);
  });

  it("comes to the average of the ribs it bakes", () => {
    const { bump, tile, ribs } = SET_DEFS.corrugated,
      src = SETS.corrugated;
    for (const line of [
      `float w = uv.x * ${ribs!.count}.0; float cz = 0.5 + 0.5 * cos(w * TAU);`,
      "float h = cz * 0.9 +",
      "mix(0.72, 1.0, smoothstep(0.0, 0.6, cz))",
    ])
      expect(src).toContain(line);
    // The normal pass adds two kernels, each the whole slope: it bakes twice the height's.
    const steep = (2 * 0.45 * bump * 0.001 * Math.PI * 2 * ribs!.count) / tile[0],
      n = 1000;
    let light = 0,
      ao = 0;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      light += 1 / Math.hypot(1, steep * Math.sin(a)) / n;
      ao += THREE.MathUtils.lerp(0.72, 1, THREE.MathUtils.smoothstep(0.5 + 0.5 * Math.cos(a), 0, 0.6)) / n;
    }
    expect(light).toBeCloseTo(ribs!.light, 2);
    expect(ao).toBeCloseTo(ribs!.ao, 2);
  });
});
