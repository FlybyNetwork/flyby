import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

/** Reads until the answer is the expected one, and fails with the last answer if it never is. The engine confirms a call,
 * and streams its events, some milliseconds before its own reads show it. `openFlyby` waits for that; a plain client doesn't. */
export async function shows<T>(read: () => Promise<T>, expected: T, message?: string, ms = 5000) {
  for (const end = Date.now() + ms; ; await sleep(10)) {
    const answer = await read();
    try {
      return assert.deepEqual(answer, expected, message);
    } catch (e) {
      if (Date.now() > end) throw e;
    }
  }
}
