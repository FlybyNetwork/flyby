import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { engineAddress, type Flyby, NotTaken, openFlyby, refusal, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import type { ContractAddress } from "@thruputchain/client";
import { past } from "../../past.ts";
import { foresee, forget, inTheWay, limit, meet, type Offer, rejoin, stillCosts } from "./book.ts";
import { able, choices, guesses } from "../../buttons.ts";
import { clockGap } from "../../clock.ts";
import { crowdedOut, silent, whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { TooLittle } from "../../account.ts";
import { NotSignedIn, pageOf, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { Comb, type Level, PAST, type Trade } from "./comb.ts";
import { Exchange, exchange } from "./exchange.ts";
import { FEED, LEAST, LOT, LOTS_PER_XLM, fromFeed, toDollars } from "./market.ts";
import { startSounds } from "./sounds.ts";
import { type NewOrder, START, steps, Trader } from "./trader.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const AMOUNTS = [10, 100, 500];
const COUNTED = 200;
/** Trades in the list. */
const LISTED = 12;
interface Seen extends Trade {
  id: string;
  block: number;
  ours: boolean;
  /** The player's own side of it, if they were in it. */
  side?: "bought" | "sold";
  /** It was their offer that somebody took. */
  taken: boolean;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const units = (amount: bigint) => Number(amount) / Number(TOKEN);
const label = (price: number) => `$${toDollars(price).toFixed(5)}`;
const count = (n: number, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const xlmOf = (lots: number) => count(lots / LOTS_PER_XLM, lots % LOTS_PER_XLM ? 2 : 0);

const prices: { at: number; price: number; block: number }[] = [];
let trades: Seen[] = [];
let bids: Level[] = [];
let asks: Level[] = [];
let mine: Offer[] = [];
let amount = AMOUNTS[1]!;
let ahead = Number.NEGATIVE_INFINITY;
let trader: Trader | undefined;
let money = { xlm: 0n, dollars: 0n };
/** The deposit is here, and the exchange may take what is traded. */
let ready = false;
let isBookRead = false;
let settingUp = false;
/** What was pressed by somebody who could not trade yet. */
let wanted: NewOrder | undefined;

let opened: (flyby: Flyby) => void;
const session = new Promise<Flyby>((done) => (opened = done));
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "exchange",
  name: "Exchange",
  line: `You trade with ${START.toLocaleString("en")} test XLM, which cost you nothing.`,
  network: async () => (await session).status.network,
  button: $("account"),
  stays: () => {
    const parts = [
      money.xlm >= TOKEN ? `${count(units(money.xlm), 2)} XLM` : "",
      money.dollars >= TOKEN ? `${count(units(money.dollars), 2)} TESTUSD` : "",
      mine.length ? (mine.length > 1 ? `${mine.length} open offers` : "an open offer") : "",
      trader?.isComing ? "a deposit on its way" : "",
    ].filter(Boolean);
    return parts.length ? parts.join(", ").replace(/, ([^,]*)$/, " and $1") : undefined;
  },
});

const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);
const lots = () => amount * LOTS_PER_XLM;

/** Nothing has happened yet that is worth saying. */
let isIdle = true;
/** Says what happened, over the buttons, where it stays until something else does. An order without an answer yet keeps that place. */
function say(head: string, text: string, { detail = "", time = false } = {}) {
  if (placing) return;
  isIdle = false;
  $("state").hidden = false;
  $("head").textContent = head;
  $("head").className = time ? "time" : "";
  $("notice").textContent = text;
  $("detail").textContent = detail;
}

/** Shows an order as sent. The frames count its time. */
function sending(text: string) {
  isIdle = false;
  $("head").textContent = still.matches ? "Sent" : "0 ms";
  $("head").className = "time sent";
  $("notice").textContent = text;
  $("detail").textContent = "";
}
const still = matchMedia("(prefers-reduced-motion: reduce)");

const offer = (price: number) => {
  const buy = price < prices.at(-1)!.price;
  return { buy, text: `${buy ? "Buy" : "Sell"} ${amount} at ${label(price)}` };
};

/** What was last read out to someone who uses the keys. */
let told = "";
const tell = (price: number) => ($("said").textContent = told = offer(price).text);

const comb = new Comb($<HTMLCanvasElement>("chart"), (price, keys) => {
  if (!prices.length) return;
  // The market may have passed the price since, and then the order would be the other way round.
  if (keys && offer(price).text !== told) return void tell(price);
  void press({ buy: offer(price).buy, price, lots: lots(), rest: true });
}, (price) => {
  if (!prices.length) return;
  showOwn();
  if (price !== undefined) tell(price);
});

/** The order whose button is under the pointer or has the focus. */
let tried: boolean | undefined;
/** What the order that is on its way takes from the book. */
let taking: { buy: boolean; takes: Level[] } | undefined;
/** The offers it meets, the best first, but for the player's own. */
function takes(buy: boolean, wanted: number, worst = buy ? Infinity : 0): Level[] {
  let left = wanted;
  return (buy ? asks : bids).filter((l) => (buy ? l.price <= worst : l.price >= worst)).map((l) => {
    const take = Math.min(left, meet([l], left, mine).lots);
    left -= take;
    return { price: l.price, lots: take };
  });
}

requestAnimationFrame(function frame() {
  const now = engineNow();
  forget(prices, now - PAST);
  if (placing && !still.matches) $("head").textContent = `${Math.round(performance.now() - placedAt)} ms`;
  comb.draw({
    now, prices, bids, asks, label, amount: xlmOf,
    trades: trades.filter((t) => t.at > now - PAST),
    mine: staying().map((o) => ({ ...o, isNew: o.id < 0n })),
    order: taking ? { ...taking, isSent: true } : tried === undefined ? undefined : { buy: tried, takes: takes(tried, lots()), isSent: false },
    offer: (price) => `Offer: ${offer(price).text}`,
  });
  requestAnimationFrame(frame);
});

choices($("amounts"), AMOUNTS, amount, (xlm) => `${xlm} XLM`, (xlm) => {
  amount = xlm;
  showNow();
});

/** What the button for the player's own price offers, as it says it. */
let named: { buy: boolean; price: number } | undefined;
/** The player's own price, once they chose one. */
function showOwn() {
  const price = comb.aimed;
  const had = $("priced").contains(document.activeElement);
  $("name").hidden = price !== undefined;
  $("priced").hidden = price === undefined;
  comb.wake();
  if (price === undefined || !prices.length) {
    named = undefined;
    if (had) $("name").focus();
    $("waits").textContent = "Or press a row in the book: under the price you buy, over it you sell.";
    return;
  }
  const { buy } = offer(price);
  named = { buy, price };
  $("at").textContent = label(price);
  $("leave").textContent = `Offer to ${buy ? "buy" : "sell"} ${amount} XLM`;
  const dollars = count((price * lots()) / Number(TOKEN), 2);
  $("waits").textContent = buy
    ? `It waits until somebody sells to you. $${dollars} is set aside until then, and comes back if you cancel.`
    : `It waits until somebody buys, and brings $${dollars}. The XLM is set aside until then, and comes back if you cancel.`;
}
/** As far as the market maker's offers are apart. */
const step = () => Math.max(1, Math.round(prices.at(-1)!.price / 2000));
function name(price: number) {
  comb.aimed = Math.max(1, price);
  showOwn();
  $("said").textContent = offer(comb.aimed).text;
}
$("name").onclick = () => {
  if (!prices.length) return;
  name(Math.round(prices.at(-1)!.price) - 2 * step());
  $("lower").focus();
};
$("lower").onclick = () => name(comb.aimed! - step());
$("higher").onclick = () => name(comb.aimed! + step());
$("priced").onkeydown = (e) => {
  if (e.key !== "Escape") return;
  comb.aimed = undefined;
  showOwn();
};
$("leave").onclick = () => {
  const { buy, price } = named!;
  // The market has just passed the price, so the button says the opposite now.
  if (offer(price).buy !== buy) return showOwn();
  void press({ buy, price, lots: lots(), rest: true });
};

/** What pressing Buy or Sell would trade now. */
function quote(buy: boolean) {
  const found = meet(buy ? asks : bids, lots(), mine);
  return found.lots < LEAST ? { lots: 0, cost: 0, worst: 0 } : found;
}

function showNow() {
  for (const [id, buy] of [["buy", true], ["sell", false]] as const) {
    const found = quote(buy);
    const button = $<HTMLButtonElement>(id);
    button.disabled = !found.lots;
    button.querySelector("b")!.textContent = found.lots ? `${buy ? "Buy" : "Sell"} ${xlmOf(found.lots)} XLM` : buy ? "Buy" : "Sell";
    button.querySelector("span")!.textContent = found.lots
      ? `You ${buy ? "pay" : "get"} $${count(found.cost / Number(TOKEN), 2)}`
      : !isBookRead ? "–" : `Nobody ${buy ? "sells" : "buys"} now`;
  }
  $<HTMLButtonElement>("name").disabled = !prices.length;
  // The market may have passed the price they named.
  if (named && prices.length) showOwn();
  comb.wake();
}

for (const [id, buy] of [["buy", true], ["sell", false]] as const) {
  $(id).onclick = () => {
    const { lots: found, cost, worst } = quote(buy);
    if (worst) void press({ buy, price: limit(buy, worst), lots: found, rest: false }, cost);
  };
  const shows = (on: boolean) => () => {
    tried = on ? buy : tried === buy ? undefined : tried;
    comb.wake();
  };
  $(id).addEventListener("pointerenter", (e) => e.pointerType === "touch" || shows(true)());
  $(id).addEventListener("pointerleave", shows(false));
  $(id).addEventListener("focus", () => $(id).matches(":focus-visible") && shows(true)());
  $(id).addEventListener("blur", shows(false));
}

const play = startSounds($<HTMLButtonElement>("mute"));
let placedAt = -Infinity;
let placing = false;
let cancelledAt = -Infinity;
/** The own offers that are not being cancelled. Calls go one after the other, so those are gone before an order sent now. */
const staying = () => mine.filter((o) => !o.leaves);
const guess = guesses();

/** Changes the balance by lots of XLM and by dollars, and returns what takes that back. No read comes between, as a guess is open. */
function moved(lots: number, dollars: number) {
  const by = (sign: bigint) => {
    money = { xlm: money.xlm + sign * BigInt(lots) * BigInt(LOT), dollars: money.dollars + sign * BigInt(dollars) };
    drawMine();
  };
  by(1n);
  return () => by(-1n);
}

/** Places an order for whoever is ready to trade. Anybody else signs in first and brings their deposit, and then it goes in
 * if the price still stands. */
async function press(order: NewOrder, cost?: number) {
  wanted = undefined;
  if (signIn.who && ready) return place(order, cost);
  if (settingUp) return say("One moment", "Your deposit is still on its way.");
  try {
    if (!signIn.who) await signIn.need(JSON.stringify(order));
    await look();
  } catch (e) {
    if (!(e instanceof NotSignedIn)) say("No answer", silent(e, "The exchange does not answer right now"));
    return;
  }
  wanted = order;
  if (ready) return goOn();
  showCards();
  $("deposit").focus();
}

/** Goes on with what was pressed before the page started over for whoever signed in. It deposits nothing. */
async function pressedBefore() {
  const text = signIn.wanted();
  if (text === undefined) return;
  wanted = JSON.parse(text);
  // Without the price and the book there is no telling whether it still stands.
  for (const end = Date.now() + 10_000; !isLooked || !prices.length || !(bids.length || asks.length);) {
    if (Date.now() > end) return void (wanted = undefined);
    await new Promise((done) => setTimeout(done, 100));
  }
  if (!wanted || settingUp) return;
  if (ready) return goOn();
  showCards();
  $("deposit").focus();
}

/** Goes on with what was pressed before the player could trade. */
function goOn() {
  const order = wanted;
  wanted = undefined;
  if (!order) return say("Ready to trade", "Press Buy or Sell, or name your own price.");
  const cost = stillCosts(order, prices.at(-1)!.price, order.buy ? asks : bids, mine);
  if (cost === undefined) return say("Ready to trade", "The price has moved since you pressed, so nothing was traded. Press again at the new one.");
  void place(order, cost);
}

/** `cost` is what the order trades for at the prices on screen. */
async function place(order: NewOrder, cost = order.price * order.lots) {
  // A double click means one order, and so does a second click while the first has no answer.
  if (placing || performance.now() - placedAt < 400) return;
  const short = order.buy
    ? money.dollars < BigInt(cost)
    : money.xlm < BigInt(order.lots) * BigInt(LOT);
  if (short) {
    return order.buy
      ? say("Too little TESTUSD", `This costs ${count(cost / Number(TOKEN), 2)}, and you have ${count(units(money.dollars), 2)}. Sell some XLM first, or choose less.`)
      : say("Too little XLM", `This takes ${xlmOf(order.lots)} XLM, and you have ${count(units(money.xlm), 2)}. Buy some first, or choose less.`);
  }
  // One without a number is known to the session, but not read back yet.
  const inWay = inTheWay(staying(), order);
  const mineBefore = inWay.filter((o) => o.id >= 0n);
  play("placed");
  // Shown at once, and the session's own word on it replaces it. Which own offers give way is for the contract to say.
  let undo = () => {};
  if (!inWay.length) {
    const { xlm, dollars, open } = foresee(order, order.buy ? asks : bids);
    const offer: Offer | undefined = open ? { id: -1n, buy: order.buy, price: order.price, lots: open } : undefined;
    if (offer) mine = [...mine, offer];
    const back = moved(xlm, dollars);
    undo = () => {
      mine = mine.filter((o) => o !== offer);
      back();
    };
  }
  const from = (placedAt = performance.now());
  sending(`${order.rest ? "Offering to" : "Sent:"} ${said(order)}`);
  placing = true;
  if (!order.rest) taking = { buy: order.buy, takes: takes(order.buy, order.lots, order.price) };
  comb.wake();
  guess.begin();
  try {
    const done = await trader!.place(order);
    const took = `${Math.round(performance.now() - from)} ms`;
    placing = false;
    taking = undefined;
    // The price they named has served, unless they go on with the keys in the book.
    if (order.rest && done.open && document.activeElement !== $("chart")) {
      comb.aimed = undefined;
      showOwn();
    }
    const answer = (text: string) => say(took, text, { time: true, detail: `From your press to the answer, in block ${count(Number(done.block))}` });
    const traded = Number(done.traded);
    if (traded) play(order.buy ? "bought" : "sold");
    let gaveWay = "";
    if (mineBefore.length) {
      // The order is done by now, whether or not this gets an answer.
      const now = await trader!.orders().catch(console.warn);
      const left = now && new Set([...now.bids, ...now.asks].map((o) => o.id));
      if (left && mineBefore.some((o) => !left.has(o.id))) gaveWay = "Your own offer was in the way, so it was taken back. ";
    }
    if (traded) {
      const dollars = count(units(done.quote), 2);
      const rest = done.open ? ` The other ${xlmOf(Number(done.open))} XLM is on offer.` : "";
      answer(`${gaveWay}${order.buy ? "Bought" : "Sold"} ${xlmOf(traded)} XLM for ${dollars} TESTUSD.${rest}`);
    } else if (gaveWay) answer(`${gaveWay}Nothing was traded.${done.open ? " The new offer is placed." : ""}`);
    else if (done.open) answer(`${said(order).replace(/^./, (c) => c.toUpperCase())} is in the book.`);
    else say(order.rest ? "Not placed" : "Not traded", order.rest ? "The book is full, and the smallest offer has to go. That was yours. Try a larger amount." : "The price moved first. Nothing was traded.");
  } catch (e) {
    console.warn(e);
    placing = false;
    say(...why(e));
    if (refusal(e) || e instanceof NotTaken) play("refused");
    // Without an answer it may have landed: the next read says.
    undo();
  } finally {
    placing = false;
    taking = undefined;
    guess.end();
  }
  showMine();
}

function why(e: unknown): [head: string, text: string] {
  if (e instanceof NotTaken) return ["Not sent", `${e.message}.`];
  if (!refusal(e)) return ["No answer", "If it landed, it will show here."];
  const text = e instanceof Error ? e.message : "";
  if (text.includes("TooManyOrders")) return ["Refused", "You have 16 offers open. Cancel one first."];
  if (text.includes("NoOrder")) return ["Already gone", "That offer was no longer in the book."];
  return ["Refused", "Your balance is untouched."];
}

/** Runs `job` again if it was asked for meanwhile, and until it works. */
function keeping(job: () => Promise<void>, pause = 0) {
  let [running, wanted] = [false, false];
  return async () => {
    wanted = true;
    if (running) return;
    running = true;
    while (wanted) {
      wanted = false;
      try {
        await job();
        if (pause) await new Promise((done) => setTimeout(done, pause));
      } catch (e) {
        console.warn(e);
        wanted = true;
        await new Promise((done) => setTimeout(done, 1000));
      }
    }
    running = false;
  };
}

/** Whether this page has gone on with a deposit already, which it does once by itself. */
let isResumed = false;

async function look() {
  const player = trader, { mark } = guess;
  if (!player || !signIn.who) return showCards();
  const [xlm, dollars, allowed, orders] = await Promise.all([
    player.balance(), player.dollars(), player.mayTrade(), player.orders(),
  ]);
  // Whoever made the guess reads again.
  if (guess.isOld(mark)) return;
  money = { xlm, dollars };
  const side = (buy: boolean) => (o: { id: bigint; price: bigint; lots: bigint }) => ({
    id: o.id, buy, price: Number(o.price), lots: Number(o.lots),
  });
  mine = [...orders.asks.map(side(false)).reverse(), ...orders.bids.map(side(true))];
  const isHere = xlm > 0n || dollars > 0n || mine.length > 0;
  ready = !settingUp && allowed >= BigInt(START) * TOKEN && isHere;
  drawMine();
  if (!ready && !isResumed && (isHere || player.isComing)) {
    void bring(true);
  }
  isLooked = true;
  showCards();
}
const showMine = keeping(look);
/** The block the last price came in, and how many of them there were in a second. */
function showChain() {
  const last = prices.at(-1);
  const first = last && prices.find((p) => p.at > last.at - 10_000);
  if (!first || last.at - first.at < 3000) return;
  $("chain").textContent = `Block ${count(last.block)}, ${Math.round(((last.block - first.block) * 1000) / (last.at - first.at))} a second`;
}

/** What the player has was read once. */
let isLooked = false;

/** The way in, for who is not signed in or has nothing here to trade with. */
function showCards() {
  const { who } = signIn;
  $("bring").classList.toggle("busy", settingUp);
  // Without XLM they can still buy some, but may rather bring more.
  const isShort = !ready || (money.xlm < TOKEN && !mine.length);
  $("bring").hidden = !who || !(settingUp || (isLooked && isShort));
  $("have").hidden = !ready;
  // What they pressed goes in after the deposit, so there is nothing to choose meanwhile.
  $("ticket").hidden = !$("bring").hidden && !ready;
  const isWaiting = isIdle && !!who && !isLooked;
  if (isWaiting) say("One moment", "Looking up what you have here.");
  else if (ready && isIdle) say("Ready to trade", "Press Buy or Sell, or name your own price.");
  isIdle ||= isWaiting;
  $("state").hidden = isIdle && !!who && (settingUp || (isLooked && !ready));
  const held = $("cash") === document.activeElement;
  $("cash").hidden = !ready || !money.xlm;
  if (held && $("cash").hidden) $($("bring").hidden ? "chart" : "deposit").focus({ preventScroll: true });
  if (!who || $("bring").hidden) return;
  // The deposit is here, but the exchange may not take from it yet.
  const isHalf = !ready && money.xlm >= TOKEN;
  $("bringing").textContent = settingUp ? "Setting up" : ready ? "Deposit again to trade on" : isHalf ? "Your deposit is here" : "Your deposit";
  $("what").hidden = isHalf;
  $("from").textContent = brief(who.address);
  $("signs").textContent = isHalf ? "One step is left: letting the exchange take what you trade. It needs no more money and no approval from you." : `${who.how === "wallet" ? "Your wallet" : "Your device"} asks you to approve exactly this, once.`;
  action = isHalf ? "Finish" : `Deposit ${START.toLocaleString("en")} test XLM`;
  $("then").textContent = wanted ? `Then your order goes in if the price still stands: ${said(wanted)}.` : "";
  if (isPrepared) $("deposit").textContent = action;
  else void prepare();
}

const said = ({ buy, price, lots, rest }: NewOrder) => `${buy ? "buy" : "sell"} ${xlmOf(lots)} XLM${rest ? ` at ${label(price)}` : ""}`;

/** What the button does. */
let action = "";
let isPrepared = false;
let preparing: Promise<unknown> | undefined;
/** Has the account ready before the button works: a browser asks for a passkey only right after a press. */
function prepare() {
  const button = $<HTMLButtonElement>("deposit");
  return (preparing ??= (async () => {
    able(button, false);
    button.textContent = "Getting your account ready";
    await signIn.who!.signer().catch(console.warn);
    isPrepared = true;
    button.textContent = action;
    able(button, !settingUp);
  })());
}

/** Shows a balance, and which way it went. */
function amountIn(id: string, amount: bigint) {
  const [box, text] = [$(id), count(units(amount), 2)];
  const [was, now] = [box.textContent!, text].map((t) => Number(t.replace(/[^\d.]/g, "")));
  if (box.textContent === text) return;
  box.textContent = text;
  if (ready) box.animate([{ color: `var(--${now! > was! ? "own" : "soft"})` }, { color: "inherit" }], { duration: 700 });
}

/** Shows `money` and `mine`. */
function drawMine() {
  const { xlm, dollars } = money;
  amountIn("xlm", xlm);
  amountIn("dollars", dollars);
  $("open").hidden = !mine.length;
  const held = [...$("offers").children].find((item) => item.contains(document.activeElement))?.id;
  $("offers").replaceChildren(...mine.map((order) => {
    const item = Object.assign(document.createElement("li"), { id: `offer-${order.id}` });
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    cancel.ariaLabel = `Cancel ${order.buy ? "buying" : "selling"} ${xlmOf(order.lots)} XLM at ${label(order.price)}`;
    // One that is on its way has no number to cancel it by.
    cancel.disabled = order.id < 0n || !!order.leaves;
    if (order.leaves) item.className = "leaves";
    cancel.onclick = async () => {
      // The next offer moves up once this one is gone, and the second half of a double click would land on it.
      if (performance.now() - cancelledAt < 400) return;
      cancelledAt = performance.now();
      play("cancelled");
      const leaving = { ...order, leaves: true };
      mine = mine.map((o) => (o === order ? leaving : o));
      const back = order.buy ? moved(0, order.lots * order.price) : moved(order.lots, 0);
      guess.begin();
      await trader!.cancel(order.id).then(() => say(`${Math.round(performance.now() - cancelledAt)} ms`, `Cancelled: ${order.buy ? "buy" : "sell"} ${xlmOf(order.lots)} XLM at ${label(order.price)}. What it held is back.`, { time: true }), (e) => {
        console.warn(e);
        say(...why(e));
        mine = mine.map((o) => (o === leaving ? order : o));
        back();
      });
      guess.end();
      void showMine();
    };
    item.append(word(order.buy ? "buy" : "sell"), span(`${xlmOf(order.lots)} XLM`), span(label(order.price)), cancel);
    return item;
  }));
  // The list is made anew. The keyboard's place stays with its offer, never with another that moved up.
  if (held) ($(held)?.querySelector<HTMLButtonElement>("button:enabled") ?? $("chart")).focus({ preventScroll: true });
  showNow();
}

const span = (text: string, className = "") => Object.assign(document.createElement("span"), { textContent: text, className });
const word = (side: "buy" | "sell") => span(side === "buy" ? "Buy" : "Sell");

function showTrades() {
  $("trades").replaceChildren(...trades.slice(-LISTED).reverse().map((t) => {
    const item = document.createElement("li");
    if (t.side) item.className = "mine";
    const who = t.side ? `you ${t.side}` : t.ours ? "market maker" : "two traders";
    // Their own trades from their own side, which is the other one when somebody took their offer.
    const bought = t.side ? t.side === "bought" : t.buy;
    item.append(word(bought ? "buy" : "sell"), span(`${xlmOf(t.lots)} XLM`), span(label(t.price)), span(who));
    return item;
  }));
  const ours = trades.filter((t) => t.ours).length;
  $("share").textContent = trades.length
    ? `Our own market maker was on one side of ${ours} of the last ${trades.length} trades.`
    : "No trades lately. Yours could be the next.";
}

function log(text: string, link?: string) {
  const item = document.createElement("li");
  const inner = link ? Object.assign(document.createElement("a"), { href: link, target: "_blank" }) : item;
  inner.textContent = text;
  if (inner !== item) item.append(inner);
  $("log").prepend(item);
  while ($("log").children.length > 2) $("log").lastChild!.remove();
  return inner;
}

const onTestnet = ({ status }: Flyby) => status.network.passphrase.startsWith("Test");

function explorer(flyby: Flyby, kind: string, id: string) {
  if (onTestnet(flyby)) return `https://testnet.steexp.com/${kind}/${id}`;
}

/** Moves the deposit from the player's own account, and then goes on with what they had pressed. With `isResuming` it finishes
 * one from before a reload, and asks for nothing. */
async function bring(isResuming = false) {
  const { who } = signIn;
  if (settingUp || !who || !trader) return;
  settingUp = isResumed = isIdle = true;
  const button = $<HTMLButtonElement>("deposit");
  const list = $("steps");
  list.replaceChildren(...steps(who.how).map((text) => Object.assign(document.createElement("li"), { textContent: text })));
  const at = (step: number) => {
    [...list.children].forEach((li, i) => (li.className = i < step ? "" : i === step ? "now" : "todo"));
    $("said").textContent = list.children[step]?.textContent ?? "";
  };
  at(0);
  showCards();
  const flyby = await session;
  const sent = (hash: string) => log(`Deposited ${START} XLM on Stellar`, explorer(flyby, "tx", hash));
  try {
    await prepare();
    able(button, false);
    await (isResuming ? trader.finish(who, at, sent) : trader.bring(who, at, sent));
  } catch (e) {
    console.error(e);
    if (!(isResuming && (e instanceof WalletError || e instanceof TooLittle))) say("Not finished", whyNot(e));
  }
  settingUp = false;
  able(button, true);
  await look().catch(() => void showMine());
  if (!ready) {
    // It was hidden meanwhile, and lost the keyboard its place.
    if (!isResuming && document.activeElement === document.body) button.focus({ preventScroll: true });
    return;
  }
  if (document.activeElement === button || document.activeElement === document.body) $("chart").focus({ preventScroll: true });
  goOn();
}
$("deposit").onclick = () => {
  if ($("deposit").ariaDisabled !== "true") void bring();
};
signIn.onChange(() => void showMine());
showCards();

function whyNot(e: unknown) {
  const text = String(e);
  if (crowdedOut(e)) return "Too many calls from your network just now. Wait a few seconds, then press the button again.";
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return "You did not approve the deposit, so nothing was sent.";
  if (text.includes("did not sign this transaction")) {
    return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you logged in with.";
  }
  if (text.includes("session tokens")) return "The faucet is busy, so your account cannot act yet. Your money is where it was: try again in a minute.";
  if (text.includes("OverCap")) return "This session holds all the XLM it may, so it cannot take your deposit.";
  return "Setting up did not finish. Press the button to try again.";
}

// From the start: a page from before a new session must not go on with it.
whenMoved("/market.json", () => location.reload());

async function open() {
  const market = await fetch("/market.json").then((r) => r.json() as Promise<{ hub: string; operator: number; app: string; maker: string }>);
  // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
  const flyby = await openFlyby(GATEWAY, { expect: market });
  opened(flyby);
  const { client, status } = flyby;
  const app = engineAddress(market.app);
  const maker = engineAddress(market.maker).join();
  const feed = engineAddress(status.feeds.find((f) => f.name === FEED)!.engine);
  const { PriceEvent } = flyby_engine.v0_1;
  const { BookEvent, PushedOutEvent, TradeEvent } = exchange.v0_1;
  const player = new Trader(flyby, app);
  trader = player;
  const me = player.address.join();
  whenClosing(flyby);

  const readTrade = (e: Parameters<typeof TradeEvent.decode>[0], block: number, at: number): Seen | undefined => {
    const event = TradeEvent.decode(e);
    if (!event) return;
    const { order, buy, price, lots } = event.fields;
    const [offered, took] = [event.topics.maker.join(), event.topics.taker.join()];
    const bought = took === me ? buy : offered === me ? !buy : undefined;
    return {
      id: `${block}/${order}/${took}/${lots}`,
      block, at, buy, price: Number(price), lots: Number(lots),
      ours: offered === maker || took === maker,
      mine: bought !== undefined,
      side: bought === undefined ? undefined : bought ? "bought" : "sold",
      taken: offered === me,
    };
  };

  const showBook = keeping(async () => {
    const { value } = await Exchange.v0_1.depth.view({ client, address: app, args: undefined });
    const side = (levels: { price: bigint; lots: bigint }[]) => levels.map((l) => ({ price: Number(l.price), lots: Number(l.lots) }));
    [bids, asks] = [side(value.bids), side(value.asks)];
    isBookRead = true;
    showNow();
  }, 80);

  const point = (e: Parameters<typeof PriceEvent.decode>[0], block: number) => {
    const quote = PriceEvent.decode(e);
    return quote ? { at: Number(quote.fields.at / 1_000_000n), price: fromFeed(Number(quote.fields.price)), block } : undefined;
  };

  async function connected() {
    void showBook();
    void showMine();
    const heard = prices.length;
    const before = new Set(trades);
    const points = await past(client, [PriceEvent.filter({ addresses: [feed] })], (e, block) => point(e, Number(block)), (p) => p.at(-1)!.at < p[0]!.at - PAST);
    const later = prices.filter((p) => p.block > (points[0]?.block ?? 0));
    prices.splice(0, prices.length, ...points.reverse(), ...later);
    if (!heard && points.length) ahead = Math.max(ahead, points.at(-1)!.at - Date.now());
    // Trades can be rare, and the chart does not wait for them.
    const seen = await past(client, [TradeEvent.filter({ addresses: [app] })], (e, block) => readTrade(e, Number(block), 0), (t) => t.length >= LISTED && t.at(-1)!.block < (points[0]?.block ?? Infinity));
    // An event says only its block, and the prices around it say when that was.
    let next = 0;
    const old = seen.slice(0, COUNTED).reverse();
    for (const trade of old) {
      while (next < points.length && points[next]!.block < trade.block) next++;
      if (next > 0 || points[0]?.block === trade.block) trade.at = (points[next] ?? points.at(-1)!).at;
    }
    trades = rejoin(old, before, trades).slice(-COUNTED);
    showTrades();
  }

  flyby.follow({
    contracts: [feed, app],
    connected,
    take: (events) => {
      let [book, own, traded] = [false, false, false];
      for (const e of events) {
        const block = Number(e.block);
        const quote = point(e, block);
        if (quote) {
          ahead = clockGap(ahead, quote.at - Date.now());
          prices.push(quote);
          // A hidden page draws nothing, and would have hours of them to drop at once.
          forget(prices, quote.at - PAST);
          continue;
        }
        const trade = readTrade(e, block, engineNow());
        if (trade) {
          trades = [...trades, trade].slice(-COUNTED);
          traded = true;
          if (trade.side) player.changed(BigInt(e.block));
          own ||= trade.mine;
          if (trade.taken) {
            play("taken");
            say("Offer taken", `You ${trade.side} ${xlmOf(trade.lots)} XLM at ${label(trade.price)}.`);
          }
          continue;
        }
        const change = BookEvent.decode(e) ?? PushedOutEvent.decode(e);
        if (!change) continue;
        book = true;
        if (change.topics.owner.join() !== me) continue;
        player.changed(BigInt(e.block));
        own = true;
      }
      if (book || traded) void showBook();
      if (own) void showMine();
      if (traded) showTrades();
      const last = prices.at(-1);
      if (last) $("price").textContent = `1 XLM = ${label(last.price)}`;
      comb.wake();
    },
  });

  $("cash").onclick = async () => {
    const button = $<HTMLButtonElement>("cash");
    if (button.ariaDisabled === "true" || money.xlm <= 0n) return;
    able(button, false);
    let isSending = false;
    try {
      const who = await signIn.need();
      await payable(status.network, who, status.tokens[0]!.stellar, (text) => say("Cashing out", `${text}.`));
      isSending = true;
      const account = onTestnet(flyby) ? pageOf(who.address) : undefined;
      let line: Node | undefined;
      const sent = await player.cashOut(who.address, () => {
        if (line) line.textContent = `${count(units(sent), 2)} XLM back on Stellar`;
        if ($("head").textContent === "Cashing out") say("Cashed out", `${count(units(sent), 2)} XLM is back in your account on Stellar.`);
      });
      line = log(`${count(units(sent), 2)} XLM on its way back to Stellar`, account);
      say("Cashing out", `${count(units(sent), 2)} XLM is on its way to ${brief(who.address)} on Stellar.`);
      money = { ...money, xlm: money.xlm - sent };
      drawMine();
    } catch (e) {
      console.error(e);
      say(
        "Not cashed out",
        e instanceof NotTaken ? `${e.message}.` : !isSending
          ? "Your account is not ready yet, and nothing was sent. Try again."
          : refusal(e)
          ? "The cash-out was refused. Your balance is untouched."
          : "No answer to the cash-out. Your balance will show whether it went through.",
      );
    } finally {
      able(button, true);
      void showMine();
    }
  };
  void pressedBefore();
  setInterval(() => {
    showChain();
    const quiet = !document.hidden && prices.length > 0 && engineNow() - prices.at(-1)!.at > 6000;
    const text = quiet ? "The price has stopped. Your offers stay where they are." : prices.length ? "" : "Opening the book";
    if ($("closed").textContent !== text) $("closed").textContent = text;
    // An offer whose time is over leaves without an event.
    if (!document.hidden) void showBook();
  }, 1000);
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  $("closed").textContent = failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot trade. Allow site data and reload."
    : silent(failure, "The exchange is not running right now");
  await new Promise((done) => setTimeout(done, 3000));
}
