import { engineAddress, fromEngine, NoAnswer, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { countUp } from "../../arrival.ts";
import { $, buttons, whyNot } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { onlyCloses } from "../../keypad.ts";
import { Told, typed, xlm } from "../../money.ts";
import { startMoney } from "../../panel.ts";
import { patient, together } from "../../patient.ts";
import { ended } from "../../send.ts";
import { NotSignedIn, type SignedIn, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { budget } from "./budget.ts";
import { isWaiting, Owner, type Place } from "./owner.ts";
import { all, priceOf } from "./buyer.ts";
import { clockOf, exact, Life, MOST_OPEN, missedOf, PRICE, purchases, settled, type Sign, signAt, type Sold, soldTo } from "./shop.ts";

const SHOWN = 8;
/** The most cells on the board. */
const CELLS = 240n;

/** What the player has, and the last budget they opened. Nothing while nobody is signed in. */
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<Owner["look"]>>;
/** Its number on the session. */
let session: bigint | undefined;
/** Whether it is known if a budget of theirs runs, wherever they opened it. If that takes a while, why. */
let isKnown = false;
let stuck = "";

// What the fields say at first, until the session has answered.
board(5n * TOKEN, 0n, Number(TOKEN));
const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "budget",
  name: "Budget",
  arrival: async () => (await joined, me.arrival($("balance"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  names: false,
  keeps: "Your XLM and your budget are kept by this browser. End the budget and withdraw before you clear its data.",
  stays: () => [balance >= TOKEN ? `${xlm(balance)} XLM` : "", isOpen() ? "the open budget" : ""].filter(Boolean).join(" and ") || undefined,
});
const { flyby, contracts } = await joined;
const app = engineAddress(contracts.app);
const me = new Owner(flyby, contracts);
const feed = engineAddress(flyby.status.feeds[0]!.engine);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const { FundEvent, PayEvent } = budget.v0_1;

/** The shop, as its program told of it last. Not known until it was asked. */
let sign: Sign | undefined;
const life = new Life();
let isAsked = false;
/** What the budget that this page shows has got from it. */
let sold: Sold | undefined;
/** The budget that this tab's program spends. */
let running: Place | undefined;
/** The loop that spends. One that was stopped may still be asleep when the next starts. */
let working: symbol | undefined;
let spending = Promise.resolve();
/** Another tab of this browser spends the budget. */
let isTaken = false;
/** The budgets whose lock this tab holds, also for a moment after a stop. */
const held = new Set<bigint>();
/** Why the program stopped by itself, and at which budget. */
let stopped: { id: bigint | undefined; why: string } | undefined;
/** Has the budget that this tab's program spends, so that it goes on after a reload. */
const GOES_ON = `budget-running-${contracts.app}`;
/** The payments of the last few seconds: from which budget, and when this page heard of it. */
let paid: { id: bigint; at: number }[] = [];
/** How far back the page counts payments. */
const RECENT_S = 5;
/** The budgets that are over, by their number on the session, and whether Stellar has paid back the rest. */
const returned = new Map<bigint, "on its way" | "arrived" | "not seen" | "too old">();
/** Those that spent more than was signed, as Stellar says, and those it was asked about. */
const broken = new Set<bigint>(), checked = new Set<bigint>();

/** Seconds until the program has to stop. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);

/** Its timer should have ended it by now. */
const late = () => left() < -5;

/** When "open" was last pressed by a person. A browser asks for a passkey only right after that. */
let pressedAt = -Infinity;
$("open").addEventListener("click", (e) => { if (e.isTrusted) pressedAt = performance.now(); });
/** Everything is ready, and waits for a press to ask for the passkey. */
let isAsking = false;
const isTooLate = ({ how }: SignedIn) => {
  isAsking = how === "passkey" && performance.now() - pressedAt > 2000;
  keepOpening(isAsking);
  if (isAsking) see("open");
  return isAsking;
};
/** On a phone the page is longer than the screen. */
const see = (id: string) => $(id).scrollIntoView({ block: "nearest" });
/** Has the budget that they are opening until their passkey is asked for, so that a reload goes on with it. */
const OPENING = `budget-opening-${contracts.app}`;
const keepOpening = (isOpening: boolean) => isOpening ? sessionStorage.setItem(OPENING, JSON.stringify(FIELDS.map(value))) : sessionStorage.removeItem(OPENING);
/** For whom the last press looked for an open budget, and when that was done: the press after `READY` has no time to look again. */
let looked: { by: string; at: number } | undefined;
const FRESH_MS = 30_000;
const READY = "Ready. Press Approve, and your device asks for your passkey.";

/** The most that the contract takes, as there. */
const MOST = 1n << 50n;
/** What the contract refuses, in words. */
const REFUSED = {
  NotEnough: "Less is left than a purchase costs. Open the next budget once this one ends.",
  TooLate: "The budget's time is up. What's left goes back to you.",
  NotAllowed: "Only the browser that opened the budget can add money.",
  NotHere: "This budget is over. Open a new one.",
  TooFast: "The budget is at its limit. Wait a moment and try again.",
  NotOver: "The budget still runs. Try again in a few seconds.",
  TooMuch: "That's more than you signed for, so nothing was added.",
  BadAmount: "The budget can't take that amount. Try a smaller one.",
};

/** Whether a notice is of the budget, and goes when that is over. */
let isOfBudget = true;
const { on, say, draw } = buttons(() => [
  ...(signIn.who ? ["out"] : []),
  ...(!isOpen() && (!signIn.who || isKnown) ? ["open"] : []),
  ...(ready && left() > 0 && !isTheirs() && missing() && canBuy() ? ["add"] : []),
  ...(isOn() || (isOurs() && !isTaken && left() > 0 && now!.left >= PRICE && canBuy()) ? ["run"] : []),
  // The clock here may be wrong, and only the contract says that it's over.
  ...(isOpen() ? ["end"] : []),
  ...(late() ? ["close"] : []),
], () => {
  const open = isOpen(), secs = Math.max(0, left());
  $("balance").hidden = !signIn.who;
  countUp($("has"), balance, TOKEN, xlm);
  $("left").textContent = exact(now?.left ?? 0n);
  $("spent").textContent = exact(now?.spent ?? 0n);
  $("ends").textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const isEmpty = open && isWaiting(now!);
  $("until").textContent = isEmpty ? "Closes in" : "Ends in";
  $("state").textContent = isAsking && !open ? READY : stuck && signIn.who && !open ? stuck
    : isEmpty ? (isTheirs() ? "You opened this budget in another browser, and only that one can add its first money. If none comes, it closes. You can end it here." : "Signed. Its time starts once you add the money. If none comes, it closes.")
    : !now?.over ? "" : `The last budget shown here is over. It spent ${exact(now.spent)} XLM. ${
    now.returned ? `The other ${exact(now.returned)} XLM ${returned.get(session!) === "arrived" ? "has arrived in" : "goes back to"} your Stellar account.${
    returned.get(session!) === "not seen" ? " This page can't see if it's there yet, so look at your account."
    : returned.get(session!) === "too old" ? " That was longer ago than this session keeps, so look at your account to see it there." : ""}` : ""}${broken.has(session!) ? " The session says that it spent more than the limits you signed allow, and Stellar refuses that." : ""}`;
  $("links").hidden = !now;
  if (signIn.who) link("yours", signIn.who.address.startsWith("C") ? "contract" : "account", signIn.who.address);
  $("there").hidden = !isElsewhere() || isTheirs();
  $("there").textContent = open ? "This budget pays a shop that isn't there any more. End it to get the rest back." : "This budget paid a shop that isn't there any more. What it bought doesn't show here.";
  $("run").textContent = isOn() ? "Stop the program" : "Start the program";
  $("run").hidden = !isOurs() || (isTaken && !isOn());
  $("pace").textContent = pace();

  // Before there is a budget, the board shows the one they are filling in.
  const [amount, limit] = open ? [now!.left + now!.spent, now!.per_minute] : [plan("amount"), plan("limit")];
  const rest = open ? now!.left : amount, most = Number(rest < limit ? rest : limit);
  const can = !open ? most : secs ? allowed(now!) : 0;
  // In full once it no longer grows, and rounded down until then.
  $("can").textContent = (can < most ? Math.floor(can / 1e5) / 100 : most / Number(TOKEN)).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 7 });
  $("now").textContent = open ? `of ${exact(limit)} XLM it can spend now` : "XLM it could spend at once";
  const missed = missedOf(sold);
  $("got").textContent = `${sold?.count ? `This budget has bought ${all(sold)}. ` : ""}${missed ? `${counted(missed)} ${missed === 1 ? "was" : "were"} missed while the shop was away, and ${missed === 1 ? "isn't" : "aren't"} paid back.` : ""}`.trim();
  $("none").textContent = isAsked && !isShopOpen() ? "The shop is closed right now. This page keeps looking."
    : (now?.spent ?? 0n) < PRICE ? `Nothing bought yet.${open ? "" : " The program starts by itself once a budget is open."}`
    : !isGivenUp() ? "The shop's answers aren't here yet."
    : sold ? `The shop didn't answer ${counted(unanswered())} of this budget. They aren't paid back.` : "The shop has no answers for this budget. It keeps them for four days.";
  $("none").hidden = ((!!sold?.count || missed > 0) && isShopOpen() && !isGivenUp()) || !$("there").hidden;
  board(amount, open ? now!.spent : 0n, can);

  // What makes no sense now is not there.
  for (const part of document.querySelectorAll<HTMLElement>(".plan")) part.hidden = open;
  for (const part of document.querySelectorAll<HTMLElement>(".live")) part.hidden = !open;
  $("out").hidden = !signIn.who;
  $("open").hidden = open;
  $("open").textContent = isAsking ? `Approve ${exact(amount)} XLM in all, ${exact(limit)} at once, for ${$<HTMLSelectElement>("time").selectedOptions[0]!.text}` : amount ? `Open a budget of ${exact(amount)} XLM` : "Open a budget";
  $("end").hidden = !open;
  $("add").hidden = !secs || isTheirs() || !missing();
  $("add").textContent = `Add the ${exact(missing())} XLM you signed for`;
  $("close").hidden = !late();
}, REFUSED);

/** Whether a budget is open. */
function isOpen() { return !!now && !now.over; }
/** How much of the total they signed was not put in. The contract takes no more than that. */
function missing() { return isOpen() ? now!.total - now!.left - now!.spent : 0n; }
/** Whether this tab's program spends it now. */
function isOn() { return !!running && running.session === session; }
/** The budget that this page shows, also if another tab opened one since: what its program spends, or else the last one here. */
const shown = () => running ?? me.place;
/** Whether the program that spends it runs in this browser. */
const isOurs = () => !!shown()?.key;
/** Whether it pays another shop than this page's, whose answers are not here. */
const isElsewhere = () => !!now && !!sign && toBase58(now.to) !== sign.address;
const isShopOpen = () => !!sign && life.isOpen(clock.now());
const canBuy = () => isShopOpen() && !isElsewhere();
const counted = (count: number) => `${count.toLocaleString("en")} ${count === 1 ? "payment" : "payments"}`;
/** How many payments of the budget on show the shop has not answered, as far as this page has read. */
const unanswered = () => purchases((now?.spent ?? 0n) - settled(sold));
/** How many payments the program here made, how many of them before the reading on show began, and when the last one did. */
let [made, seen, readAt] = [0, 0, -Infinity];
/** When a payment or an answer was last seen here, or the shop opened. */
let news = 0;
const quiet = () => performance.now() - news;
/** It is over, and its last answers don't come any more. */
const isGivenUp = () => !!now?.over && unanswered() > 0 && isShopOpen() && quiet() > GIVES_UP_MS;
const GIVES_UP_MS = 60_000;
/** Whether it waits for its first money, which only the browser that opened it can put in. */
const isTheirs = () => isOpen() && isWaiting(now!) && toBase58(now!.from) !== toBase58(me.address);

const OTHER_TAB = "The program runs in another tab of yours.";
const lockOf = (id: bigint) => `budget-${contracts.app}-${id}`;
/** Whether another tab spends what this page shows. A browser without locks doesn't tell. */
async function findTab() {
  const id = shown()?.session;
  const { held: all = [] } = (await navigator.locks?.query?.()) ?? {};
  isTaken = id !== undefined && !held.has(id) && all.some(({ name }) => name === lockOf(id));
}

/** What the program does, below its button. */
function pace() {
  const why = stopped?.id === session ? stopped?.why ?? "" : "";
  if (!now || now.over) return why;
  paid = paid.filter(({ at }) => at > performance.now() - RECENT_S * 1000);
  const { length } = paid.filter(({ id }) => id === session);
  const count = `${counted(length)} in the last ${RECENT_S} seconds.`;
  if (isElsewhere()) return why;
  if (isOn() && !isShopOpen()) return "The program pays nothing until the shop is back.";
  if (isOn() && unanswered() >= MOST_OPEN && quiet() > 3000) return `The program waits until the shop has answered its last ${counted(unanswered())}.${quiet() > GIVES_UP_MS ? " If that takes too long, end the budget to get the rest back." : ""}`;
  if (isOurs()) return isOn() ? `${length ? `${count} ` : ""}It runs while this page is open.` : isTaken ? `${length ? `${count} ` : ""}${OTHER_TAB}` : why;
  if (isWaiting(now)) return "";
  if (length) return count;
  if (left() <= 0) return "The budget's time is up.";
  return now.left < PRICE ? (now.left ? `Less is left than the ${xlm(PRICE)} XLM that a purchase costs, so your program can't buy anything more.` : "Your program has spent the budget.") : allowed(now) < Number(PRICE) ? "Your program is at the limit, which refills over a minute." : "Waiting for your program to pay.";
}

/** What they fill in before they press "open". */
const FIELDS = ["amount", "limit", "time", "agent"];
const value = (id: string) => $<HTMLInputElement>(id).value;
onlyCloses($("amount"), $("limit"), $("agent"));
const plan = (id: string) => {
  try {
    return typed(value(id));
  } catch {
    return 0n;
  }
};

/** What the program may spend at this moment, counted as `pay` in contract/src/lib.rs does. */
function allowed({ per_minute, full_at, left }: NonNullable<typeof now>) {
  const wait = Math.max(0, Number(full_at / 1_000_000n) - clock.now());
  return Math.max(0, Math.min(Number(per_minute) * (1 - wait / 60_000), Number(left)));
}

/** The address of a program that runs elsewhere, if they gave one. */
function elsewhere(): ContractAddress | undefined {
  const typed = value("agent").trim();
  if (!typed) return undefined;
  try {
    return engineAddress(typed);
  } catch {
    throw new Told("That isn't a program's address. Copy the one that yours prints, or leave it empty.");
  }
}

/** A cell for each purchase that the budget pays for, or for a few of them if there would be too many. */
function board(all: bigint, spent: bigint, can: number) {
  const cell = PRICE * (all / PRICE / CELLS + 1n), count = Number(all / cell);
  const wide = Math.max(9, Math.ceil(Math.sqrt(count * 1.3)));
  const svg = document.getElementById("board")!;
  if (svg.childElementCount !== count) {
    svg.setAttribute("viewBox", `0 0 ${wide * 20 + 10} ${Math.max(7, Math.ceil(count / wide)) * 17.32 + 6}`);
    svg.innerHTML = Array.from({ length: count }, (_, i) => {
      const row = Math.floor(i / wide);
      return `<path d="M${(i % wide) * 20 + (row % 2) * 10 + 10} ${row * 17.32 + 1}l8.7 5v10l-8.7 5-8.7-5v-10z"/>`;
    }).join("");
  }
  const gone = Math.round(Number(spent) / Number(cell)), lit = can / Number(cell);
  // The one that fills up is lit in part.
  [...svg.children].forEach((one, i) => {
    one.setAttribute("class", i < gone ? "spent" : i < gone + lit ? "now" : "");
    (one as SVGElement).style.opacity = i < gone + lit && i > gone + lit - 1 ? String(0.3 + 0.7 * (lit % 1 || 1)) : "";
  });
}

async function read() {
  if (!signIn.who) return { mine: 0n, approved: false, found: undefined, place: undefined, before: made };
  const place = shown(), before = made;
  readAt = performance.now();
  const [mine, approved, found] = await Promise.all([
    me.balance(),
    me.approved(),
    place && me.look(place.session),
    findTab(),
  ]);
  return { mine, approved, found, place, before };
}

function show({ mine, approved, found, place, before }: Awaited<ReturnType<typeof read>>) {
  const ran = isOpen(), was = session, its = place?.session;
  // Money came from elsewhere, so it isn't spent any more.
  if (found && now && its === was && found.left > now.left) stopped = undefined;
  if (its !== was) [sold] = [undefined, $("orders").replaceChildren()];
  if (its !== was || found?.spent !== now?.spent) news = performance.now();
  [balance, ready, now, session, seen] = [mine, approved && mine >= TOKEN, found, its, before];
  // Theirs is open, here or on another device, so none is being opened any more.
  if (isOpen()) keepOpening(false);
  if (isOpen() && isAsking) {
    isAsking = false;
    say("");
  }
  if (isOn() && isElsewhere()) stop();
  void collect();
  if (now?.over && now.returned && !returned.has(session!)) void follow(session!, now);
  if (now?.over && !checked.has(session!)) void compare(place!);
  // What was said of it while it ran is no longer so.
  if (ran && isOfBudget && (now?.over || session !== was)) say("");
  // An older one may still run that another browser opened.
  if (ran && now?.over) void lookFor();
  draw();
}

function start(place: Place) {
  running = place;
  stopped = undefined;
  sessionStorage.setItem(GOES_ON, String(place.session));
  say("");
  void work(place.session);
  return "";
}

function stop(why = "") {
  stopped = { id: running?.session, why };
  running = undefined;
  sessionStorage.removeItem(GOES_ON);
}

/** Buys as fast as it is let, until it is stopped or its budget is done. */
async function work(id: bigint) {
  const mine = (working = Symbol());
  // One that was stopped while it paid says nothing more.
  const isOn = () => running?.session === id && working === mine;
  // Whether one that is over can still be paid from is for the contract to say.
  const may = async () => {
    // In a hidden tab the browser may let a timer through only once a minute, and the last sign of life is too old by then.
    if (!isShopOpen() && performance.now() - askedAt > 5000) await askShop();
    // Events that don't come tell the page of no payment.
    if (made > seen && performance.now() - readAt > 1000) {
      readAt = performance.now();
      void again();
    }
    return session === id && (!!now?.over || (canBuy() && unanswered() + made - seen < MOST_OPEN));
  };
  // One without an answer may have been paid.
  const told = { sent: (_id: bigint, _order: bigint, isPaid: boolean | undefined, block?: bigint) => {
    if (isPaid !== false) made++;
    if (block !== undefined) me.changed(block);
  } };
  const spend = async () => (await me.program(id, isOn)).spend(id, PRICE, { isOn, may, now: clock.now, told });
  // The last one here may still be asleep. A tab that was duplicated goes on by itself too, but one is enough.
  const before = spending;
  spending = before.then(async () => {
    if (!isOn()) return;
    if (!navigator.locks) return spend();
    await navigator.locks.request(lockOf(id), { ifAvailable: true }, async (lock) => {
      if (!lock) return void ([isTaken] = [true, stop()]);
      held.add(id);
      await spend().finally(() => held.delete(id));
    });
  }).catch((e) => {
    if (isOn()) stop(`The program stopped. ${whyNot(e, REFUSED)}`);
  });
  await spending;
  await again();
}

let askedAt = -Infinity;
async function askShop() {
  askedAt = performance.now();
  try {
    const wasOpen = isShopOpen();
    [sign, isAsked] = [await signAt("", contracts.app), true];
    if (sign) life.saw(sign.at, clock.now());
    if (isShopOpen() && !wasOpen) news = performance.now();
    if (isOn() && isElsewhere()) stop();
    draw();
  } catch (e) {
    // It counts as open for as long as it last said.
    console.warn("Could not look for the shop:", e);
  }
}

let isCollecting = false;
/** Reads what the shop has answered, until it is all that the budget has paid for: often while there is news, and else when called. */
async function collect() {
  if (isCollecting) return;
  isCollecting = true;
  while (now && session !== undefined && !isElsewhere() && unanswered() > 0 && !isGivenUp()) {
    const of = session;
    const got = await soldTo("", contracts.app, of).catch((e) => void console.warn("Could not read the shop's answers:", e));
    if (of === session && got && settled(got) !== settled(sold)) write(got);
    if (quiet() > 10_000) break;
    await new Promise((done) => setTimeout(done, 500));
  }
  isCollecting = false;
}
/** Writes down the newest that it has got. */
function write(got: Sold) {
  const before = sold?.block ? new Set(sold.bought.map(({ order }) => order)) : new Set();
  [sold, news] = [got, performance.now()];
  for (const one of got.bought.slice(-SHOWN)) {
    if (before.has(one.order)) continue;
    const row = document.createElement("li");
    row.append(...[clockOf(one.second), priceOf(one)].map((text) => Object.assign(document.createElement("span"), { textContent: text })));
    $("orders").prepend(row);
  }
  while ($("orders").children.length > SHOWN) $("orders").lastElementChild!.remove();
  draw();
}

const RUNS = "You already have an open budget.";
/** So long an opened budget may take to show once Stellar's answer was lost. */
const LOST_MS = 20_000;

const { network, tokens } = flyby.status;
const xlmOnStellar = tokens[0]!.stellar;
const hasPasskey = () => signIn.who?.how === "passkey";
const confirm = ({ how }: SignedIn) => (how === "wallet" ? "approve it in your wallet." : "confirm it with your passkey.");

const { open } = startMoney({ flyby, me, signIn, name: "budget", coins: ["XLM"], say: (text) => { isOfBudget = false; say(text); }, changed: () => void again().catch(console.warn), inPlay: () => (isOpen() ? `${exact(now!.left)} XLM is in your budget. What it doesn't spend goes back to your account on Stellar.` : "") });
$("out").onclick = () => void open();
// What didn't work is not pressed again by a reload.
on("open", "", () => openOne().catch((e) => { keepOpening(false); throw e; }));
async function openOne() {
  isOfBudget = true;
  const [amount, perMinute] = [typed(value("amount")), typed(value("limit"))];
  const time = Number(value("time"));
  if (perMinute < PRICE) throw new Told(`One purchase costs ${xlm(PRICE)} XLM. Set "Most at once" to that or more.`);
  if (perMinute > MOST) throw new Told(`Set "Most at once" to ${xlm(MOST)} XLM or less.`);
  if (amount < PRICE) throw new Told(`One purchase costs ${xlm(PRICE)} XLM. Put in that or more.`);
  const agent = elsewhere();
  if (!signIn.who) {
    // Before anything else: who does not sign in leaves nothing behind.
    keepOpening(true);
    try {
      await signIn.need(JSON.stringify(FIELDS.map(value)));
    } catch (e) {
      if (!(e instanceof NotSignedIn)) throw e;
      // Whoever made a passkey and only closed the view of their money goes on: nothing is signed before the next press.
      if (!hasPasskey()) {
        keepOpening(false);
        return "";
      }
    }
    await lookFor();
    if (isOpen()) return RUNS;
  }
  const who = await signIn.need();
  if (!isShopOpen()) await askShop();
  if (!isShopOpen()) throw new Told("The shop is closed right now, so there's nothing to buy. Try again in a minute.");
  const to = engineAddress(sign!.address);
  if (!ready) {
    say("Getting your test money");
    await signIn.moneyAgain(say);
    await again();
  }
  if (amount > balance) throw new Told(`You have ${xlm(balance)} XLM. Enter less, or add some from Stellar under "Your money".`);
  // Side by side, as the device asks for a passkey only soon after the press.
  await together(say, (say) => payable(network, who, xlmOnStellar, say), async (say) => { if (!agent) await patient(() => me.prepare(), say); }, async () => {
    if (looked?.by === who.address && performance.now() - looked.at < FRESH_MS) return;
    await lookFor();
    if (!next) looked = { by: who.address, at: performance.now() };
  });
  if (isOpen()) return RUNS;
  if (isTooLate(who)) return READY;
  looked = undefined;
  say(`Signing the limits on Stellar: ${confirm(who)}`);
  let opened: Place;
  try {
    opened = await me.open(who, { perMinute, time, total: amount, to, agent });
  } catch (e) {
    if (!(e instanceof NoAnswer)) throw e;
    say("No answer yet. Looking if your budget is open");
    let isLate = false;
    const late = new Promise<void>((done) => setTimeout(() => done(void (isLate = true)), LOST_MS));
    for (; !isLate; await new Promise((done) => setTimeout(done, 2000))) {
      await Promise.race([lookFor(), late]);
      if (isOpen()) return "Your budget is open.";
    }
    throw e;
  }
  say("Putting the money in");
  // Shown already if the money fails to go in: it waits for that, and a second one is not needed.
  await again();
  see("left");
  // A reload may come right after the money.
  if (!agent) sessionStorage.setItem(GOES_ON, String(opened.session));
  await sure(me.fund(opened.session, amount));
  await again();
  // Beside the board it says that it waits for theirs to pay.
  say("");
  return agent ? "" : start(opened);
}
on("add", "Adding to the budget", async () => {
  isOfBudget = true;
  const amount = missing();
  if (amount > balance) throw new Told(`You have ${xlm(balance)} XLM, and signed for ${exact(amount)} more. End this budget, and open a smaller one.`);
  const place = shown()!;
  await me.check(place);
  await sure(me.fund(place.session, amount));
  // Such as that the budget was spent.
  stopped = undefined;
  // What it changed is read while the next button works again.
  void again();
  return isOn() || !isOurs() || isTaken ? "The program has more to spend now." : "The money is in. Start the program to go on.";
});
on("run", "", async () => {
  isOfBudget = true;
  if (!isOn()) return start(shown()!);
  stop();
  // One payment may still be on its way.
  say("Stopping the program");
  await spending;
  return "The program has stopped buying.";
});
on("close", "Taking back what's left", async () => {
  isOfBudget = true;
  await sure(me.close(shown()!.session));
  await again();
  say("");
  return "";
});
on("end", "Asking Stellar to end it", async () => {
  isOfBudget = true;
  const place = shown()!, { session } = place;
  const who = await signIn.need();
  say(`Asking Stellar to end it: ${confirm(who)}`);
  await sure(me.end(who, place));
  if (running?.session === session) stop();
  say("Stellar has your request. Waiting for the session to act on it");
  if (!(await ended(() => me.look(session)))) {
    return "Stellar has your request, but the session hasn't acted on it. Until it does, the program can go on spending within your limits.";
  }
  await again();
  say("");
  see("state");
  return "";
});

const { again } = flyby.watch({
  contracts: [app, feed],
  read,
  show,
  take: (events) => {
    let ours = false;
    for (const e of events) {
      const quote = PriceEvent.decode(e);
      if (quote) {
        clock.heard(quote.fields.at);
        continue;
      }
      ours = true;
      const pay = PayEvent.decode(e);
      if (pay && pay.topics.budget === session) paid.push({ id: pay.topics.budget, at: performance.now() });
      const id = (pay ?? FundEvent.decode(e))?.topics.budget;
      if (id !== undefined) void heard(id);
    }
    return ours;
  },
});

let looking: Promise<void> | undefined;
let next: Promise<void> | undefined;
/** Reads how things stand, and if no budget runs that this browser knows, looks on Stellar for one, until it has said. For whenever
 * there may be one that this page has not seen. Done once a look that began after the call is. */
function lookFor(): Promise<void> {
  looked = undefined;
  if (!looking) return (looking = look().finally(() => { looking = undefined; }));
  // What the session has does not wait for Stellar.
  void again();
  return (next ??= looking.then(() => {
    next = undefined;
    return lookFor();
  }));
}
async function look() {
  isKnown = false;
  for (;; await new Promise((done) => setTimeout(done, 2000))) {
    try {
      await again();
      let why = "";
      if (signIn.who && !isOpen() && await me.find(signIn.who.address)) {
        await again();
        if (!isOpen()) why = "Your budget is on its way from Stellar to the session.";
      }
      stuck = why;
      isKnown = !!signIn.who && !stuck;
      draw();
      if (!stuck) return;
    } catch (e) {
      console.warn("Could not look for a budget:", e);
      stuck = "This page can't tell yet if a budget of yours is open. It keeps asking.";
      draw();
    }
  }
}
/** After a call without an answer the page looks how things stand. */
const sure = <T>(call: Promise<T>) => call.catch((e) => {
  void lookFor();
  throw e;
});
/** The budgets that this page heard of, and has asked whose they are. */
const known = new Set<bigint>();
/** Something happened to a budget. If none is open here, it may be theirs, from another browser. */
async function heard(id: bigint) {
  if (!signIn.who || isOpen() || known.has(id)) return;
  known.add(id);
  try {
    const one = await me.look(id);
    if (one && !one.over && fromEngine(one.owner) === signIn.who.address) await lookFor().then(() => { if (!isOpen()) known.delete(id); });
  } catch (e) {
    known.delete(id);
    console.warn("Could not see whose budget it is:", e);
  }
}
/** Says once Stellar has paid back the rest of the last one. */
async function follow(id: bigint, over: NonNullable<typeof now>) {
  returned.set(id, "on its way");
  const how = await me.returned(id, over);
  returned.set(id, how === "too old" ? how : how ? "arrived" : "not seen");
}
/** Asks Stellar whether what it spent is within what they signed. */
async function compare(place: Place) {
  checked.add(place.session);
  if (!(await me.broke(place))) return;
  broken.add(place.session);
  draw();
}
function link(id: string, kind: string, address: string) {
  $<HTMLAnchorElement>(id).href = `https://testnet.steexp.com/${kind}/${address}`;
}
link("contract", "contract", contracts.home);
$("command").textContent = `node apps/budget/agent.ts ${import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787"} ${contracts.app} ${location.origin}`;

/** The budgets that this page closed because their timer didn't, or tried to. If that fails, there is a button. */
const closed = new Set<bigint>();
function closeLate() {
  // By a clock that is fast its time would seem up.
  if (!late() || !clock.isTold || closed.has(session!)) return;
  closed.add(session!);
  me.close(session!).then(again).catch(console.warn);
}

signIn.onChange(() => void lookFor());
setInterval(() => { draw(); closeLate(); }, 250);
void askShop();
const seeShop = () => { if (!document.hidden || isOn()) void askShop().then(collect); };
setInterval(seeShop, 10_000);
document.addEventListener("visibilitychange", seeShop);
// The other one may be closed, and then nothing else tells this one.
setInterval(() => void findTab(), 1000);
$("notice").textContent = "";
draw();

// The page started over for whoever signed in, or was loaded again before their passkey was asked for. What they pressed is pressed again.
if (!hasPasskey()) keepOpening(false);
const wanted = signIn.wanted() ?? sessionStorage.getItem(OPENING) ?? undefined;
if (wanted !== undefined) {
  // They may be watching their first money come, or close that.
  const isIn = await signIn.need().then(() => true, hasPasskey);
  // By a clock that is wrong the shop could seem closed.
  if (isIn) await Promise.all([lookFor(), clock.told()]);
  // An older page may have kept fewer.
  (JSON.parse(wanted) as string[]).forEach((kept, i) => { $<HTMLInputElement>(FIELDS[i]!).value = kept; });
  if (isOpen()) say(RUNS);
  else if (isIn) $("open").click();
}

// A reload does not stop the program, as the budget's time runs on.
void lookFor().then(async () => {
  // Before that, a clock that is fast says the time is up.
  await clock.told();
  const { place } = me, goesOn = () => !!place?.key && sessionStorage.getItem(GOES_ON) === String(place.session);
  // Its first money may still be on its way.
  for (let i = 0; i < 60 && goesOn() && now && isWaiting(now); i++) await new Promise((done) => setTimeout(done, 500));
  if (goesOn() && running === undefined && now && left() > 0 && !isWaiting(now) && !isElsewhere()) start(place!);
});
