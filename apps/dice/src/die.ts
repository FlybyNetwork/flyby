// The die and the hexagon around it.

import { $ } from "../../buttons.ts";

/** Which of nine places have a spot, for each side of a die. */
const SPOTS = [[4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const FACES = [1, 2, 3, 4, 5, 6];
const side = (face: number) => `<svg viewBox="0 0 100 100"><rect x="0.5" y="0.5" width="99" height="99" />
  ${SPOTS[face - 1]!.map((at) => `<circle cx="${24 + (at % 3) * 26}" cy="${24 + Math.floor(at / 3) * 26}" r="7" />`).join("")}</svg>`;
/** A side of the hexagon around the die for each face, as they are all as likely. */
const edge = (face: number) => `<g style="--i: ${face - 1}; rotate: ${face * 60 - 30}deg"><path class="far" d="M-150 -96H150" /><path d="M-54 -96H54" /><circle cx="55.4" cy="-96" r="1.2" /><text y="-103" transform="rotate(${30 - face * 60} 0 -103)">${face}</text></g>`;

/** How to turn the die, about x and about z, so that a side is on top. */
const TURNS = [[0, 0], [90, 0], [0, -90], [0, 90], [-90, 0], [180, 0]];
$("die").innerHTML = `<svg class="ring" viewBox="-125 -125 250 250"><defs><linearGradient id="fade" gradientUnits="userSpaceOnUse" x1="-150" x2="150"><stop offset="0" stop-color="#34363c" stop-opacity="0" /><stop offset="0.5" stop-color="#34363c" /><stop offset="1" stop-color="#34363c" stop-opacity="0" /></linearGradient></defs>
  ${FACES.map(edge).join("")}</svg>
  <div class="eye"><div class="cube">${FACES.map(side).join("")}</div></div>`;
const cube = document.querySelector<HTMLElement>(".cube")!;
const TURN_MS = 600;
/** The side that is on top, or was before it began to tumble. */
export let face = 6;
let [turns, since] = [0, 0];
function turn(to: number, timing: string) {
  const [x, z] = TURNS[to - 1]!;
  cube.style.transition = `transform ${timing}`;
  cube.style.transform = `rotateX(${x! + 360 * turns}deg) rotateZ(${z! + 360 * turns}deg)`;
}
/** Goes on until `land`, however long the answer takes. */
export function spin() {
  since = performance.now();
  turns += 100;
  turn(face, `${100 * TURN_MS}ms linear`);
}
export function land(on: number) {
  // Onwards from where it is by now, never back.
  if (since) turns += Math.ceil((performance.now() - since) / TURN_MS) - 99;
  since = 0;
  face = on;
  turn(face, "0.5s cubic-bezier(0.2, 0.7, 0.3, 1)");
  for (const all of [cube, document.querySelector(".ring")!]) all.querySelectorAll(":scope > :not(defs)").forEach((s, i) => s.classList.toggle("on", i === face - 1));
}
land(face);
