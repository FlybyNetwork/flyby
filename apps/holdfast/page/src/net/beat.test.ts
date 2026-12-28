import { describe, expect, it, vi } from "vitest";
import { workerEvery, type BeatWorker } from "./beat.ts";
import { beat, type BeatAsk } from "./beatWorker.ts";

/** A worker on a fake clock: the page's messages reach `beat` and its beats reach the page, as a real Worker's would. */
function fakeWorker() {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 1,
    terminated = false;
  const scope = {
    onmessage: null as ((e: MessageEvent<BeatAsk>) => void) | null,
    postMessage: (m: null) => {
      if (!terminated) w.onmessage?.({ data: m } as MessageEvent<null>);
    },
  };
  beat(scope, {
    setInterval: (fn, ms) => {
      timers.set(next, { fn, ms });
      return next++;
    },
    clearInterval: (id) => {
      timers.delete(id as unknown as number);
    },
  });
  const w: BeatWorker & { asked: BeatAsk[] } = {
    onmessage: null,
    onerror: null,
    asked: [],
    postMessage(m) {
      this.asked.push(m);
      if (!terminated) scope.onmessage?.({ data: m } as MessageEvent<BeatAsk>);
    },
    terminate() {
      terminated = true;
    },
  };
  const run = (ms: number) => {
    for (const t of [...timers.values()]) for (let i = 0; i < Math.floor(ms / t.ms); i++) t.fn();
  };
  return {
    w,
    timers,
    run,
    get terminated() {
      return terminated;
    },
  };
}

describe("online play's worker timer", () => {
  it("asks the worker for a beat every ms and runs fn on each, until stopped", () => {
    const f = fakeWorker();
    let calls = 0;
    const stop = workerEvery(
      50,
      () => {
        calls++;
      },
      () => f.w,
    );
    expect(f.w.asked).toEqual([{ every: 50 }]);
    expect([...f.timers.values()].map((t) => t.ms)).toEqual([50]);
    f.run(1000);
    expect(calls).toBe(20);
    stop();
    expect(f.w.asked.at(-1)).toBe("stop");
    expect(f.timers.size, "the worker cleared its timer").toBe(0);
    expect(f.terminated).toBe(true);
    f.run(1000);
    expect(calls, "nothing after the stop").toBe(20);
    stop();
    expect(f.w.asked.length, "a second stop sends nothing").toBe(2);
  });

  it("a beat already queued when the page stops is not run", () => {
    const f = fakeWorker();
    let calls = 0;
    const stop = workerEvery(
      50,
      () => {
        calls++;
      },
      () => f.w,
    );
    const queued = f.w.onmessage!;
    stop();
    queued({ data: null } as MessageEvent<null>);
    expect(calls).toBe(0);
  });

  /** The page's own timer, by hand: `beat()` runs every one running. */
  function pageTimer() {
    const running = new Set<() => void>(),
      asked: number[] = [];
    const page = (ms: number, fn: () => void) => {
      asked.push(ms);
      running.add(fn);
      return () => {
        running.delete(fn);
      };
    };
    return {
      page,
      asked,
      running,
      beat: () => {
        for (const f of running) f();
      },
    };
  }

  it("a worker that cannot be made is reported once and the page's own timer runs fn, until stopped", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const p = pageTimer();
      let calls = 0;
      const stop = workerEvery(
        50,
        () => {
          calls++;
        },
        () => {
          throw new Error("no workers here");
        },
        p.page,
      );
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0][0])).toMatch(/\[holdfast\].*no workers here/);
      expect(p.asked).toEqual([50]);
      p.beat();
      p.beat();
      expect(calls).toBe(2);
      stop();
      expect(p.running.size, "the page timer cleared").toBe(0);
    } finally {
      error.mockRestore();
    }
  });

  it("a worker that fails to load is reported once, ended, and the page's own timer runs fn in its place, never both", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const f = fakeWorker(),
        p = pageTimer();
      let calls = 0;
      const stop = workerEvery(
        50,
        () => {
          calls++;
        },
        () => f.w,
        p.page,
      );
      expect(p.asked, "no page timer while the worker runs").toEqual([]);
      const failed = {
        message: "script failed to load",
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      f.w.onerror!(failed as unknown as ErrorEvent);
      f.w.onerror!(failed as unknown as ErrorEvent);
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0][0])).toMatch(/\[holdfast\].*script failed to load/);
      expect(failed.defaultPrevented, "reported by the page, not again as uncaught").toBe(true);
      expect(f.terminated).toBe(true);
      expect(p.asked).toEqual([50]);
      f.w.onmessage!({ data: null } as MessageEvent<null>);
      p.beat();
      expect(calls, "the page timer's beat only, none from the failed worker").toBe(1);
      stop();
      expect(p.running.size).toBe(0);
      expect(f.w.asked, "nothing sent to the ended worker").toEqual([{ every: 50 }]);
    } finally {
      error.mockRestore();
    }
  });

  it("the worker side: a new ask replaces the running beat, stop clears it", () => {
    const f = fakeWorker();
    const posted: unknown[] = [];
    f.w.onmessage = (e) => posted.push(e.data);
    f.w.postMessage({ every: 50 });
    f.w.postMessage({ every: 20 });
    expect([...f.timers.values()].map((t) => t.ms)).toEqual([20]);
    f.run(100);
    expect(posted).toEqual([null, null, null, null, null]);
    f.w.postMessage("stop");
    expect(f.timers.size).toBe(0);
  });
});
