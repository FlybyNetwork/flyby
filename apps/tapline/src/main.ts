import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { addressOf, engineAddress, type Flyby, needsMemo, NotTaken, openFlyby, refusal } from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { choices } from "../../buttons.ts";
import { clockGap } from "../../clock.ts";
import { lately } from "../../lately.ts";
import { crowdedOut, silent, whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { xlm } from "../../money.ts";
import { Breaks, secondsLeft } from "./breaks.ts";
import { passkey } from "../../passkey.ts";
import { past } from "../../past.ts";
import { isTrusting, trust } from "../../trust.ts";
import { connect, WalletError } from "../../wallet.ts";
import { Bets } from "./bets.ts";
import { type Board, Chart, firstOnSale, type Mark, PAST, payAt, ROWS } from "./chart.ts";
import { COLUMN, COLUMNS, columnAt, DOLLAR, exactly, inUnits, marketIn, PAIRS, remember, STAKES } from "./market.ts";
import { FASTEST, whyUnsold } from "./odds.ts";
import { startPanel } from "./panel.ts";
import { Player } from "./player.ts";
import { missedWins } from "./wins.ts";
import { startSounds } from "./sounds.ts";
import { Tapline, tapline } from "./tapline.ts";
import { decodeTap, undone } from "./taps.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const WALLET_LOOK = {
  background: "#0f1011",
  "background-secondary": "#1a1b1e",
  "foreground-strong": "#f7f8f8",
  foreground: "#f7f8f8",
  "foreground-secondary": "#8a8f98",
  primary: "#f7f8f8",
  "primary-foreground": "#08090a",
  border: "#34363c",
  "border-radius": "6px",
  "font-family": '"Geist Variable", sans-serif',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const units = (amount: bigint) => Number(amount) / Number(DOLLAR);
/** Rounded down: nobody is shown more than they have. */
const dollars = (amount: bigint) =>
  `$${(Number(amount / (DOLLAR / 100n)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pair = new URLSearchParams(location.search).has("xlm") ? PAIRS.xlm : PAIRS.btc;
const otherPair = pair === PAIRS.btc ? PAIRS.xlm : PAIRS.btc;

const prices: { at: number; price: number }[] = [];
const bets = new Bets(pair.row);
/** Seconds before a column starts at which its sales end, as the market has it. */
let lead = Number(pair.lead);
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
const named = (dollars: number) => `$${dollars < 1 ? dollars.toFixed(2) : dollars}`;
let ahead = Number.NEGATIVE_INFINITY;
let player: Player | undefined;
let wins: ReturnType<typeof missedWins> | undefined;
/** What the session holds for the player. Undefined until it is read for the first time. */
let money: bigint | undefined;
/** They never had any: the first tap brings it. */
let isFresh = false;
/** What is left from when the game was played in XLM. */
let oldMoney = 0n;
/** Someone who has won, or seen a few taps end, may want to know how to cash out. */
let hasWon = false;
let cashingOut = false;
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

const say = (text: string) => {
  $("said").textContent = text;
};

const play = startSounds($<HTMLButtonElement>("mute"));
const chart = new Chart($<HTMLCanvasElement>("chart"), pair, tap);
$("chart").addEventListener("keydown", (e) => {
  if (e.key.startsWith("Arrow") || chart.moved()) say(chart.describe(board));
});
requestAnimationFrame(function frame() {
  const now = engineNow();
  const oldest = now - 30_000;
  while (prices.length && prices[0]!.at < oldest) prices.shift();
  bets.sweep(now);
  chart.draw({ now, prices, board, marks: bets.mine.values(), marked: (c, r) => bets.has(c, r), others: bets.others.values(), lead: closing(), stake, hint: !$("start").hidden, back: secondsLeft($("closed").textContent) });
  requestAnimationFrame(frame);
});
const panel = startPanel((row) => `${chart.label(row)}–${chart.label(row + 1)}`);
const LEAST = inUnits(Math.min(...STAKES));
/** Also once less than any stake is left and nothing is on its way, the next tap asks for test dollars. */
const gift = () => (!isIn || money === undefined || money + bets.coming >= LEAST ? undefined : isFresh ? "first" : "more");
/** When the faucet is asked again, if a tap or this page had no luck. */
let nextAsk: number | undefined;
const showOpen = () => panel.open(bets.running, engineNow(), gift(), gift() && nextAsk && Math.max(0, Math.ceil((nextAsk - performance.now()) / 1000)), new Set([...bets.others.values()].flat().map(({ player }) => player)).size);
setInterval(showOpen, 200);

for (const link of $("pairs").querySelectorAll("a")) if (link.search === (pair === PAIRS.xlm ? "?xlm" : "")) link.ariaCurrent = "page";
if (pair !== PAIRS.btc) {
  document.title = document.title.replace("Tapline", `Tapline ${pair.name}`);
  $("chart").ariaLabel = $("chart").ariaLabel!.replace("Bitcoin", pair.name);
  $("square").textContent = `Each is 5 seconds by ${pair.square} of ${pair.name}'s price, and the number is what it pays.`;
  $("keeps").textContent = "In one day's tests the pool kept 12 to 18 of every 100 staked. Bitcoin's keeps about 4.";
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
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || (e.target as Element).closest("input, dialog")) return;
  $("stakes").children[["1", "2", "3"].indexOf(e.key)]?.dispatchEvent(new MouseEvent("click"));
});
// Another tab, or the page they come back from, may have changed it.
for (const news of ["storage", "pageshow"]) {
  addEventListener(news, () => {
    readStake();
    showStake(stake);
  });
}

const breaks = new Breaks();
/** Someone who has tapped needs no telling how. */
const TAPPED = "tapline-tapped";
/** They may have money from before that nothing on this page tells of. */
let isBack = false;
function tapped() {
  if ($("start").hidden) return;
  $("start").hidden = true;
  localStorage.setItem(TAPPED, "yes");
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
    isLate = !!gift();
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

async function tap(column: number, row: number) {
  if (!player || bets.has(column, row)) return;
  const pays = column < firstOnSale(engineNow(), closing()) ? 0 : payAt(board, column, row);
  if (!pays) {
    play("refused");
    if (board?.pays.some(Boolean)) notice("Tap a square with a number in it.");
    // Of a short break the page does not say so by itself.
    else if (breaks.why && !$("closed").textContent) notice(breaks.why);
    return;
  }
  const cost = inUnits(stake);
  // One who has less than any stake gets new dollars.
  if (money !== undefined && money < cost && money >= LEAST) {
    play("refused");
    return notice(money + bets.coming >= cost ? "Your last win is still on its way. Tap again in a moment." : "Not enough left for that stake.");
  }
  const mark = bets.send(column, row, stake, units((cost * BigInt(pays)) / 100n));
  play("tap", { row });
  showOpen();
  // The stake is gone at once, and comes back if the tap is not taken.
  const isTaken = money !== undefined && money >= cost;
  if (isTaken) {
    money! -= cost;
    showMoney();
  }
  tapped();
  let ready = false;
  try {
    if (await player.ready()) notice("Here are 1,000 more test dollars.");
    ready = true;
    const from = performance.now();
    await player.tap(column, row, cost, BigInt(Math.floor(pays * 0.9)));
    landed.add(mark);
    $("speed").textContent = `Last tap confirmed in ${Math.round(performance.now() - from)} ms`;
  } catch (e) {
    console.warn(e);
    const isKnown = !ready || refusal(e) || e instanceof NotTaken;
    if (!ready) mark.why = "not yet";
    else if (!isKnown) mark.why = "no reply";
    bets.drop(mark);
    if (isTaken && isKnown) {
      money! += cost;
      showMoney();
    }
    notice(ready ? why(e) : whyNotReady(e));
    if (isKnown) play("refused");
    if (!ready) void bring();
    if (ready && !refusal(e)) resync().catch(console.warn);
    // Also if what else was missed cannot be read: the stake is off the balance.
    void showBalance();
  }
}

function whyNotReady(e: unknown) {
  if (crowdedOut(e)) return "Too many calls from your network just now, so nothing was staked. This page asks again by itself.";
  if (!(e instanceof NotTaken)) return "The game did not answer, so nothing was staked. This page asks again by itself.";
  if (e.message.startsWith("Too many")) return "Many people on your network have just started, so your test dollars are late. This page asks again by itself.";
  return `${e.message}.`;
}

function why(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (!refusal(e)) return "No answer to that tap. If it landed, it will show on the board.";
  const text = e instanceof Error ? e.message : "";
  if (text.includes("OddsMoved")) return "The odds moved first. Your stake is untouched.";
  if (text.includes("ColumnFull") || text.includes("StakeTooLarge")) {
    return `The pool cannot cover that much on that square. Try ${stake > Math.min(...STAKES) ? "a smaller stake or " : ""}another square.`;
  }
  if (text.includes("ColumnClosed")) return "That square closed first. Your stake is untouched.";
  if (text.includes("NotOnSale")) return "That square is no longer for sale. Your stake is untouched.";
  if (text.includes("AlreadyTapped")) return "You already have a bet on that square.";
  if (text.includes("Paused")) return "Paused until the price is steady again.";
  return "That tap did not go through. Your stake is untouched.";
}

function log(text: string, link?: string) {
  const item = document.createElement("li");
  const inner = link ? Object.assign(document.createElement("a"), { href: link, target: "_blank" }) : item;
  inner.textContent = text;
  if (inner !== item) item.append(inner);
  $("log").prepend(item);
  while ($("log").children.length > 3) $("log").lastChild!.remove();
  return inner;
}

const short = (account: string) => `${account.slice(0, 4)}…${account.slice(-4)}`;

let balanceReads = 0;
/** Taps that were answered. The event that opens the square may come later. */
const landed = new WeakSet<Mark>();
/** The account the cash-out button names. */
let cashTo: string | undefined;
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
      answer = await player!.funds();
    } catch (e) {
      console.warn(e);
      await new Promise((done) => setTimeout(done, 1000));
    }
    if (read !== balanceReads) return;
  }
  // Taps on their way are not in it yet.
  const sending = [...bets.mine.values()].filter((mark) => mark.state === "sending" && !mark.dropped && !landed.has(mark)).reduce((sum, { stake }) => sum + inUnits(stake), 0n);
  money = answer.held > sending ? answer.held - sending : 0n;
  isFresh = !answer.held && !answer.may;
  showMoney();
  showOpen();
}

const isCalm = matchMedia("(prefers-reduced-motion: reduce)");
/** Whether anybody is signed in. */
let isIn = true;
let shown = 0n;
let counting = 0;

/** For the sign-in: while nobody is there, the page is a preview. */
export function showWho(signedIn: boolean) {
  isIn = signedIn;
  showMoney();
}

/** Before a first tap there is nothing to tell yet. A win counts up, everything else is there at once. */
function showMoney() {
  const sum = $("balance").querySelector("b")!;
  $("balance").classList.toggle("out", !isIn);
  $("balance").classList.toggle("new", isIn && isFresh);
  const total = (money ?? 0n) + bets.coming;
  $("coming").classList.toggle("on", isIn && bets.coming > 0n);
  if (bets.coming) $("coming").textContent = `+$${exactly(units(bets.coming))}`;
  cancelAnimationFrame(counting);
  if (!isIn || isFresh || money === undefined) {
    sum.textContent = isIn ? "–" : "Sign in to play";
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
  [...$("stakes").children].forEach((chip, i) => chip.classList.toggle("over", isIn && money !== undefined && money >= LEAST && money < inUnits(STAKES[i]!)));
  showCash();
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
    play("won", { row: mark.row, times: mark.payout / mark.stake });
    fly(mark);
    say(`Touched. $${exactly(mark.payout)} is on its way.`);
  }
  if (!marks.length) return;
  showMoney();
  showOpen();
}

/** The way out: the button in the header, and what it opens. */
function showCash() {
  // Less than a cent would read as nothing.
  const some = money !== undefined && money >= DOLLAR / 100n;
  $("cash").hidden = !isIn || (!oldMoney && !(some && (isBack || bets.anyEnded)));
  if ($("cash").hidden && !cashingOut) $("out").hidden = true;
  $("sum").textContent = some ? `Cash out ${dollars(money!)}` : "Cash out";
  cashTo = player!.payee;
  $("again").hidden = !some || !cashTo;
  if (cashTo) $("again").textContent = `Send it to ${short(cashTo)}`;
  $("new").hidden = !some;
  $("old").hidden = !oldMoney;
  $("old").textContent = `Send back ${xlm(oldMoney)} XLM from before`;
}

/** XLM from when the game was played in that. Bets of then may still be settled, which this page hears nothing of. */
async function readOld() {
  oldMoney = await player!.balance();
  showCash();
}

/** `live` is an event as it happens; one read back later makes no sound. */
function take(event: ReturnType<typeof decodeTap>, live = false) {
  if (!event) return;
  const { column, row, stake } = event.fields;
  if (event.name === "SettleEvent") {
    const { paid } = event.fields;
    const end = bets.settle(event);
    panel.ended({ column: Number(column), row: Number(row), stake: units(stake), paid: units(paid) });
    // It ended while the other board was open, or none.
    if (!bets.mine.has(`${column}/${row}`)) wins!.add(pair.name, [event]);
    if (!end) return;
    const { mark, wasHit } = end;
    // Nothing was read since the touch, so what came is to be added.
    if (money !== undefined && (live || wasHit)) money += paid;
    showMoney();
    showOpen();
    const isFirst = live && paid > stake && !hasWon && !player!.payee && !document.hidden;
    if (isFirst) wins!.shown(pair.name, event);
    // Whoever looks sees it on the board, unless this is late news of a square that has left it. A page that stood still
    // hears old prices first, so what time it is shows a moment later.
    else if (paid) setTimeout(() => {
      const hasLeft = engineNow() / 1000 > (Number(column) + 2) * COLUMN;
      if (hasLeft || document.hidden) wins!.add(pair.name, [event]);
      else wins!.shown(pair.name, event);
    }, 1000);
    if (paid > stake) hasWon = true;
    if (isFirst) notice(`You won! $${exactly(units(paid))} is yours. "Cash out" sends your balance to an account of your own.`);
    if (wasHit && mark.state === "back") notice("Too few prices came in for that column, so it does not count. You have your stake back.");
    if (wasHit && mark.state === "lost") notice("The session did not count that touch, so the square is lost.");
    if (wasHit && mark.state === "won") return;
    if (live) {
      play(mark.state as "won" | "lost" | "back", { row: mark.row, times: Number(paid) / Number(stake) });
      if (mark.state === "won") fly(mark);
    }
    say({ won: "Touched. You were paid ", lost: "Missed. You lost ", back: "Refunded " }[mark.state as "won"] + `$${exactly(units(paid || stake))}.`);
  } else {
    const mark = bets.open(event);
    if (!mark) return;
    // The odds may have moved a little on the way, so only this figure is the bet.
    say(`${named(units(stake))} placed. It pays $${exactly(mark.payout)} if the line touches it in the next ${Math.max(1, (Number(column) + 1) * COLUMN - Math.floor(engineNow() / 1000))} seconds.`);
    if (mark.state === "hit") showMoney();
    showOpen();
  }
}

/** Reads what the stream may have missed: the balance and this player's bets. */
async function resync() {
  void showBalance();
  if (!cashingOut) readOld().catch(console.warn);
  if (!localStorage.getItem(TAPPED)) return;
  const asked = performance.now();
  const { taps, settlements, isWhole } = await player!.history();
  for (const event of settlements) take(event);
  for (const event of taps) take(event);
  const gone = isWhole ? undone(bets.mine, taps, asked) : [];
  for (const key of gone) bets.drop(bets.mine.get(key)!);
  if (gone.length) notice("The session restarted and undid your last tap. You have your stake back.");
  void showBalance();
}

/** Where money can go: an account behind a passkey, one in a wallet, or one whose key this page has. */
type How = "passkey" | "wallet" | "test";

/** An account of the player's own that can be paid the game's dollars. */
async function accountOf({ status: { network } }: Flyby, how: How) {
  if (how === "passkey") {
    step("Making an account that only you can spend from, with a passkey");
    return (await passkey(network, "Tapline")).address;
  }
  if (how === "wallet") step("Pick your wallet");
  const owner = how === "wallet" ? await connect(WALLET_LOOK) : player!.own;
  const account = addressOf(owner);
  step(`Looking up ${short(account)}`);
  if (await needsMemo(network, account)) throw new NotTaken("That address needs a memo, which a cash-out cannot carry. Use an account of your own, not an exchange's");
  await trust(network, owner, player!.token, () => step("Approve one thing in your wallet: that your account may hold TESTUSD, the test dollar"));
  return account;
}

function step(text: string) {
  $("step").textContent = text;
}

/** Sends the dollars to an account, or the old XLM back to where it came from. Taps go on meanwhile. */
async function cashOut(flyby: Flyby, how?: How | "old") {
  if (cashingOut) return;
  cashingOut = true;
  const buttons = [...$("out").querySelectorAll<HTMLButtonElement>("button:not(#stay)")];
  for (const button of buttons) button.disabled = true;
  let to = how === "old" ? player!.account : cashTo;
  let sending = false;
  try {
    if (how && how !== "old") {
      player!.payee = to = await accountOf(flyby, how);
      // They went back to playing meanwhile.
      if ($("out").hidden) throw new NotTaken(`Your account ${short(to)} is ready, and nothing was sent. "Cash out" sends to it`);
      // Taps went on meanwhile.
      if (!(await player!.funds()).held) throw new NotTaken("Your account is ready, but there is nothing to send right now");
    }
    if (!how && !(await isTrusting(flyby.status.network, to!, player!.token))) {
      player!.payee = undefined;
      throw new NotTaken(`${short(to!)} does not hold test dollars any more, so nothing was sent. Pick where they go again`);
    }
    sending = true;
    step(`Sending it to ${short(to!)}`);
    let line: Node | undefined;
    const paid = () => {
      if (line) line.textContent = `${sum} is on Stellar`;
    };
    const amount = await (how === "old" ? player!.cashOut(to!, paid) : player!.cashOutDollars(to!, paid));
    const sum = how === "old" ? `${xlm(amount)} XLM` : dollars(amount);
    if (how === "old") oldMoney = 0n;
    play("cashed");
    line = log(`${sum} on its way to ${short(to!)}`, explorer(flyby, to!.startsWith("C") ? "contract" : "account", to!));
    $("out").hidden = true;
  } catch (e) {
    console.error(e);
    notice(sending ? whyNotSent(e, how) : whyNoAccount(e, how));
  } finally {
    cashingOut = false;
    step("");
    for (const button of buttons) button.disabled = false;
    resync().catch(console.warn);
  }
}

function whyNotSent(e: unknown, how?: string) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  if (how === "old") return "No answer to that. If it went through, its button goes away in a moment.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNoAccount(e: unknown, how?: string) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return how === "passkey" ? "You did not confirm it on your device, so nothing was sent." : "You did not approve it in a wallet, so nothing was sent.";
  if (String(e).includes("did not sign this transaction")) {
    return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you chose.";
  }
  return "Your account is not ready yet, and nothing was sent. Try again.";
}

const onTestnet = ({ status }: Flyby) => status.network.passphrase.startsWith("Test");

function explorer(flyby: Flyby, kind: string, id: string) {
  if (!onTestnet(flyby)) return;
  return `https://testnet.steexp.com/${kind}/${id}`;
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
/** The arrow goes by the last ten seconds. */
function showPrice(price: number) {
  const text = `$${price.toLocaleString("en-US", { minimumFractionDigits: pair.digits, maximumFractionDigits: pair.digits })}`;
  if (text === toldPrice) return;
  $("price").textContent = toldPrice = text;
  const before = prices.find(({ at }) => at >= prices.at(-1)!.at - 10_000)!.price;
  if (price !== before) $("way").dataset.way = price > before ? "up" : "down";
  showChanges(price);
}

const DOWN = "The game is not running right now";
const SILENT = silent(undefined, DOWN);
const OFFLINE = "You are offline. The board comes back with your connection.";
const NO_PRICE = "No live price right now";
const LATE = "Short break: the price is late. Your squares stay.";
const RACING = "Short break: the price moves too fast. Your squares stay.";
/** Why nobody can tap, if so. */
function closed(why: string) {
  const text = breaks.show(why, performance.now(), why === LATE || why === RACING);
  if ($("closed").textContent !== text) $("closed").textContent = text;
  $("meanwhile").hidden = why !== SILENT && why !== NO_PRICE && !why.startsWith("Too many calls");
}

// From the start: a page from before a new session must not go on with it.
// Bitcoin's is made anew with every session, XLM's may not be.
for (const file of new Set([PAIRS.btc.file, pair.file])) whenMoved(`/${file}`, () => location.reload());

async function open() {
  const market = await marketIn(pair.file);
  if (!market) {
    // XLM has none here, and Bitcoin's goes on.
    if (pair === PAIRS.xlm) location.replace("/");
    throw new Error(`There is no market in ${pair.file}`);
  }
  // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
  const flyby = await openFlyby(GATEWAY, { expect: market });
  const app = engineAddress(market.app);
  const feed = engineAddress(flyby.status.feeds.find(({ name }) => name === pair.feed)!.engine);
  const { client } = flyby;
  // Bets on the other board go on, and are paid into the same balance.
  const other = await marketIn(otherPair.file);
  $("pairs").hidden = !other;
  const elsewhere = other && new Player(flyby, engineAddress(other.app));
  wins = missedWins(
    localStorage,
    ({ paid, squares }) => notice(`You got $${exactly(units(paid))} back from ${squares > 1 ? `${squares} squares` : "a square"} you were not looking at.`),
    () => !document.hidden,
  );
  document.addEventListener("visibilitychange", wins.show);
  /** What the stream missed of the other board, as each is a page of its own and a square may win while one makes way
   * for the other. Who never tapped has no bets there. */
  const missed = async () => {
    if (!elsewhere || !localStorage.getItem(TAPPED)) return;
    wins!.add(otherPair.name, (await elsewhere.history()).settlements);
  };
  player = new Player(flyby, app);
  whenClosing(flyby);
  const me = player.address.join();
  $("start").hidden = isBack = !!localStorage.getItem(TAPPED);
  void showBalance();
  setInterval(() => void (document.hidden || readOld().catch(console.warn)), 15_000);
  // A page that nobody is at asks for no dollars. One who moves the pointer or presses a key has them before the first tap.
  const early = () => {
    if (document.hidden) return;
    removeEventListener("pointermove", early);
    removeEventListener("keydown", early);
    document.removeEventListener("visibilitychange", early);
    player!.ready().then(showBalance, (e) => {
      console.warn(e);
      void bring();
    });
  };
  addEventListener("pointermove", early);
  addEventListener("keydown", early);
  // A finger gives no sign before it taps, so there someone who stays is enough.
  if (matchMedia("(pointer: coarse)").matches) {
    setTimeout(early, 1000);
    document.addEventListener("visibilitychange", early);
  }
  closed("");
  $("none").hidden = $("passkey").hidden = !onTestnet(flyby) || !("PublicKeyCredential" in window);
  $("connect").hidden = !onTestnet(flyby);
  $("test").hidden = onTestnet(flyby);
  $("cash").onclick = () => {
    $("out").hidden = !$("out").hidden;
    if (!$("out").hidden) $("out").querySelector<HTMLElement>("button:not([hidden]):not(:disabled)")?.focus();
  };
  $("stay").onclick = () => {
    $("out").hidden = true;
    $("cash").focus();
  };
  $("out").onkeydown = (e) => {
    if (e.key === "Escape") $("stay").click();
  };
  $("again").onclick = () => void cashOut(flyby);
  $("passkey").onclick = () => void cashOut(flyby, "passkey");
  $("connect").onclick = () => void cashOut(flyby, "wallet");
  $("test").onclick = () => void cashOut(flyby, "test");
  $("old").onclick = () => void cashOut(flyby, "old");

  Tapline.v0_1.config.view({ client, address: app, args: undefined }).then(({ value }) => {
    lead = Number(value.lead);
    $("ahead").textContent = `It closes ${lead > 1 ? `${lead} seconds` : "a second"} before it starts.`;
  }, console.warn);
  /** The seconds of the running column, of which this page may have missed some. */
  const recall = async () => {
    const now = Math.floor(engineNow() / 1000);
    const from = columnAt(now * 1000) * COLUMN;
    await Promise.all(Array.from({ length: now - from + 1 }, async (_, i) => {
      const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(from + i), seconds: 1n } });
      if (value && bets.recall(from + i, Number(value.low), Number(value.high)).length) showMoney();
    }));
  };
  /** What others have open. The newest taps are all it takes, as nobody taps further ahead than the board goes. */
  const seeOthers = async () => {
    const [now, wanted] = [columnAt(engineNow()), tapline.v0_1.TapEvent.filter({ addresses: [app] })];
    const recent = await past(client, [wanted], (e) => decodeTap(e) ?? undefined, (seen) => Number(seen.at(-1)!.fields.column) < now - COLUMNS, 2);
    for (const event of recent.reverse()) if (event.name === "TapEvent" && event.topics.player.join() !== me && Number(event.fields.column) >= now) bets.see(event);
  };
  /** The line from before this page listened. */
  const before = async (at: number) => {
    const kept = await lately(client, feed, at, PAST).catch(() => []);
    prices.unshift(...kept.filter((p) => p.at < (prices[0]?.at ?? 0)));
  };
  let heard = performance.now();
  flyby.follow({
    contracts: [feed, app, ...(other ? [engineAddress(other.app)] : [])],
    // Also after a silence, in which the line may have touched something.
    connected: () => Promise.all([resync(), missed(), prices.length ? recall().then(seeOthers) : undefined]),
    take: (events) => {
      let mine = false;
      for (const e of events) {
        const quote = flyby_engine.v0_1.PriceEvent.decode(e);
        if (quote) {
          const at = Number(quote.fields.at / 1_000_000n);
          ahead = clockGap(ahead, at - Date.now());
          heard = performance.now();
          // The board goes by what the chart shows, which is after the next frame.
          if (!prices.length) {
            requestAnimationFrame(() => void ask());
            void before(at);
            // Both need the session's time, which the first price tells.
            recall().then(seeOthers).catch(console.warn);
          }
          remember(prices, at, Number(quote.fields.price) / 1e8);
          touched(bets.price(Number(quote.fields.price), at));
          continue;
        }
        const event = decodeTap(e);
        if (event?.topics.player.join() !== me) {
          if (event?.name === "TapEvent" && e.contract === market.app) bets.see(event);
          continue;
        }
        if (e.contract === other?.app) {
          if (event.name === "SettleEvent") {
            const { paid, stake } = event.fields;
            if (paid) play(paid > stake ? "won" : "back", { row: 0, times: Number(paid) / Number(stake) });
            wins!.add(otherPair.name, [event]);
          }
          player!.changed(BigInt(e.block));
          mine = true;
          continue;
        }
        take(event, true);
        player!.changed(BigInt(e.block));
        mine = true;
      }
      if (mine) void showBalance();
      const last = prices.at(-1);
      if (last) showPrice(last.price);
    },
  });

  // The contract sells nothing until it has a minute of unbroken prices.
  const whyClosed = async () => {
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    if (performance.now() - heard > 3000) return NO_PRICE;
    const left = value ? Number(value.since) + 60 - Math.floor(engineNow() / 1000) : 60;
    if (left > 0) return `Squares open in ${left} s`;
    // It takes no taps on a price older than half a second.
    const late = engineNow() - Number(value!.at / 1_000_000n) > 500;
    if (late) return LATE;
    const racing = [value!.fast, value!.slow].some((level) => level > BigInt(FASTEST) * pair.row);
    if (racing) return RACING;
    // The first column that still takes taps.
    const next = firstOnSale(engineNow(), closing());
    const unsold = whyUnsold(next, engineNow());
    if (unsold) return unsold;
    return "No square is open right now";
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
      const column = columnAt(engineNow()) + 1;
      const row = Math.max(0, chart.bottom);
      const args = { column: BigInt(column), columns: BigInt(COLUMNS), row: BigInt(row), rows: BigInt(ROWS) };
      const from = performance.now();
      const { value } = await Tapline.v0_1.board.view({ client, address: app, args });
      showTrip(performance.now() - from);
      board = { column, row, pays: value.map(Number) };
      closed(prices.length && board.pays.some(Boolean) ? "" : await whyClosed());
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

  const askThen = async () => {
    if (document.hidden || !prices.length) return;
    const now = Math.floor(engineNow() / 1000);
    await Promise.all(MINUTES.map(async (minutes) => {
      const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(now - 60 * minutes), seconds: 1n } });
      then.set(minutes, value ? (Number(value.low) + Number(value.high)) / 2e8 : undefined);
    }));
    showChanges(prices.at(-1)!.price);
  };
  setInterval(() => void askThen().catch(console.warn), 5000);
  setTimeout(() => void askThen().catch(console.warn), 1000);
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  closed(failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot play. Allow site data and reload."
    : silent(failure, DOWN));
  await new Promise((done) => setTimeout(done, 3000));
}
