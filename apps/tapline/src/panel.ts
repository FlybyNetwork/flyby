// The bar below the board: what the player has open, and how the last ones ended. All of those are one press away.

import type { Mark } from "./chart.ts";
import { COLUMN, exactly } from "./market.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Results beside the board, and in the list. */
const [NEAR, MOST] = [4, 100];

export interface Result {
  column: number;
  row: number;
  /** Of its row, in the feed's units. */
  height: number;
  stake: number;
  /** What came back: nothing for a miss. */
  paid: number;
}

export const resultOf = ({ stake, paid }: Result) => (paid === 0 ? `−$${stake.toFixed(2)}` : paid === stake ? "returned" : `+$${exactly(paid)}`);
const kindOf = ({ stake, paid }: Result) => (paid === 0 ? "lost" : paid === stake ? "back" : "won");

/** How long until a square's column begins, or how long it still runs. */
export function countdown(column: number, now: number) {
  const left = column * COLUMN - now / 1000;
  return left > 0 ? `in ${Math.ceil(left)} s` : `${Math.max(0, Math.ceil(left + COLUMN))} s left`;
}

/** Puts a result where it belongs, the newest column first. Undefined if it is there. */
export function file(results: Result[], one: Result) {
  if (results.some(({ column, row }) => column === one.column && row === one.row)) return;
  const at = results.findIndex(({ column }) => column <= one.column);
  return results.toSpliced(at < 0 ? results.length : at, 0, one).slice(0, MOST);
}

/** What all of them cost and brought. */
export function sums(results: Result[]) {
  const add = (of: (one: Result) => number) => exactly(results.reduce((sum, one) => sum + of(one), 0));
  return `${results.length} ${results.length === 1 ? "square" : "squares"}. Staked $${add(({ stake }) => stake)}, got back $${add(({ paid }) => paid)}.`;
}

const part = (className: string, textContent: string) => Object.assign(document.createElement("span"), { className, textContent });

/** Sets a text only when it is another, as each time costs the browser a layout. */
const put = (element: Element, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};

/** `rowOf` names a square by its prices, and `checkOf` is where a result can be checked. */
export function startPanel(rowOf: (one: Result) => string, checkOf: (one: Result & { end: ReturnType<typeof kindOf> }) => string) {
  let results: Result[] = [];
  /** One line is all there is for words: a phone held upright, as in "style.css". */
  const isShort = matchMedia("(max-width: 639px) and (min-height: 481px), (max-width: 559px)");
  const list = $("history");
  const button = $("past");

  function show(isOpen: boolean) {
    list.hidden = !isOpen;
    button.ariaExpanded = String(isOpen);
    if (isOpen) fill();
  }
  function fill() {
    $("sums").textContent = `${sums(results)} Press a result to check its prices.`;
    $("results").replaceChildren(...results.map((one) => {
      const item = document.createElement("li");
      const when = new Date(one.column * COLUMN * 1000).toLocaleTimeString("en-GB");
      const end = kindOf(one);
      const link = Object.assign(document.createElement("a"), { className: end, textContent: resultOf(one), href: checkOf({ ...one, end }), target: "_blank" });
      item.append(part("when", when), part("where", rowOf(one)), part("stake", `$${one.stake.toFixed(2)}`), link);
      return item;
    }));
  }
  button.onclick = () => show(!!list.hidden);
  $("shut").onclick = () => {
    show(false);
    button.focus();
  };
  list.onkeydown = (e) => {
    if (e.key === "Escape") $("shut").click();
  };

  /** `isBroke`: too little is left for any stake. `asks`: test dollars are late, and the page asks for them again in that
   * many seconds. `others` have squares open too. */
  function open(marks: Mark[], now: number, isBroke: boolean, asks: number | undefined, others: number) {
    const late = asks === undefined ? "" : asks > 0 ? `Asking again in ${asks} s` : "Asking again now";
    put($("late"), late && `Your test dollars are late. ${late}.`);
    const [first, second] = $("brief").children;
    const [most, staked] = [marks.reduce((sum, { payout }) => sum + payout, 0), marks.reduce((sum, { stake }) => sum + stake, 0)];
    const next = marks[0];
    if (next) {
      put(first!, `${marks.length} open${isShort.matches ? "" : ` for $${exactly(staked)}`}, up to $${exactly(most)}`);
      if (isShort.matches) put(second!, next.state === "hit" ? "Being paid" : `${next.column * COLUMN > now / 1000 ? "Next " : ""}${countdown(next.column, now)}`);
      else put(second!, next.state === "hit" ? "Touched, being paid" : `${results.length ? "" : "If the line touches it, you win. "}${next.column * COLUMN > now / 1000 ? "Your next square starts " : "Running, "}${countdown(next.column, now)}`);
    } else if (late) {
      put(first!, "Your test dollars are late");
      put(second!, late);
    } else {
      put(first!, isBroke ? (isShort.matches ? "Tap for 1,000 more" : "You are out of test dollars") : "Tap a square");
      put(second!, isBroke ? (isShort.matches ? "Out of dollars" : "Your next tap brings 1,000 more.") : others ? `${others} ${others === 1 ? "other plays" : "others play"} here now.` : results.length ? "" : "If the line touches it, you win.");
    }
  }

  function ended(result: Result) {
    const now = file(results, result);
    if (!now) return;
    results = now;
    $("latest").replaceChildren(...results.slice(0, NEAR).map((one) => part(kindOf(one), resultOf(one))));
    button.hidden = false;
    if (!list.hidden) fill();
  }

  return { open, ended };
}
