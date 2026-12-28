import { nameTag } from "../../names.ts";
import type { Other } from "./chart.ts";

/** More than this many are a number. */
const NAMED = 3;

/** Names who else has squares open, each beside the colour of theirs. */
export function startPlayers(list: HTMLElement) {
  let shown = "";
  return (others: Iterable<Other[]>) => {
    const colours = new Map([...others].flat().map(({ player, colour }) => [player, colour]));
    const all = [...colours.keys()].join();
    if (all === shown) return;
    shown = all;
    list.replaceChildren(...[...colours].slice(0, NAMED).map(([player, colour]) => {
      const item = document.createElement("li");
      item.style.setProperty("--theirs", colour);
      item.append(nameTag(player));
      return item;
    }));
    if (colours.size > NAMED) list.append(Object.assign(document.createElement("li"), { className: "more", textContent: `+${colours.size - NAMED}` }));
  };
}
