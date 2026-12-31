import { DefaultWallet } from "@thruputchain/client/contracts";
import { Exchange } from "./exchange.ts";

export interface Level {
  price: number;
  lots: number;
}

export interface Trade extends Level {
  at: number;
  /** Someone bought what was on offer. */
  buy: boolean;
}

/** What became of each order of a `place`. An account made the call, so the answer is inside its own. */
export function answers(receipt: Parameters<typeof DefaultWallet.v0_1.execute.decodeReceipt>[0]) {
  const [answer] = DefaultWallet.v0_1.execute.decodeReceipt(receipt).value;
  return Exchange.v0_1.place.decodeReturn(answer!);
}

export interface Offer extends Level {
  id: bigint;
  buy: boolean;
  /** Its cancel is on the way. */
  leaves?: boolean;
}

/** What an order for `wanted` lots would trade now, and the worst price it meets.
 * The exchange lets nobody trade with `own` offers. */
export function meet(levels: Level[], wanted: number, own: Offer[] = []) {
  let [left, cost, worst] = [wanted, 0, 0];
  for (const { price, lots } of levels) {
    if (!left) break;
    const ours = own.reduce((sum, o) => (o.price === price ? sum + o.lots : sum), 0);
    const take = Math.min(left, Math.max(0, lots - ours));
    if (!take) continue;
    left -= take;
    cost += take * price;
    worst = price;
  }
  return { lots: wanted - left, cost, worst };
}

/** What an order does to a balance in lots of XLM and in dollars, as the book stands, and how many lots stay on offer. */
export function foresee({ buy, price, lots, rest }: { buy: boolean; price: number; lots: number; rest: boolean }, levels: Level[]) {
  const met = meet(levels.filter((l) => (buy ? l.price <= price : l.price >= price)), lots);
  const open = rest ? lots - met.lots : 0;
  // What an offer brings comes once somebody takes it.
  return buy ? { xlm: met.lots, dollars: -met.cost - open * price, open } : { xlm: -met.lots - open, dollars: met.cost, open };
}

/** The furthest an order that trades at once may go when the offers move before it
 * lands: 0.2% past the `worst` one shown, and never more. The page says so. */
export const limit = (buy: boolean, worst: number) => (buy ? Math.floor((worst * 1002) / 1000) : Math.ceil((worst * 998) / 1000));

/** The player's offers in the way of an order, which the exchange takes back. */
export const inTheWay = (own: Offer[], { buy, price }: { buy: boolean; price: number }) =>
  own.filter((o) => o.buy !== buy && (buy ? o.price <= price : o.price >= price));

/** The trades to show after reading the past again, which reads as far back as the first one `listed`. One shown
 * `before` that is no longer there was undone by a restart, unless nothing was found at all. */
export function rejoin<T extends { id: string; block: number }>(listed: T[], before: Set<T>, now: T[]) {
  const known = new Set(listed.map((t) => t.id));
  const from = listed[0]?.block ?? Infinity;
  const rest = now.filter((t) => !known.has(t.id));
  return [...rest.filter((t) => t.block < from), ...listed, ...rest.filter((t) => t.block >= from && !before.has(t))];
}

/** Drops what is older than `since`, but for the last of it, which still held then. */
export function forget(prices: { at: number }[], since: number) {
  while (prices.length > 1 && prices[1]!.at < since) prices.shift();
}

interface Row extends Level {
  /** All that is offered at this price and at the better ones. */
  total: number;
  /** Lots of it that are the player's own. */
  mine: number;
}

/** Whether all that is on offer at a price is the market maker's. */
export const isMakers = (level: Level, makers: Level[]) => makers.reduce((sum, o) => (o.price === level.price ? sum + o.lots : sum), 0) >= level.lots;

/** The market makers that run our program, as the page names them: ours, those of friends, or both. */
export function programs(isOurs: boolean, friends: number) {
  const [many, one] = ["friends' market makers, running our program", "a friend's market maker, running our program"];
  if (!isOurs || !friends) return isOurs ? "our market maker" : friends ? (friends > 1 ? many : one) : undefined;
  return friends > 1 ? "our market maker and friends', all running our program" : "our market maker and a friend's, both running our program";
}

/** Prices of one side of the book, and what our market maker and each friend's offer on that side. */
interface Side {
  levels: Level[];
  ours: Level[];
  friends: Level[][];
}

/** Which of them have an offer at these prices. */
export function programsAt(sides: Side[]) {
  const isIn = (its: (side: Side) => Level[]) => sides.some((side) => its(side).some((o) => side.levels.some((l) => l.price === o.price)));
  return programs(isIn((side) => side.ours), sides[0]!.friends.filter((_, i) => isIn((side) => side.friends[i]!)).length);
}

/** How many percent of what is on offer at these prices are the market makers'. Nothing if nobody offers any. */
export function shareOf(sides: Side[]) {
  const all = sides.flatMap((side) => side.levels).reduce((sum, l) => sum + l.lots, 0);
  const theirs = sides.flatMap(({ levels, ours, friends }) => levels.map((l) => Math.min(l.lots, [ours, ...friends].flat().reduce((at, o) => (o.price === l.price ? at + o.lots : at), 0)))).reduce((sum, lots) => sum + lots, 0);
  return all ? Math.floor((theirs * 100) / all) : undefined;
}

/** The best `most` prices of a side, each with what is on offer up to there. */
export function rows(levels: Level[], own: Offer[], most = Infinity): Row[] {
  let total = 0;
  return levels.slice(0, most).map(({ price, lots }) => ({
    price, lots, total: (total += lots), mine: Math.min(lots, own.reduce((sum, o) => (o.price === price ? sum + o.lots : sum), 0)),
  }));
}

/** How far from the middle a depth chart has to reach for all but the last 3% of what is offered on either side, as one offer
 * left far away must not press the rest together. */
export function reach(bids: Level[], asks: Level[], middle: number) {
  return Math.max(...[bids, asks].map((side) => {
    const all = rows(side, []);
    const enough = all.find((r) => r.total >= 0.97 * all.at(-1)!.total);
    return enough ? Math.abs(enough.price - middle) : 0;
  }));
}

/** A side as it is once the player's offers that have no answer yet are in it. */
export function withNew(levels: Level[], own: Offer[], buy: boolean): Level[] {
  const all = levels.map((l) => ({ ...l }));
  for (const { price, lots } of own.filter((o) => o.id < 0n && o.buy === buy)) {
    const same = all.find((l) => l.price === price);
    if (same) same.lots += lots;
    else all.push({ price, lots });
  }
  return all.sort((a, b) => (buy ? b.price - a.price : a.price - b.price));
}
