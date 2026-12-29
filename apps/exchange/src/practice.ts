// Trading for whoever has not signed in: against the real book as this page reads it, with money and offers that are only in this
// page. It has no way to call the session.

import { foresee, inTheWay, type Level, type Offer, type Trade } from "./book.ts";
import { LOT } from "./market.ts";
import type { NewOrder } from "./trader.ts";

/** As much of each as a new account gets: 1,000 XLM and 1,000 dollars, in lots and in the dollar's smallest unit. */
const START = { lots: 100_000, dollars: 10_000_000_000 };
/** As many open offers as the contract allows. */
const MOST = 16;
/** Where this tab keeps it, over a reload. */
const PLACE = "exchange-practice";

interface Waiting extends Offer {
  /** What the other side of the book had at its price or better when last looked at. Only more than that is somebody new. */
  met: number;
}

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

export class Practice {
  lots = START.lots;
  dollars = START.dollars;
  /** The newest last. Their ids are below nought, as those of all that are not in the real book. */
  offers: Waiting[] = [];
  private next = -1n;

  constructor() {
    try {
      const { lots, dollars, offers } = JSON.parse(sessionStorage.getItem(PLACE)!) as Practice;
      const isGood = [lots, dollars, ...offers.flatMap((o) => [o.price, o.lots, o.met])].every(isCount);
      if (isGood) [this.lots, this.dollars, this.offers] = [lots, dollars, offers.map(({ buy, price, lots, met }) => ({ id: this.next--, buy, price, lots, met }))];
    } catch {
      // Nothing is kept yet, or this browser keeps nothing.
    }
  }

  /** The same as a balance on the session. */
  get money() {
    return { xlm: BigInt(this.lots) * BigInt(LOT), dollars: BigInt(this.dollars) };
  }

  /** Trades what the real offers in `levels`, those of the other side, allow, and leaves the rest open if the order says so. It takes the best
   * price first, as the exchange does, and takes back an own offer only if it gets that far. At the same price the real ones come first. */
  place(order: NewOrder, levels: Level[]): { lots: number; cost: number; open: number; gaveWay: boolean } | "too little" | "too many" {
    const inWay = inTheWay(this.offers, order).filter((o) => there({ buy: order.buy, price: o.price }, levels) < order.lots);
    const { xlm, dollars, open } = foresee(order, levels);
    // Those of a buyer are offers to sell, which held XLM. Those of a seller held dollars.
    const lots = this.lots + xlm + (order.buy ? inWay.reduce((sum, o) => sum + o.lots, 0) : 0);
    const left = this.dollars + dollars + (order.buy ? 0 : inWay.reduce((sum, o) => sum + o.lots * o.price, 0));
    if (lots < 0 || left < 0) return "too little";
    const staying = this.offers.filter((o) => !inWay.includes(o));
    if (open && staying.length >= MOST) return "too many";
    [this.lots, this.dollars] = [lots, left];
    this.offers = open ? [...staying, { id: this.next--, buy: order.buy, price: order.price, lots: open, met: there(order, levels) }] : staying;
    this.keep();
    return { lots: order.buy ? xlm : -xlm - open, cost: order.buy ? -dollars - open * order.price : dollars, open, gaveWay: inWay.length > 0 };
  }

  /** Whether it was still there. */
  cancel(id: bigint) {
    const offer = this.offers.find((o) => o.id === id);
    if (!offer) return false;
    this.offers = this.offers.filter((o) => o !== offer);
    if (offer.buy) this.dollars += offer.lots * offer.price;
    else this.lots += offer.lots;
    this.keep();
    return true;
  }

  /** Trades the open offers whose price the other side of the real book has come to since the last look. Returns what traded. */
  look(bids: Level[], asks: Level[]) {
    let isChanged = false;
    const come = (offer: Waiting) => {
      const now = there(offer, offer.buy ? asks : bids);
      const more = now - offer.met;
      isChanged ||= more !== 0;
      offer.met = now;
      return more;
    };
    const traded = [...this.fill(true, come), ...this.fill(false, come)];
    if (isChanged) this.keep();
    return traded;
  }

  /** Trades the open offers that whoever made a real trade would have met first, as they are at a better price. */
  passed({ buy, price, lots }: Trade) {
    return this.fill(!buy, (offer) => ((buy ? offer.price < price : offer.price > price) ? lots : 0));
  }

  /** Has the open offers of one side trade with the lots that have `come` for each, at their own price as they were there first. No two may
   * have the same lots: the best price comes first, and of equal ones the oldest. */
  private fill(buy: boolean, come: (offer: Waiting) => number) {
    const traded: (Level & { buy: boolean })[] = [];
    let taken = 0;
    for (const offer of this.offers.filter((o) => o.buy === buy).sort((a, b) => (buy ? b.price - a.price : a.price - b.price))) {
      const lots = Math.min(offer.lots, Math.max(0, come(offer) - taken));
      if (!lots) continue;
      taken += lots;
      offer.lots -= lots;
      if (buy) this.lots += lots;
      else this.dollars += lots * offer.price;
      traded.push({ buy, price: offer.price, lots });
    }
    // The page takes the same list to mean the same offers.
    if (traded.length) {
      this.offers = this.offers.filter((o) => o.lots);
      this.keep();
    }
    return traded;
  }

  private keep() {
    try {
      const offers = this.offers.map(({ id: _, ...offer }) => offer);
      sessionStorage.setItem(PLACE, JSON.stringify({ lots: this.lots, dollars: this.dollars, offers }));
    } catch {}
  }
}

/** All that a side offers at this price or a better one. */
const there = ({ buy, price }: Pick<Offer, "buy" | "price">, levels: Level[]) =>
  levels.reduce((sum, l) => ((buy ? l.price <= price : l.price >= price) ? sum + l.lots : sum), 0);
