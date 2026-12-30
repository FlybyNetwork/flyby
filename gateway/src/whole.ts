import { setTimeout as sleep } from "node:timers/promises";

/** What the node says when a block lands while it runs a view, or between its choice of the view's time and the view. Of several
 * views in one request it then says that they exceed its limits, as it does when their answers are too large, or that they failed, as it
 * does when something in it is broken. */
const TORN = /retry the view|simulation could not complete|kSyscallErrorCodeInvalidSyscallInput|simulation batch exceeds backend limits|simulation batch failed/;
/** Whether its answer says so, in the error's `message`. That has words of the engine alone, while `id` and the error's `data`
 * repeat what the caller wrote. */
const says = (words: RegExp, answer: string) => words.test(answer) && words.test(JSON.parse(answer).error?.message);
export const isTorn = (answer: string) => says(TORN, answer);
const FAILED = /simulation batch failed/;
/** Whether such an answer can also mean that the engine is broken. */
export const isFailed = (answer: string) => says(FAILED, answer);
export const VIEW_TRIES = 20;
/** Past those it goes on for this long, as each of many short blocks can break off a long read. One at which the engine fails has only
 * this long, however slowly it fails. */
export const VIEW_MS = 5000;
const PAUSE_MS = 5;

/** Reads again when a block landed while the engine was reading. */
export async function whole<T>(read: () => Promise<T>, isBroken: (answer: T) => boolean = () => false, hasFailed: (answer: T) => boolean = () => false): Promise<T> {
  const began = performance.now();
  for (let tries = 1; ; tries++) {
    const isLast = (isFailure: boolean) => (isFailure || tries >= VIEW_TRIES) && performance.now() - began > VIEW_MS;
    try {
      const answer = await read();
      if (!isBroken(answer) || isLast(hasFailed(answer))) return answer;
    } catch (e) {
      if (!TORN.test(String(e)) || isLast(FAILED.test(String(e)))) throw e;
    }
    await sleep(PAUSE_MS);
  }
}
