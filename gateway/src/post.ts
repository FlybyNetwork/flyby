import { Agent, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

/** What the engine answered. */
export interface Answer {
  status: number;
  text: string;
}

/** Keeps every connection for a while, however many calls are out at once: a new one for each would use up the machine's ports.
 * The same limit counts while one is being made. */
const agent = new Agent({ keepAlive: true, maxFreeSockets: Infinity, timeout: 4000 });
/** As long as `fetch` waits for a word. */
const SILENT_MS = 300_000;

/** Asks the engine. Node's `fetch` takes twice the work for it, which each call goes through several times. */
export function post(url: string, body: string, signal?: AbortSignal, again = true, silentMs = SILENT_MS): Promise<Answer> {
  return new Promise((done, failed) => {
    const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(body) };
    const asking = request(url, { method: "POST", agent, headers, signal }, (answer) => {
      const parts: Buffer[] = [];
      answer.on("data", (part) => parts.push(part));
      answer.on("error", failed);
      answer.on("end", () => done({ status: answer.statusCode!, text: Buffer.concat(parts).toString() }));
    });
    asking.setTimeout(silentMs, () => asking.destroy(new Error("The engine does not answer")));
    asking.on("error", (e: NodeJS.ErrnoException) => {
      // A connection that was at rest may be closed at the other end just as it is used.
      if (again && asking.reusedSocket && e.code === "ECONNRESET") return post(url, body, signal, false, silentMs).then(done, failed);
      failed(e);
    });
    asking.end(body);
  });
}

/** A call runs in the next block or two, or it has met trouble, which one more look does not end. */
const SOON_MS = 100;
const SELDOM_MS = 500;
const FORGET_MS = 60_000;

/** Asks what became of a call ever less often, a fifth of its age apart: a thousand of our own that wait would keep the gateway from all else. */
export function unhurried(ask: typeof fetch): typeof fetch {
  /** By call, oldest first. */
  const asked = new Map<string, { since: number; last: number }>();
  return async (url, request) => {
    const { body, signal } = request ?? {};
    if (typeof body !== "string" || !body.includes('"getTransactionStatus"')) return ask(url, request);
    const now = performance.now();
    for (const [hash, { since }] of asked) {
      if (since > now - FORGET_MS) break;
      asked.delete(hash);
    }
    const hash = String(JSON.parse(body).params?.transactionHash);
    const call = asked.get(hash) ?? { since: now, last: now };
    asked.set(hash, call);
    const age = now - call.since;
    const wait = age < SOON_MS ? 0 : call.last + Math.min(SELDOM_MS, age / 5) - now;
    // Whoever gives up meanwhile hears it from `ask`.
    if (wait > 0) await sleep(wait, undefined, { signal: signal ?? undefined }).catch(() => {});
    call.last = performance.now();
    return ask(url, request);
  };
}
