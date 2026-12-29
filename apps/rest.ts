import { setTimeout as sleep } from "node:timers/promises";

/** The first who comes waits for this look. */
const RESTING_MS = 50;
const AWAKE_MS = 500;
const ANSWER_MS = 3000;

/** Looks all the time whether the session rests, as nobody is there, and which of its prices the exchanges don't agree on.
 * A session that does not say so counts as awake, and its prices as good.
 * While `open` says that something is at stake, it tells the session, which then does not rest. */
export function watchRest(gateway: string, open: () => boolean = () => false) {
  let rests = false;
  let unsettled: string[] = [];
  let stopped = false;
  void (async () => {
    while (!stopped) {
      const status = await fetch(`${gateway}/status${open() ? "?open" : ""}`, { signal: AbortSignal.timeout(ANSWER_MS) })
        .then((r) => r.json() as Promise<{ resting?: boolean; feeds?: { name: string; unsettled?: boolean }[] }>)
        .catch(() => undefined);
      rests = status?.resting === true;
      unsettled = (status?.feeds ?? []).flatMap((feed) => (feed.unsettled ? feed.name : []));
      await sleep(rests ? RESTING_MS : AWAKE_MS, undefined, { ref: false });
    }
  })();
  return { rests: () => rests, isUnsettled: (feed: string) => unsettled.includes(feed), stop: () => void (stopped = true) };
}
