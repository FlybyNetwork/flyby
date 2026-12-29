import { FaucetEmpty, needsTokens } from "@flyby/sdk";
import { $, buttons, guesses, whyNot } from "../../buttons.ts";
import { keys } from "../../account.ts";
import { join } from "../../join.ts";
import { Told } from "../../money.ts";
import { nameTag, playAs } from "../../names.ts";
import { shareIsBack } from "../../patient.ts";
import { sayDraw } from "../../secrets.ts";
import { NotSignedIn, pageOf, startSignIn } from "../../signin.ts";
import { CONFIRM } from "../../trust.ts";
import { brief } from "../../who.ts";
import { isSure } from "../../why.ts";
import { face, land, spin } from "./die.ts";
import { Game, type Rolled } from "./game.ts";
import { Loan } from "./loan.ts";
import { waysOut } from "./out.ts";
import { startSounds } from "./sounds.ts";

const play = startSounds($<HTMLButtonElement>("mute"));

/** Turns in a round, as in contract/src/lib.rs. */
const ROUND = 10;
/** Places in the table, as in stellar/src/lib.rs. */
const PLACES = 10;
/** A roll without a number is spoken of after this long, and looked after again. */
const LONG_MS = 5000;
/** As in contract/src/lib.rs. */
const LOST_MS = 60_000;
/** The rolls since the pot was last empty. */
let rolls: number[] = [];
/** What the last roll did to the pot. */
let change = "";
/** A pot on its way into the round. */
let banking: { pot: bigint; from: number } | undefined;
const BANK_MS = 700;
let now: Awaited<ReturnType<Game["now"]>>;
/** The game that is on its way home. */
let leaving: typeof now;
type OnStellar = Awaited<ReturnType<Game["onStellar"]>>;
/** This player's best round on Stellar, and the account that has it, once that is read. */
let mine: OnStellar["mine"] | undefined;
/** The best round on Stellar of this player, or of the account that is signed in if that did better. */
let kept = 0n;
/** The best rounds of all, one for each player. */
let table: OnStellar["table"] = [];
const most = (a: bigint, b: bigint) => (a > b ? a : b);
/** The best round so far, also before it reaches Stellar. */
const best = () => most(kept, (now ?? leaving)?.best ?? 0n);
/** The best round of this player that no account has. */
const unkept = () => (mine?.account ? 0n : most(mine?.best ?? 0n, (now ?? leaving)?.best ?? 0n));

/** Where the keys of a player are who has not signed in. Those of an account are beside them. */
const KEYS = "dice-test-keys";
const THEIRS = `${KEYS.replace("test-", "")}-`;
let out: ReturnType<typeof waysOut> | undefined;
const joined = join((contracts) => (out ??= waysOut(new Loan(contracts, contracts.home, keys(KEYS).stellar))).tell());
/** They sign in to keep their best round, so this player becomes the account's. */
let isKeeping = false;
/** Before the player's keys are read. Its questions come before the session answers too, so they need nothing from below. */
const signIn = startSignIn({
  app: "dice",
  name: "Dice",
  get line() {
    const others = (!mine || now || best()) && Object.keys(localStorage).some((place) => place.startsWith(THEIRS));
    const then = !others ? "" : ` If you've played with that account in this browser before, ${isKeeping
      ? "you go on with the game you have now. From then on this page doesn't show what the account banked before, its open game or a best round it didn't keep, even if you don't sign."
      : "you go on with that game. The one you have now stays in this browser for whoever logs in next. To make its best round yours, keep that under your account instead."}`;
    return `One signature puts your best round on Stellar under your account.${then}`;
  },
  goesAlong: () => isKeeping,
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const [round, pot] = [!mine ? "Anything you haven't kept" : unkept() ? `Your unkept round of ${unkept()}` : "", now?.pot ?? 0n];
    return [round, pot ? `${round ? "a" : "A"} pot of ${pot}` : ""].filter(Boolean).join(" and ") || undefined;
  },
});

const { flyby, contracts } = await joined;
if (await out?.end()) {
  // Its buttons are for a page without a session.
  location.reload();
  await new Promise(() => {});
}
const own = keys(KEYS);
const game = new Game(flyby, contracts, own);
/** The transaction that brought a best round to Stellar, of the last one that this browser saw come. */
const ARRIVED = `dice-arrived-${contracts.home}-${game.user}`;
let arrived: { best: string; tx: string } | undefined = JSON.parse(localStorage.getItem(ARRIVED) ?? "null") ?? undefined;
// The table lists players by the key that holds their record.
playAs(flyby, flyby.wallet(own.stellar));

/** A roll was pressed, and its side is not known yet. */
let rolling = false;
/** When it was sent. */
let sent = 0;
let unanswered: ReturnType<typeof setTimeout> | undefined;
/** What the page said of a roll that is stuck. */
let stuck = "";
/** Set while a game is being opened, and while one is on its way home. */
let opening: Promise<void> | undefined;
/** Tells why the game is not home, if the session did not let go of it. */
let ending: Promise<string> | undefined;
const guess = guesses();
/** What Stellar says of the loan, also when the session says nothing. */
let loan: Partial<Awaited<ReturnType<Game["loan"]>>> = {};
const HELLO = "Ten turns a round. Bank the pot before a one takes it.";
const STILL = "Your game is still open.";
const isPublic = flyby.status.network.passphrase.startsWith("Test");
/** Has a link lead to an explorer, which knows nothing of a private network. */
const link = (id: string, to: string) => { if (isPublic) $<HTMLAnchorElement>(id).href = to; };
link("contract", pageOf(contracts.home));

const isMine = ({ user, account }: (typeof table)[number]) => user === game.user || (!!account && [signIn.who?.address, mine?.account].includes(account));
/** Noted once this player was asked whether an account shall have their best round, and once more after they logged in. */
const asking = () => `dice-offered-${contracts.home}-${game.user}${signIn.who ? "-in" : ""}`;
/** They have a best round on Stellar that no account has. */
const isLoose = () => !!mine?.best && !mine.account;

const { on, say, draw } = buttons(
  () => {
    const always = ["keep", "save", "later", ...(loan.late ? ["back"] : [])];
    if (!now) return ["roll", ...(loan.away && !opening && !ending ? ["home"] : []), ...always];
    // It may never land. The score can still go home.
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
    $("roll").textContent = Number(now?.turns) === ROUND ? "New round" : "Roll";
    $("risk").textContent = pot ? `loses the ${pot}` : "loses the pot";
    // Five faces add 20 in all, and the sixth takes the pot.
    $("average").textContent = ((20 - pot) / 6).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" });
    $("bank").textContent = pot ? `Bank ${pot}` : "Bank";
    $("home").textContent = pot ? `End, lose ${pot}` : "End game";
    const isFlying = !!mine && best() > kept;
    $("score").textContent = mine && best() ? String(best()) : "–";
    $("there").textContent = !mine ? "not read yet" : isFlying ? "on its way to Stellar" : best() ? "kept on Stellar" : "nothing on Stellar yet";
    link("there", arrived && !isFlying && arrived.best === String(kept) ? `https://testnet.steexp.com/tx/${arrived.tx}` : pageOf(contracts.home));
    $("there").classList.toggle("flying", isFlying);
    $("check").classList.toggle("known", !!thrown.length && !rolling && !now?.rolling);
    const isWorthIt = signIn.who ? mine?.best === kept : table.some(({ user }) => user === game.user);
    $("offer").hidden = !isLoose() || !isWorthIt || !!localStorage.getItem(asking());
    $("why").textContent = signIn.who ? "Your best round isn't under your account yet." : "You're in the top ten on Stellar.";
    $("keep").hidden = !isLoose();
    $("save").textContent = $("keep").textContent = signIn.who ? `Put your ${mine?.best} under ${brief(signIn.who.address)}` : "Keep your best round with an account";
    document.querySelector(".run")!.innerHTML = rolls.slice(-10).map((n) => `<i class="hex">${n}</i>`).join("");
  },
);

/** The pot and the round. A pot that was banked runs from one into the other. */
function numbers() {
  let left = 0n;
  if (banking) {
    const share = Math.min(1, (performance.now() - banking.from) / BANK_MS);
    left = banking.pot - (banking.pot * BigInt(Math.round(share * 1000))) / 1000n;
    if (share === 1) banking = undefined;
    else requestAnimationFrame(numbers);
  }
  $("pot").textContent = String(left || (now?.pot ?? 0));
  const { turns = 0n, round = 0n } = now ?? {};
  const sum = `<b>${round > left ? round - left : 0}</b>`;
  $("turn").innerHTML = Number(turns) === ROUND ? `Round over with ${sum}` : `Turn <b>${turns + 1n}</b> of ${ROUND}, ${sum} banked`;
}
const nth = (place: number) => ["", "", "2nd ", "3rd "][place] ?? `${place}th `;
/** What to say of the round once a turn is over. */
function after() {
  const { turns, round } = current();
  const left = ROUND - Number(turns);
  if (left) return `${left} ${left === 1 ? "turn" : "turns"} left.`;
  const place = 1 + table.filter((one) => !isMine(one) && one.best >= round).length;
  const how = round < best() || !round ? `Your best is ${best()}.` : place > PLACES ? "Your best so far." : `Your best so far, and the ${nth(place)}best of all.`;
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
let funding: Promise<void> | undefined;
/** Has this player able to pay for calls. The faucet gives only so much an hour, so it can be empty. A press doesn't wait for more:
 * the ways out are off while one is at work. */
function funded() {
  return funding ??= game.fund().catch((e) => {
    console.warn(e);
    const wait = shareIsBack(e);
    throw new Told(wait ? `Your network has had its share of test money. There is more in ${wait}.` : e instanceof FaucetEmpty ? "The faucet is empty for now. Try again in a minute." : "The session isn't answering. Try again in a moment.");
  }).finally(() => { funding = undefined; });
}

/** Opens a game, or finds the one that is open. */
function open() {
  return opening ??= (async () => {
    const stuck = await ending;
    if (stuck) throw new Told(stuck);
    await funded();
    if (!now) await game.start((step) => more(step, true));
    await again();
  })().finally(() => {
    opening = undefined;
    more("");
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

/** After a call that found too few tokens. */
function topUp(e: unknown) {
  if (!needsTokens(e)) throw e;
  game.isFunded = false;
  void funded().then(() => say(heard("Ready again.")), (e) => say(whyNot(e)));
  return "Getting your game ready";
}

/** A roll, and what the page knows of it: what was banked before its round and which turn it was in, once a read has shown that,
 * its face, and whether the page said how it landed. */
interface Thrown extends Rolled {
  start?: bigint;
  turn?: bigint;
  face?: number;
  isTold?: boolean;
}
/** This tab's rolls in this round, the last one last. */
let thrown: Thrown[] = [];
/** Their place in this tab, so that they can be checked after a reload too. */
const PROOF = "dice-rolls";
function remember() {
  sessionStorage.setItem(PROOF, JSON.stringify(thrown,
    (_, it) => (typeof it === "bigint" ? { bigint: String(it) } : it instanceof Uint8Array ? { bytes: [...it] } : it)));
}
function recalled(): Thrown[] {
  return JSON.parse(sessionStorage.getItem(PROOF) ?? "[]", (_, it) => (it?.bigint ? BigInt(it.bigint) : it?.bytes ? Uint8Array.from(it.bytes) : it));
}
/** Those of the round that is on, as another tab may have begun it. */
function ofRound(rolls: Thrown[]) {
  const { score, round, turns } = current();
  return rolls.filter((roll) => roll.delegation === game.delegation && (roll.start ??= score - round) === score - round && (roll.turn ??= turns) <= turns);
}
/** The open game. It can end in another tab while this page waits for something. */
function current() {
  if (!now) throw new Told("Your game was ended in another tab. Roll to start a new one.");
  return now;
}
/** The last roll, until the page has said how it landed. */
function untold() {
  const roll = thrown.at(-1);
  return roll && !roll.isTold && roll.delegation === game.delegation ? roll : undefined;
}
/** A roll sent just before a reload is on the session after this long, if it ever gets there. */
const LATE_MS = 3000;
/** A press waits no longer than this to hear how the last roll landed. */
const WAIT_MS = 5000;
/** The block of the last landing that the page showed. */
let shownAt: bigint | undefined;
/** What the page said of a one since the last press, which stops that press if it hasn't sent its roll. */
let loss = "";
let looking: Promise<void> | undefined;
/** Finds out how the last roll landed and says it, if the page didn't see it land. Each read of the game asks for this, and each press. */
function lookUp(isLate = false) {
  const roll = untold();
  if (!roll || !now || now.rolling) return;
  return looking ??= (async () => {
    const found = await game.proof(roll).catch(console.warn);
    if (!found) return void (isLate || setTimeout(() => lookUp(true), LATE_MS));
    const { face: side, lost, isLast, opened } = found, isNews = opened !== shownAt;
    if (isNews) await again();
    roll.face = side;
    // Another tab may have rolled since.
    if (roll === untold() && isLast && now && !now.rolling) {
      roll.isTold = true;
      const isFree = [HELLO, STILL, ""].includes($("notice").textContent);
      if (isNews && side === 1) {
        rolls = [];
        put(1, lost);
        loss = `Your last roll was a one. ${took(lost)}. ${after()}`;
        // Beside another notice it goes below that one. That of a press makes way.
        if (rolling || isFree) say(loss);
        else more(heard(loss) || loss);
      } else if (isNews && (isFree || rolling && sent)) {
        // Under another notice the player has gone on, and only the list learns the number.
        if (sent) {
          put(side, 0);
          say(heard(`${side}. The pot is ${now.pot}.`));
        } else land(side);
      }
      [shownAt, sent] = [opened, 0];
    }
    remember();
    draw();
  })().finally(() => { looking = undefined; });
}
/** Before a roll goes out: whether the player first has to hear of a pot that the last one took. */
async function isLossNew() {
  if (!loss && untold()) await Promise.race([lookUp(), new Promise((done) => setTimeout(done, WAIT_MS))]);
  return !!loss;
}
/** The loss, if the notice doesn't say it already, as a screen reader would say it twice. */
const unsaid = () => ($("notice").textContent === loss ? "" : loss);
let goingOn = false;
/** After a reload, or on a later visit, an open game goes on with its pot. */
async function goOn() {
  if (goingOn) return;
  goingOn = true;
  try {
    if (!(await game.resume())) return;
    await again();
    if (!now) return;
    if ($("notice").textContent === HELLO) say(STILL);
  } finally {
    goingOn = false;
  }
}

/** The best round of each that this page has asked for, or is asking for. */
const offered = new Map<string, bigint>();
/** Whose best round belongs in the table and was not there at the last look. */
let missing: string[] = [];
/** Has the contract put a best round into the table once the player's record on Stellar has it. Others can push a row out and then give
 * up their own, so whoever comes back to that has theirs put in again: this player's, and that of the account that is signed in if
 * another player did better for it. */
async function comeBack() {
  if (!mine) return;
  const all: { who: string; best: bigint; account?: string | null }[] = [{ who: game.user, ...mine }];
  if (signIn.who && kept > mine.best) all.push({ who: signIn.who.address, best: kept, account: signIn.who.address });
  const out = all.filter(({ who, best, account }) => best > 0n
    && !table.some((place) => (place.user === who || (!!account && place.account === account)) && BigInt(place.best) >= best)
    && (table.length < PLACES || best > BigInt(table.at(-1)!.best)));
  // Twice, as one look is several reads, and a round may arrive between them. A key without a round of its own cannot pay for it.
  const due = out.filter(({ who, best }) => mine!.best && missing.includes(who) && best > (offered.get(who) ?? 0n));
  missing = out.map(({ who }) => who);
  await Promise.all(due.map(async ({ who, best }) => {
    const last = offered.get(who) ?? 0n;
    offered.set(who, best);
    try {
      await game.offer(who);
    } catch (e) {
      // The next look asks for it again.
      offered.set(who, last);
      throw e;
    }
  }));
  if (due.length) await stellar();
}

/** Reads of Stellar that began, and the last one that is on the page. */
let [asked, shown] = [0, 0];
async function stellar() {
  const read = ++asked;
  const [found, lent] = await Promise.all([game.onStellar(signIn.who?.address), game.loan()]);
  // A slow one must not put an older score over a newer one.
  if (read < shown) return;
  const isNew = !!shown && found.best !== kept;
  [shown, loan, mine, kept, table] = [read, lent, found.mine, found.best, found.table];
  // It was taken home from another page, or just before this one was opened.
  if (now && (lent.asked || lent.delegation !== game.delegation)) void again();
  if (!now && !opening && !ending && lent.away && !lent.asked) void goOn().catch(console.warn);
  if (isNew && $("more").classList.contains("flying") && kept === best()) more("");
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
  void comeBack().catch(console.warn);
  if (!isNew) return;
  // Of another player of the account, which this one's commits say nothing of.
  if (kept !== (now ?? leaving)?.best) return;
  const tx = await game.commit().catch((e) => void console.warn("Could not find the commit:", e));
  if (!tx || kept !== found.best) return;
  arrived = { best: String(kept), tx };
  localStorage.setItem(ARRIVED, JSON.stringify(arrived));
  draw();
}

signIn.onChange(() => {
  draw();
  // Of the account too.
  void stellar().catch(console.warn);
});

on("roll", "Rolling", async () => {
  // The die tumbles from the press on.
  spin();
  rolling = true;
  banking = undefined;
  const [had, isOpening] = [rolls, !now];
  [loss, sent] = ["", 0];
  let before: Thrown[] | undefined;
  if (rolls.at(-1) === 1) rolls = [];
  const isNewRound = Number(now?.turns) === ROUND;
  if (isNewRound) now = { ...now!, turns: 0n, round: 0n };
  play("roll");
  more("");
  draw();
  try {
    if (!now) {
      say(ending ? "Your last game has to reach Stellar first. Then the next one starts." : "Starting a game. Stellar takes about 10 seconds.");
      const opened = open();
      draw();
      await opened;
    }
    // The press was not meant to risk a pot that nobody saw, or to go on from a loss that nobody did.
    if (await isLossNew() || isOpening && (current().pot > 0n || current().rolling)) {
      land(face);
      return loss ? unsaid() : STILL;
    }
    if (isOpening) say("Rolling");
    await getReady();
    if (await isLossNew()) {
      land(face);
      return unsaid();
    }
    current();
    sent = performance.now();
    await game.roll((roll) => {
      before = thrown;
      thrown = [...(isNewRound ? [] : ofRound(thrown)), roll];
      remember();
    });
    before = undefined;
    // Not waited for, as the operator may never answer. `help` looks after it then.
    game.open().catch(console.warn);
    await again();
    // Another tab may have ended the round before this roll.
    if (now) thrown = ofRound(thrown);
    remember();
  } catch (e) {
    if (!rolls.length) rolls = had;
    sent = 0;
    if (before && isSure(e)) {
      thrown = before;
      remember();
    }
    land(face);
    void again();
    return topUp(e);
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
  say(`${was.pot} banked.`);
  const isBest = best() > kept;
  more(isBest ? "Your best round reaches Stellar in 10 to 40 seconds. A ledger closes about every 5 seconds, and our apps take turns." : "", isBest);
  draw();
  const failed = await guess.until(game.bank, () => { more(""); if (now === banked) [now, rolls, banking] = [was, had, undefined]; }, again).then(() => "", topUp);
  if (failed) return failed;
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
      if (await game.bringHome()) said = "Your record is back on Stellar.";
      else {
        said = stuck = "Stellar has your request, but the session doesn't answer. Keep this page open. About an hour after you first asked, a button here lets you take back the record that last reached Stellar.";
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
  return "Your record is on its way back to Stellar.";
});
on("back", "Taking back your record", async () => {
  await game.takeBack();
  rolls = [];
  await Promise.all([again(), stellar()]);
  return heard("Your record is back on Stellar.");
});

/** Puts the player's best round under their account. They sign in first, if nobody is, and then sign once. */
async function keepIt() {
  let who;
  isKeeping = true;
  try {
    who = await signIn.need();
  } catch (e) {
    if (e instanceof NotSignedIn) return "";
    throw e;
  } finally {
    isKeeping = false;
  }
  say(who.how === "wallet" ? "Confirm it in your wallet." : "Confirm it on your device.");
  await game.keep(who, () => say(`${CONFIRM}.`));
  await stellar().catch(console.warn);
  return `Your best round is under ${brief(who.address)} now.`;
}
on("save", "", keepIt);
on("keep", "", keepIt);
on("later", "", async () => {
  localStorage.setItem(asking(), "yes");
  return "";
});

const took = (lost: number) => (lost ? `The ${lost} is gone` : "The pot was empty");
/** Shows a side that the last roll landed on. */
function put(side: number, lost: number) {
  if (rolls.at(-1) === 1) rolls = [];
  rolls.push(side);
  land(side);
  change = side > 1 ? `+${side}` : lost ? `−${lost}` : "1";
}

/** The game whose rolls before a reload were taken up. */
let takenOf: bigint | undefined;
const { again } = game.watch(guess, (side, pot, lost, block) => {
  // Of a game that is over for the player.
  if (ending || block === shownAt) return;
  const roll = thrown.findLast(({ since }) => since < block);
  // Of a roll before this one. A read has shown the pot it left already.
  if (sent && roll !== thrown.at(-1)) {
    if (roll) roll.face ??= side;
    return remember();
  }
  rolling = false;
  if (sent && roll) {
    more(`Answered in ${((performance.now() - sent) / 1000).toFixed(2)} s.`);
    [roll.face, roll.isTold] = [side, true];
    remember();
  }
  shownAt = block;
  sent = 0;
  // The pot was empty before this one, as another tab banked it.
  if (pot + lost <= side) rolls = [];
  put(side, lost);
  play(face === 1 ? "gone" : "landed", { face });
  if (side > 1) return say(heard(`${side}. The pot is ${pot}.`));
  // Only the session knows the turn, as another tab may have played too.
  const one = `A one. ${took(lost)}.`;
  loss = one;
  void again().then(() => {
    if (!now || ending) return;
    const text = `${one} ${after()}`;
    // A press since then has seen it.
    if (loss) loss = text;
    say(text);
  });
}, (found) => {
  now = found;
  if (now && takenOf !== game.delegation) [takenOf, thrown] = [game.delegation, ofRound(recalled())];
  void lookUp();
  // Another tab may have ended the game.
  if (!now && !rolling) rolls = [];
  if (!now?.rolling) {
    clearTimeout(unanswered);
    unanswered = undefined;
    if ($("notice").textContent === stuck) say("");
    stuck = "";
  } else {
    // As after a reload.
    if (!unanswered && !rolling) game.open().catch(console.warn);
    unanswered ??= setTimeout(() => void help(), LONG_MS);
  }
  draw();
});
/** For a roll that has been in the air for long: opens its secret again, or takes it back once it is lost. */
async function help() {
  if (!now?.rolling) return;
  const isLate = Date.now() - Number(now.rolled) > LOST_MS;
  const isBack = isLate && await game.unroll().then(() => true, (e) => void console.warn(e));
  if (isBack) {
    thrown.pop();
    remember();
    stuck = "";
    say("The session gave your roll no number within a minute, so it doesn't count. Your pot is as it was.");
  } else {
    const failed = (e: unknown) => (needsTokens(e) ? (game.isFunded = false, funded().then(() => "", whyNot)) : whyNot(e));
    const why = await Promise.race([game.open().then(() => "", failed), new Promise<string>((done) => setTimeout(done, WAIT_MS, ""))]);
    if (!now?.rolling) return;
    const text = why || "This roll has no number yet. If the session gives none within a minute, the roll doesn't count and your pot stays.";
    if (text !== stuck) say(stuck = text);
  }
  unanswered = undefined;
  await again();
}

/** The rolls to pick from in the proof. Only one's own are there, and a face may not have been seen. */
function listRolls(chosen: Thrown) {
  // Drawn anew, so the keyboard's place has to be found again.
  const isHere = !!document.activeElement?.closest("#rolls");
  $("list").hidden = thrown.length < 2;
  $("rolls").replaceChildren(...thrown.map((roll, i) => {
    const button = Object.assign(document.createElement("button"), {
      type: "button", className: "hex", textContent: String(roll.face ?? "?"), ariaLabel: `Roll ${i + 1}: ${roll.face ?? "not seen"}`, ariaPressed: String(roll === chosen),
    });
    button.onclick = () => void prove(roll);
    return button;
  }));
  if (isHere) document.querySelector<HTMLElement>("#rolls [aria-pressed='true']")?.focus();
}
/** Proofs that were asked for, as the next one can be before this one is there. */
let proofs = 0;
async function prove(roll = thrown.at(-1)) {
  if (!roll) return;
  const mine = ++proofs;
  const tell = (text: string, state: string) => {
    $("verdict").textContent = text;
    $("proof").dataset.state = state;
  };
  listRolls(roll);
  tell("Checking", "");
  try {
    const proof = await game.proof(roll);
    if (mine !== proofs) return;
    if (!proof) return tell("This roll hasn't landed.", "");
    const { face: side, lost, isLast, value, first, part, secrets, key, asked, answered, opened, is } = proof;
    roll.face = side;
    remember();
    listRolls(roll);
    // The page can miss how it landed, as while it is hidden. What lands after the game is not shown.
    if (isLast && side !== face && !rolling && now && roll.delegation === game.delegation) {
      put(side, lost);
      draw();
    }
    $("value").innerHTML = [...value].map((digit) => `<i class="hex">${digit}</i>`).join("");
    $("sum").innerHTML = `The first eight digits, <b>${value.slice(0, 8)}</b>, are the number ${first.toLocaleString("en")}. Divided by 6, that leaves ${first % 6}. Add one for the roll: <b>${1 + first % 6}</b>.`;
    $("part").textContent = part;
    $("secret").textContent = secrets[0]!;
    $("key").textContent = key;
    $("blocks").textContent = `Asked in block ${asked.toLocaleString("en")}, the operator's part in ${answered.toLocaleString("en")}, your secret in ${opened.toLocaleString("en")}`;
    tell(...sayDraw(is, `This ${side}`));
  } catch (why) {
    console.warn(why);
    if (mine === proofs) tell(why instanceof Told ? why.message : "The session isn't answering, so it can't be checked right now.", "");
  }
}
$("proof").addEventListener("beforetoggle", (e) => {
  if ((e as ToggleEvent).newState === "open") void prove();
});

const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 5000));
void often();
say(signIn.left ? `You logged in on another tab, so you play as your account now. ${signIn.left} will stay in this browser for whoever logs in next. Log out to go on with that game.` : HELLO);
draw();

/** A round that a guest left in this browser is free for whoever logs in next, so one who comes back logged in hears of it. */
async function tellOfGuest() {
  const free = localStorage.getItem(KEYS);
  if (!signIn.who || signIn.left || free === null) return;
  const { stellar, engine } = JSON.parse(free);
  const { mine } = await new Game(flyby, contracts, { stellar: Uint8Array.from(stellar), engine: Uint8Array.from(engine) }).onStellar();
  if (!mine.best || mine.account || ![HELLO, STILL].includes($("notice").textContent)) return;
  say(`A round of ${mine.best} played without an account is still in this browser. Log out to keep it.`);
}
void tellOfGuest().catch(console.warn);
