import { Agent, request } from "node:http";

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

/** Asks the engine, and tells `heard` of each part of the answer. Node's `fetch` takes twice the work for it, which each call goes
 * through several times. */
export function post(url: string, body: string, signal?: AbortSignal, again = true, silentMs = SILENT_MS, heard?: (bytes: number) => void): Promise<Answer> {
  return new Promise((done, failed) => {
    const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(body) };
    const asking = request(url, { method: "POST", agent, headers, signal }, (answer) => {
      const parts: Buffer[] = [];
      answer.on("data", (part) => {
        parts.push(part);
        heard?.(part.length);
      });
      answer.on("error", failed);
      answer.on("end", () => done({ status: answer.statusCode!, text: Buffer.concat(parts).toString() }));
    });
    asking.setTimeout(silentMs, () => asking.destroy(new Error("The engine does not answer")));
    asking.on("error", (e: NodeJS.ErrnoException) => {
      // A connection that was at rest may be closed at the other end just as it is used.
      if (again && asking.reusedSocket && e.code === "ECONNRESET") return post(url, body, signal, false, silentMs, heard).then(done, failed);
      failed(e);
    });
    asking.end(body);
  });
}
