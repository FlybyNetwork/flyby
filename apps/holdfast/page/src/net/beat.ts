import type { BeatAsk } from "./beatWorker.ts";

/** What the page needs of a Worker. */
export interface BeatWorker {
  onmessage: ((e: MessageEvent<null>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(m: BeatAsk): void;
  terminate(): void;
}

const made = (): BeatWorker => new Worker(new URL("./beatWorker.ts", import.meta.url), { type: "module" });
const pageEvery = (ms: number, fn: () => void): (() => void) => {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
};

/** Online play's timer (Host.every): runs `fn` every `ms`, timed in a worker of its own so a hidden tab keeps its
 *  inputs going and is not stood in, until the returned stop. A worker that cannot start or fails is a page error,
 *  reported once, and the page's own timer (slowed while hidden) runs `fn` from then on. */
export function workerEvery(ms: number, fn: () => void, make: () => BeatWorker = made, page = pageEvery): () => void {
  let on = true,
    w: BeatWorker | null = null,
    fallen: (() => void) | null = null;
  const fall = (why: unknown) => {
    console.error(`[holdfast] online play's worker timer failed, the page's own timer runs instead: ${why}`);
    w?.terminate();
    w = null;
    fallen = page(ms, fn);
  };
  try {
    const it = (w = make());
    it.onmessage = () => {
      if (on && w === it) fn();
    };
    it.onerror = (e) => {
      e.preventDefault();
      if (on && w === it) fall(e.message || "error");
    };
    it.postMessage({ every: ms });
  } catch (e) {
    fall(e);
  }
  return () => {
    if (!on) return;
    on = false;
    if (w) {
      w.postMessage("stop");
      w.terminate();
    }
    fallen?.();
  };
}
