import type { PriceSource } from "./prices.ts";

const API = "https://api.stellarindex.io/v1/price/tip/stream";
/** It says something every five seconds. */
const SILENT_MS = 8000;
const DEAD_MS = 20_000;
/** An average is sent as it is made. One older than this is the last there was before trading stopped. */
const OLD_MS = 5000;
/** A stream that repeats itself or runs behind. Leaves room for two clocks that differ. */
const LATE_MS = 10_000;
const RETRY_MS = 5000;

/** Follows Stellar Index's average over exchanges, such as `crypto:BTC` or `native`,
 * in dollars. One that Stellar Index itself warns of is marked: it may stop another price, but not vouch for one. */
export function stellarIndex(asset: string, api = API, silentMs = SILENT_MS, deadMs = DEAD_MS): PriceSource {
  const stopped = new AbortController();
  let last: ReturnType<PriceSource["latest"]>;
  let retry: NodeJS.Timeout | undefined;

  function take(message: string) {
    const field = (name: string) => message.match(new RegExp(`^${name}: ?(.*)$`, "m"))?.[1];
    const event = field("event");
    if (event === "price_withheld") last = undefined;
    if (event !== "tip_update") return;
    const { data, as_of, flags } = JSON.parse(field("data")!);
    const price = Number(data.price);
    // Its own clock says when it traded, and ours whether that is a word from long ago.
    const fresh = Date.parse(as_of) - Date.parse(data.observed_at) < OLD_MS && Math.abs(Date.now() - Date.parse(as_of)) < LATE_MS;
    const sound = price > 0 && fresh && !flags.stale;
    last = sound ? { price, at: Date.now(), isDoubted: !!flags.divergence_warning } : undefined;
  }

  async function follow() {
    const quiet = new AbortController();
    const timer = setTimeout(() => quiet.abort(), deadMs);
    try {
      const query = new URLSearchParams({ asset, quote: "fiat:USD", window_seconds: "5" });
      const signal = AbortSignal.any([stopped.signal, quiet.signal]);
      const answer = await fetch(`${api}?${query}`, { signal });
      if (!answer.ok || !answer.body) return;
      let text = "";
      for await (const part of answer.body.pipeThrough(new TextDecoderStream())) {
        const messages = (text + part).split("\n\n");
        text = messages.pop()!;
        for (const message of messages) {
          // Its keepalives go on when its prices have stopped.
          if (/^event:/m.test(message)) timer.refresh();
          take(message);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  const run = () =>
    void follow()
      .catch(() => {})
      .finally(() => {
        if (!stopped.signal.aborted) retry = setTimeout(run, RETRY_MS);
      });
  run();
  return {
    latest: () => (last && Date.now() - last.at < silentMs ? last : undefined),
    stop: () => {
      clearTimeout(retry);
      stopped.abort();
    },
  };
}

/** The first source's price, unless the second has one that is further off than `most`,
 * a share of the price. A second source that is away stops nothing. */
export function checked(first: PriceSource, second: PriceSource, most: number): PriceSource {
  return {
    latest: () => {
      const now = first.latest();
      const other = second.latest();
      if (now && other && Math.abs(now.price / other.price - 1) > most) return undefined;
      return now;
    },
    stop: () => {
      first.stop();
      second.stop();
    },
  };
}

/** Whether a source has a price that it stands by. */
export function vouches(source: PriceSource) {
  const now = source.latest();
  return !!now && !now.isDoubted;
}

/** The price only while at least one of the others stands by one too, so that a single exchange
 * is never believed alone. They are stopped by whoever compares them. */
export const backed = (source: PriceSource, ...others: PriceSource[]): PriceSource => ({
  latest: () => (others.some(vouches) ? source.latest() : undefined),
  stop: source.stop,
});

/** One exchange's price, only while the second source has one that agrees. With `isAlone` also while the second is away. */
export function seconded(first: PriceSource, second: PriceSource, most: number, isAlone: boolean): PriceSource {
  const near = checked(first, second, most);
  return isAlone ? near : backed(near, second);
}
