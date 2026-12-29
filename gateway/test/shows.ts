import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@flyby/sdk";
import { whole } from "../src/whole.ts";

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

/** The session's own client, asking again when a block lands during a read, as the gateway does for everybody who comes through it. */
export function steady(client: Client): Client {
  const { simulateInvocation, simulateInvocations } = client;
  return {
    ...client,
    simulateInvocation: (...ask) => whole(() => simulateInvocation(...ask)),
    simulateInvocations: (...ask) => whole(() => simulateInvocations(...ask)),
  };
}
