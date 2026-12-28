import { setTimeout as sleep } from "node:timers/promises";

const LOOK_MS = 150;
const ANSWER_MS = 3000;

/** Looks all the time whether the session rests, as nobody is there. A session that does not say so counts as awake.
 * While `open` says that something is at stake, it tells the session, which then does not rest. */
export function watchRest(gateway: string, open: () => boolean = () => false) {
  let rests = false;
  let stopped = false;
  void (async () => {
    while (!stopped) {
      const status = await fetch(`${gateway}/status${open() ? "?open" : ""}`, { signal: AbortSignal.timeout(ANSWER_MS) })
        .then((r) => r.json() as Promise<{ resting?: boolean }>)
        .catch(() => undefined);
      rests = status?.resting === true;
      await sleep(LOOK_MS, undefined, { ref: false });
    }
  })();
  return { rests: () => rests, stop: () => void (stopped = true) };
}
