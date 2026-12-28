import { $, buttons, guesses, whyNot } from "../../buttons.ts";
import { keys } from "../../account.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { Told } from "../../money.ts";
import { nameTag, playAs } from "../../names.ts";
import { startSignIn } from "../../signin.ts";
import { Game } from "./game.ts";
import { startSounds } from "./sounds.ts";

/** Which of nine places have a spot, for each side of a die. */
const SPOTS = [[4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const FACES = [1, 2, 3, 4, 5, 6];
const side = (face: number) => `<svg viewBox="0 0 100 100"><rect x="0.5" y="0.5" width="99" height="99" />
  ${SPOTS[face - 1]!.map((at) => `<circle cx="${24 + (at % 3) * 26}" cy="${24 + Math.floor(at / 3) * 26}" r="7" />`).join("")}</svg>`;
/** A side of the hexagon around the die for each face, as they are all as likely. */
const edge = (face: number) => `<g style="--i: ${face - 1}; rotate: ${face * 60 - 30}deg"><path class="far" d="M-150 -96H150" /><path d="M-54 -96H54" /><circle cx="55.4" cy="-96" r="1.2" /><text y="-103" style="rotate: ${30 - face * 60}deg">${face}</text></g>`;

/** How to turn the die, about x and about z, so that a side is on top. */
const TURNS = [[0, 0], [90, 0], [0, -90], [0, 90], [-90, 0], [180, 0]];
$("die").innerHTML = `<svg class="ring" viewBox="-125 -125 250 250"><defs><linearGradient id="fade" gradientUnits="userSpaceOnUse" x1="-150" x2="150"><stop offset="0" stop-color="#34363c" stop-opacity="0" /><stop offset="0.5" stop-color="#34363c" /><stop offset="1" stop-color="#34363c" stop-opacity="0" /></linearGradient></defs>
  ${FACES.map(edge).join("")}</svg>
  <div class="eye"><div class="cube">${FACES.map(side).join("")}</div></div>`;
const cube = document.querySelector<HTMLElement>(".cube")!;
const TURN_MS = 600;
let [face, turns, since] = [6, 0, 0];
function turn(to: number, timing: string) {
  const [x, z] = TURNS[to - 1]!;
  cube.style.transition = `transform ${timing}`;
  cube.style.transform = `rotateX(${x! + 360 * turns}deg) rotateZ(${z! + 360 * turns}deg)`;
}
/** Goes on until `land`, however long the answer takes. */
function spin() {
  since = performance.now();
  turns += 100;
  turn(face, `${100 * TURN_MS}ms linear`);
}
function land(on: number) {
  // Onwards from where it is by now, never back.
  if (since) turns += Math.ceil((performance.now() - since) / TURN_MS) - 99;
  since = 0;
  face = on;
  turn(face, "0.5s cubic-bezier(0.2, 0.7, 0.3, 1)");
  for (const all of [cube, document.querySelector(".ring")!]) all.querySelectorAll(":scope > :not(defs)").forEach((s, i) => s.classList.toggle("on", i === face - 1));
}
land(face);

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
/** What the last roll did to the pot. */
let change = "";
/** A pot on its way into the score. */
let banking: { pot: bigint; from: number } | undefined;
const BANK_MS = 700;
let now: Awaited<ReturnType<Game["now"]>>;
/** The last score that reached Stellar. */
let kept = 0n;
/** The best pots of all, one for each player. */
let table: Awaited<ReturnType<Game["onStellar"]>>["table"] = [];

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "dice",
  name: "Dice",
  line: "Your score and your best pot are kept on Stellar.",
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const [score, pot] = [(now ?? leaving)?.score ?? kept, now?.pot ?? 0n];
    return [score ? `Your score of ${score}` : "", pot ? `${score ? "a" : "A"} pot of ${pot}` : ""].filter(Boolean).join(" and ") || undefined;
  },
});

const { flyby, contracts } = await joined;
const own = keys("dice-test-keys");
const game = new Game(flyby, contracts, own);
// The table lists players by the account that holds their score.
playAs(flyby, flyby.wallet(own.stellar));

/** A roll was pressed, and its side is not known yet. */
let rolling = false;
/** Set while a game is being opened, and while one is on its way home. */
let opening: Promise<void> | undefined, ending: Promise<void> | undefined;
/** The game that is on its way home. */
let leaving: typeof now;
const guess = guesses();
/** What Stellar says of the loan, also when the session says nothing. */
let loan: Partial<Awaited<ReturnType<Game["loan"]>>> = {};
const HELLO = "Bank the pot before a one takes it.";

const { on, say, draw } = buttons(
  () => {
    const back = loan.late ? ["back"] : [];
    if (!now) return ["roll", ...(loan.away && !opening && !ending ? ["home"] : []), ...back];
    // The operator may never answer. The score can still go home.
    if (now.rolling) return ["home", ...back];
    return [...(signIn.who && !game.isFunded ? [] : now.pot > 0n ? ["roll", "bank"] : ["roll"]), "home", ...back];
  },
  () => {
    $("home").style.visibility = now || (loan.away && !opening && !ending) ? "" : "hidden";
    $("back").hidden = !loan.late;
    const pot = Number(now?.pot ?? 0);
    const state = opening ? "opening" : rolling || now?.rolling ? "rolling" : rolls.at(-1) === 1 ? "lost" : rolls.length ? "landed" : "";
    $("game").dataset.state = state;
    document.querySelectorAll(".ring text").forEach((label, i) => {
      label.textContent = i === face - 1 && ["landed", "lost"].includes(state) ? change : String(i + 1);
    });
    numbers();
    $("risk").textContent = pot ? `loses the ${pot}` : "loses the pot";
    // Five faces add 20 in all, and the sixth takes the pot.
    $("average").textContent = ((20 - pot) / 6).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" });
    $("bank").textContent = pot ? `Bank ${pot}` : "Bank";
    $("home").textContent = pot ? `End, lose ${pot}` : "End game";
    const score = (now ?? leaving)?.score ?? kept;
    $("there").textContent = score === kept ? "kept on Stellar" : `${kept} on Stellar so far`;
    $("there").classList.toggle("flying", score !== kept);
    $("check").classList.toggle("known", !!game.asked && !rolling);
    $("last").textContent = String(face);
    document.querySelector(".run")!.innerHTML = rolls.slice(-10).map((n) => `<i class="hex">${n}</i>`).join("");
  },
);

/** The pot and the score. A pot that was banked runs from one into the other. */
function numbers() {
  let left = 0n;
  if (banking) {
    const share = Math.min(1, (performance.now() - banking.from) / BANK_MS);
    left = banking.pot - (banking.pot * BigInt(Math.round(share * 1000))) / 1000n;
    if (share === 1) banking = undefined;
    else requestAnimationFrame(numbers);
  }
  $("pot").textContent = String(left || (now?.pot ?? 0));
  $("score").textContent = String(((now ?? leaving)?.score ?? kept) - left);
}
/** Where a pot stands among the best of all, where each player has one. */
function rank(pot: bigint, best: bigint) {
  if (pot <= best) return `Your best is ${best}.`;
  const place = 1 + table.filter((one) => one.user !== game.user && one.best >= pot).length;
  if (place > 10) return "Your best so far.";
  return `Your best so far, and the ${["", "", "2nd ", "3rd "][place] ?? `${place}th `}best of all.`;
}

/** For who cannot see it on the screen. */
function heard(text: string) {
  $("said").textContent = text;
  return "";
}
/** How long to leave an empty faucet alone. */
const REST_S = 30;
let funding: Promise<void> | undefined;
/** Waits until this player can pay for calls. The faucet gives only so much an hour, so it can be empty. */
function funded() {
  return funding ??= (async () => {
    for (;;) {
      try {
        return await game.fund();
      } catch (e) {
        console.warn(e);
        say(/faucet/i.test((e as Error).message) ? "The faucet is empty for now." : "The session does not answer.");
        for (let left = REST_S; left > 0; left--) {
          $("again").textContent = `Next try in 0:${String(left).padStart(2, "0")}`;
          await new Promise((done) => setTimeout(done, 1000));
        }
      }
    }
  })().finally(() => {
    funding = undefined;
    $("again").textContent = "";
    draw();
  });
}

/** For an open game of somebody who is signed in. Others are asked to sign in first. */
async function refill() {
  if (!signIn.who || !now || game.isFunded) return;
  say("Getting your game ready");
  await funded();
  if (now) say(heard("Your game is still open."));
}

/** Opens a game, or finds the one that is open. Begun as soon as somebody is signed in, so that a press has less to wait for. */
function open() {
  return opening ??= (async () => {
    await ending;
    await funded();
    if (!now) await game.start();
    await again();
  })().finally(() => {
    opening = undefined;
    draw();
  });
}
function openSoon() {
  if (!signIn.who || now) return;
  open().then(() => {
    if (!rolling && !rolls.length) say(now?.pot ? heard("Your game is still open.") : HELLO);
  }).catch(console.warn);
  draw();
}

let goingOn = false;
/** After a reload, or on a later visit, an open game goes on with its pot. */
async function goOn() {
  if (goingOn) return;
  goingOn = true;
  try {
    if (!(await game.resume())) return;
    await again();
    if (now && $("notice").textContent === HELLO) say(heard("Your game is still open."));
    await refill();
  } finally {
    goingOn = false;
  }
}

async function stellar() {
  const [{ score, table: best }, lent] = await Promise.all([game.onStellar(), game.loan()]);
  loan = lent;
  // It was taken home from another page, or just before this one was opened.
  if (now && (lent.asked || lent.delegation !== game.delegation)) void again();
  if (!now && !opening && !ending && lent.away && !lent.asked) void goOn().catch(console.warn);
  [kept, table] = [score.total, best];
  draw();
  $("table").replaceChildren(
    ...table.map(({ user, best }) => {
      const row = document.createElement("li");
      const pot = document.createElement("b");
      pot.textContent = String(best);
      row.append(nameTag(user), ...(user === game.user ? [" ", Object.assign(document.createElement("small"), { textContent: "you" })] : []), " ", pot);
      return row;
    }),
  );
  $("nobody").hidden = table.length > 0;
}

// An account that has a game of its own here gets no roll that was meant for another one.
signInFirst(signIn, $("buttons"), "button", (id) => (id === "roll" && !now ? id : undefined), () => {});
signIn.onChange(() => (now ? refill().catch(console.warn) : openSoon()));

on("roll", "Rolling", async () => {
  // The die tumbles from the press on.
  spin();
  rolling = true;
  banking = undefined;
  const had = rolls;
  if (rolls.at(-1) === 1) rolls = [];
  play("roll");
  draw();
  try {
    if (!now) {
      say(ending ? "Your last game goes home first, then the next one starts." : "Starting a game. Stellar takes about 10 seconds.");
      const opened = open();
      draw();
      await opened;
      // The press was not meant to risk a pot that nobody saw.
      if (now!.pot > 0n) {
        land(face);
        return "Your game is still open.";
      }
      say("Rolling");
    }
    await game.roll();
    await again();
  } catch (e) {
    if (!rolls.length) rolls = had;
    land(face);
    if (/session tokens/.test((e as Error).message)) {
      game.isFunded = false;
      void funded().then(() => say(heard("Ready again.")));
      return "Getting your game ready";
    }
    throw e;
  } finally {
    rolling = false;
  }
  return "";
});
on("bank", "", async () => {
  // Shown at once, and put back if the session refuses.
  const [was, had] = [now!, rolls];
  const banked = now = { ...was, score: was.score + was.pot, pot: 0n, best: was.pot > was.best ? was.pot : was.best };
  rolls = [];
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) banking = { pot: was.pot, from: performance.now() };
  play("banked");
  replay("score", "up");
  const well = `${was.pot} banked. ${rank(was.pot, was.best)}`;
  say(well);
  draw();
  await guess.until(game.bank, () => { if (now === banked) [now, rolls, banking] = [was, had, undefined]; }, again);
  return well;
});
on("home", "", async () => {
  // Over at once for the player. Stellar takes its time behind it.
  [leaving, now, rolls, banking] = [now, undefined, [], undefined];
  guess.begin();
  ending = (async () => {
    let said = "";
    try {
      if (await game.bringHome()) heard("Your score is home on Stellar.");
      else {
        said = "Stellar has your request, but the session doesn't answer. Keep this page open: about an hour after you first asked, a button here takes back the last score that reached Stellar.";
      }
    } catch (e) {
      said = whyNot(e);
    }
    guess.end();
    // Whoever waits for the next game is told of that.
    if (!opening) say(said);
    ending = undefined;
    void again();
    await stellar().catch(console.warn);
    leaving = undefined;
    draw();
  })();
  return "Game over. Your score is on its way to Stellar.";
});
on("back", "Taking back the last score that reached Stellar", async () => {
  await game.takeBack();
  rolls = [];
  await Promise.all([again(), stellar()]);
  return heard("Your score is home on Stellar.");
});

const { again } = game.watch(guess, (side, pot) => {
  rolling = false;
  if (rolls.at(-1) === 1) rolls = [];
  rolls.push(side);
  land(side);
  change = side > 1 ? `+${side}` : now?.pot ? `−${now.pot}` : "1";
  play(face === 1 ? "gone" : "landed", { face });
  replay("pot", face === 1 ? "down" : "up");
  say(heard(face === 1 ? `A one. ${now?.pot ? `The ${now.pot} is gone` : "The pot was empty"}.` : `${face}. The pot is ${pot}.`));
}, (found) => {
  now = found;
  draw();
});

$("proof").addEventListener("beforetoggle", async (e) => {
  if ((e as ToggleEvent).newState !== "open") return;
  const tell = (text: string, state: string) => {
    $("verdict").textContent = text;
    $("proof").dataset.state = state;
  };
  tell("Checking", "");
  // The next roll can land before this one is checked.
  const side = face, roll = game.asked;
  try {
    const { value, first, seed, key, asked, answered, isRight } = await game.proof(side);
    if (game.asked !== roll) return tell("You have rolled again. Open the proof of the new roll.", "");
    $("value").innerHTML = [...value].map((digit) => `<i class="hex">${digit}</i>`).join("");
    $("sum").innerHTML = `<b>${value.slice(0, 8)}</b> is ${first.toLocaleString("en")}. Divided by 6 it leaves ${first % 6}, and one more is <b>${1 + first % 6}</b>.`;
    $("seed").textContent = seed;
    $("key").textContent = key;
    $("blocks").textContent = `Asked in block ${asked.toLocaleString("en")}, answered in block ${answered.toLocaleString("en")}`;
    if (isRight) tell(`This ${side} checks out. Your seed and the operator's key could give no other number. Your browser worked it out just now.`, "right");
    else tell("This roll does not check out. Your seed and the operator's key do not give this number.", "wrong");
  } catch (why) {
    console.warn(why);
    tell(why instanceof Told ? why.message : "The session doesn't answer, so it can't be checked right now.", "");
  }
});

const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 5000));
often();
say(HELLO);
draw();
if (signIn.wanted()) pressAgain($("roll"), () => {});
else openSoon();
