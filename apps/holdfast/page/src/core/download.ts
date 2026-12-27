// The game's downloads: one that hangs is dropped and asked for again, one that is only slow never is.
const TICK_MS = 1000,
  HUNG_TICKS = 15,
  CODE_TICKS = 60,
  TRIES = 3,
  BACKOFF_MS = 1500;

/** A download the connection lost: not one the server refused, nor a fault in what arrived. */
export class Lost extends Error {}
/** Throws what stopped a download as Lost, but the caller's own `signal` as it is. */
export const lostBy =
  (signal?: AbortSignal | null) =>
  (e: unknown): never => {
    throw signal?.aborted || e instanceof Lost ? e : new Lost(e instanceof Error ? e.message : String(e), { cause: e });
  };
/** Whether an error may pass if asked again: the server busy or down, or the connection lost (an error with no status). */
export const mayPass = (s?: number): boolean => s === undefined || s === 408 || s === 429 || s >= 500;

/** `once`, asked again while it fails with what may pass, up to TRIES in all or until `stop` says so. */
export async function retried<T>(once: () => Promise<T>, stop = (): boolean => false): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await once();
    } catch (e) {
      if (tries >= TRIES || stop() || !mayPass((e as { status?: number } | null)?.status)) throw e;
      await new Promise((r) => setTimeout(r, BACKOFF_MS * 3 ** (tries - 1)));
    }
  }
}

let arrivals = 0,
  heard = () => {};
/** Tells `f` each time bytes of any download arrive. */
export const onArrival = (f: () => void) => {
  heard = f;
};
const arrived = () => {
  arrivals++;
  heard();
};

/** `wait`, given up once nothing has arrived on any download for `ticks`: one queued behind others is not hung. Ticks
 *  are counted, not time, as a busy page or a sleeping laptop holds up the bytes and the clock alike. */
export function unlessHung<T>(wait: Promise<T>, cut?: AbortController, ticks = HUNG_TICKS): Promise<T> {
  let seen = arrivals,
    quiet = 0;
  return new Promise<T>((done, fail) => {
    const timer = setInterval(() => {
      if (arrivals !== seen) {
        seen = arrivals;
        quiet = 0;
      } else if (++quiet >= ticks) {
        const hung = new Lost(`nothing arrived for ${(ticks * TICK_MS) / 1000} s`);
        clearInterval(timer);
        fail(hung);
        cut?.abort(hung);
      }
    }, TICK_MS);
    wait.then(done, fail).finally(() => clearInterval(timer));
  });
}

/** Code asked for by import(), failed once no file of the page has finished for CODE_TICKS. The browser tells only of
 *  whole files, not of bytes, so one file slower than that fails too; it still downloads, for the next load's cache. */
export async function codeIn<T>(load: () => Promise<T>): Promise<T> {
  const files = new PerformanceObserver(arrived);
  files.observe({ type: "resource" });
  try {
    return await unlessHung(load(), undefined, CODE_TICKS);
  } finally {
    files.disconnect();
  }
}

const signalOf = (input: RequestInfo | URL, init?: RequestInit) =>
  init?.signal ?? (input instanceof Request ? input.signal : null);

/** `net`, with a download that hangs failed: its body still arrives in pieces, for a caller that counts them. */
export const dropHung =
  (net: typeof fetch): typeof fetch =>
  async (input, init) => {
    const cut = new AbortController(),
      theirs = signalOf(input, init);
    const r = await unlessHung(
      net(input, { ...init, signal: theirs ? AbortSignal.any([theirs, cut.signal]) : cut.signal }),
      cut,
    ).catch(lostBy(theirs));
    arrived();
    if (!r.body) return r;
    const from = r.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      pull: async (to) => {
        const c = await unlessHung(from.read(), cut).catch(lostBy(theirs));
        if (c.done) return to.close();
        arrived();
        to.enqueue(c.value);
      },
      cancel: (why) => from.cancel(why),
    });
    return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
  };

/** `net`, with this site's own files read whole and asked for again when they hang, the connection drops or
 *  the server is busy or down; still refused then, it fails with the `status`. */
export function fetchAgain(net: typeof fetch): typeof fetch {
  const once = dropHung(net);
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.origin !== location.origin || method !== "GET") return net(input, init);
    const theirs = signalOf(input, init);
    return retried(
      async () => {
        const r = await once(input, init);
        if (!r.ok && mayPass(r.status))
          throw Object.assign(new Error(`${url.pathname}: ${r.status}`), { status: r.status });
        return r.body
          ? new Response(await r.arrayBuffer().catch(lostBy(theirs)), {
              status: r.status,
              statusText: r.statusText,
              headers: r.headers,
            })
          : r;
      },
      () => !!theirs?.aborted,
    );
  };
}
