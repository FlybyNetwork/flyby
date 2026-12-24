import { openFlyby } from "@flyby/sdk";
import { $, buttons } from "../../buttons.ts";
import { keys } from "../../account.ts";
import { Game } from "./game.ts";

/** Which of nine places have a spot, for each side of a die. */
const SPOTS = [[4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const side = (face: number) => `<svg viewBox="0 0 100 100">
  <rect width="100" height="100" fill="#e9d3bd" /><rect x="2" y="2" width="96" height="96" rx="15" fill="#fff7ea" />
  ${SPOTS[face - 1]!.map((at) => `<circle cx="${24 + (at % 3) * 26}" cy="${24 + Math.floor(at / 3) * 26}" r="${face === 1 ? 19 : 9.5}" fill="${face === 1 ? "#c3142b" : "#2b0d12"}" />`).join("")}
</svg>`;

/** How to turn the die, about x and about z, so that a side is on top. */
const TURNS = [[0, 0], [90, 0], [0, -90], [0, 90], [-90, 0], [180, 0]];
$("die").innerHTML = `<span class="eye"><span class="cube">${[1, 2, 3, 4, 5, 6].map(side).join("")}</span></span>`;
const cube = document.querySelector<HTMLElement>(".cube")!;
let spins = 0;
function turn(face: number) {
  const [x, z] = TURNS[face - 1]!;
  cube.style.transform = `rotateX(${x! + 360 * spins}deg) rotateZ(${z! + 360 * spins}deg)`;
  [...cube.children].forEach((s, i) => s.classList.toggle("top", i === face - 1));
  spins++;
}
turn(6);

/** The rolls since the pot was last empty. */
let rolls: number[] = [];

const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787");
const game = new Game(flyby, await (await fetch("/app.json")).json(), keys("dice-test-keys"));

let now: Awaited<ReturnType<Game["now"]>>;

const { on, say, draw } = buttons(
  () => {
    if (!now) return ["start"];
    if (now.rolling) return [];
    return now.pot > 0n ? ["roll", "bank", "home"] : ["roll", "home"];
  },
  () => {
    $("die").classList.toggle("rolling", !!now?.rolling);
    $("pot").textContent = String(now?.pot ?? 0);
    $("score").textContent = String(now?.score ?? "–");
    document.querySelector(".run")!.innerHTML = rolls.slice(-10).map(side).join("");
    document.body.classList.toggle("lost", rolls.at(-1) === 1);
  },
);

async function stellar() {
  const { score, table } = await game.onStellar();
  $("there").textContent = String(score.total);
  $("table").replaceChildren(
    ...table.map(({ user, best }) => {
      const row = document.createElement("li");
      const pot = document.createElement("b");
      pot.textContent = String(best);
      row.append(`${user.slice(0, 4)}…${user.slice(-4)}${user === game.user ? " (you)" : ""} `, pot);
      return row;
    }),
  );
  $("nobody").hidden = table.length > 0;
}

on("start", "Opening a game. Stellar takes about 5 seconds.", async () => {
  await game.start();
  await again();
  return "Roll as often as you dare. A one loses the pot.";
});
on("roll", "", async () => {
  await game.roll();
  await again();
});
on("bank", "", async () => {
  await game.bank();
  rolls = [];
  await again();
  return "Banked. Stellar has it in a few seconds.";
});
on("home", "Taking your score home", async () => {
  await game.bringHome();
  rolls = [];
  await Promise.all([again(), stellar()]);
  return "Your score is home on Stellar.";
});

const { again } = game.watch((face, pot) => {
  if (rolls.at(-1) === 1) rolls = [];
  rolls.push(face);
  turn(face);
  say(face === 1 ? "A one. The pot is gone." : `${face}. The pot is ${pot}.`);
}, (found) => {
  now = found;
  draw();
});

const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 5000));
often();
say("Your score is kept on Stellar. Open a game to roll for it.");
draw();
