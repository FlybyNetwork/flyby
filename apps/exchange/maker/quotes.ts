// What the market maker offers. Prices are in book units, amounts in lots or in
// the quote token's smallest unit.

import { LEAST, LOT } from "../src/market.ts";

export interface Funds {
  /** Lots, those in open asks included. */
  base: number;
  /** Quote units, those in open bids included. */
  quote: number;
}

export interface Offer {
  buy: boolean;
  price: number;
  lots: number;
}

export interface Settings {
  /** Least distance of the best offer from the fair price, as a part of it. It gets
   * closer on the side that brings its holdings back to half and half. */
  edge: number;
  /** How many times the usual five-second move that distance has to be. */
  caution: number;
  /** Offers on each side, eight at most. */
  levels: number;
  /** The part of its funds on offer at once. */
  use: number;
  /** Most of its worth it holds in either token before it stops getting more of it. */
  most: number;
  /** Stop for the day once trades since midnight UTC have lost this part of its funds. A fall in what it held before is not counted. */
  loss: number;
}

/** How far out each offer is, in distances of the best one, and how large, in amounts of it: close together and small in the
 * middle, further apart and larger away from it. The contract lets an account have 16 offers, so eight on each side. */
export const SHAPE = [[1, 1], [1.6, 1.5], [2.4, 2.2], [3.4, 3], [4.8, 4], [6.6, 5.2], [9, 6.6], [12, 8.5]] as const;

export const DEFAULTS: Settings = { edge: 0.0005, caution: 2, levels: 8, use: 0.5, most: 0.85, loss: 0.05 };

const part: [string, (n: number) => boolean] = ["above 0 and at most 1", (n) => n > 0 && n <= 1];
const RANGES: Record<keyof Settings, typeof part> = {
  edge: ["above 0 and at most 0.05", (n) => n > 0 && n <= 0.05],
  caution: ["above 0 and at most 10", (n) => n > 0 && n <= 10],
  levels: [`a whole number from 1 to ${SHAPE.length}`, (n) => Number.isInteger(n) && n >= 1 && n <= SHAPE.length],
  use: part,
  // With less, one of the two is nearly always `scarce`.
  most: ["from 0.6 to 1", (n) => n >= 0.6 && n <= 1],
  loss: part,
};

/** The usual settings with those of a file, once each is in its range. */
export function settingsWith(own: unknown, file: string): Settings {
  if (typeof own !== "object" || !own || Array.isArray(own)) throw new Error(`${file} has to hold settings, as in { "levels": 8 }. Correct it, or delete it for the usual settings`);
  for (const [name, value] of Object.entries(own)) {
    if (!Object.hasOwn(RANGES, name)) throw new Error(`${file}: there is no setting "${name}". Take it out, or use one of ${Object.keys(RANGES).join(", ")}`);
    const [range, isIn] = RANGES[name as keyof Settings];
    if (typeof value !== "number" || !isIn(value)) {
      throw new Error(`${file}: "${name}" has to be ${range}, not ${typeof value === "number" ? value : JSON.stringify(value)}. Correct it, or delete the file for the usual settings`);
    }
  }
  return { ...DEFAULTS, ...own };
}

/** Test tokens it starts with, in their smallest units: XLM and test dollars. */
export const STOCK = { base: 500_000_000_000n, quote: 60_000_000_000n };

/** Which token to fetch more of: one with a quarter of its stock left, or so small a part of
 * its worth that `quotes` is about to offer none of it. */
export function scarce(price: number, funds: Funds, { most }: Settings, stock: typeof STOCK) {
  const held = (funds.base * price) / worth(funds, price);
  const least = 1 - most + 0.05;
  return {
    base: funds.base * LOT < Number(stock.base) / 4 || held < least,
    quote: funds.quote < Number(stock.quote) / 4 || 1 - held < least,
  };
}

export const worth = ({ base, quote }: Funds, price: number) => base * price + quote;

export const edgeAt = (price: number, move: number, { edge, caution }: Settings) =>
  Math.max(edge, (caution * move) / price);

/** The most that a side may offer, at the price now. */
function budget(buy: boolean, price: number, funds: Funds, { use, most }: Settings) {
  const total = worth(funds, price);
  const held = (funds.base * price) / total;
  const have = buy ? 1 - held : held;
  return Math.min(have * use, most - (1 - have)) * total;
}

/** Offers around the fair price, moved against whichever token it has too much of. */
export function quotes(price: number, move: number, funds: Funds, settings: Settings): Offer[] {
  const total = worth(funds, price);
  if (!(price > 0) || !(total > 0)) return [];
  const shape = SHAPE.slice(0, settings.levels);
  const parts = shape.reduce((sum, [, size]) => sum + size, 0);
  const edge = edgeAt(price, move, settings);
  const held = (funds.base * price) / total;
  const centre = price * (1 - (2 * held - 1) * edge);
  const offers: Offer[] = [];
  for (const buy of [true, false]) {
    // With much of one token the centre can be so far off that an ask from it would be below the fair price. At usual moves of up to 5% no bid gets above it.
    const least = Math.ceil(price);
    // A little less, so that `level` has room when the price moves.
    const all = budget(buy, price, funds, settings) * 0.995;
    let last = buy ? Number.POSITIVE_INFINITY : 0;
    for (const [far, size] of shape) {
      // Rounded away from the centre, and never two offers at one price.
      const at = buy
        ? Math.min(Math.floor(centre * (1 - edge * far)), last - 1)
        : Math.max(Math.ceil(centre * (1 + edge * far)), least, last + 1);
      last = at;
      const lots = Math.floor((all * size) / parts / Math.max(at, price));
      if (at >= 1 && lots >= LEAST) offers.push({ buy, price: at, lots });
    }
  }
  return offers;
}

/** What the contract holds for a side: the dollars of the bids, the lots of the asks. */
const locked = (side: Offer[]) => side.reduce((sum, o) => sum + (o.buy ? o.price : 1) * o.lots, 0);

/** The wanted offers with slightly other amounts, so that each side comes to just what its offers in the book hold. The contract then
 * moves no tokens, and of the calls that wait the engine takes the one that is done first. A side that can't, or would offer more
 * than it may, stays as wanted. */
export function level(wanted: Offer[], open: Offer[], price: number, funds: Funds, settings: Settings): Offer[] {
  return [true, false].flatMap((buy) => {
    const side = wanted.filter((o) => o.buy === buy);
    const goal = locked(open.filter((o) => o.buy === buy));
    const near = side.map((o) => ({ ...o, lots: Math.floor(o.lots * (goal / locked(side))) }));
    const most = budget(buy, price, funds, settings);
    for (const add of shares(near, goal - locked(near))) {
      const next = near.map((o, i) => ({ ...o, lots: o.lots + (add[side.length - 1 - i] ?? 0) }));
      const isFit = locked(next) === goal && next.every((o, i) => o.lots >= LEAST && Math.abs(o.lots - side[i]!.lots) <= side[i]!.lots / 50);
      if (isFit && next.reduce((sum, o) => sum + o.lots * Math.max(o.price, price), 0) <= most) return next;
    }
    return side;
  });
}

/** 0, 1, -1, 2, -2 and so on, up to 100. */
const STEPS = Array.from({ length: 201 }, (_, n) => (n % 2 ? (n + 1) / 2 : 0 - n / 2));

/** Ways to come to `due` more: the lots to add to each offer of a side, the largest first. */
function* shares(side: Offer[], due: number): Generator<number[]> {
  const [first, second, ...others] = side.toReversed();
  if (!first?.buy) return yield [due];
  if (!second) return;
  const gap = second.price - first.price;
  for (const more of STEPS.slice(0, 5)) {
    // Prices with a common divisor don't come to every sum, so the third offer can be any of the others.
    for (const [i, third] of others.entries()) {
      for (const c of STEPS) {
        const rest = due - c * third.price;
        // So many lots for the first two together. Each that is the second's and not the first's adds the gap between their prices.
        const both = Math.round(rest / first.price) + more;
        const b = (rest - both * first.price) / gap;
        // Far more than `level` takes isn't worth a look.
        if (Number.isInteger(b) && Math.abs(b) <= second.lots / 25 && Math.abs(both - b) <= first.lots / 25) yield Object.assign(Array(side.length).fill(0), { 0: both - b, 1: b, [i + 2]: c });
      }
    }
  }
}

/** Whether what is in the book is still close enough to what should be. Offers far out may be off by more, or a small change
 * in how much the price moves would have all of them made again. */
export function close(open: Offer[], wanted: Offer[], price: number, edge: number) {
  return (
    open.length === wanted.length &&
    open.every((offer, i) => {
      const want = wanted[i]!;
      return (
        offer.buy === want.buy &&
        Math.abs(offer.price - want.price) <= Math.max(price * edge, Math.abs(want.price - price) / 5) / 4 &&
        Math.abs(offer.lots - want.lots) <= want.lots / 5
      );
    })
  );
}

export interface Trade {
  /** The maker got the lots, and paid for them. */
  bought: boolean;
  price: number;
  lots: number;
}

/** What its trades won or lost, at the price now. Counted from the trades and not
 * from its funds, which anyone can add to and so hide a loss. */
export const result = (trades: Trade[], price: number) =>
  trades.reduce((sum, t) => sum + (t.bought ? 1 : -1) * (price - t.price) * t.lots, 0);
