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

/** Offers around the fair price, moved against whichever token it has too much of. */
export function quotes(price: number, move: number, funds: Funds, settings: Settings): Offer[] {
  const total = worth(funds, price);
  if (!(price > 0) || !(total > 0)) return [];
  const { use, most } = settings;
  const shape = SHAPE.slice(0, settings.levels);
  const parts = shape.reduce((sum, [, size]) => sum + size, 0);
  const edge = edgeAt(price, move, settings);
  const held = (funds.base * price) / total;
  const centre = price * (1 - (2 * held - 1) * edge);
  const offers: Offer[] = [];
  for (const buy of [true, false]) {
    const have = buy ? 1 - held : held;
    const budget = Math.min(have * use, most - (1 - have)) * total;
    let last = buy ? Number.POSITIVE_INFINITY : 0;
    for (const [far, size] of shape) {
      // Rounded away from the centre, and never two offers at one price.
      const at = buy
        ? Math.min(Math.floor(centre * (1 - edge * far)), last - 1)
        : Math.max(Math.ceil(centre * (1 + edge * far)), last + 1);
      last = at;
      const lots = Math.floor((budget * size) / parts / Math.max(at, price));
      if (at >= 1 && lots >= LEAST) offers.push({ buy, price: at, lots });
    }
  }
  return offers;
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
