import { TOKEN } from "@flyby/sdk";
import type { Level, Offer } from "./book.ts";
import { LEAST, LOT, LOTS_PER_XLM } from "./market.ts";

/** The most lots that the contract takes in one order, and the highest price. */
export const MOST = 2 ** 50;
export const MOST_PRICE = 2 ** 40;

export const count = (n: number, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const xlmOf = (lots: number) => count(lots / LOTS_PER_XLM, lots % LOTS_PER_XLM ? 2 : 0);
/** For a column of amounts: hundredths only of the small ones, where they matter. */
export const shortXlm = (lots: number) => (lots < 1000 * LOTS_PER_XLM ? xlmOf(lots) : count(lots / LOTS_PER_XLM));
/** An amount in the dollar's smallest unit. */
export const dollarsOf = (amount: number) => count(amount / Number(TOKEN), 2);
/** Five decimals, which is the step that prices go in. */
export const priceOf = (price: number) => (price / LOT).toFixed(5);

/** A number as somebody types it, in units of its last of `digits` decimals. A comma between thousands is left out, and any other
 * one is a decimal comma, which is all that some phones have on their number pad. */
function read(text: string, digits: number): bigint | "nothing" | "no number" | "too fine" {
  const typed = text.replace(/\s/g, "");
  if (!typed) return "nothing";
  const plain = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(typed) ? typed.replaceAll(",", "") : typed.replace(/^(\d*),(\d*)$/, "$1.$2");
  const [, whole, part = ""] = /^(\d*)(?:\.(\d*))?$/.exec(plain) ?? [];
  if (whole === undefined || !(whole + part)) return "no number";
  // Also with zeros at its end, as 1.500 may well be meant as thousands.
  if (part.length > digits) return "too fine";
  return BigInt(whole + part.padEnd(digits, "0"));
}

type Read = { value: number; wrong?: undefined } | { value?: undefined; wrong: string };

/** An amount of XLM in lots, or what is wrong with it. */
export function readAmount(text: string): Read {
  const lots = read(text, 2);
  if (lots === "nothing") return { wrong: "Type an amount of XLM." };
  if (lots === "no number") return { wrong: "That amount isn't a number. Type one such as 250 or 12.5." };
  if (lots === "too fine") return { wrong: "Two decimals at most: amounts go in steps of 0.01 XLM." };
  if (lots < LEAST) return { wrong: `The smallest order is ${xlmOf(LEAST)} XLM.` };
  if (lots > MOST) return { wrong: `The largest order is ${xlmOf(MOST)} XLM.` };
  return { value: Number(lots) };
}

/** A price in dollars in the book's own unit, or what is wrong with it. */
export function readPrice(text: string): Read {
  const price = read(text.replace(/^\s*\$/, ""), 5);
  if (price === "nothing") return { wrong: "Type a price, or press one in the book." };
  if (price === "no number") return { wrong: "That price isn't a number. Type one such as 0.11." };
  if (price === "too fine") return { wrong: "Five decimals at most: prices go in steps of $0.00001." };
  if (price < 1) return { wrong: "The lowest price is $0.00001." };
  if (price > MOST_PRICE) return { wrong: `The highest price is $${count(MOST_PRICE / LOT, 2)}.` };
  return { value: Number(price) };
}

/** What a player can trade with: lots, and dollars in their smallest unit. */
export interface Has {
  lots: number;
  dollars: number;
}

/** The lots that `part` of what the player has can sell, or buy: at `price`, or without one from what is on offer. There it leaves
 * the 0.2% that the offers may move before the order lands. */
export function partOf(has: Has, part: number, buy: boolean, price: number | undefined, asks: Level[], own: Offer[] = []) {
  if (!buy) return Math.floor(has.lots * part);
  if (price !== undefined) return Math.min(MOST, Math.floor((has.dollars * part) / price));
  let [left, lots] = [(has.dollars * part) / 1.002, 0];
  for (const level of asks) {
    const free = Math.max(0, level.lots - own.reduce((sum, o) => (o.price === level.price ? sum + o.lots : sum), 0));
    const take = Math.min(free, Math.floor(left / level.price));
    lots += take;
    left -= take * level.price;
    if (take < free) break;
  }
  return lots;
}

/** What stands in the way of an order for `wanted` lots, in words. `cost` is what a buyer needs, and `found` the lots that the
 * book has for an order that trades at once. */
/** That a limit price is more than 2% through the best offer it would meet. It names no number, as it is read out again whenever it changes. */
export function farOf(buy: boolean, price: number, best?: number) {
  if (!best || (buy ? price <= best * 1.02 : price >= best * 0.98)) return "";
  return `Your price is more than 2% ${buy ? "above" : "below"} the best offer. What doesn't trade at once waits there for anyone to take.`;
}

export function shortOf(buy: boolean, wanted: number, cost: number, has?: Has, found = wanted) {
  if (has && buy && !has.dollars) return "You have no TESTUSD to buy with yet. Sell some XLM first.";
  if (has && buy && has.dollars < cost) return `This takes ${dollarsOf(cost)} TESTUSD, and you have ${dollarsOf(has.dollars)}.`;
  if (has && !buy && has.lots < Math.min(wanted, found)) return `This takes ${xlmOf(Math.min(wanted, found))} XLM, and you have ${xlmOf(has.lots)}.`;
  if (found && found < wanted) return `The book has ${xlmOf(found)} XLM ${buy ? "for sale" : "wanted"} now, so the order takes that.`;
  return "";
}

/** What a player has in all, in the dollar's smallest unit: their balances and what their offers hold. */
export const worth = (has: Has, offers: Offer[], price: number) =>
  offers.reduce((sum, o) => sum + o.lots * (o.buy ? o.price : price), has.dollars + has.lots * price);

/** Follows how much more or less a player has than they put in, in the dollar's smallest unit. While a deposit or a cash-out is
 * on its way nothing is kept, so a page that closes in the middle of it knows no change afterwards rather than a wrong one. */
export function startPutIn(place: () => string | undefined, storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => localStorage) {
  const change = (now: number) => {
    const at = place();
    const kept = at === undefined ? null : storage().getItem(at);
    return kept === null || !Number.isFinite(now) ? undefined : now - Number(kept);
  };
  return {
    change,
    /** They put in more, in dollars. While what `begin` returned is still to be called, that one tells of it. */
    add(worth: number) {
      const at = place();
      const kept = at === undefined ? null : storage().getItem(at);
      if (at === undefined || kept === null) return;
      if (Number.isFinite(worth)) storage().setItem(at, String(Number(kept) + worth));
      else storage().removeItem(at);
    },
    /** Call it with what the player has, and what it returns with what they have once the money has moved: that is no change.
     * `unknown` is the change of one of whom nothing is kept, and without it that stays so. */
    begin(now: number, unknown?: number) {
      const [at, before] = [place(), change(now) ?? unknown];
      if (at !== undefined) storage().removeItem(at);
      return (then: number) => {
        if (at !== undefined && before !== undefined && Number.isFinite(then)) storage().setItem(at, String(then - before));
      };
    },
  };
}

export function changeOf(dollars: number) {
  const cents = Math.round(dollars / (Number(TOKEN) / 100)) || 0;
  return `${cents < 0 ? "−" : "+"}$${count(Math.abs(cents) / 100, 2)}`;
}
