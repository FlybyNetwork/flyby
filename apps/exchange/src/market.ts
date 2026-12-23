// The pair this book trades: XLM against a test dollar, both with 7 decimals.

/** Units of XLM in a lot: 0.01 XLM. */
export const LOT = 100_000;
export const LOTS_PER_XLM = 100;
/** Lots in the smallest order: 1 XLM. */
export const LEAST = 100;
export const FEED = "XLM/USD";
const FEED_UNIT = 100_000_000;

/** The book counts a price in the dollar's smallest unit per lot. */
export const fromFeed = (price: number) => (price * LOT) / FEED_UNIT;
export const toDollars = (price: number) => price / LOT;
