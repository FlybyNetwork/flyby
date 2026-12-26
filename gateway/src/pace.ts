import { setTimeout as sleep } from "node:timers/promises";

/** Slow enough to keep little history, fast enough that prices stay fresh. */
const IDLE_MS = 500;
/** How long a call, or starting to follow events, counts as someone being there.
 * Longer than most timers run, but a page left open must not fill the disk. */
const LINGER_MS = 300_000;
/** A council this many blocks behind is waited for, until it is within a third of that. */
const FAR_BEHIND = 300;
/** It is not waited for longer than this between blocks, which is still quick to play at. */
const WAIT_MS = 100;
/** An engine that makes a block when a call comes leaves this much between two, and without calls
 * makes one now and then, for whoever looks at the time. */
export const GAP_MS = 2;
export const HEARTBEAT_MS = 100;
/** While a page shows the height, it is to run: this comes to some hundred blocks a second. */
export const SHOWN_MS = 9;
/** How long a page that shows it counts, which asks again every second or two. */
const SHOWS_MS = 5000;
/** With more calls than this in a second they make the blocks, and an empty one between would hold up the next call. */
const BUSY = 20;

export type Pace = ReturnType<typeof startPace>;

/** Runs the engine at full speed while someone uses it and slowly otherwise:
 * every block is history kept on disk, even an empty one. `behind` says how many blocks
 * the council has yet to run, without which nothing can go out to Stellar. An engine that makes
 * its blocks `onDemand` answers as fast while it rests. */
export function startPace(
  node: string,
  fastMs: number,
  onError: (error: unknown) => void,
  lingerMs = LINGER_MS,
  behind?: () => Promise<number | undefined>,
  onDemand = false,
) {
  const idleMs = Math.max(IDLE_MS, fastMs);
  const stop = new AbortController();
  let until = Date.now() + lingerMs;
  let sparing = false;
  let shownUntil = 0;
  let calls = 0;
  let busy = false;
  let blockMs = fastMs;
  /** The most that the council can keep up with, as far as we know. */
  let quickMs = fastMs;
  /** What the engine was last told. It starts at full speed. */
  let told = JSON.stringify({ ...driver(fastMs), ...(onDemand && { heartbeatMilliseconds: HEARTBEAT_MS }) });
  /** A change without an answer may have been made. */
  let unsure = false;
  let change = Promise.resolve();
  let speedUp: Promise<void> | undefined;

  function driver(ms: number) {
    if (!onDemand) return { mode: "interval", intervalMilliseconds: String(ms) };
    // Calls of background programs come while it rests too, and a council that is behind has to be waited for then as well.
    const gap = sparing ? ms : quickMs > fastMs ? quickMs : GAP_MS;
    const shown = Date.now() < shownUntil && !busy && !sparing && quickMs === fastMs;
    return { mode: "instant", minGapMilliseconds: gap, heartbeatMilliseconds: shown ? SHOWN_MS : Math.max(ms, HEARTBEAT_MS) };
  }

  function set(ms: number) {
    change = change.then(async () => {
      const params = driver(ms);
      if (told === JSON.stringify(params) && !unsure) return;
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
      told = JSON.stringify(params);
      unsure = false;
    }).catch(onError);
    return change;
  }

  async function wait() {
    const blocks = await behind?.().catch(onError);
    if (blocks === undefined) quickMs = fastMs;
    else if (blocks > FAR_BEHIND) quickMs = Math.max(fastMs, Math.min(WAIT_MS, Math.ceil(quickMs * 1.5)));
    else if (blocks < FAR_BEHIND / 3) quickMs = Math.max(fastMs, Math.floor(quickMs / 1.5));
  }

  const checking = (async () => {
    while (!stop.signal.aborted) {
      await wait();
      [busy, calls] = [calls > BUSY, 0];
      await set(Date.now() < until && !sparing ? quickMs : idleMs);
      await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  })();

  return {
    blockMs: () => blockMs,
    /** Someone made a call or began to follow events. */
    async called() {
      calls++;
      until = Date.now() + lingerMs;
      if (sparing || (blockMs === quickMs && !unsure)) return;
      speedUp ??= set(quickMs).finally(() => (speedUp = undefined));
      if (!onDemand) await speedUp;
    },
    /** A page shows the height to someone. */
    shown() {
      const already = Date.now() < shownUntil;
      shownUntil = Date.now() + SHOWS_MS;
      if (onDemand && !already) void set(blockMs);
    },
    /** Whether to run slowly even with someone there. */
    spare(yes: boolean) {
      sparing = yes;
    },
    async stop() {
      stop.abort();
      await checking;
    },
  };
}
