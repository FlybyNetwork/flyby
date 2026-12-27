import { setTimeout as sleep } from "node:timers/promises";

/** Slow enough to keep little history, fast enough that prices stay fresh. */
const IDLE_MS = 500;
/** How long a call, or starting to follow events, counts as someone being there.
 * Longer than most timers run, but a page left open must not fill the disk. */
const LINGER_MS = 300_000;
/** Without a sign for this long nobody is there. The SDK takes someone to be at a page for 15 minutes after a touch,
 * and one that comes within 4 minutes of a call is not told here. */
const AWAY_MS = 1_200_000;
/** A council this many blocks behind is waited for, until it is within a third of that. */
const FAR_BEHIND = 300;
/** It is not waited for longer than this between blocks, which is still quick to play at. */
const WAIT_MS = 100;
/** An engine that makes a block when a call comes leaves this much between two. */
export const GAP_MS = 2;
/** Without calls it makes one this often: slowly for a council, which has to run each, and while calls make them. */
export const HEARTBEAT_MS = 100;
/** Calls a second from which they make the blocks, as an empty one in between holds up the next call, and below which they no longer do. */
const [BUSY, CALM] = [90, 60];
/** Blocks come steadily for this long after a call, or a look at a page that shows the height, which asks every second
 * or two. A stray call must not fill the disk for as long as it keeps the session awake. */
const HERE_MS = 5000;

export type Pace = ReturnType<typeof startPace>;

/** Runs the engine at full speed while someone uses it and slowly otherwise:
 * every block is history kept on disk, even an empty one. `behind` says how many blocks
 * the council has yet to run, without which nothing can go out to Stellar. An engine that makes
 * its blocks `onDemand` answers as fast while it rests, and `sent` says how many calls it was given so far. */
export function startPace(
  node: string,
  fastMs: number,
  onError: (error: unknown) => void,
  lingerMs = LINGER_MS,
  behind?: () => Promise<number | undefined>,
  onDemand = false,
  sent = () => 0,
) {
  const idleMs = Math.max(IDLE_MS, fastMs);
  const stop = new AbortController();
  // By a clock that nobody sets.
  let until = performance.now() + lingerMs;
  let here = performance.now() + HERE_MS;
  let seen = performance.now();
  let sparing = false;
  let busy = false;
  let counted = { calls: sent(), at: performance.now() };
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
    // An empty block takes a little time too, so that one asked for every 9 ms comes every 10.
    const steady = ms === fastMs && performance.now() < here && !sparing && !busy && !behind;
    return { mode: "instant", minGapMilliseconds: gap, heartbeatMilliseconds: steady ? Math.ceil(ms * 0.9) : Math.max(ms, HEARTBEAT_MS) };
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

  /** Notes that someone is there, and says whether nobody was. */
  function arrives() {
    const now = performance.now();
    const alone = now >= here;
    here = now + HERE_MS;
    seen = now;
    return alone && onDemand;
  }

  /** Those who ask meanwhile share the answer, or a silent engine would keep the last of them waiting for all. */
  const hurry = () => (speedUp ??= set(quickMs).finally(() => (speedUp = undefined)));

  async function wait() {
    const blocks = await behind?.().catch(onError);
    if (blocks === undefined) quickMs = fastMs;
    else if (blocks > FAR_BEHIND) quickMs = Math.max(fastMs, Math.min(WAIT_MS, Math.ceil(quickMs * 1.5)));
    else if (blocks < FAR_BEHIND / 3) quickMs = Math.max(fastMs, Math.floor(quickMs / 1.5));
  }

  function count() {
    const now = { calls: sent(), at: performance.now() };
    const each = ((now.calls - counted.calls) * 1000) / Math.max(1, now.at - counted.at);
    busy = each > (busy ? CALM : BUSY);
    counted = now;
  }

  const checking = (async () => {
    while (!stop.signal.aborted) {
      await wait();
      count();
      await set(performance.now() < until && !sparing ? quickMs : idleMs);
      await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  })();

  return {
    blockMs: () => blockMs,
    /** Whether nobody was there for a while, not even to look. */
    alone: (awayMs = AWAY_MS) => performance.now() >= seen + awayMs,
    /** Someone made a call or began to follow events. */
    async called() {
      const first = arrives();
      until = Math.max(until, performance.now() + lingerMs);
      if (sparing || (blockMs === quickMs && !unsure && !first)) return;
      const faster = hurry();
      if (!onDemand) await faster;
    },
    /** A page shows the height to someone. */
    shown() {
      const first = arrives();
      until = Math.max(until, here);
      if (!sparing && (blockMs !== quickMs || first)) void hurry();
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
