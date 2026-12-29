import { setTimeout as sleep } from "node:timers/promises";
import type { Clock } from "./clock.ts";

/** Gives `work` this long, or until `stop`. Not `AbortSignal.any`, which leaves some memory with a source that lives on,
 * at each of the many questions a program asks in its life. */
export async function within<T>(stop: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>) {
  const over = new AbortController();
  const end = () => over.abort(stop.aborted ? stop.reason : new DOMException("It took too long", "TimeoutError"));
  if (stop.aborted) end();
  const late = setTimeout(end, ms);
  stop.addEventListener("abort", end);
  try {
    return await work(over.signal);
  } finally {
    clearTimeout(late);
    stop.removeEventListener("abort", end);
  }
}

/** Calls `over` once nothing was `heard` for this long, unless it is `done` by then. */
export function listenFor(ms: number, over: () => void) {
  let late = setTimeout(over, ms);
  let isDone = false;
  return {
    heard: () => {
      clearTimeout(late);
      if (!isDone) late = setTimeout(over, ms);
    },
    done: () => {
      clearTimeout(late);
      isDone = true;
    },
  };
}

/** Does not keep a program running. */
const unheld: Clock["sleep"] = (ms, signal) => sleep(ms, undefined, { ref: false, signal });

/** The answer to a question that nothing can stop, or an error if it takes longer than this. */
export const answered = <T>(work: Promise<T>, ms: number, wait = unheld) => {
  const over = new AbortController();
  const late = wait(ms, over.signal).then(() => { throw new Error(`No answer in ${ms} ms`); });
  return Promise.race([work, late]).finally(() => over.abort());
};
