// What every page has: header, footer, styles, the live clock, code blocks.

import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./prompt.ts";
import { lead } from "./absent.ts";
import { FOOTER, HEADER } from "./frame.ts";
import { MOVED } from "./moved.ts";
import { isTestnet, onBlock, onSession } from "./pulse.ts";

export const APPS: Record<string, string> = {
  tapline: import.meta.env.VITE_TAPLINE ?? "http://localhost:5173",
  outgrow: import.meta.env.VITE_OUTGROW ?? "http://localhost:5184",
  exchange: import.meta.env.VITE_EXCHANGE ?? "http://localhost:5175",
  dice: import.meta.env.VITE_DICE ?? "http://localhost:5176",
  auction: import.meta.env.VITE_AUCTION ?? "http://localhost:5177",
  predict: import.meta.env.VITE_PREDICT ?? "http://localhost:5178",
  budget: import.meta.env.VITE_BUDGET ?? "http://localhost:5179",
  stream: import.meta.env.VITE_STREAM ?? "http://localhost:5171",
  roulette: import.meta.env.VITE_ROULETTE ?? "http://localhost:5182",
  coinflip: import.meta.env.VITE_COINFLIP ?? "http://localhost:5183",
  holdfast: import.meta.env.VITE_HOLDFAST ?? "http://localhost:5181",
};
// Those that `npm start -- --apps` leaves out. A server's pages never have any.
for (const name of import.meta.env.VITE_LEFT_OUT?.split(",") ?? []) delete APPS[name];
const TOKENS =
  /((?<!:)\/\/.*|(?<=^|\s)#(?!\[).*)|("(?:[^"\\\n]|\\.)*"|`[^`]*`)|\b(pub|fn|let|mut|impl|trait|struct|enum|const|await|async|return|import|from|if|for|new|match|use|self|Self|export)\b/gm;

if (!document.querySelector("header.top")) document.body.insertAdjacentHTML("afterbegin", HEADER);
if (!document.querySelector("footer.ground")) document.body.insertAdjacentHTML("beforeend", FOOTER);

lead(document, APPS);
for (const a of document.querySelectorAll<HTMLAnchorElement>("header.top nav a")) {
  if (a.pathname !== "/" && location.pathname.startsWith(a.pathname)) {
    a.setAttribute("aria-current", a.pathname === location.pathname ? "page" : "true");
  }
}

export function highlight(code: HTMLElement) {
  const text = code.textContent ?? "";
  const parts: Node[] = [];
  let from = 0;
  for (const found of text.matchAll(TOKENS)) {
    const span = document.createElement("span");
    span.className = found[1] ? "note" : found[2] ? "text" : "word";
    span.textContent = found[0];
    parts.push(document.createTextNode(text.slice(from, found.index)), span);
    from = found.index + found[0].length;
  }
  parts.push(document.createTextNode(text.slice(from)));
  code.replaceChildren(...parts);
}

for (const pre of document.querySelectorAll("pre")) {
  const code = pre.querySelector("code")!;
  highlight(code);
  // A block wider than the screen scrolls, so the keyboard must reach it.
  pre.tabIndex = 0;
  const box = document.createElement("figure");
  box.className = "code";
  const bar = document.createElement("figcaption");
  bar.textContent = pre.dataset.src ?? pre.dataset.name ?? "";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "Copy";
  copy.setAttribute("aria-label", `Copy the code from ${bar.textContent || "this block"}`);
  // The reader writes these two; the others are in the repository.
  const [path] = /^[\w./-]+/.exec(pre.dataset.src ?? "") ?? [];
  if (path && !/^(apps\/garden|examples\/first)/.test(path)) {
    const link = document.createElement("a");
    link.href = `https://github.com/FlybyNetwork/flyby/blob/main/${path}`;
    link.textContent = bar.textContent;
    bar.replaceChildren(link);
  }
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent ?? "");
      copy.textContent = "Copied";
    } catch {
      getSelection()?.selectAllChildren(code);
      copy.textContent = "Selected";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1600);
  };
  bar.append(copy);
  pre.replaceWith(box);
  box.append(bar, pre);
}

const moved = MOVED[location.pathname]?.[location.hash.slice(1)];
if (moved) location.replace(moved + location.hash);

/** Goes to the part that the address names, and opens what is folded around it and in it. */
function show() {
  const part = document.getElementById(location.hash.slice(1));
  if (!part) return;
  for (let fold = part.closest("details"); fold; fold = fold.parentElement!.closest("details")) fold.open = true;
  for (const fold of part.querySelectorAll<HTMLDetailsElement>(":scope > details")) fold.open = true;
  part.scrollIntoView();
}
addEventListener("hashchange", show);
// The blocks above push the page down after the browser has jumped to its anchor.
show();

const clock = document.getElementById("clock")!;
const height = document.createElement("b");
onSession((s, crowded) => {
  clock.classList.toggle("on", Boolean(s));
  if (s) clock.replaceChildren(isTestnet(s.status) ? "Testnet " : "Local ", height);
  else clock.textContent = crowded ? "Too many calls from your network" : "Session out of reach";
});
onBlock((block) => (height.textContent = block));
