// What every page has: header, footer, styles, the live clock, code blocks.

import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { FOOTER, HEADER } from "./frame.ts";
import { isResting, isTestnet, onSession } from "./pulse.ts";

export const APPS: Record<string, string> = {
  tapline: import.meta.env.VITE_TAPLINE ?? "http://localhost:5173",
  overgrow: import.meta.env.VITE_OVERGROW ?? "http://localhost:5174",
  exchange: import.meta.env.VITE_EXCHANGE ?? "http://localhost:5175",
  dice: import.meta.env.VITE_DICE ?? "http://localhost:5176",
  auction: import.meta.env.VITE_AUCTION ?? "http://localhost:5177",
  predict: import.meta.env.VITE_PREDICT ?? "http://localhost:5178",
  budget: import.meta.env.VITE_BUDGET ?? "http://localhost:5179",
  stream: import.meta.env.VITE_STREAM ?? "http://localhost:5171",
  holdfast: import.meta.env.VITE_HOLDFAST ?? "http://localhost:5181",
};
const TOKENS =
  /((?<!:)\/\/.*|(?<=^|\s)#(?!\[).*)|("(?:[^"\\\n]|\\.)*"|`[^`]*`)|\b(pub|fn|let|mut|impl|trait|struct|enum|const|await|async|return|import|from|if|for|new|match|use|self|Self|export)\b/gm;

if (!document.querySelector("header.top")) document.body.insertAdjacentHTML("afterbegin", HEADER);
if (!document.querySelector("footer.ground")) document.body.insertAdjacentHTML("beforeend", FOOTER);

for (const a of document.querySelectorAll<HTMLAnchorElement>("[data-app]")) {
  // Tapline has a site of its own around the game, and who comes from here wants to play.
  a.href = APPS[a.dataset.app!]! + (a.dataset.app === "tapline" ? "/play/" : "");
}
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

// The blocks above push the page down after the browser has jumped to its anchor.
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();

const clock = document.getElementById("clock")!;
onSession((s) => {
  clock.classList.toggle("on", Boolean(s));
  clock.textContent = s
    ? `${isTestnet(s.status) ? "Testnet" : "Local network"}, block ${s.block.toLocaleString("en")}${isResting(s) ? ", resting" : ""}`
    : "Session out of reach";
});
