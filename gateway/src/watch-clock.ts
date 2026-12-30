/** Where to ask what time it is, in milliseconds. */
export const CLOCKS: Record<string, (answer: any) => number> = {
  "https://data-api.binance.vision/api/v3/time": ({ serverTime }) => serverTime,
  "https://www.okx.com/api/v5/public/time": ({ data }) => Number(data[0].ts),
  "https://api.bybit.com/v5/market/time": ({ time }) => Number(time),
  "https://api.exchange.coinbase.com/time": ({ iso }) => Date.parse(iso),
  "https://api.bitget.com/api/v2/public/time": ({ data }) => Number(data.serverTime),
};
/** Asked less often, a connection closes in between, and to open one takes longer than `WAY_MS`. */
const EVERY_MS = 2000;
/** An answer that takes longer says nothing, as the network may be slow just now. */
const WAY_MS = 500;
/** No exchange's clock is this far ahead of the servers' for long. */
const AHEAD_MS = 200;
/** Behind by more than this from one look to the next is a clock that is slow. It is guessed on from there for so much in all, which stops no
 * price by itself. */
const SLOW_MS = 10;
const GUESSED_MS = 300;
/** Servers differ by less than this in what they see of a jump. Who is further off has set its own clock. */
const APART_MS = 50;

/** Says each time by how much the clock that waits go by got ahead of the servers' since the last time, or behind with less than none: that
 * of a virtual machine can jump, or be fast by 20 ms a second. For whoever compares times with it, that looks like a network that is late.
 * But a late question or answer changes only one of two: how far the clock was ahead of the server's when it asked, and when the answer
 * came. What changed both is the clock. Two servers have to see it, as one can set its own. Without two, only a clock that was slow is taken to go
 * on so: what comes ever later would look new by it.
 *
 * `begun` is called with the first answers, as it may have jumped before them. */
export function watchClock(moved: (ms: number) => void, begun: () => void) {
  /** How far this clock is ahead of each, when it was asked and when the answer came. */
  const known = new Map<string, [asked: number, came: number]>();
  let isBusy = false, isKnown = false;
  /** The last, and the smaller of the last two if it was behind both times: once alone can be a jump. */
  let last = 0, slow = 0, guessed = 0;
  const shift = (by: number) => {
    for (const [url, [a, b]] of known) known.set(url, [a + by, b + by]);
    moved(by);
  };
  const ask = async (url: string) => {
    try {
      const from = performance.now(), answer = await fetch(url, { signal: AbortSignal.timeout(WAY_MS) });
      const time = CLOCKS[url]!(await answer.json()), to = performance.now();
      if (!(time > 0) || to - from > WAY_MS) return;
      const now: [number, number] = [from - time, to - time], was = known.get(url) ?? now;
      const [a, b] = [now[0] - was[0], now[1] - was[1]];
      return { url, now, by: a > 0 && b > 0 ? Math.min(a, b) : a < 0 && b < 0 ? Math.max(a, b) : 0 };
    } catch {
      // The others tell.
    }
  };
  const look = async () => {
    if (isBusy) return;
    isBusy = true;
    const answers = (await Promise.all(Object.keys(CLOCKS).map(ask))).filter((one) => !!one);
    isBusy = false;
    isKnown = answers.length > 1;
    if (!isKnown) {
      if (slow < -SLOW_MS && guessed - slow <= GUESSED_MS) guessed -= slow, shift(slow);
      return;
    }
    guessed = 0;
    if (!known.size) {
      for (const { url, now } of answers) known.set(url, now);
      return begun();
    }
    // The second most on either side: with too much, what is late would look new.
    const seen = answers.map(({ by }) => by).sort((a, b) => a - b);
    const by = Math.max(0, seen.at(-2)!) || Math.min(0, seen[1]!);
    [last, slow] = [by, Math.max(by, last)];
    shift(by);
    for (const { url, now, by: mine } of answers) {
      const was = known.get(url);
      // The quickest answer tells the most.
      if (!was || now[1] - now[0] < was[1] - was[0] || Math.abs(mine - by) > APART_MS) known.set(url, now);
    }
  };
  void look();
  const looking = setInterval(look, EVERY_MS);
  return {
    /** Whether something took less time than it can, so that its sender's clock is ahead. Unknown is no. */
    isAhead: (took: number) => isKnown && took < Math.min(...[...known.values()].map(([asked]) => asked)) - AHEAD_MS,
    stop: () => clearInterval(looking),
  };
}
