import "@fontsource-variable/familjen-grotesk";
import "@fontsource/bungee";
import "./about.css";
import source from "../contract/src/arena.rs?raw";
import { enters, EYE, type Point, RADIUS, TALL, wall } from "./arena.ts";
import { plan } from "./plan.ts";

/** How far back the contract looks, in milliseconds, and how fast a page runs, in centimetres each. */
const REWIND_MS = 400;
const PACE = 0.58;
const YOU = { x: 700, y: -1650, z: EYE };
const [FROM, TO, LANE] = [450, -650, -800];

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const svg = $<SVGSVGElement>("plan");
const blocks = plan(source);
function draw(kind: string, attributes: Record<string, string | number>) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", kind);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value));
  return svg.appendChild(el);
}
// North is up on the page, and the contract counts that way too.
for (const { low, high } of [...blocks].sort((a, b) => a.high.z - b.high.z)) {
  const tall = high.z >= EYE ? "wall" : "low";
  draw("rect", { x: low.x, y: -high.y, width: high.x - low.x, height: high.y - low.y, rx: 8, class: tall });
}
const shot = draw("line", { class: "shot", x1: YOU.x, y1: -YOU.y });
const there = draw("circle", { class: "there", r: 58 });
const seen = draw("circle", { class: "seen", r: 58 });
draw("circle", { class: "you", cx: YOU.x, cy: -YOU.y, r: 58 });
const name = draw("text", { class: "name", x: YOU.x + 95, y: -YOU.y + 28 });
name.textContent = "You";

const way = FROM - TO;
/** Where the runner is at a time: out from behind the wall and back, without end. */
function runner(ms: number): Point {
  const gone = (((ms * PACE) % (2 * way)) + 2 * way) % (2 * way);
  return { x: Math.round(FROM - Math.min(gone, 2 * way - gone)), y: LANE, z: 0 };
}

const delay = $<HTMLInputElement>("delay");
const late = () => Number(delay.value);
let time = 0;
function show() {
  const [now, then] = [runner(time), runner(time - late())];
  there.setAttribute("cx", String(now.x));
  there.setAttribute("cy", String(-now.y));
  seen.setAttribute("cx", String(then.x));
  seen.setAttribute("cy", String(-then.y));
  $("late").textContent = `${late()} ms`;
}

/** Half as wide as a body is to a shot, which is less than it is to a wall. */
const HALF = RADIUS - 7;
/** The sum the contract does: the ray against each wall, and against where the other was. */
$("shoot").onclick = () => {
  const aim = runner(time - late());
  const ray = { x: 2 * (aim.x - YOU.x), y: 2 * (aim.y - YOU.y), z: 2 * (120 - YOU.z) };
  const stood = runner(time - Math.min(late(), REWIND_MS));
  const at = enters(YOU, ray, { x: stood.x - HALF, y: stood.y - HALF, z: 0 }, { x: stood.x + HALF, y: stood.y + HALF, z: TALL });
  const stop = wall(blocks, YOU, ray);
  const hit = at !== undefined && at < stop;
  const end = Math.min(hit ? at : 1 << 20, stop) / (1 << 20);
  shot.setAttribute("x2", String(YOU.x + ray.x * end));
  shot.setAttribute("y2", String(-(YOU.y + ray.y * end)));
  shot.setAttribute("class", `shot ${hit ? "hit" : "miss"}`);
  shot.animate?.([{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], { duration: 900 });
  const now = runner(time);
  const covered = wall(blocks, YOU, { x: now.x - YOU.x, y: now.y - YOU.y, z: 120 - YOU.z }) < 1 << 20;
  $("verdict").textContent = hit
    ? `Hit. ${late()} ms ago they stood right there${covered ? ", though they are behind the wall by now" : ""}.`
    : stop < 1 << 20 && (at === undefined || stop <= at) && late() <= REWIND_MS
      ? "Miss. The wall took it."
      : `Miss. What you saw is ${late()} ms old, and the contract looks back ${REWIND_MS} at most. They had moved on.`;
};
delay.oninput = show;

let running = !matchMedia("(prefers-reduced-motion: reduce)").matches;
let last = performance.now();
const pause = $("pause");
function label() {
  pause.textContent = running ? "Pause" : "Run";
}
pause.onclick = () => {
  running = !running;
  label();
};
function frame(at: number) {
  if (running) {
    time += Math.min(100, at - last);
    show();
  }
  last = at;
  requestAnimationFrame(frame);
}
// In the open, for whoever wants nothing to move.
time = 1500;
label();
show();
requestAnimationFrame(frame);
