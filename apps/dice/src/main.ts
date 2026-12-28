import { FaucetEmpty, needsTokens } from "@flyby/sdk";
import { $, buttons, guesses, whyNot } from "../../buttons.ts";
import { keys } from "../../account.ts";
import { join } from "../../join.ts";
import { Told } from "../../money.ts";
import { nameTag, playAs } from "../../names.ts";
import { NotSignedIn, pageOf, startSignIn } from "../../signin.ts";
import { brief } from "../../who.ts";
import { Game, userOf } from "./game.ts";
import { startSounds } from "./sounds.ts";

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

/** Turns in a round, as in contract/src/lib.rs. */
const ROUND = 10;
/** A roll without an answer is spoken of after this long. */
const LONG_MS = 5000;
/** The rolls since the pot was last empty. */
let rolls: number[] = [];
/** What the last roll did to the pot. */
let change = "";
/** A pot on its way into the score. */
let banking: { pot: bigint; from: number } | undefined;
const BANK_MS = 700;
let now: Awaited<ReturnType<Game["now"]>>;
/** The game that is on its way home. */
let leaving: typeof now;
/** The last score that reached Stellar. */
let kept = 0n;
/** The transaction that brought it there, if this page saw it come. */
let arrived: string | undefined;
/** The best rounds of all, one for each player. */
let table: Awaited<ReturnType<Game["onStellar"]>>["table"] = [];

/** Where the keys of a player are who has not signed in. Those of an account are beside them. */
const KEYS = "dice-test-keys";
const THEIRS = `${KEYS.replace("test-", "")}-`;
const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "dice",
  name: "Dice",
  get line() {
    const score = now?.score ?? kept;
    const others = Object.keys(localStorage).filter((place) => place.startsWith(THEIRS)).map((place) => localStorage.getItem(place));
    const left = !score || !others.length ? ""
      : others.includes(localStorage.getItem(KEYS)) ? ` The total of ${score} you have now stays behind.`
      : ` If the account has a total in this browser already, you play on with that one, and your ${score} is back when you log out.`;
    return `One signature puts your best round on Stellar under your account.${left}`;
  },
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const [score, pot] = [(now ?? leaving)?.score ?? kept, now?.pot ?? 0n];
    return [score ? `Your score of ${score}` : "", pot ? `${score ? "a" : "A"} pot of ${pot}` : ""].filter(Boolean).join(" and ") || undefined;
  },
});

const { flyby, contracts } = await joined;
const own = keys(KEYS);
const game = new Game(flyby, contracts, own);
// The table lists players by the key that holds their score.
playAs(flyby, flyby.wallet(own.stellar));

/** A roll was pressed, and its side is not known yet. */
let rolling = false;
/** When it was sent. */
let sent = 0;
let unanswered: ReturnType<typeof setTimeout> | undefined;
/** Set while a game is being opened, and while one is on its way home. */
let opening: Promise<void> | undefined;
/** Tells why the score is not home, if the session did not let go of it. */
let ending: Promise<string> | undefined;
const guess = guesses();
/** What Stellar says of the loan, also when the session says nothing. */
let loan: Partial<Awaited<ReturnType<Game["loan"]>>> = {};
const HELLO = "Ten turns a round. Bank the pot before a one takes it.";
const isPublic = flyby.status.network.passphrase.startsWith("Test");
/** Has a link lead to an explorer, which knows nothing of a private network. */
const link = (id: string, to: string) => { if (isPublic) $<HTMLAnchorElement>(id).href = to; };
link("contract", pageOf(contracts.home));

/** The keys that nobody has signed in for. If the account that is in came with its own, these are of the guest who played before. */
const free = localStorage.getItem(KEYS);
const guest = free ? Uint8Array.from(JSON.parse(free).stellar) : own.stellar;
const mine = [game.user, userOf(guest)];
const isMine = ({ user, account }: (typeof table)[number]) => mine.includes(user) || (!!account && account === signIn.who?.address);
/** The player's place in the table, while no account has it. */
const loose = () => table.find(({ user, account }) => mine.includes(user) && !account);
/** Each player is asked once whether an account shall have it. */
const offered = (user: string) => `dice-offered-${contracts.home}-${user}`;

const { on, say, draw } = buttons(
  () => {
    const always = ["keep", "save", "later", ...(loan.late ? ["back"] : [])];
    if (!now) return ["roll", ...(loan.away && !opening && !ending ? ["home"] : []), ...always];
    // The operator may never answer. The score can still go home.
    if (now.rolling) return ["home", ...always];
    return [...(now.pot > 0n ? ["roll", "bank"] : ["roll"]), "home", ...always];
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
    const { turns = 0n, round = 0n } = now ?? {};
    const isOver = Number(turns) === ROUND;
    $("turn").innerHTML = isOver ? `Round over with <b>${round}</b>` : `Turn <b>${turns + 1n}</b> of ${ROUND}, <b>${round}</b> banked`;
    $("roll").textContent = isOver ? "New round" : "Roll";
    $("risk").textContent = pot ? `loses the ${pot}` : "loses the pot";
    // Five faces add 20 in all, and the sixth takes the pot.
    $("average").textContent = ((20 - pot) / 6).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" });
    $("bank").textContent = pot ? `Bank ${pot}` : "Bank";
    $("home").textContent = pot ? `End, lose ${pot}` : "End game";
    const score = (now ?? leaving)?.score ?? kept;
    $("there").textContent = score === kept ? "kept on Stellar" : `${score - kept} on its way`;
    link("there", arrived ? `https://testnet.steexp.com/tx/${arrived}` : pageOf(contracts.home));
    $("there").classList.toggle("flying", score !== kept);
    $("check").classList.toggle("known", !!game.asked && !rolling);
    $("last").textContent = String(face);
    const place = loose();
    $("offer").hidden = !place || !!localStorage.getItem(offered(place.user));
    $("keep").hidden = !place;
    $("keep").textContent = signIn.who ? `Put your row under ${brief(signIn.who.address)}` : "Keep your row with an account";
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
const nth = (place: number) => ["", "", "2nd ", "3rd "][place] ?? `${place}th `;
/** What to say of the round once a turn is over. */
function after() {
  const { turns, round, best } = current();
  const left = ROUND - Number(turns);
  if (left) return `${left} ${left === 1 ? "turn" : "turns"} left.`;
  const place = 1 + table.filter((one) => !isMine(one) && one.best >= round).length;
  const how = round < best || !round ? `Your best is ${best}.` : place > 10 ? "Your best so far." : `Your best so far, and the ${nth(place)}best of all.`;
  return `Round over with ${round}. ${how}`;
}
/** A line below what the page says, in yellow while it is about something on its way. */
function more(text: string, isFlying = false) {
  $("more").textContent = text;
  $("more").classList.toggle("flying", isFlying);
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
        say(e instanceof FaucetEmpty ? "The faucet is empty for now." : "The session does not answer.");
        for (let left = REST_S; left > 0; left--) {
          more(`Next try in 0:${String(left).padStart(2, "0")}`, true);
          await new Promise((done) => setTimeout(done, 1000));
        }
      }
    }
  })().finally(() => {
    funding = undefined;
    more("");
    draw();
  });
}

/** Opens a game, or finds the one that is open. */
function open() {
  return opening ??= (async () => {
    const stuck = await ending;
    if (stuck) throw new Told(stuck);
    await funded();
    if (!now) await game.start();
    await again();
  })().finally(() => {
    opening = undefined;
    draw();
  });
}
/** Before a press that plays on in an open game. Whoever only looks asks the faucet for nothing. */
async function getReady() {
  if (game.isFunded) return;
  say("Getting your game ready");
  await funded();
  say("");
}

/** The last roll's place in this tab, so that it can be checked after a reload too. */
const PROOF = "dice-last-roll";
/** The open game. It can end in another tab while this page waits for something. */
function current() {
  if (!now) throw new Told("Your game was ended in another tab. Roll to start a new one.");
  return now;
}
let goingOn = false;
/** After a reload, or on a later visit, an open game goes on with its pot. */
async function goOn() {
  if (goingOn) return;
  goingOn = true;
  try {
    if (!(await game.resume())) return;
    await again();
    const { delegation, side, seed, key } = JSON.parse(sessionStorage.getItem(PROOF) ?? "{}");
    if (now && !game.asked && delegation === String(game.delegation)) {
      game.asked = { seed, key: Uint8Array.from(key) };
      land(side);
      draw();
    }
    if (now && $("notice").textContent === HELLO) say(heard("Your game is still open."));
  } finally {
    goingOn = false;
  }
}

/** Reads of Stellar that began, and the last one that is on the page. */
let [asked, shown] = [0, 0];
async function stellar() {
  const read = ++asked;
  const [{ score, table: best }, lent] = await Promise.all([game.onStellar(), game.loan()]);
  // A slow one must not put an older score over a newer one.
  if (read < shown) return;
  const isNew = !!shown && score.total !== kept;
  [shown, loan, kept, table] = [read, lent, score.total, best];
  // It was taken home from another page, or just before this one was opened.
  if (now && (lent.asked || lent.delegation !== game.delegation)) void again();
  if (!now && !opening && !ending && lent.away && !lent.asked) void goOn().catch(console.warn);
  if (isNew) {
    arrived = undefined;
    if ($("more").classList.contains("flying") && kept === (now ?? leaving)?.score) more("");
  }
  draw();
  $("table").replaceChildren(
    ...table.map((place) => {
      const { user, account, best } = place;
      const row = document.createElement("li");
      const add = (tag: "a" | "b" | "small", textContent: string) => row.appendChild(Object.assign(document.createElement(tag), { textContent }));
      row.append(nameTag(user));
      if (isMine(place)) add("small", "you");
      if (account) Object.assign(add("a", brief(account)), isPublic && { href: pageOf(account), target: "_blank", rel: "noopener" });
      add("b", String(best));
      return row;
    }),
  );
  $("nobody").hidden = table.length > 0;
  if (!isNew) return;
  const tx = await game.commit().catch((e) => void console.warn("Could not find the commit:", e));
  if (kept === score.total) arrived = tx;
  draw();
}

signIn.onChange(draw);

on("roll", "Rolling", async () => {
  // The die tumbles from the press on.
  spin();
  rolling = true;
  banking = undefined;
  const had = rolls;
  if (rolls.at(-1) === 1) rolls = [];
  if (Number(now?.turns) === ROUND) now = { ...now!, turns: 0n, round: 0n };
  play("roll");
  more("");
  draw();
  try {
    if (!now) {
      say(ending ? "Your last game goes home first, then the next one starts." : "Starting a game. Stellar takes about 10 seconds.");
      const opened = open();
      draw();
      await opened;
      // The press was not meant to risk a pot that nobody saw.
      if (current().pot > 0n) {
        land(face);
        return "Your game is still open.";
      }
      say("Rolling");
    }
    await getReady();
    current();
    sessionStorage.removeItem(PROOF);
    sent = performance.now();
    await game.roll();
    await again();
  } catch (e) {
    if (!rolls.length) rolls = had;
    land(face);
    void again();
    if (needsTokens(e)) {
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
  await getReady();
  // Shown at once, and put back if the session refuses.
  const [was, had] = [current(), rolls];
  const round = was.round + was.pot;
  const banked = now = { ...was, score: was.score + was.pot, pot: 0n, turns: was.turns + 1n, round, best: round > was.best ? round : was.best };
  rolls = [];
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) banking = { pot: was.pot, from: performance.now() };
  play("banked");
  replay("score", "up");
  say(`${was.pot} banked.`);
  more("It reaches Stellar in 10 to 40 seconds. A ledger closes about every 5, and the apps here take turns.", true);
  draw();
  await guess.until(game.bank, () => { more(""); if (now === banked) [now, rolls, banking] = [was, had, undefined]; }, again);
  // Another tab may have banked this pot, or gone on.
  return `${current().score === banked.score ? `${was.pot} banked` : "Banked"}. ${after()}`;
});
on("home", "", async () => {
  // Over at once for the player. Stellar takes its time behind it.
  [leaving, now, rolls, banking] = [now, undefined, [], undefined];
  more("");
  // It may be in the air still.
  land(face);
  guess.begin();
  ending = (async () => {
    let [said, stuck] = ["", ""];
    try {
      if (await game.bringHome()) said = "Your score is home on Stellar.";
      else {
        said = stuck = "Stellar has your request, but the session doesn't answer. Keep this page open: about an hour after you first asked, a button here takes back the last score that reached Stellar.";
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
    return stuck;
  })();
  return "Bringing your score home to Stellar.";
});
on("back", "Taking back the last score that reached Stellar", async () => {
  await game.takeBack();
  rolls = [];
  await Promise.all([again(), stellar()]);
  return heard("Your score is home on Stellar.");
});

/** Puts the player's place under their account. They sign in first, if nobody is, and then sign once. */
async function keepIt() {
  let who;
  try {
    // If the page has to start over for them, it asks for the signature then.
    who = await signIn.need("keep");
  } catch (e) {
    if (e instanceof NotSignedIn) return "";
    throw e;
  }
  const user = loose()?.user;
  if (!user) return "";
  say(who.how === "wallet" ? "Confirm it in your wallet." : "Confirm it on your device.");
  const isGuest = user !== game.user;
  await game.keep(who, isGuest ? guest : undefined);
  // The guest's keys are this account's now, so `claim` in account.ts must give them to no other.
  if (isGuest) localStorage.setItem(`${THEIRS}${who.address}-guest`, free!);
  await stellar().catch(console.warn);
  return `Your row on Stellar is under ${brief(who.address)} now.`;
}
on("save", "", keepIt);
on("keep", "", keepIt);
on("later", "", async () => {
  localStorage.setItem(offered(loose()!.user), "yes");
  return "";
});

const { again } = game.watch(guess, (side, pot, lost) => {
  // Of a game that is over for the player.
  if (ending) return;
  rolling = false;
  if (sent) more(`Answered in ${((performance.now() - sent) / 1000).toFixed(2)} s. One Stellar ledger takes about 5 s.`);
  // Another tab rolled it, so this one's seed has nothing to do with it.
  else game.asked = undefined;
  sent = 0;
  if (game.asked) sessionStorage.setItem(PROOF, JSON.stringify({ delegation: String(game.delegation), side, seed: game.asked.seed, key: [...game.asked.key] }));
  if (rolls.at(-1) === 1) rolls = [];
  rolls.push(side);
  land(side);
  change = side > 1 ? `+${side}` : lost ? `−${lost}` : "1";
  play(face === 1 ? "gone" : "landed", { face });
  replay("pot", face === 1 ? "down" : "up");
  if (side > 1) return say(heard(`${side}. The pot is ${pot}.`));
  // Only the session knows the turn, as another tab may have played too.
  void again().then(() => now && !ending && say(`A one. ${lost ? `The ${lost} is gone` : "The pot was empty"}. ${after()}`));
}, (found) => {
  now = found;
  if (!now?.rolling) {
    clearTimeout(unanswered);
    unanswered = undefined;
  } else unanswered ??= setTimeout(() => now?.rolling && say("This roll has no answer. End the game to keep your score."), LONG_MS);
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
const wanted = signIn.wanted();
void often().then(() => { if (wanted && loose()) $("keep").click(); });
say(HELLO);
draw();
