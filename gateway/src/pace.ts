import { setTimeout as sleep } from "node:timers/promises";

/** Slow enough to keep little history, fast enough that prices stay fresh. */
const IDLE_MS = 200;
/** How long one call counts as someone being there. */
const LINGER_MS = 10_000;

export type Pace = ReturnType<typeof startPace>;

/** Runs the engine at full speed while someone uses it and slowly otherwise:
 * every block is history kept on disk, even an empty one. */
export function startPace(node: string, fastMs: number, onError: (error: unknown) => void) {
  const idleMs = Math.max(IDLE_MS, fastMs);
  const stop = new AbortController();
  let watching = 0;
  let until = Date.now() + LINGER_MS;
  let blockMs = fastMs;
  let change = Promise.resolve();

  function set(ms: number) {
    change = change.then(async () => {
      if (blockMs === ms) return;
      const params = { mode: "interval", intervalMilliseconds: String(ms) };
      const answer = await fetch(node, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "dev_setBlockDriver", params }),
      });
      const { error } = await answer.json();
      if (error) throw new Error(`The engine kept its speed: ${error.message}`);
      blockMs = ms;
    }).catch(onError);
    return change;
  }

  const checking = (async () => {
    while (!stop.signal.aborted) {
      await set(watching || Date.now() < until ? fastMs : idleMs);
      await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  })();

  return {
    blockMs: () => blockMs,
    /** Someone made a call. */
    async called() {
      until = Date.now() + LINGER_MS;
      if (blockMs !== fastMs) await set(fastMs);
    },
    /** Someone is following events until the returned function is called. */
    watch() {
      watching++;
      void set(fastMs);
      return () => {
        watching--;
        until = Math.max(until, Date.now() + LINGER_MS);
      };
    },
    async stop() {
      stop.abort();
      await checking;
    },
  };
}
