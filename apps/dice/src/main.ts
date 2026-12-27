import { $, buttons, guesses } from "../../buttons.ts";
import { keys } from "../../account.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { startSignIn } from "../../signin.ts";
import { Game } from "./game.ts";
import { startSounds } from "./sounds.ts";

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

const play = startSounds($<HTMLButtonElement>("mute"));

/** Plays an animation of the style sheet once more. */
function replay(id: string, name: "up" | "down") {
  const { classList } = $(id);
  classList.remove("up", "down");
  void $(id).offsetWidth;
  classList.add(name);
}

/** The rolls since the pot was last empty. */
let rolls: number[] = [];

let now: Awaited<ReturnType<Game["now"]>>;
/** The last score that reached Stellar. */
let kept = 0n;

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "dice",
  name: "Dice",
  line: "Your score and your best pot are kept on Stellar.",
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const [score, pot] = [now?.score ?? kept, now?.pot ?? 0n];
    return [score ? `Your score of ${score}` : "", pot ? `${score ? "a" : "A"} pot of ${pot}` : ""].filter(Boolean).join(" and ") || undefined;
  },
});

const { flyby, contracts } = await joined;
const game = new Game(flyby, contracts, keys("dice-test-keys"));

/** A roll was pressed, and its side is not known yet. */
let rolling = false;
const guess = guesses();
/** What Stellar says of the loan, also when the session says nothing. */
let loan: Partial<Awaited<ReturnType<Game["loan"]>>> = {};
const HELLO = "Your score is kept on Stellar. Open a game to roll for it.";

const { on, say, draw } = buttons(
  () => {
    const back = loan.late ? ["back"] : [];
    if (!now) return ["start", ...(loan.away ? ["home"] : []), ...back];
    // The operator may never answer. The score can still go home.
    if (now.rolling) return ["home", ...back];
    return [...(now.pot > 0n ? ["roll", "bank", "home"] : ["roll", "home"]), ...back];
  },
  () => {
    $("start").hidden = !!now;
    $("roll").hidden = $("bank").hidden = !now;
    $("home").hidden = !now && !loan.away;
    $("back").hidden = !loan.late;
    $("die").classList.toggle("rolling", rolling || !!now?.rolling);
    $("pot").textContent = String(now?.pot ?? 0);
    $("score").textContent = String(now?.score ?? "–");
    document.querySelector(".run")!.innerHTML = rolls.slice(-10).map(side).join("");
    document.body.classList.toggle("lost", rolls.at(-1) === 1);
  },
);

/** For an open game of somebody who is signed in. */
function refill() {
  if (signIn.who && game.delegation !== undefined) game.refill().catch((e) => console.warn("No new funds:", e));
}

let goingOn = false;
/** After a reload, or on a later visit, an open game goes on with its pot. "Open a game" finds the same one meanwhile. */
async function goOn() {
  if (goingOn) return;
  goingOn = true;
  try {
    if (!(await game.resume())) return;
    refill();
    await again();
    if (now && $("notice").textContent === HELLO) say("Your game is still open.");
  } finally {
    goingOn = false;
  }
}

async function stellar() {
  const [{ score, table }, lent] = await Promise.all([game.onStellar(), game.loan()]);
  loan = lent;
  draw();
  // It was taken home from another page, or just before this one was opened.
  if (now && (lent.asked || lent.delegation !== game.delegation)) void again();
  if (!now && lent.away && !lent.asked) void goOn().catch(console.warn);
  kept = score.total;
  $("there").textContent = String(kept);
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

// An account that has a game of its own here gets no roll that was meant for another one.
signInFirst(signIn, $("buttons"), "button", (id) => (id === "start" ? id : undefined), () => {});
signIn.onChange(refill);

on("start", "Opening a game. Stellar takes about 10 seconds.", async () => {
  await game.start();
  await again();
  return "Roll as often as you dare. A one loses the pot.";
});
on("roll", "", async () => {
  // The die tumbles from the press on.
  rolling = true;
  const had = rolls;
  if (rolls.at(-1) === 1) rolls = [];
  play("roll");
  draw();
  try {
    await game.roll();
    await again();
  } catch (e) {
    if (!rolls.length) rolls = had;
    throw e;
  } finally {
    rolling = false;
  }
  return "";
});
on("bank", "", async () => {
  // Shown at once, and put back if the session refuses.
  const [was, had] = [now!, rolls];
  const banked = now = { ...was, score: was.score + was.pot, pot: 0n };
  rolls = [];
  play("banked");
  replay("score", "up");
  draw();
  await guess.until(game.bank, () => { if (now === banked) [now, rolls] = [was, had]; }, again);
  return `${was.pot} banked. Stellar has it in a few seconds.`;
});
on("home", "Taking your score home", async () => {
  if (!(await game.bringHome())) {
    return "Stellar has your request, but the session does not answer. If that lasts, keep this page open: about an hour after you first asked, a button here takes back the last score that reached Stellar.";
  }
  rolls = [];
  await Promise.all([again(), stellar()]);
  return "Your score is home on Stellar.";
});
on("back", "Taking back the last score that reached Stellar", async () => {
  await game.takeBack();
  rolls = [];
  await Promise.all([again(), stellar()]);
  return "Your score is home on Stellar.";
});

const { again } = game.watch(guess, (face, pot) => {
  rolling = false;
  if (rolls.at(-1) === 1) rolls = [];
  rolls.push(face);
  turn(face);
  play(face === 1 ? "gone" : "landed", { face });
  replay("pot", face === 1 ? "down" : "up");
  say(face === 1 ? "A one. The pot is gone." : `${face}. The pot is ${pot}.`);
}, (found) => {
  now = found;
  draw();
});

const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 5000));
often();
say(HELLO);
draw();
if (signIn.wanted()) pressAgain($("start"), () => {});
