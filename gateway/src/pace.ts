import { setTimeout as sleep } from "node:timers/promises";

/** Slow enough to keep little history, fast enough that prices stay fresh. */
const IDLE_MS = 500;
/** An engine that answers a call at once rests at a price a second, which is as slow as they may come: the feed starts
 * over after three seconds without one, and Tapline sells nothing for a minute after that. */
export const REST_MS = 1000;
/** Longer than from one price to the next, or an empty block would come between any two. */
const REST_HEARTBEAT_MS = 1500;
/** How long it stays up for whoever says that something of theirs is open. */
const OPEN_MS = 5000;
/** The first call after a rest waits no longer than this for the prices of now. */
const WAKE_MS = 500;
/** How long a call, or starting to follow events, counts as someone being there.
 * Longer than most timers run, but a page left open must not fill the disk. */
const LINGER_MS = 300_000;
/** A council this many blocks behind is waited for, until it is within a third of that. */
const FAR_BEHIND = 300;
/** It is not waited for longer than this between blocks, which is still quick to play at. */
const WAIT_MS = 100;
/** While a session with a council opens, a block comes this seldom: its members can only start once it is open, and have to run all of them. */
export const OPENING_MS = 250;
/** Members that were there and do not answer are waited for this long. */
const GONE_MS = 5000;
/** An engine that makes a block when a call comes leaves this much between two. */
export const GAP_MS = 2;
/** Without calls it makes one this often: slowly for a council that is behind, as it has to run each, and while calls make them. */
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
 * its blocks `onDemand` answers as fast while it rests, and `sent` says how many calls it was given so far.
 * It does not rest while `owes` says that somebody waits for a payout. */
export function startPace(
  node: string,
  fastMs: number,
  onError: (error: unknown) => void,
  lingerMs = LINGER_MS,
  behind?: () => Promise<number | undefined>,
  onDemand = false,
  sent = () => 0,
  owes = () => false,
) {
  const idleMs = Math.max(IDLE_MS, fastMs);
  const restMs = Math.max(REST_MS, fastMs);
  const stop = new AbortController();
  // By a clock that nobody sets.
  let until = performance.now() + lingerMs;
  let here = performance.now() + HERE_MS;
  /** Until when somebody has something open. */
  let open = 0;
  let resting = false;
  const wakers = new Set<() => Promise<unknown>>();
  let waking: Promise<unknown> | undefined;
  let sparing = false;
  let busy = false;
  let counted = { calls: sent(), at: performance.now() };
  let blockMs = fastMs;
  /** The most that the council can keep up with, as far as we know. */
  let quickMs = fastMs;
  /** When enough of the council were last there. */
  let seenAt: number | undefined;
  /** Unknown is not enough: with too few members there, what they have to run grows with each block. */
  let keepsUp = !behind;
  /** What the engine was last told. It starts at full speed, or slowly for a council. */
  let told = behind ? "" : JSON.stringify({ ...driver(fastMs), ...(onDemand && { heartbeatMilliseconds: HEARTBEAT_MS }) });
  /** A change without an answer may have been made. */
  let unsure = false;
  let change = Promise.resolve();
  let speedUp: Promise<void> | undefined;

  function driver(ms: number) {
    if (!onDemand) return { mode: "interval", intervalMilliseconds: String(ms) };
    // Calls of background programs come while it rests too, and a council that is behind has to be waited for then as well.
    const gap = sparing ? Math.min(ms, idleMs) : quickMs > fastMs ? quickMs : GAP_MS;
    // An empty block takes a little time too, so that one asked for every 9 ms comes every 10.
    const steady = ms === fastMs && performance.now() < here && !sparing && !busy && keepsUp;
    return { mode: "instant", minGapMilliseconds: gap, heartbeatMilliseconds: steady ? Math.ceil(ms * 0.9) : ms === REST_MS ? REST_HEARTBEAT_MS : Math.max(ms, HEARTBEAT_MS) };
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
    return alone && onDemand;
  }

  /** Whoever comes while it wakes waits for the same prices. */
  function wake() {
    if (waking || performance.now() < until) return waking;
    resting = false;
    // Also with little room left, or the price of now would wait for the next slow block.
    void hurry();
    const all = Promise.all([...wakers].map((waker) => waker().catch(onError)));
    const mine = Promise.race([all, sleep(WAKE_MS, undefined, { ref: false })]).then(() => {
      if (waking === mine) waking = undefined;
    });
    return (waking = mine);
  }

  /** Without an answer it is taken to owe. */
  function isOwing() {
    try {
      return owes();
    } catch (e) {
      onError(e);
      return true;
    }
  }

  /** Those who ask meanwhile share the answer, or a silent engine would keep the last of them waiting for all. */
  const hurry = () => (speedUp ??= set(quickMs).finally(() => (speedUp = undefined)));

  async function wait() {
    const blocks = await behind?.().catch(onError);
    const now = performance.now();
    if (blocks !== undefined) seenAt = now;
    else if (seenAt !== undefined && now < seenAt + GONE_MS) return;
    // Until they come nothing can go to Stellar, and each has to run all that was made without it.
    if (blocks === undefined) quickMs = behind && seenAt === undefined ? Math.max(fastMs, WAIT_MS) : fastMs;
    else if (blocks > FAR_BEHIND) quickMs = Math.max(fastMs, Math.min(WAIT_MS, Math.ceil(quickMs * 1.5)));
    else if (blocks < FAR_BEHIND / 3) quickMs = Math.max(fastMs, Math.floor(quickMs / 1.5));
    keepsUp = !behind || (blocks !== undefined && quickMs === fastMs);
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
      const now = performance.now();
      const isAlone = now >= until;
      resting = onDemand && isAlone && now >= open && !isOwing();
      await set(!isAlone && (!sparing || waking) ? quickMs : resting ? restMs : idleMs);
      await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  })();

  return {
    /** One that was just woken takes calls at once, before the engine confirms its new speed. */
    blockMs: () => (speedUp ? quickMs : blockMs),
    /** Whether nobody is there, so that no program has to wait for anyone. That is so on any engine. */
    alone: () => performance.now() >= until,
    /** Whether besides that nobody has anything open or waits for a payout, so that a price a second will do. */
    resting: () => resting,
    /** Has `waker` post the price of now before the first call goes on once nobody was there. */
    onWake: (waker: () => Promise<unknown>) => {
      wakers.add(waker);
      return () => {
        wakers.delete(waker);
      };
    },
    /** Somebody has something open, so it may slow down but not rest. */
    held() {
      open = performance.now() + OPEN_MS;
    },
    /** Someone made a call or began to follow events. */
    async called() {
      const first = arrives();
      const woken = wake();
      until = Math.max(until, performance.now() + lingerMs);
      const isFast = sparing || (blockMs === quickMs && !unsure && !first);
      const faster = isFast ? undefined : hurry();
      if (!onDemand) await faster;
      await woken;
    },
    /** A page shows the height to someone. */
    shown() {
      const first = arrives();
      void wake();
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
