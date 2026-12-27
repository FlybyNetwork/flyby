// First screens to flip through: keys 1 to 5, the arrows, or the bar below.
import "./shell.ts";
import "./try.css";
import { type Kind, Passage } from "./passage.ts";

const VERSIONS: [string, Kind][] = [["Flat lanes", "lanes"], ["Fine lines", "lines"], ["In depth", "depth"], ["Horizon", "horizon"], ["In a frame", "lanes"]];
const first = document.querySelector<HTMLElement>(".first")!;
const box = document.querySelector<HTMLElement>(".passage")!;
const words = document.querySelector<HTMLElement>(".words")!;
const pick = document.getElementById("pick")!;
const labels = { session: document.getElementById("session")!, stellar: document.getElementById("stellar")! };
let view: Passage;
let which = 0;

function show(n: number) {
  which = (n + VERSIONS.length) % VERSIONS.length;
  const [, kind] = VERSIONS[which]!;
  first.className = `pitch first v${which + 1}`;
  box.className = `passage ${kind}`;
  view = new Passage(box.querySelector("canvas")!, kind, labels, () => (which === 4 ? (innerWidth < 700 ? 16 : 34) : parseFloat(getComputedStyle(words).paddingLeft)));
  for (const [i, b] of [...pick.children].entries()) b.setAttribute("aria-pressed", String(i === which));
  history.replaceState(null, "", `#${which + 1}`);
}
VERSIONS.forEach(([name], i) => {
  const b = document.createElement("button");
  b.innerHTML = `${i + 1}<span> ${name}</span>`;
  b.onclick = () => show(i);
  pick.append(b);
});
addEventListener("keydown", ({ key }) => {
  if (key === "ArrowRight" || key === "ArrowLeft") show(which + (key === "ArrowRight" ? 1 : -1));
  else if (Number(key) >= 1 && Number(key) <= VERSIONS.length) show(Number(key) - 1);
});
show((Number(location.hash.slice(1)) || 1) - 1);
new ResizeObserver(() => view.fit()).observe(box);
document.fonts.ready.then(() => view.fit());
requestAnimationFrame(function loop(now) {
  view.draw(now / 1000 + 100);
  requestAnimationFrame(loop);
});
