// Candles of the feed's price. The latest come from its events, one by one. For older ones the first and the last price are read
// from the events around their edges, and the lowest and highest from the feed contract, which keeps those of each second.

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

/** `later` in place of what `candles` have from its first one on. */
export const joined = (candles: Candle[], later: Candle[]) =>
  later.length ? [...candles.filter((c) => c.from < later[0]!.from), ...later] : candles;

/** Runs `job` for all of them, four at a time: a browser may keep only six connections, and an order must not wait for one. */
export async function inParallel<T>(all: T[], job: (one: T) => Promise<void>, most = 4) {
  let next = 0;
  await Promise.all(Array.from({ length: most }, async () => {
    while (next < all.length) await job(all[next++]!);
  }));
}

/** Finds the prices on both sides of a time. `page` gives some of the newest up to a block, the newest first. What it has seen is
 * kept, so the next time is found from near by. `points` has to be without gaps, the oldest first. Of a time before the first
 * price it finds nothing. */
export function finder(page: (block: number) => Promise<Point[]>, points: Point[]) {
  const seen = new Map(points.map((p) => [p.block, p]));
  /** The price right before the one of a block, where that is known. */
  const previous = new Map(points.slice(1).map((p, i) => [p.block, points[i]!]));
  /** There is no price up to this block. */
  let empty = 0;
  /** Half the blocks that a page goes back over, so that a time is looked for in the middle of one. */
  let half = 40;
  return async (at: number): Promise<{ before?: Point; after?: Point }> => {
    let known = "";
    for (let tries = 0; tries < 24; tries++) {
      let before: Point | undefined, after: Point | undefined, newest: Point | undefined;
      for (const p of seen.values()) {
        if (p.at < at && (!before || p.at > before.at)) before = p;
        if (p.at >= at && (!after || p.at < after.at)) after = p;
        if (!newest || p.at > newest.at) newest = p;
      }
      if (!after) return { before };
      const right = previous.get(after.block);
      if (right) return { before: right, after };
      const [a, b] = before ? [before, after] : [after, newest!];
      const rate = a.at === b.at ? 0.1 : (b.block - a.block) / (b.at - a.at);
      const so = `${before?.block} ${after.block}`;
      // Where the last guess brought nothing new there were no prices for a while, and it goes on from the other end.
      const guess = so === known ? Infinity
        // Blocks come faster at some times than at others, so a guess by the time alone can stay on one side.
        : before && tries % 2 === 1 ? Math.round((before.block + after.block) / 2)
        : Math.round(a.block + (at - a.at) * rate) + half;
      known = so;
      const block = Math.min(after.block - 1, guess);
      if (block <= empty) return {};
      const found = await page(block);
      if (!found.length) {
        empty = Math.max(empty, block);
        return {};
      }
      if (block === after.block - 1) previous.set(after.block, found[0]!);
      half = Math.round((found[0]!.block - found.at(-1)!.block) / 2);
      found.forEach((p, i) => {
        seen.set(p.block, p);
        if (i) previous.set(found[i - 1]!.block, p);
      });
    }
    return {};
  };
}

/** The `many` candles before the one of `now`, less those for which there was no price. */
export async function earlier(
  { find, range }: { find: ReturnType<typeof finder>; range: (second: number, seconds: number) => Promise<Range | undefined> },
  every: number, many: number, now: number,
) {
  const last = startOf(now, every);
  const edges = Array.from({ length: many + 1 }, (_, i) => last - (many - i) * every);
  const around = new Map<number, Awaited<ReturnType<typeof find>>>();
  // Those far apart first, so that each later one is found between two that are known.
  for (let step = 16; step >= 1; step /= 2) {
    await inParallel(edges.filter((at, i) => i % step === 0 && !around.has(at)), async (at) => void around.set(at, await find(at)));
  }
  const ranges = new Map<number, Range>();
  const seconds = every / 1000;
  const windows = edges.slice(0, -1).flatMap((from) => Array.from({ length: Math.ceil(seconds / WINDOW) }, (_, i) => [from, i * WINDOW] as const));
  await inParallel(windows, async ([from, skipped]) => {
    const found = await range(from / 1000 + skipped, Math.min(WINDOW, seconds - skipped));
    const so = ranges.get(from) ?? { low: Infinity, high: -Infinity };
    if (found) ranges.set(from, { low: Math.min(so.low, found.low), high: Math.max(so.high, found.high) });
  });
  return edges.slice(0, -1).flatMap((from): Candle[] => {
    const [start, end, found] = [around.get(from)!, around.get(from + every)!, ranges.get(from)];
    if (!found || !end.before || end.before.at < from) return [];
    const first = !start.before ? undefined : from - start.before.at <= PATIENCE ? start.before : start.after;
    if (!first) return [];
    const [open, close] = [first.price, end.before.price];
    return [{ from, open, close, low: Math.min(found.low, open, close), high: Math.max(found.high, open, close) }];
  });
}
