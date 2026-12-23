import { setTimeout as sleep } from "node:timers/promises";

/** Slow enough to keep little history, fast enough that prices stay fresh. */
const IDLE_MS = 500;
/** How long a call, or starting to follow events, counts as someone being there.
 * Longer than most timers run, but a page left open must not fill the disk. */
const LINGER_MS = 300_000;

export type Pace = ReturnType<typeof startPace>;

/** Runs the engine at full speed while someone uses it and slowly otherwise:
 * every block is history kept on disk, even an empty one. */
export function startPace(
  node: string,
  fastMs: number,
  onError: (error: unknown) => void,
  lingerMs = LINGER_MS,
) {
  const idleMs = Math.max(IDLE_MS, fastMs);
  const stop = new AbortController();
  let until = Date.now() + lingerMs;
  let blockMs = fastMs;
  /** A change without an answer may have been made. */
  let unsure = false;
  let change = Promise.resolve();
  let speedUp: Promise<void> | undefined;

  function set(ms: number) {
    change = change.then(async () => {
      if (blockMs === ms && !unsure) return;
      const params = { mode: "interval", intervalMilliseconds: String(ms) };
      unsure = true;
      const answer = await fetch(node, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "dev_setBlockDriver", params }),
        signal: AbortSignal.timeout(3000),
      });
      const { error } = await answer.json();
      if (error) throw new Error(`The engine kept its speed: ${error.message}`);
      blockMs = ms;
      unsure = false;
    }).catch(onError);
    return change;
  }

  const checking = (async () => {
    while (!stop.signal.aborted) {
      await set(Date.now() < until ? fastMs : idleMs);
      await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  })();

  return {
    blockMs: () => blockMs,
    /** Someone made a call or began to follow events. */
    async called() {
      until = Date.now() + lingerMs;
      if (blockMs === fastMs && !unsure) return;
      speedUp ??= set(fastMs).finally(() => (speedUp = undefined));
      await speedUp;
    },
    async stop() {
      stop.abort();
      await checking;
    },
  };
}
