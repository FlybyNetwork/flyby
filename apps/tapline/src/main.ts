import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { engineAddress, type Flyby, NotTaken, openFlyby, refusal, type StellarNetwork } from "@flyby/sdk";
import { flyby_engine, FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
import { choices, whyNot } from "../../buttons.ts";
import type { ContractAddress } from "@thruputchain/client";
import { clockGap } from "../../clock.ts";
import { crowdedOut, noKey, silent, stateNow, whenClosing } from "../../closing.ts";
import { startOver } from "../../moved.ts";
import { startMoney } from "../../panel.ts";
import { Breaks, LATE, NO_PRICE, Refusal, REFUSED, secondsLeft, UNSURE, whyPaused, whyShut, WILD } from "./breaks.ts";
import { past } from "../../past.ts";
import { type SignIn, startSignIn } from "../../signin.ts";
import { Bets } from "./bets.ts";
import { type Board, Chart, firstOnSale, isSelling, type Mark, PAST, payAt, refusedFor, renewed, ROWS } from "./chart.ts";
import { chosen, COLUMN, COLUMNS, columnAt, DOLLAR, dollars, exactly, fillIn, followBoth, Heights, inUnits, LEAD, leastFor, linkTo, marketIn, MOST_PAYOUT, oddsOf, PAIRS, PATIENCE, playedOn, remember, SLIPS, STAKES, WAIT } from "./market.ts";
import { cameBack, logInFirst } from "./enter.ts";
import { Book } from "./feed.ts";
import { isCut, LOOKS, type Market } from "./odds.ts";
import { startPanel } from "./panel.ts";
import { startPlayers } from "./players.ts";
import { Player } from "./player.ts";
import { missedWins } from "./wins.ts";
import { startSounds } from "./sounds.ts";
import { Tapline, tapline } from "./tapline.ts";
import { COSTS, ending, START, Trial } from "./trial.ts";
import { decodeTap, type Event } from "./taps.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const units = (amount: bigint) => Number(amount) / Number(DOLLAR);

/** Told once the session answers. */
let toldNetwork = (_: StellarNetwork) => {};
const network = new Promise<StellarNetwork>((done) => (toldNetwork = done));
let toldPlayer = (_: Player) => {};
const joined = new Promise<Player>((done) => (toldPlayer = done));
/** Before the player's keys are read. None once the browser has kept no key, and then there is only practice. */
let signIn: SignIn | undefined;
/** Why, if so. */
let whyNone = "";
let purse: ReturnType<typeof startMoney> | undefined;
try {
  signIn = startSignIn({
    app: "tapline", name: "Tapline",
    arrival: async () => (await joined).arrival($("balance"), () => !!purse?.coming()),
    network: () => network, button: $("account"),
    keeps: "Your dollars and your squares are kept by this browser. Withdraw before you clear its data.",
    stays: () => {
      const open = bets.running.length;
      return open ? `${open} open ${open === 1 ? "square" : "squares"}` : undefined;
    },
  });
} catch (e) {
  whyNone = whyNot(e);
}
const isIn = () => !!signIn?.who;

const pair = new URLSearchParams(location.search).has("xlm") ? PAIRS.xlm : PAIRS.btc;
const otherPair = pair === PAIRS.btc ? PAIRS.xlm : PAIRS.btc;

const prices: { at: number; price: number }[] = [];
const heights = new Heights(pair.row);
const bets = new Bets(heights);
/** What somebody who has not signed in plays. */
const trial = new Trial(heights);
trial.resume();
/** Seconds before a column starts at which its sales end, as the market has it. */
let lead = LEAD;
/** The market's address, once it is open. */
let marketApp = "";
/** How long the page's own calls take, there and back, in milliseconds. */
let trip = 0;
/** A square closes here while a tap on it could still arrive in time. */
const closing = () => lead * 1000 + Math.min(trip, 500);
let board: Board | undefined;
/** The other board is a page of its own, and a tap there costs what was picked here. */
const STAKE = "tapline-stake";
let stake = 1;
function readStake() {
  try {
    stake = STAKES.find((one) => String(one) === localStorage.getItem(STAKE)) ?? stake;
  } catch {
    // A browser that blocks site data is told so once the session is opened.
  }
}
readStake();
/** How far the odds may fall until a tap lands, in hundredths, if the player chose that. */
const DROP = "tapline-drop";
let slip: number | undefined;
/** A limit of theirs that isn't offered any more, until they were told. */
let gone = 0;
const readSlip = () => {
  try {
    ({ slip, gone } = chosen(localStorage.getItem(DROP)));
  } catch {}
};
readSlip();
const drop = $<HTMLSelectElement>("drop");
drop.append(...[undefined, ...SLIPS].map((one) => new Option(one === undefined ? "Auto (30%, 50% above 5x)" : `${one}%`, String(one ?? ""), !one, one === slip)));
const showFalls = () => {
  const least = leastFor(3000, slip) / 100;
  // As short as the usual one, which a phone has just room for.
  $("falls").textContent = gone ? `${gone === 100 ? "“Any drop”" : `${gone}% slippage`} is gone: a 30x square may count at ${least}x. Under that, your stake comes back.`
    : `A 30x square may count at ${least}x or more. Under that, your whole stake comes back.`;
};
showFalls();
drop.onchange = () => {
  ({ slip, gone } = chosen(drop.value));
  showFalls();
  try {
    localStorage.setItem(DROP, drop.value);
  } catch {}
};
const named = (dollars: number) => `$${dollars < 1 ? dollars.toFixed(2) : dollars}`;
let ahead = Number.NEGATIVE_INFINITY;
let player: Player | undefined;
let wins: ReturnType<typeof missedWins> | undefined;
/** What the session holds for the player. Undefined until it is read for the first time. */
let money: bigint | undefined;
/** They never had any. */
let isFresh = false;
let noticeTimer = 0;

/** The engine's clock. Each price says when its block was made, and the one
 * that travelled fastest gives the closest reading. */
const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);

function notice(text: string) {
  $("notice").textContent = text;
  $("notice").classList.toggle("on", !!text);
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => $("notice").classList.remove("on"), Math.max(2500, text.length * 60));
}

const times = (pays: number) => `${pays.toFixed(2)}x`;
const say = (text: string) => {
  $("said").textContent = text;
};

const play = startSounds($<HTMLButtonElement>("mute"));
const chart = new Chart($<HTMLCanvasElement>("chart"), pair, heights, tap, (seen) => leastFor(seen, slip));
$("chart").addEventListener("keydown", (e) => {
  const hasMoved = chart.moved();
  if (hasMoved) notice("The odds moved. Press Enter again.");
  if (e.key.startsWith("Arrow") || hasMoved) say(chart.describe(board));
});
$("try").hidden = isIn();
$("stake").hidden = !isIn();
requestAnimationFrame(function frame() {
  const now = engineNow();
  const oldest = now - 30_000;
  while (prices.length && prices[0]!.at < oldest) prices.shift();
  bets.sweep(now);
  trial.bets.sweep(now);
  const mine = isIn() ? bets : trial.bets;
  chart.sign = isIn() ? "$" : "";
  chart.draw({ now, prices, board, marks: mine.mine.values(), marked: (c, r) => mine.has(c, r), others: bets.others.values(), lead: closing(), stake: isIn() ? stake : COSTS, hint: !$("start").hidden, back: secondsLeft($("closed").textContent) });
  // With the line, so that it goes over every price on the way.
  if (prices.length && chart.shown) showPrice(isCalm.matches ? prices.at(-1)!.price : chart.shown);
  requestAnimationFrame(frame);
});
const panel = startPanel(
  ({ row, height }) => [row, row + 1].map((at) => (at * height / 1e8).toLocaleString("en-US", { maximumFractionDigits: 8 })).join("–"),
  ({ column, row, height, end }) => linkTo({ market: marketApp, column, row, height, end }, pair === PAIRS.xlm),
);
const LEAST = inUnits(Math.min(...STAKES));
/** Less than any stake is left and nothing is on its way, so the next tap asks for test dollars. */
const isDry = () => isIn() && money !== undefined && money + bets.coming < LEAST;
/** When the faucet is asked again, if a tap or this page had no luck. */
let nextAsk: number | undefined;
/** What the practice round says below the board, once somebody has tapped. */
let told = "";
function showTrial() {
  trial.keep();
  $("start").hidden = trial.hasTapped;
  $("late").textContent = `You have ${START} practice points, and need no account.`;
  const [first, second] = $("brief").children;
  const open = trial.bets.running;
  const texts = [`${trial.points.toFixed(2)} points`, open.length ? `${open.length} open for ${exactly(open.reduce((sum, { stake }) => sum + stake, 0))}. If the line touches it, you win.` : told];
  [first!, second!].forEach((element, i) => { if (element.textContent !== texts[i]) element.textContent = texts[i]!; });
}
const showOpen = () => !isIn() ? showTrial() : panel.open(bets.running, engineNow(), isDry() && !isFresh, isDry() && nextAsk ? Math.max(0, Math.ceil((nextAsk - performance.now()) / 1000)) : undefined, new Set([...bets.others.values()].flat().map(({ player }) => player)).size);
setInterval(showOpen, 200);
const showPlayers = startPlayers($("players"));
setInterval(() => showPlayers(bets.others.values()), 200);

for (const link of $("pairs").querySelectorAll("a")) if (link.search === (pair === PAIRS.xlm ? "?xlm" : "")) link.ariaCurrent = "page";
if (pair !== PAIRS.btc) {
  document.title = document.title.replace("Tapline", `Tapline ${pair.name}`);
  $("chart").ariaLabel = $("chart").ariaLabel!.replace("Bitcoin", pair.name);
}
const showStake = choices($("stakes"), STAKES, stake, named, (dollars) => {
  stake = dollars;
  try {
    localStorage.setItem(STAKE, String(dollars));
  } catch {}
});
[...$("stakes").children].forEach((chip, i) => {
  chip.setAttribute("aria-keyshortcuts", String(i + 1));
  chip.setAttribute("title", `Key ${i + 1}`);
});
addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || (e.target as Element).closest("input, dialog") || $("stake").hidden) return;
  $("stakes").children[["1", "2", "3"].indexOf(e.key)]?.dispatchEvent(new MouseEvent("click"));
});
// Another tab, or the page they come back from, may have changed it.
for (const news of ["storage", "pageshow"]) {
  addEventListener(news, () => {
    readStake();
    showStake(stake);
    readSlip();
    drop.value = String(slip ?? "");
    showFalls();
    trial.resume();
  });
}

const breaks = new Breaks();
/** They may have money from before that nothing on this page tells of. */
let isBack = false;
/** Whether they were shown how far the odds may fall: who played before that was the rule has to see it once too. */
const TOLD = "tapline-falls";
let isTold = false;
try {
  isTold = !!localStorage.getItem(TOLD) && !gone;
} catch {}
function tapped() {
  if ($("start").hidden) return;
  $("start").hidden = true;
  isTold = true;
  try {
    localStorage.setItem(TOLD, "1");
    if (gone) localStorage.removeItem(DROP);
  } catch {}
  player!.tapped();
}

/** Whether they play with test dollars, or practise. */
function showWay() {
  $("try").hidden = isIn();
  $("stake").hidden = !isIn();
  if (isIn()) $("start").hidden = (isBack && isTold) || bets.running.length > 0;
  showOpen();
}
$("real").onclick = () => void (signIn ? logInFirst(signIn, notice) : notice(whyNone));

function practise(column: number, row: number, pays: number) {
  if (!trial.tap(column, row, pays)) {
    if (trial.again()) return notice(`Your points are used up. Here are ${START} new ones.`);
    play("refused");
    return notice("Your last points are in play. You get new ones once those squares have ended.");
  }
  $("notice").classList.remove("on");
  play("tap", { row });
  say(`${COSTS} practice points placed. It pays ${((COSTS * pays) / 100).toFixed(2)} if the line touches it.`);
  showOpen();
}

/** Practice squares that ended with a price. */
function practised(ended: ReturnType<Trial["price"]>) {
  for (const { mark, paid } of ended) {
    const state = mark.state as "won" | "lost" | "back";
    told = ending(state, paid);
    play(state, { row: mark.row, times: paid / mark.stake });
    say(told);
  }
  if (ended.length) showOpen();
}

/** Asks for the test dollars again until they are here. Nothing is staked by that: the odds have moved since the tap. */
async function bring() {
  if (nextAsk) return;
  let isLate = true;
  for (let wait = 15_000; ; wait = Math.min(60_000, 2 * wait)) {
    nextAsk = performance.now() + wait;
    await new Promise((done) => setTimeout(done, wait));
    if (document.hidden) continue;
    // A tap of theirs may have brought them meanwhile.
    isLate = isDry();
    try {
      await player!.ready();
      break;
    } catch (e) {
      console.warn(e);
    }
  }
  nextAsk = undefined;
  await showBalance();
  if (isLate && $("start").hidden) notice("Your test dollars are here. Tap a square.");
}

async function tap(column: number, row: number, seen: number) {
  if (isIn() && !player) return;
  const pays = column < firstOnSale(engineNow(), closing()) ? 0 : payAt(board, column, row);
  if (!pays) {
    play("refused");
    if (board && isSelling(board)) notice("Tap a square with a number in it.");
    // Of a short break the page does not say so by itself.
    else if (breaks.why && !$("closed").textContent) notice(breaks.why);
    return;
  }
  if (!isIn()) return practise(column, row, pays);
  const cost = inUnits(stake);
  // One who has less than any stake gets new dollars.
  if (money !== undefined && money < cost && money >= LEAST) {
    play("refused");
    return notice(money + bets.coming >= cost ? "Your last win is still on its way. Tap again in a moment." : "Not enough left for that stake.");
  }
  const payout = units((cost * BigInt(pays)) / 100n);
  if ((bets.has(column, row) ? bets.mine.get(`${column}/${row}`)!.payout : 0) + payout > MOST_PAYOUT) {
    play("refused");
    return notice(FULL);
  }
  const { mark, tap: sent } = bets.send(column, row, stake, payout);
  play("tap", { row });
  $("notice").classList.remove("on");
  showOpen();
  // The stake is gone at once, and comes back if the tap is not taken.
  const isTaken = money !== undefined && money >= cost;
  if (isTaken) {
    money! -= cost;
    showMoney();
  }
  tapped();
  let ready = false;
  // Until it counts or the stake is back, its square says what takes so long.
  const late = setTimeout(() => {
    const now = bets.mine.get(`${column}/${row}`);
    if (!now?.waits.includes(sent)) return;
    now.why = ready ? "no reply yet" : "getting ready";
    if (ready) resync().catch(console.warn);
    else notice("Your test dollars are on their way. Your tap follows.");
  }, 2000);
  try {
    await player!.ready();
    ready = true;
    const speed: { sent: number; taken?: number } = { sent: performance.now() };
    speeds.set(`${column}/${row}`, speed);
    const least = leastFor(seen || pays, slip);
    const refused = refusedFor(column, firstOnSale(engineNow(), closing()), payAt(board, column, row), least);
    if (refused) throw new NotTaken(refused);
    await player!.tap(column, row, cost, BigInt(least));
    speed.taken = performance.now();
    bets.taken(sent);
  } catch (e) {
    console.warn(e);
    clearTimeout(late);
    const isKnown = !ready || refusal(e) || e instanceof NotTaken;
    if (!ready) mark.why = "not yet";
    else if (!isKnown) mark.why = "no reply";
    bets.drop(mark, sent);
    if (isTaken && isKnown) {
      money! += cost;
      showMoney();
    }
    if (/OddsMoved|NotOnSale/.test(String(e))) moved(column, row, /OddsMoved/.test(String(e)));
    else notice(ready ? why(e) : whyNotReady(e));
    if (isKnown) play("refused");
    if (!ready) void bring();
    if (ready && !refusal(e)) resync().catch(console.warn);
    // Also if what else was missed cannot be read: the stake is off the balance.
    void showBalance();
  }
}

/** The odds fell too far for what the player asks and the contract takes, or none could be told, so the stake is theirs: the square shows its new odds, and one more tap takes them. */
function moved(column: number, row: number, isLimit = false) {
  const now = payAt(board, column, row);
  chart.flash(column, row, now);
  const why = isLimit ? "The odds fell while your tap was on its way, so it didn't count. You have your stake back." : "That tap didn't count: the odds fell too far, or the price wasn't fresh or steady enough. You have your stake back.";
  say(now ? `${why} It pays ${(now / 100).toFixed(2)} times now${isLimit ? ", so tap again if you want that" : ""}.` : why);
}

/** Whether a price came in time for a tap that the session was heard to have at `since`. */
function hadPrice(since: number) {
  // Before its second is over only the odds can send it back.
  if (performance.now() - since < PATIENCE) return true;
  const came = engineNow() - (performance.now() - since);
  return prices.some(({ at }) => at >= came + WAIT && at < came + PATIENCE);
}

function whyNotReady(e: unknown) {
  if (crowdedOut(e)) return "Too many calls from your network just now, so nothing was staked. This page asks again by itself.";
  if (!(e instanceof NotTaken)) return "The session isn't answering, so nothing was staked. This page asks again by itself.";
  if (String(e).includes("Too many")) return "Many people on your network have just started, so your test dollars are late. This page asks again by itself.";
  return whyNot(e);
}

const FULL = `One square pays $${MOST_PAYOUT} at most, all your taps on it together. Try a smaller stake or another square.`;
const SMALLER = "Try a smaller stake, or another column.";
function why(e: unknown) {
  if (!refusal(e) && !(e instanceof NotTaken) && !/Another session/.test(String(e))) return "No answer to that tap. If it landed, it will show on the board.";
  return whyNot(e, {
    StakeTooLarge: `The pool can't cover that much on that square. ${SMALLER}`,
    BetTooLarge: FULL,
    ColumnClosed: "That square closed first. Your stake is untouched.",
    TooMany: "Your last taps on that square are still on their way. Tap it again in a moment.",
    Paused: "Paused until the price is steady again.",
  });
}

let balanceReads = 0;
/** The last of them that ended with an answer. */
let balanceRead = 0;
/** When this page sent the last tap on a square, and when it heard that the tap is in a block. */
const speeds = new Map<string, { sent: number; taken?: number }>();
/** Keeps asking until it knows, or until a later call does. */
async function showBalance() {
  const read = ++balanceReads;
  let answer: Awaited<ReturnType<Player["funds"]>> | undefined;
  const from = performance.now();
  while (!answer) {
    try {
      // What a touched square pays is counted here already, and the session may pay it before its event is heard.
      while (bets.coming && performance.now() - from < 10_000) {
        await new Promise((done) => setTimeout(done, 100));
        if (read !== balanceReads) return;
      }
      await player!.turn();
      answer = await player!.funds();
    } catch (e) {
      console.warn(e);
      await new Promise((done) => setTimeout(done, 1000));
    }
    if (read !== balanceReads) return;
  }
  balanceRead = read;
  // Taps on their way are not in it yet.
  money = answer.held > bets.sending ? answer.held - bets.sending : 0n;
  isFresh = !answer.held && !answer.may;
  showMoney();
  showOpen();
}

const isCalm = matchMedia("(prefers-reduced-motion: reduce)");
let shown = 0n;
let counting = 0;

/** A win counts up, everything else is there at once. */
function showMoney() {
  const sum = $("balance").querySelector("b")!;
  $("balance").hidden = !isIn();
  const total = (money ?? 0n) + bets.coming;
  $("coming").classList.toggle("on", bets.coming > 0n);
  if (bets.coming) $("coming").textContent = `+$${exactly(units(bets.coming))}`;
  cancelAnimationFrame(counting);
  if (!isIn() || isFresh || money === undefined) {
    sum.textContent = "–";
    shown = 0n;
  } else if (total <= shown || !shown || isCalm.matches || document.hidden) sum.textContent = dollars((shown = total));
  else {
    const [from, began] = [shown, performance.now()];
    counting = requestAnimationFrame(function count(at) {
      const part = Math.min(1, Math.max(0, at - began) / 500);
      shown = part < 1 ? from + BigInt(Math.round(Number(total - from) * (1 - (1 - part) ** 3))) : total;
      sum.textContent = dollars(shown);
      if (part < 1) counting = requestAnimationFrame(count);
    });
  }
  [...$("stakes").children].forEach((chip, i) => chip.classList.toggle("over", isIn() && money !== undefined && money >= LEAST && money < inUnits(STAKES[i]!)));
  $("cash").hidden = !isIn() || !player;
}

/** The sum leaves its square for the balance. */
function fly({ column, row, payout }: Mark) {
  if (isCalm.matches || document.hidden) return;
  const [from, to] = [$("chart").getBoundingClientRect(), $("balance").querySelector("b")!.getBoundingClientRect()];
  const at = chart.middleOf(column, row);
  const sum = Object.assign(document.createElement("i"), { className: "fly", textContent: `+$${exactly(payout)}`, ariaHidden: "true" });
  document.body.append(sum);
  const { width, height } = sum.getBoundingClientRect();
  const start = `translate(${from.x + at.x - width / 2}px, ${from.y + at.y - height / 2}px)`;
  const end = `translate(${to.x}px, ${to.y + (to.height - height) / 2}px)`;
  sum.animate(
    [{ transform: start, opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.75 }, { transform: end, opacity: 0 }],
    { duration: 620, easing: "cubic-bezier(0.3, 0, 0.2, 1)" },
  ).onfinish = () => sum.remove();
}

/** The line has just touched squares of the player's. The session pays them in a moment, see `take`. */
function touched(marks: Mark[]) {
  for (const mark of marks) {
    const isWon = mark.payout > mark.stake;
    play(isWon ? "won" : "back", { row: mark.row, times: mark.payout / mark.stake });
    if (isWon) fly(mark);
    say(`Touched. $${exactly(mark.payout)} is on its way.`);
  }
  if (!marks.length) return;
  showMoney();
  showOpen();
}

/** `live` is an event as it happens; one read back later makes no sound. */
function take(event: Event, live = false) {
  const { column, row } = event.fields;
  if (event.name === "LandEvent") {
    const mark = bets.land(event);
    if (!mark) return;
    const speed = speeds.get(`${column}/${row}`);
    if (live && speed?.taken) $("speed").textContent = `Last tap in a block after ${Math.round(speed.taken - speed.sent)} ms,\nits odds fixed after ${Math.round(performance.now() - speed.sent)} ms`;
    say(`${named(mark.stake)} placed. It pays $${exactly(mark.payout)} if the line touches it in the next ${Math.max(1, (mark.column + 1) * COLUMN - Math.floor(engineNow() / 1000))} seconds.`);
    const { landed } = mark;
    if (live && landed?.pays === 1) notice("That tap was decided too late, when its price was no longer known. So it counts at 1x: a touch pays your stake back.");
    else if (live && landed && landed.pays < landed.seen) notice(`Your tap counted at ${times(landed.pays)}. The square showed ${times(landed.seen)}.`);
    if (mark.state === "hit") showMoney();
    return showOpen();
  }
  const { stake, height } = event.fields;
  heights.set(Number(column), Number(height));
  if (event.name === "SettleEvent") {
    const { paid } = event.fields;
    if (!event.fields.counted) {
      const back = bets.refuse(event);
      if (!back) {
        if (bets.unawaited([event]).length) wins!.back(pair.name, event);
        return;
      }
      const { mark } = back;
      if (live && money !== undefined) money += paid;
      showMoney();
      showOpen();
      if (live) {
        play("refused");
        if (document.hidden) wins!.back(pair.name, event);
        else wins!.shown(pair.name, event);
      }
      if (hadPrice(back.since)) return moved(mark.column, mark.row);
      return notice("No price came within a second of that tap, so it doesn't count. You have your stake back.");
    }
    const end = bets.settle(event);
    panel.ended({ column: Number(column), row: Number(row), height: Number(height), stake: units(stake), paid: units(paid) });
    // It ended while the other board was open, or none.
    if (!bets.mine.has(`${column}/${row}`)) wins!.add(pair.name, [event]);
    if (!end) return;
    const { mark, wasHit } = end;
    // Nothing was read since the touch, so what came is to be added.
    if (money !== undefined && (live || wasHit)) money += paid;
    showMoney();
    showOpen();
    // Whoever looks sees it on the board, unless this is late news of a square that has left it. A page that stood still
    // hears old prices first, so what time it is shows a moment later.
    if (paid) setTimeout(() => {
      const hasLeft = engineNow() / 1000 > (Number(column) + 2) * COLUMN;
      if (hasLeft || document.hidden) wins!.add(pair.name, [event]);
      else wins!.shown(pair.name, event);
    }, 1000);
    // As it was told at the touch.
    if (wasHit && units(paid) === mark.counts.payout) return;
    if (wasHit) notice(mark.state === "back" ? "Too few prices came in for that column, so it doesn't count. You have your stake back." : "The session didn't count that touch, so the square is lost.");
    if (live) {
      play(mark.state as "won" | "lost" | "back", { row: mark.row, times: Number(paid) / Number(stake) });
      if (mark.state === "won") fly(mark);
    }
    say({ won: "Touched. You were paid ", lost: "Missed. You lost ", back: "Returned " }[mark.state as "won"] + `$${exactly(units(paid || stake))}.`);
  } else {
    const mark = bets.open(event);
    if (!mark) return;
    showOpen();
  }
}

/** Reads what the stream may have missed: the balance and this player's bets. */
let rereads: ReturnType<typeof setTimeout> | undefined;
async function resync() {
  clearTimeout(rereads);
  if (!player) return;
  void showBalance();
  if (!player.hasTapped) return;
  const asked = performance.now();
  const { squares, taps, settlements, isWhole, from } = await player.history();
  for (const event of taps) if (event.name === "TapEvent") heights.set(Number(event.fields.column), Number(event.fields.height));
  for (const event of settlements) if (event.name === "SettleEvent" && event.fields.counted) take(event);
  const { gone, isOld, isLess, again } = bets.restore(squares, asked, isWhole, from);
  if (again < Infinity) rereads = setTimeout(() => void resync().catch(console.warn), Math.max(0, asked + again - performance.now()));
  const returned = settlements.filter((event) => event.name === "SettleEvent" && !event.fields.counted && gone.some((mark) => !mark.counts.stake && mark.column === Number(event.fields.column) && mark.row === Number(event.fields.row)));
  for (const event of returned) if (event.name === "SettleEvent") wins!.shown(pair.name, event);
  wins!.add(pair.name, bets.unawaited(settlements.filter((event) => !returned.includes(event))));
  if (isOld) notice("Your last tap is older than this session keeps, so this page can't show how it ended. What it paid is in your balance.");
  if (isLess) notice("Your last tap on a square didn't count. You have that stake back.");
  if (gone.length) notice(returned.length ? "Your last tap didn't count. You have your stake back." : "The session restarted and undid your last tap. You have your stake back.");
  void showBalance();
}

const trips: number[] = [];
let toldTrip = 0;
/** The middle one of the last few, or it would jump about. */
function showTrip(took: number) {
  trips.push(took);
  if (trips.length > 15) trips.shift();
  trip = trips.toSorted((a, b) => a - b)[trips.length >> 1]!;
  if (performance.now() - toldTrip < 1000) return;
  toldTrip = performance.now();
  $("trip").textContent = `${Math.round(trip)} ms`;
}

const MINUTES = [1, 5];
/** What the price was that many minutes ago, if the session has it. */
const then = new Map<number, number | undefined>();
$("changes").append(...MINUTES.map((minutes) => {
  const one = document.createElement("span");
  one.append(Object.assign(document.createElement("i"), { textContent: `${minutes}m` }), document.createElement("b"));
  return one;
}));
function showChanges(price: number) {
  MINUTES.forEach((minutes, i) => {
    const [one, before] = [$("changes").children[i]!, then.get(minutes)];
    one.classList.toggle("known", !!before);
    if (!before) return;
    const text = (100 * (price / before - 1)).toFixed(2);
    const isFlat = Number(text) === 0;
    one.classList.toggle("up", !isFlat && price > before);
    one.classList.toggle("down", !isFlat && price < before);
    one.lastChild!.textContent = isFlat ? "0.00%" : `${price > before ? "+" : "−"}${text.replace("-", "")}%`;
  });
}

let toldPrice = "";
/** Kept, as this runs in every frame. */
const format = new Intl.NumberFormat("en-US", { minimumFractionDigits: pair.digits, maximumFractionDigits: pair.digits });
/** The arrow goes by the last ten seconds. */
function showPrice(price: number) {
  const text = `$${format.format(price)}`;
  if (text === toldPrice) return;
  $("price").textContent = toldPrice = text;
  const before = prices.find(({ at }) => at >= prices.at(-1)!.at - 10_000)!.price;
  if (price !== before) $("way").dataset.way = price > before ? "up" : "down";
  showChanges(price);
}

const DOWN = "The session isn't answering";
const SILENT = silent(undefined, DOWN);
const OFFLINE = "You are offline. The board comes back with your connection.";
const WAKING_MS = 5000;
/** What a test of a market's odds gave back. */
const KEEPS = {
  testnet: { btc: "About 100 of every 100 staked came back in our test.", xlm: "About 100 of every 100 staked came back in a short test." },
  tighter: { btc: "The pool kept about 20 of every 100 staked in our test.", xlm: "The pool kept about 20 of every 100 staked in a short test." },
};
const ASLEEP = "Asleep, as nobody has played for a while. Move or tap to wake it";
/** Why nobody can tap, if so. */
function closed(why: string) {
  const text = breaks.show(why, performance.now(), why === LATE);
  if ($("closed").textContent !== text) $("closed").textContent = text;
  $("meanwhile").hidden = why !== SILENT && why !== NO_PRICE && why !== REFUSED && !why.startsWith("Too many calls");
}

/** What belongs to the player: their keys, their dollars and the way out. */
function startPlayer(flyby: Flyby, app: ContractAddress, signIn: SignIn) {
  player = new Player(flyby, app);
  wins = missedWins(
    localStorage,
    ({ paid, squares }) => notice(`You got $${exactly(units(paid))} back from ${squares > 1 ? `${squares} squares` : "a square"} you were not looking at.`),
    () => !document.hidden,
  );
  document.addEventListener("visibilitychange", wins.show);
  toldPlayer(player);
  isBack = player.hasTapped;
  purse = startMoney({
    flyby, me: player, signIn, name: "tapline", coins: ["TESTUSD"], say: notice,
    // Also XLM, from when the game was played in that: the panel shows it while they have some.
    inPlay: () => {
      const open = bets.running.reduce((sum, { stake }) => sum + stake, 0);
      return open ? `$${exactly(open)} more is in open squares.` : "";
    },
    changed: () => void showBalance(),
    sent: () => play("cashed"),
  });
  $("cash").onclick = () => void purse!.open();
  setInterval(() => {
    for (const { column, row, call } of bets.overdue(engineNow())) player![call](column, row).catch(console.warn);
  }, 200);
  // Dollars that they bring back from Stellar arrive by themselves, and no tap tells of them. A read that still waits goes on.
  setInterval(() => void (document.hidden || !isIn() || balanceRead !== balanceReads || showBalance()), 10_000);
  void showBalance();
  signIn.onChange(() => {
    if (isIn()) trial.stop();
    showMoney();
    showWay();
    void showBalance();
  });
  cameBack(signIn, notice);
}

async function open() {
  const [market, elsewhere] = await Promise.all([marketIn(pair.file), marketIn(otherPair.file)]);
  if (!market) {
    // XLM has none here, and Bitcoin's goes on.
    if (pair === PAIRS.xlm) location.replace("/");
    throw new Error(`There is no market in ${pair.file}`);
  }
  startOver(`/${pair.file}`, market.app);
  // Bitcoin's is made anew with every session, XLM's may not be.
  if (pair === PAIRS.xlm) startOver(`/${otherPair.file}`, elsewhere?.app);
  // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
  const flyby = await openFlyby(GATEWAY, { expect: market });
  toldNetwork(flyby.status.network);
  marketApp = market.app;
  const app = engineAddress(market.app);
  const feed = engineAddress(flyby.status.feeds.find(({ name }) => name === pair.feed)!.engine);
  const { client } = flyby;
  const { value: rules } = await Tapline.v0_1.config.view({ client, address: app, args: undefined });
  lead = Number(rules.lead);
  const played = playedOn(pair, rules);
  const coin = pair === PAIRS.xlm ? "xlm" : "btc", odds = oddsOf(coin, played);
  if (odds) $("keeps").textContent = KEEPS[odds][coin];
  /** What the stream missed of the other board, as each is a page of its own and a square may win while one makes way
   * for the other: those bets go on, and are paid into the same balance. Who never tapped has no bets there. */
  const missed = async (other?: string) => {
    if (other && player?.hasTapped) wins!.add(otherPair.name, (await player.history(engineAddress(other))).settlements);
  };
  try {
    if (signIn) startPlayer(flyby, app, signIn);
  } catch (e) {
    const why = noKey(e, "play with test dollars", "then reload");
    if (!why) throw e;
    console.warn(e);
    whyNone = why;
    // They can still log in above, once there is room.
    signIn!.onChange(() => location.reload());
    signIn = undefined;
  }
  // Once that has worked, as this is tried again every few seconds.
  whenClosing(flyby);
  const me = player?.address.join();
  showWay();
  closed("");

  const barsOf = async (seconds: number[]) => (await Promise.all(seconds.map(async (second) => {
    const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(second), seconds: 1n } });
    return value ? [{ second, low: Number(value.low), high: Number(value.high) }] : [];
  }))).flat();
  /** The seconds of the running column, of which this page may have missed some, and one more as its clock is a little behind. */
  const recall = async () => {
    const now = Math.floor(engineNow() / 1000);
    const from = columnAt(now * 1000) * COLUMN;
    for (const { second, low, high } of await barsOf(Array.from({ length: now - from + 2 }, (_, i) => from + i))) if (bets.recall(second, low, high).length) showMoney();
  };
  /** The same for the practice squares, which no contract settles meanwhile. */
  const catchUp = async () => {
    const seconds = trial.missed(engineNow());
    practised(trial.caughtUp(seconds, await barsOf(seconds)));
  };
  const seen = (event: Parameters<Bets["see"]>[0]) => {
    if (event.name !== "LandEvent") heights.set(Number(event.fields.column), Number(event.fields.height));
    bets.see(event);
  };
  /** What others have open. The newest taps are all it takes, as nobody taps further ahead than the board goes. */
  const seeOthers = async () => {
    const [now, wanted] = [columnAt(engineNow()), [tapline.v0_1.TapEvent, tapline.v0_1.LandEvent].map((kind) => kind.filter({ addresses: [app] }))];
    const recent = await past(client, wanted, (e, block) => decodeTap(e, block) ?? undefined, (seen) => Number(seen.at(-1)!.fields.column) < now - COLUMNS, 2);
    for (const event of recent.reverse()) if (event.topics.player.join() !== me && Number(event.fields.column) >= now) seen(event);
  };
  /** The line from before this page listened, or while it was away. */
  const fill = async (at: number) => {
    const now = Math.floor(at / 1000);
    // One that cannot be read leaves a gap in the line, and not all of it out. The last two are the running second, and one more as in `recall`.
    const [quote, ...kept] = await Promise.all([
      FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined }).then(({ value }) => value ?? undefined, () => undefined),
      ...Array.from({ length: PAST + 2 }, (_, i) => barsOf([now - PAST + i]).catch(() => [])),
    ]);
    fillIn(prices, kept.flat(), quote && { at: Number(quote.at / 1_000_000n), price: Number(quote.price) / 1e8 });
  };
  let heard = performance.now();
  const follow = (other?: string) => flyby.follow({
    contracts: [feed, app, ...(other ? [engineAddress(other)] : [])],
    // Also after a silence, in which the line may have touched something.
    connected: () => Promise.all([resync(), missed(other), catchUp(), ...(prices.length ? [recall().then(seeOthers), fill(engineNow())] : [])]),
    take: (events) => {
      let mine = false;
      const beside: Event[] = [];
      for (const e of events) {
        const quote = flyby_engine.v0_1.PriceEvent.decode(e);
        if (quote) {
          const at = Number(quote.fields.at / 1_000_000n);
          ahead = clockGap(ahead, at - Date.now());
          heard = performance.now();
          // The board goes by what the chart shows, which is after the next frame.
          if (!prices.length) {
            requestAnimationFrame(() => void ask());
            void fill(at);
            // Both need the session's time, which the first price tells.
            recall().then(seeOthers).catch(console.warn);
          }
          remember(prices, at, Number(quote.fields.price) / 1e8);
          book.push(Number(quote.fields.price), at);
          latest = quote.fields.at;
          renew();
          touched(bets.price(Number(quote.fields.price), at));
          if (!isIn()) practised(trial.price(Number(quote.fields.price), at));
          continue;
        }
        const event = decodeTap(e, e.block);
        if (!event || event.topics.player.join() !== me) {
          if (event && e.contract === market.app) seen(event);
          continue;
        }
        if (e.contract === other) {
          if (event.name === "SettleEvent") {
            const { paid, stake } = event.fields;
            if (paid) play(paid > stake ? "won" : "back", { row: 0, times: Number(paid) / Number(stake) });
            beside.push(event);
          }
          player!.changed(BigInt(e.block));
          mine = true;
          continue;
        }
        take(event, true);
        player!.changed(BigInt(e.block));
        mine = true;
      }
      if (beside.length) wins!.add(otherPair.name, beside);
      if (mine) void showBalance();
    },
  });
  followBoth(otherPair.file, elsewhere?.app, (other) => {
    $("pairs").hidden = !other;
    return follow(other);
  });

  let noneSince: number | undefined;
  const refusal = new Refusal(async (last) => (await import("./totals.ts")).answerTo(flyby, app, last));
  const whyClosed = async () => {
    // At rest a price is up to a second old, which is no break.
    const { resting } = await stateNow(GATEWAY);
    if (resting) {
      noneSince = undefined;
      return ASLEEP;
    }
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    if (refusal.is) refusal.look();
    const paused = whyPaused({ silent: performance.now() - heard, isRefused: refusal.is, quote: value, now: engineNow(), wildest: played.wildest });
    if (paused) return paused;
    // The first column that still takes taps.
    const next = firstOnSale(engineNow(), closing());
    // With nobody there the keeper opens none, and does within a moment of the first who comes.
    noneSince ??= performance.now();
    const since = performance.now() - noneSince;
    if (since > 1500) refusal.look();
    const why = await whyShut(client, app, next + 1).catch(console.warn);
    if (why) return why;
    return since < WAKING_MS ? "Waking up. Squares open in a moment" : "No square is open right now";
  };

  let asking = false;
  let answered = 0;
  let failed: unknown;
  const ask = async () => {
    const isOld = !!$("price").textContent && performance.now() - heard > 3000;
    $("of").textContent = `${pair.name} ${isOld ? "was" : "now"}`;
    $("market").classList.toggle("old", isOld);
    // The first price takes a moment. After that, no price is something to say.
    if (document.hidden || (!prices.length && performance.now() - heard < 3000)) {
      answered = performance.now();
      return;
    }
    // A stuck session may leave a question open for a minute.
    if (performance.now() - answered > 3000) {
      board = undefined;
      $("trip").textContent = "";
      closed(navigator.onLine ? silent(failed, DOWN) : OFFLINE);
    }
    if (asking) return;
    asking = true;
    try {
      await flyby.turn();
      const column = columnAt(engineNow()) + 1;
      const args = { column: BigInt(column), columns: BigInt(COLUMNS), middle: BigInt(chart.middle), rows: BigInt(ROWS) };
      const from = performance.now();
      const { value } = await Tapline.v0_1.board.view({ client, address: app, args });
      showTrip(performance.now() - from);
      const lines = value.map(({ height, row, pays }) => ({ height: Number(height), row: Number(row), pays: pays.map(Number) }));
      lines.forEach(({ height }, i) => void (height && heights.set(column + i, height)));
      board = { column, lines };
      renew();
      const isOpen = !!prices.length && isSelling(board);
      if (isOpen) {
        noneSince = undefined;
        refusal.over();
      }
      closed(!isOpen ? await whyClosed() : lower);
      answered = performance.now();
      failed = undefined;
    } catch (e) {
      failed = e;
      console.warn(e);
    } finally {
      asking = false;
    }
  };
  setInterval(ask, 200);

  /** Why all odds are lower now, if they are. */
  let lower = "";
  /** The contract's answer is on its way for a while, and a tap at old odds may not count. */
  const book = new Book();
  let latest = 0n;
  let isKnown = false;
  let ago: Market["then"] | undefined;
  let isApart = false;
  const renew = () => {
    const second = Math.floor(book.at / 1000);
    const then = LOOKS.slice(0, 2).map((back) => book.middle(second - back, Math.floor(back / 2)));
    if (!board || !isKnown || !ago || then.includes(undefined)) return;
    const { low, high } = book.range(second - 4, 5);
    board = renewed(board, { price: book.price, fast: Math.round(book.fast), slow: Math.round(book.slow), low, high, then: [...then, ...ago], apart: isApart }, engineNow(), played);
  };
  const askThen = async () => {
    if (document.hidden || !prices.length) return;
    await flyby.turn();
    const quote = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    lower = quote.value && isCut(quote.value, played) ? WILD : isApart ? UNSURE : "";
    const { at = 0n, since, fast, slow } = quote.value ?? {};
    // An answer from a second before would undo what this page has counted since.
    if (Math.floor(Number(at / 1_000_000n) / 1000) === Math.floor(book.at / 1000)) {
      Object.assign(book, { since: Number(since), fast: Number(fast), slow: Number(slow) });
      isKnown = true;
    }
    const now = Math.floor(engineNow() / 1000);
    const bars = await barsOf(LOOKS.slice(2).map((back) => now - back));
    ago = LOOKS.slice(2).map((back) => {
      const bar = bars.find(({ second }) => second === now - back);
      return bar && Math.floor((bar.low + bar.high) / 2);
    });
    await Promise.all(MINUTES.map(async (minutes) => {
      const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(now - 60 * minutes), seconds: 1n } });
      then.set(minutes, value ? (Number(value.low) + Number(value.high)) / 2e8 : undefined);
    }));
    showChanges(prices.at(-1)!.price);
  };
  const askMark = async () => {
    if (document.hidden || !latest) return;
    await flyby.turn();
    const { value } = await FlybyMoments.v0_1.first.view({ client, address: feed, args: { at: latest } });
    if (value) isApart = value.apart;
  };
  setInterval(() => void askMark().catch(console.warn), 1000);
  setInterval(() => void askThen().catch(console.warn), 5000);
  setTimeout(() => void askThen().catch(console.warn), 1000);
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  closed(noKey(failure, "play") ?? silent(failure, DOWN));
  await new Promise((done) => setTimeout(done, 3000));
}
