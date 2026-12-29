// Candles of the feed's price. The latest come from its events, one by one. For older ones the first and the last price are read
// from the events around their edges, and the lowest and highest from the feed contract, which keeps those of each second.

import { oldestKept } from "@flyby/sdk";

export interface Point {
  at: number;
  price: number;
  block: number;
}

export interface Candle {
  /** Milliseconds, as everything here. */
  from: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface Range {
  low: number;
  high: number;
}

/** After a longer silence the last price no longer counts, as in the feed contract. */
const PATIENCE = 3000;
/** The most seconds that the contract can look through in one call. */
const WINDOW = 240;
const MOST_FAILED = 4;

const startOf = (at: number, every: number) => Math.floor(at / every) * every;

/** Counts a price in. `before` is the one before it, which was still in force when a new candle began. */
export function add(candles: Candle[], { at, price }: Point, every: number, before?: Point) {
  const last = candles.at(-1);
  const from = startOf(at, every);
  if (last && from < last.from) return;
  if (last?.from === from) {
    last.close = price;
    last.low = Math.min(last.low, price);
    last.high = Math.max(last.high, price);
    return;
  }
  const open = before && at - before.at <= PATIENCE ? before.price : price;
  candles.push({ from, open, close: price, low: Math.min(open, price), high: Math.max(open, price) });
}

/** The candles that `points` cover from their beginning. */
export function candlesOf(points: Point[], every: number) {
  const candles: Candle[] = [];
  points.forEach((point, i) => add(candles, point, every, points[i - 1]));
  if (points.length && points[0]!.at - startOf(points[0]!.at, every) > PATIENCE) candles.shift();
  return candles;
}

/** Both, with those of `later` where there are two of the same time. */
export function joined(candles: Candle[], later: Candle[]) {
  const those = new Set(later.map((c) => c.from));
  return [...candles.filter((c) => !those.has(c.from)), ...later].sort((a, b) => a.from - b.from);
}

/** `candles` as they are after `points`. The one in which those begin goes on from what is known of it: its first prices may be gone. */
export function followed(candles: Candle[], points: Point[], every: number) {
  const later = candlesOf(points, every);
  const from = points.length ? startOf(points[0]!.at, every) : NaN;
  const known = candles.find((c) => c.from === from);
  if (known) {
    if (later[0]?.from === from) later.shift();
    const prices = points.filter((p) => p.at < from + every).map((p) => p.price);
    later.unshift({ ...known, low: Math.min(known.low, ...prices), high: Math.max(known.high, ...prices), close: prices.at(-1)! });
  }
  return joined(candles, later);
}

/** Runs `job` for all of them, four at a time: a browser may keep only six connections, and an order must not wait for one. */
export async function inParallel<T>(all: T[], job: (one: T) => Promise<void>, most = 4) {
  let next = 0;
  await Promise.all(Array.from({ length: most }, async () => {
    while (next < all.length) await job(all[next++]!);
  }));
}

/** Finds the prices on both sides of a time. `page` gives some of the newest up to a block, or of all for `Infinity`, the newest
 * first. What it has seen is kept, so the next time is found from near by. `points` has to be without gaps, the oldest first. Of
 * a time before the first price it finds nothing, nor of one before the blocks that the session still has. */
export function finder(page: (block: number) => Promise<Point[]>, points: Point[]) {
  const seen = new Map(points.map((p) => [p.block, p]));
  /** The price right before the one of a block, where that is known. */
  const previous = new Map(points.slice(1).map((p, i) => [p.block, points[i]!]));
  /** There is no price up to this block. */
  let empty = 0;
  /** Whether the session has let its first blocks go. */
  let isCut = false;
  /** Half the blocks that a page goes back over, so that a time is looked for in the middle of one. */
  let half = 40;
  const keep = (found: Point[]) => found.forEach((p, i) => {
    seen.set(p.block, p);
    if (i) previous.set(found[i - 1]!.block, p);
  });
  return async (at: number): Promise<{ before?: Point; after?: Point }> => {
    let known = "";
    for (let tries = 0; tries < 24; tries++) {
      let before: Point | undefined, after: Point | undefined, newest: Point | undefined;
      for (const p of seen.values()) {
        if (p.at < at && (!before || p.at > before.at)) before = p;
        if (p.at >= at && (!after || p.at < after.at)) after = p;
        if (!newest || p.at > newest.at) newest = p;
      }
      if (!after) {
        // The newest that was seen may be old by now.
        const last = await page(Infinity);
        keep(last);
        if (last.length && last[0]!.at >= at) continue;
        return { before: last[0] ?? before };
      }
      const right = previous.get(after.block);
      if (right) return { before: right, after };
      const [a, b] = before ? [before, after] : [after, newest!];
      const rate = a.at === b.at ? 0.1 : (b.block - a.block) / (b.at - a.at);
      const so = `${before?.block} ${after.block} ${empty}`;
      // Where the last guess brought nothing new there were no prices for a while, and it goes on from the other end.
      const guess = so === known ? Infinity
        // Blocks come faster at some times than at others, so a guess by the time alone can stay on one side.
        : before && tries % 2 === 1 ? Math.round((before.block + after.block) / 2)
        : Math.round(a.block + (at - a.at) * rate) + half;
      known = so;
      // The time can be among the first prices that are left, also if the guess is from before them.
      const block = Math.min(after.block - 1, isCut ? Math.max(guess, empty + 2 * half + 1) : guess);
      if (block <= empty) return {};
      const found = await page(block).catch((e) => {
        const oldest = oldestKept(e);
        if (oldest === undefined) throw e;
        [isCut, empty] = [true, Math.max(empty, Number(oldest) - 1)];
      });
      if (!found) continue;
      if (!found.length) {
        empty = Math.max(empty, block);
        if (!isCut) return {};
        // No price in so many blocks: the next page has to go back over more.
        half = 2 * half + 1;
        continue;
      }
      if (block === after.block - 1) previous.set(after.block, found[0]!);
      half = Math.round((found[0]!.block - found.at(-1)!.block) / 2);
      keep(found);
    }
    return {};
  };
}

/** `range`, which keeps what it was told of times that are over by `now`. The second still running may get other prices. */
export function keptRanges(range: (second: number, seconds: number) => Promise<Range | undefined>, now: () => number): typeof range {
  const ranges = new Map<string, Range | undefined>();
  return async (second, seconds) => {
    const at = `${second} ${seconds}`;
    if (ranges.has(at)) return ranges.get(at);
    // A second more, as the page only guesses the session's clock.
    const isOver = (second + seconds + 1) * 1000 < now();
    const found = await range(second, seconds);
    if (isOver) ranges.set(at, found);
    return found;
  };
}

/** The candle of `now` and the `many` before it, less those for which there was no price. Those that could not be read are left out
 * too, and `failed` says why: `find` and `range` keep what they know, so asking again brings the rest. */
export async function earlier(
  { find, range }: { find: ReturnType<typeof finder>; range: (second: number, seconds: number) => Promise<Range | undefined> },
  every: number, many: number, now: number,
): Promise<{ candles: Candle[]; failed?: unknown }> {
  const last = startOf(now, every);
  const starts = Array.from({ length: many + 1 }, (_, i) => last - (many - i) * every);
  const edges = [...starts, now];
  const why: unknown[] = [];
  /** Asks no more once a few got no answer. */
  const tried = <T>(job: (one: T) => Promise<void>) => async (one: T) => {
    if (why.length < MOST_FAILED) await job(one).catch((e) => void why.push(e));
  };
  const around = new Map<number, Awaited<ReturnType<typeof find>>>();
  // Those far apart first, so that each later one is found between two that are known.
  for (let step = 16; step >= 1; step /= 2) {
    await inParallel(edges.filter((at, i) => i % step === 0 && !around.has(at)), tried(async (at) => void around.set(at, await find(at))));
  }
  const ranges = new Map<number, (Range | undefined)[]>();
  const secondsOf = (from: number) => Math.ceil((Math.min(from + every, now) - from) / 1000);
  const partsOf = (from: number) => Math.ceil(secondsOf(from) / WINDOW);
  /** The last price of a candle, if it has any. */
  const endOf = (from: number) => {
    const last = around.get(Math.min(from + every, now))?.before;
    return last && last.at >= from ? last : undefined;
  };
  const windows = starts.filter(endOf).flatMap((from) => Array.from({ length: partsOf(from) }, (_, i) => [from, i * WINDOW] as const));
  await inParallel(windows, tried(async ([from, skipped]) => {
    const found = await range(from / 1000 + skipped, Math.min(WINDOW, secondsOf(from) - skipped));
    ranges.set(from, [...ranges.get(from) ?? [], found]);
  }));
  const candles = starts.flatMap((from): Candle[] => {
    const [start, end, parts = []] = [around.get(from), endOf(from), ranges.get(from)];
    const found = parts.filter((r) => !!r);
    if (!start || !end || parts.length < partsOf(from) || !found.length) return [];
    const first = !start.before ? undefined : from - start.before.at <= PATIENCE ? start.before : start.after;
    if (!first) return [];
    const [open, close] = [first.price, end.price];
    return [{ from, open, close, low: Math.min(open, close, ...found.map((r) => r.low)), high: Math.max(open, close, ...found.map((r) => r.high)) }];
  });
  return { candles, failed: why[0] };
}
