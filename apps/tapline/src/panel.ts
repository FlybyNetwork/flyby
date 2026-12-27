// The lists beside the board: the player's open taps, and how the last ones ended. A phone has one line for both.

import { type Mark, onChip } from "./chart.ts";
import { COLUMN, exactly } from "./market.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const RESULTS = 5;
const FADE_MS = 240;

export interface Result {
  row: number;
  stake: number;
  /** What came back: nothing for a miss. */
  paid: number;
}

export const resultOf = ({ stake, paid }: Result) => (paid === 0 ? `−$${stake.toFixed(2)}` : paid === stake ? "returned" : `+$${exactly(paid)}`);

/** How long until a square's column begins, or how long it still runs. */
export function countdown(column: number, now: number) {
  const left = column * COLUMN - now / 1000;
  return left > 0 ? `in ${Math.ceil(left)} s` : `${Math.max(0, Math.ceil(left + COLUMN))} s left`;
}

function line(...cells: [name: string, text: string][]) {
  const item = document.createElement("li");
  item.append(...cells.map(([className, textContent]) => Object.assign(document.createElement("span"), { className, textContent })));
  return item;
}

/** Sets a text only when it is another, as each time costs the browser a layout. */
const put = (element: Element, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};

/** Fades and folds a line away. */
function leave(item: Element) {
  if (item.classList.contains("gone")) return;
  item.classList.add("gone");
  setTimeout(() => item.remove(), FADE_MS);
}

/** `rowOf` names a row by its prices. */
export function startPanel(rowOf: (row: number) => string) {
  const lines = new Map<Mark, HTMLElement>();
  let last: Result | undefined;

  function open(marks: Mark[], now: number) {
    put($("count"), String(marks.length));
    const there = new Set(marks);
    for (const [mark, item] of lines) {
      if (there.has(mark)) continue;
      // The session's answer replaces the tap as it was sent, and is the same line.
      const next = marks.find((one) => !lines.has(one) && one.column === mark.column && one.row === mark.row);
      lines.delete(mark);
      if (next) lines.set(next, item);
      else leave(item);
    }
    marks.forEach((mark, i) => {
      let item = lines.get(mark);
      if (!item) {
        item = line(["chip-small", onChip(mark.stake)], ["where", rowOf(mark.row)], ["pays", ""], ["when", ""]);
        lines.set(mark, item);
        const after = marks.slice(i + 1).map((one) => lines.get(one)).find(Boolean);
        $("taps").insertBefore(item, after ?? null);
      }
      const isHit = mark.state === "hit";
      item.className = isHit ? "hit" : now / 1000 >= mark.column * COLUMN ? "on" : "";
      put(item.children[2]!, `${isHit ? "+" : ""}$${exactly(mark.payout)}`);
      put(item.children[3]!, isHit ? "paying" : mark.state === "sending" ? "sending" : countdown(mark.column, now));
    });
    $("nothing").hidden = marks.length > 0 || !$("start").hidden;
    const most = marks.reduce((sum, { payout }) => sum + payout, 0);
    const [first, second] = $("brief").children;
    $("brief").classList.toggle("idle", !marks.length && !last);
    put(first!, marks.length ? `${marks.length} open, up to $${exactly(most)}` : last ? "Tap a square" : "Tap a square. If the line touches it, you win.");
    put(second!, marks.length ? `${marks[0]!.column * COLUMN > now / 1000 ? "Next " : ""}${countdown(marks[0]!.column, now)}` : last ? `Last square: ${resultOf(last)}` : "The number is what it pays.");
  }

  function ended(result: Result) {
    last = result;
    const kind = result.paid === 0 ? "lost" : result.paid === result.stake ? "back" : "won";
    const item = line(["chip-small", onChip(result.stake)], ["where", rowOf(result.row)], ["pays", resultOf(result)]);
    item.className = kind;
    $("results").prepend(item);
    const all = [...$("results").children].filter((one) => !one.classList.contains("gone"));
    for (const old of all.slice(RESULTS)) leave(old);
    $("ended").hidden = false;
  }

  return { open, ended };
}
