import { describe, expect, it } from "vitest";
import type * as THREE from "three/webgpu";
import { buildPipelines } from "./asyncPipelines.ts";

// A backend that builds each pipeline asynchronously until the test calls `finish`, and three's ready check over it.
function fake(webgpu = true) {
  const built = new Set<object>(),
    done = new Map<object, () => void>(),
    sync: object[] = [];
  const backend = {
    isWebGPUBackend: webgpu,
    createRenderPipeline(o: { pipeline: object }, p: Promise<void>[] | null) {
      if (!p) {
        sync.push(o.pipeline);
        built.add(o.pipeline);
        return;
      }
      p.push(
        new Promise((resolve) =>
          done.set(o.pipeline, () => {
            built.add(o.pipeline);
            resolve();
          }),
        ),
      );
    },
  };
  const pipes = { isReady: (o: { pipeline?: object }) => !!o.pipeline && built.has(o.pipeline) };
  const renderer = { backend, _pipelines: pipes } as unknown as THREE.WebGPURenderer;
  // What three's render does for one object: make its pipeline if new, then ask whether it can draw.
  const drawObject = (o: { pipeline: object }, isNew: boolean, list: Promise<void>[] | null = null) => {
    if (isNew) backend.createRenderPipeline(o, list);
    return pipes.isReady(o);
  };
  return { renderer, backend, pipes, drawObject, finish: (pipeline: object) => done.get(pipeline)!(), sync };
}

const settled = async (p: Promise<void>) => {
  let s = false;
  void p.then(() => {
    s = true;
  });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return s;
};

describe("buildPipelines", () => {
  it("waits for the pipelines its draw made", async () => {
    const f = fake(),
      o = { pipeline: {} };
    const p = buildPipelines(f.renderer, () => {
      expect(f.drawObject(o, true)).toBe(false);
    });
    expect(await settled(p)).toBe(false);
    f.finish(o.pipeline);
    expect(await settled(p)).toBe(true);
  });

  it("puts the backend and ready check back when the draw throws", async () => {
    const f = fake(),
      make = f.backend.createRenderPipeline,
      isReady = f.pipes.isReady;
    await expect(
      buildPipelines(f.renderer, () => {
        throw new Error("draw failed");
      }),
    ).rejects.toThrow("draw failed");
    expect(f.backend.createRenderPipeline).toBe(make);
    expect(f.pipes.isReady).toBe(isReady);
  });

  it("leaves a caller's own promise list its own", async () => {
    const f = fake(),
      o = { pipeline: {} },
      own: Promise<void>[] = [];
    const p = buildPipelines(f.renderer, () => {
      f.backend.createRenderPipeline(o, own);
    });
    expect(own).toHaveLength(1);
    expect(await settled(p)).toBe(true);
  });

  it("waits for a pipeline the draw shares with another build still under way", async () => {
    const f = fake(),
      shared = { pipeline: {} },
      again = { pipeline: shared.pipeline };
    const first = buildPipelines(f.renderer, () => f.drawObject(shared, true));
    const second = buildPipelines(f.renderer, () => {
      expect(f.drawObject(again, false)).toBe(false);
    });
    expect(await settled(second)).toBe(false);
    f.finish(shared.pipeline);
    expect(await settled(second)).toBe(true);
    await first;
  });

  it("just draws on WebGL, which would wait for animation frames a hidden tab never gives", async () => {
    const f = fake(false),
      o = { pipeline: {} };
    let draws = 0;
    await buildPipelines(f.renderer, () => {
      draws++;
      f.drawObject(o, true);
    });
    expect(draws).toBe(1);
    expect(f.sync).toEqual([o.pipeline]);
  });
});
