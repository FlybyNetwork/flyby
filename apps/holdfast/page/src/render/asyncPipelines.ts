import type * as THREE from "three/webgpu";

interface Backend {
  isWebGPUBackend?: boolean;
  createRenderPipeline(o: { pipeline: object }, p: Promise<void>[] | null): void;
}
interface Pipelines {
  isReady(o: { pipeline?: object }): boolean;
}

// A pipeline still building, by three's cache entry, so a draw that shares it with another build waits for it too.
const building = new WeakMap<object, Promise<void>>();

/** Runs `draw` with every render pipeline it asks for made the async way and resolves once all are built, so they build
 *  side by side: made mid-draw, the graphics process builds them one after another (seconds on a Windows PC). Three skips
 *  a draw whose pipeline is not ready, so `draw` shows nothing; the caller draws again for real. WebGL waits for its
 *  programs on animation frames, which a hidden tab never gives, so there `draw` just draws. */
export async function buildPipelines(renderer: THREE.WebGPURenderer, draw: () => void): Promise<void> {
  const backend = renderer.backend as unknown as Backend;
  if (backend.isWebGPUBackend !== true) return draw();
  const pipes = (renderer as unknown as { _pipelines: Pipelines })._pipelines;
  const make = backend.createRenderPipeline,
    isReady = pipes.isReady,
    made: Promise<void>[] = [],
    waits = new Set<Promise<void>>();
  backend.createRenderPipeline = (o, p) => {
    const list = p ?? made,
      n = list.length;
    make.call(backend, o, list);
    if (list.length > n) building.set(o.pipeline, list[n]);
  };
  pipes.isReady = (o) => {
    const ready = isReady.call(pipes, o),
      wait = !ready && o.pipeline && building.get(o.pipeline);
    if (wait) waits.add(wait);
    return ready;
  };
  try {
    draw();
  } finally {
    backend.createRenderPipeline = make;
    pipes.isReady = isReady;
  }
  await Promise.all([...made, ...waits]);
}
