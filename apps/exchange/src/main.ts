import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { engineAddress, type Flyby, NotTaken, openFlyby, refusal, TOKEN } from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { past } from "../../past.ts";
import { able, choices, guesses, whyNot } from "../../buttons.ts";
import { clockGap } from "../../clock.ts";
import { silent, whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { TooLittle } from "../../account.ts";
import { nameTag } from "../../names.ts";
import { NotSignedIn, pageOf, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { changeOf, count, dollarsOf, farOf, partOf, priceOf, readAmount, readPrice, shortOf, shortXlm, startSince, worth, xlmOf } from "./amount.ts";
import { foresee, forget, inTheWay, isMakers, type Level, limit, meet, type Offer, rejoin, rows, stillCosts, type Trade, withNew } from "./book.ts";
import { add, type Candle, candlesOf, earlier, finder, inParallel, joined, type Point, type Range } from "./candles.ts";
import { Chart, clock, SHOWN } from "./chart.ts";
import { Depth } from "./depth.ts";
import { Exchange, exchange } from "./exchange.ts";
import { agoOf, type Kept, readKept, rowsOf } from "./kept.ts";
import { FEED, fromFeed, LEAST, LOT, LOTS_PER_XLM } from "./market.ts";
import { startSounds } from "./sounds.ts";
import { type NewOrder, START, steps, Trader } from "./trader.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const COUNTED = 200;
/** Trades in the list, and offers on each side of the ladder. */
const LISTED = 24;
const LADDER = 8;
/** Milliseconds of single prices that are kept. */
const PAST = 330_000;
/** Milliseconds of a candle. */
const EVERY = { "5s": 5000, "1m": 60_000, "5m": 300_000, "15m": 900_000 };
interface Seen extends Trade {
  id: string;
  block: number;
  ours: boolean;
  /** The player's own side of it, if they were in it. */
  side?: "bought" | "sold";
  /** It was their offer that somebody took. */
  taken: boolean;
  /** Who traded: not our market maker, and if there are two, the one who took the other's offer. */
  who: string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const units = (amount: bigint) => Number(amount) / Number(TOKEN);
const put = (id: string, text: string) => {
  if ($(id).textContent !== text) $(id).textContent = text;
};

const prices: Point[] = [];
let trades: Seen[] = [];
let bids: Level[] = [];
let asks: Level[] = [];
let mine: Offer[] = [];
let ahead = Number.NEGATIVE_INFINITY;
let trader: Trader | undefined;
/** The test money that everybody starts with is on its way. */
let arriving = false;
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
  arrival: async () => {
    await session;
    const given = trader!.arrival($("have"));
    return {
      ...given,
      bring: async (...how) => {
        arriving = true;
        since.forget();
        try {
          await given.bring(...how);
        } finally {
          arriving = false;
        }
        await moneyMoved();
      },
    };
  },
  network: async () => (await session).status.network,
  button: $("account"),
  stays: () => {
    const parts = [
      money.xlm >= TOKEN ? `${count(units(money.xlm), 2)} XLM` : "",
      money.dollars >= TOKEN ? `${count(units(money.dollars), 2)} TESTUSD` : "",
      mine.length ? (mine.length > 1 ? `${mine.length} open offers` : "an open offer") : "",
      trader?.isComing || trader?.isMoreComing ? "a deposit on its way" : "",
    ].filter(Boolean);
    return parts.length ? parts.join(", ").replace(/, ([^,]*)$/, " and $1") : undefined;
  },
});

const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);

/** Nothing has happened yet that is worth saying. */
let isIdle = true;
/** Says what happened, under the button, where it stays until something else does. An order without an answer yet keeps that place. */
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

// The charts

let every: keyof typeof EVERY = "1m";
/** Candles by their length. Each price is counted into all of them, as single prices are not kept for long. */
const candles = new Map(Object.values(EVERY).map((length) => [length, [] as Candle[]]));
/** Lengths of which the candles from before this page were read, or are being read. */
const isRead = new Set<number>();
let reading = 0;
let read: ((every: number, many: number) => Promise<Candle[]>) | undefined;

const percent = (by: number) => `${by < 0 ? "−" : "+"}${Math.abs(by * 100).toFixed(2)}%`;
const chart = new Chart($<HTMLCanvasElement>("chart"), (candle, isByKeys) => {
  if (!candle) return;
  const { from, open, high, low, close } = candle;
  put("opened", `O ${priceOf(open)}  H ${priceOf(high)}  L ${priceOf(low)}  `);
  put("ended", `C ${priceOf(close)}`);
  // A phone has no room for the others.
  put("by", `  ${percent(close / open - 1)}`);
  if (isByKeys) $("said").textContent = `${clock(from, EVERY[every] < 60_000)}: open ${priceOf(open)}, high ${priceOf(high)}, low ${priceOf(low)}, close ${priceOf(close)}`;
});
const depth = new Depth($<HTMLCanvasElement>("depth"), (reading, isByKeys) => {
  const text = !reading
    ? ""
    : !reading.lots
      ? "Nothing is offered this close to the middle"
      : `To ${reading.buy ? "buy" : "sell"} ${shortXlm(reading.lots)} XLM: average ${priceOf(reading.cost / reading.lots)}, ${reading.buy ? "costs" : "brings"} $${dollarsOf(reading.cost)}`;
  put("reading", text);
  $("reading").classList.toggle("on", !!reading);
  if (isByKeys) put("said", text);
});

/** Reads the candles from before the page was opened, once for each length. */
async function readHistory() {
  const wanted = EVERY[every];
  if (!read || isRead.has(wanted)) return;
  isRead.add(wanted);
  reading++;
  try {
    // The latest ones first, as all of them take some seconds.
    for (const many of [16, SHOWN]) {
      candles.set(wanted, joined(candles.get(wanted)!, await read(wanted, many)));
      showPrice();
    }
  } catch (e) {
    console.warn(e);
    isRead.delete(wanted);
  }
  reading--;
  chart.wake();
}
function showPrice() {
  const last = prices.at(-1);
  if (!last) return;
  for (const [length, those] of candles) candles.set(length, joined(those, candlesOf(prices, length)).slice(-2 * SHOWN));
  put("last", priceOf(last.price));
  // Only over the time for which there are prices.
  const hour = candles.get(EVERY["1m"])!.filter((c) => c.from > last.at - 3_600_000);
  const first = hour[0];
  if (first) {
    const minutes = Math.round((last.at - first.from) / 60_000);
    const by = last.price / first.open - 1;
    put("span", minutes > 57 ? "Last hour" : `Last ${minutes} min`);
    put("moved", percent(by));
    $("moved").className = by < 0 ? "down" : "up";
    put("high", priceOf(Math.max(...hour.map((c) => c.high))));
    put("low", priceOf(Math.min(...hour.map((c) => c.low))));
  }
  chart.wake();
}
choices($("every"), Object.keys(EVERY) as (keyof typeof EVERY)[], every, String, (one) => {
  every = one;
  void readHistory();
  showPrice();
});
const VIEWS = ["Price", "Depth", "Book", "Trades"];
choices($("tabs"), VIEWS, VIEWS[0]!, String, (view) => {
  document.querySelector("main")!.dataset.view = view;
  chart.wake();
  depth.wake();
});

requestAnimationFrame(function frame() {
  if (placing && !still.matches) $("head").textContent = `${Math.round(performance.now() - placedAt)} ms`;
  const label = priceOf;
  const offers = staying();
  chart.draw({
    candles: candles.get(EVERY[every])!, every: EVERY[every], isReading: reading > 0, label, offers, named: kind === "Limit" ? readPrice(typedPrice.value).value : undefined,
    trades: trades.filter((t) => t.side && t.at).map((t) => ({ ...t, buy: t.side === "bought" })),
  });
  depth.draw({ bids: withNew(bids, mine, true), asks: withNew(asks, mine, false), offers, label, amount: xlmOf });
  requestAnimationFrame(frame);
});

// The order book

/** The rows of a side, the best first. They stay where they are, and only what they say changes. */
const ladder = (side: "asks" | "bids") => {
  const made = Array.from({ length: LADDER }, (_, i) => {
    const row = Object.assign(document.createElement("button"), { type: "button", tabIndex: i ? -1 : 0 });
    row.append(...["", "", ""].map(() => document.createElement("span")));
    row.onclick = () => {
      if (row.value) name(Number(row.value));
    };
    return row;
  });
  $(side).append(...(side === "asks" ? made.toReversed() : made));
  return made;
};
const ladders = { asks: ladder("asks"), bids: ladder("bids") };
$("book").addEventListener("keydown", (e) => {
  const all = [...$("book").querySelectorAll<HTMLButtonElement>(".side button")].filter((row) => row.value);
  const at = all.indexOf(e.target as HTMLButtonElement);
  const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (at < 0 || !by) return;
  e.preventDefault();
  all[at + by]?.focus();
});

/** What our market maker offers, once it is known. */
let ours: Record<"asks" | "bids", Level[]> | undefined;
function showBook() {
  const sides = { asks: rows(withNew(asks, mine, false), staying(), LADDER), bids: rows(withNew(bids, mine, true), staying(), LADDER) };
  const most = Math.max(1, ...Object.values(sides).map((side) => side.at(-1)?.total ?? 0));
  for (const side of ["asks", "bids"] as const) {
    ladders[side].forEach((row, i) => {
      const level = sides[side][i];
      row.value = level ? String(level.price) : "";
      row.disabled = !level;
      const isOurs = !!level && !!ours && isMakers(level, ours[side]);
      row.className = level?.mine ? "mine" : isOurs ? "ours" : "";
      const texts = level ? [priceOf(level.price), shortXlm(level.lots), shortXlm(level.total)] : ["", "", ""];
      texts.forEach((text, k) => {
        const cell = row.children[k]!;
        if (cell.textContent !== text) cell.textContent = text;
      });
      row.style.setProperty("--part", String(level ? level.total / most : 0));
      row.title = level?.mine ? `${xlmOf(level.mine)} XLM of it is yours` : isOurs ? "Offered by our market maker" : "";
      row.ariaLabel = level ? `${priceOf(level.price)}, ${xlmOf(level.lots)} XLM${level.mine ? `, ${xlmOf(level.mine)} of it yours` : isOurs ? ", our market maker's" : ""}. Use this price` : "Empty";
    });
  }
  const [bid, ask] = [bids[0]?.price, asks[0]?.price];
  put("middle", bid && ask ? priceOf((bid + ask) / 2) : "–");
  put("spread", bid && ask ? `Spread ${priceOf(ask - bid)}, ${(((ask - bid) * 200) / (ask + bid)).toFixed(2)}%` : isBookRead ? "One side has no offers" : "");
  const lotsOf = (levels: Level[]) => levels.reduce((sum, l) => sum + l.lots, 0);
  const all = lotsOf([...bids, ...asks]);
  if (ours && all) {
    put("whose", `Marked: our market maker's program, ${Math.min(100, Math.floor((lotsOf([...ours.bids, ...ours.asks]) / all) * 100))}% of all offers.`);
    $("whose").classList.add("known");
  }
  depth.wake();
}

// The order form

let buy = true;
let kind: "Market" | "Limit" = "Market";
const typedPrice = $<HTMLInputElement>("price");
const typedAmount = $<HTMLInputElement>("amount");
choices($("side"), ["Buy", "Sell"], "Buy", String, (one) => {
  buy = one === "Buy";
  showForm();
});
const markKind = choices($("kind"), ["Market", "Limit"] as const, kind, String, setKind);
function setKind(one: typeof kind) {
  kind = one;
  $("priced").hidden = kind === "Market";
  if (kind === "Limit" && !typedPrice.value && prices.length) typedPrice.value = priceOf(Math.round((buy ? bids : asks)[0]?.price ?? prices.at(-1)!.price));
  showForm();
}
/** Takes a price from the book. */
function name(price: number) {
  typedPrice.value = priceOf(price);
  markKind("Limit");
  setKind("Limit");
}
const nudge = (by: number) => () => {
  const now = readPrice(typedPrice.value).value ?? Math.round(prices.at(-1)?.price ?? 0);
  if (now) name(Math.max(1, now + by * Math.max(1, Math.round(now / 10_000))));
};
$("lower").onclick = nudge(-1);
$("higher").onclick = nudge(1);
typedPrice.onkeydown = (e) => {
  const by = { ArrowUp: 1, ArrowDown: -1 }[e.key];
  if (!by) return;
  e.preventDefault();
  nudge(by)();
};
for (const field of [typedPrice, typedAmount]) {
  field.oninput = () => showForm();
  field.onfocus = () => field.select();
}

/** What the player can trade with, once they can. */
const has = () => (ready ? { lots: Math.floor(Number(money.xlm) / LOT), dollars: Number(money.dollars) } : undefined);

/** A part of what they have, or before they have anything a few usual amounts. */
const parts = [[0.25, 10], [0.5, 100], [1, 500]].map(([part, xlm]) => {
  const button = Object.assign(document.createElement("button"), { type: "button" });
  button.onclick = () => {
    const own = has();
    const lots = own ? partOf(own, part!, buy, kind === "Limit" ? readPrice(typedPrice.value).value : undefined, asks, mine) : xlm! * LOTS_PER_XLM;
    typedAmount.value = (lots / LOTS_PER_XLM).toFixed(lots % LOTS_PER_XLM ? 2 : 0);
    showForm();
  };
  return { button, part: part!, xlm: xlm! };
});
$("parts").append(...parts.map((p) => p.button));

/** What pressing Buy or Sell would trade now at the best prices. */
function quote(lots: number) {
  const found = meet(buy ? asks : bids, lots, mine);
  return found.lots < LEAST ? { lots: 0, cost: 0, worst: 0 } : found;
}

/** The order as it is in the form, with what it costs or brings as the book stands, or what is wrong with it. */
function draft(): { order?: NewOrder; cost?: number; wrong?: string } {
  const amount = readAmount(typedAmount.value);
  if (kind === "Limit") {
    const price = readPrice(typedPrice.value);
    if (price.value === undefined) return { wrong: price.wrong };
    if (amount.value === undefined) return { wrong: amount.wrong };
    return { order: { buy, price: price.value, lots: amount.value, rest: true }, cost: price.value * amount.value };
  }
  if (amount.value === undefined) return { wrong: amount.wrong };
  const { lots, cost, worst } = quote(amount.value);
  if (!lots) return { wrong: isBookRead ? `Nobody ${buy ? "sells" : "buys"} now. You can leave a limit order, and it waits in the book.` : "" };
  return { order: { buy, price: limit(buy, worst), lots, rest: false }, cost };
}

function showForm() {
  const { order, cost = 0, wrong } = draft();
  const own = has();
  const verb = buy ? "Buy" : "Sell";
  const isLimit = kind === "Limit";
  $("ticket").dataset.side = verb;
  put("pays", isLimit ? (buy ? "You pay at most" : "You get at least") : buy ? "You pay" : "You get");
  put("total", order ? `$${dollarsOf(cost)}` : "–");
  const at = order && isLimit ? meet((buy ? asks : bids).filter((l) => (buy ? l.price <= order.price : l.price >= order.price)), order.lots, mine) : undefined;
  put("average", isLimit ? "Trades at once" : "Average price");
  put("averaged", !order ? "–" : at ? (at.lots ? `${xlmOf(at.lots)} XLM at ${priceOf(at.cost / at.lots)}` : "Nothing") : priceOf(cost / order.lots));
  put("worst", isLimit ? "Waits in the book" : "Worst price");
  put("limit", !order ? "–" : at ? `${xlmOf(order.lots - at.lots)} XLM` : priceOf(order.price));
  const asked = readAmount(typedAmount.value).value ?? 0;
  put("short", (wrong ?? shortOf(buy, asked, cost, own, isLimit ? asked : order!.lots)) || (isLimit ? farOf(buy, order!.price, (buy ? asks : bids)[0]?.price) : ""));
  put("send", order ? `${verb} ${xlmOf(order.lots)} XLM${isLimit ? ` at ${priceOf(order.price)}` : ` for $${dollarsOf(cost)}`}` : verb);
  $<HTMLButtonElement>("send").disabled = !order || (!!own && (buy ? own.dollars < cost : own.lots < order.lots));
  $("rule").hidden = isLimit;
  typedAmount.ariaInvalid = String(asked === 0);
  typedPrice.ariaInvalid = String(isLimit && readPrice(typedPrice.value).value === undefined);
  for (const { button, part, xlm } of parts) {
    const text = own ? `${part * 100}%` : `${xlm} XLM`;
    if (button.textContent !== text) button.textContent = text;
    button.disabled = !!own && !(buy ? own.dollars : own.lots);
  }
  chart.wake();
}
$("ticket").onsubmit = (e) => {
  e.preventDefault();
  // The number pad's own button only closes it.
  const field = document.activeElement;
  if (field instanceof HTMLInputElement && matchMedia("(pointer: coarse)").matches && (e as SubmitEvent).submitter !== $("send")) return field.blur();
  const { order, cost } = draft();
  if (order) void press(order, cost);
};
function showNow() {
  showBook();
  showForm();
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

/** Places an order for whoever is ready to trade. Anybody else signs in first and gets test money, and then it goes in if
 * the price still stands. */
async function press(order: NewOrder, cost?: number) {
  wanted = undefined;
  if (signIn.who && ready) return place(order, cost);
  if (settingUp) return say("One moment", "Your deposit is still on its way.");
  try {
    if (!signIn.who) await signIn.need(JSON.stringify(order));
    await look();
  } catch (e) {
    if (!(e instanceof NotSignedIn)) say("No answer", "The exchange isn't answering, so nothing was sent. Try again in a moment.");
    return;
  }
  await supply(order, signIn.moneyAgain);
}

/** Has them get test money if they have none to trade with, and goes on with the last order that they pressed meanwhile. */
async function supply(order: NewOrder, money: typeof signIn.money) {
  wanted = order;
  if (!ready) {
    say("One moment", "Your test XLM is on its way.");
    try {
      await money((text) => say("One moment", `${text}.`));
      await look();
    } catch (e) {
      console.warn(e);
      return say("Not finished", whyNot(e));
    }
  }
  if (ready && wanted === order) return goOn();
  // Whoever had their first money gets more only by a press here.
  if (!ready && !settingUp) {
    wanted = undefined;
    say("Not sent", `Press again if you still want it. If you have no test XLM left, you get ${START.toLocaleString("en")} first.`);
  }
}

/** Goes on with what was pressed before the page started over for whoever signed in. */
async function pressedBefore() {
  const text = signIn.wanted();
  if (text === undefined) return;
  // They may be watching their first money come, or close that.
  if (!(await signIn.need().then(() => true, () => false))) return;
  const order: NewOrder = (wanted = JSON.parse(text));
  // Without the price and the book there is no telling whether it still stands.
  for (const end = Date.now() + 10_000; !isLooked || !prices.length || !(bids.length || asks.length);) {
    if (Date.now() > end) return void (wanted = undefined);
    await new Promise((done) => setTimeout(done, 100));
  }
  if (wanted === order && !settingUp) await supply(order, signIn.money);
}

/** Goes on with what was pressed before the player could trade. */
function goOn() {
  const order = wanted;
  wanted = undefined;
  if (!order) return say("Ready to trade", "Your deposit is here.");
  const cost = stillCosts(order, prices.at(-1)!.price, order.buy ? asks : bids, mine);
  if (cost === undefined) return say("Ready to trade", "The price moved past yours, so nothing was traded. Press again if you still want it.");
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
  showBook();
  guess.begin();
  try {
    const done = await trader!.place(order);
    const took = `${Math.round(performance.now() - from)} ms`;
    placing = false;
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
    else say(order.rest ? "Not placed" : "Not traded", order.rest ? "The book is full, and yours was the smallest offer. Try a larger amount." : "The price moved first. Nothing was traded.");
  } catch (e) {
    console.warn(e);
    placing = false;
    say(...why(e));
    if (refusal(e) || e instanceof NotTaken) play("refused");
    // Without an answer it may have landed: the next read says.
    undo();
  } finally {
    placing = false;
    guess.end();
  }
  showMine();
}

function why(e: unknown): [head: string, text: string] {
  if (e instanceof NotTaken) return ["Not sent", whyNot(e)];
  if (!refusal(e)) return ["No answer", "It may still have gone through. If so, it shows here."];
  const text = e instanceof Error ? e.message : "";
  if (text.includes("TooManyOrders")) return ["Refused", "You have 16 offers open. Cancel one first."];
  if (text.includes("NoOrder")) return ["Already gone", "That offer isn't in the book any more."];
  return ["Refused", "The session refused that, and your balance is untouched."];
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
let isMoreResumed = false;

async function look() {
  const player = trader, { mark } = guess;
  if (!player || !signIn.who) return showCards();
  const [xlm, dollars, allowed, orders] = await Promise.all([
    player.balance(), player.dollars(), player.mayTrade(), player.orders(),
  ]);
  // Whoever made the guess reads again.
  if (guess.isOld(mark)) return;
  money = { xlm, dollars };
  if (due === "look") due = "price";
  const side = (buy: boolean) => (o: { id: bigint; price: bigint; lots: bigint }) => ({
    id: o.id, buy, price: Number(o.price), lots: Number(o.lots),
  });
  mine = [...orders.asks.map(side(false)).reverse(), ...orders.bids.map(side(true))];
  const isHere = xlm > 0n || dollars > 0n || mine.length > 0;
  ready = !settingUp && allowed >= BigInt(START) * TOKEN && isHere;
  drawMine();
  if (!ready && !isResumed && !arriving && (isHere || player.isComing)) {
    void bring(true);
  }
  isLooked = true;
  if (!settingUp && !arriving && !isMoreResumed && player.isMoreComing) {
    isMoreResumed = true;
    void addMore(true);
  }
  showWorth();
  showCards();
}

/** What the comparison still needs to begin anew. */
let due: "look" | "price" | undefined;

/** To call once money came or went. What was asked before is too old. */
function moneyMoved() {
  due = "look";
  guess.begin();
  guess.end();
  return look().catch(() => void showMine());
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

/** What they have, and the way to bring more once they have no XLM left. */
function showCards() {
  const { who } = signIn;
  $("bring").classList.toggle("busy", settingUp);
  // Without XLM they can still buy some, but may rather bring more.
  $("bring").hidden = !who || !(settingUp || (isLooked && !arriving && !isAdding && (ready || trader?.wasHere) && money.xlm < TOKEN && !mine.length));
  $("purse").hidden = !who || !isLooked;
  $("more").hidden = $("brings").hidden = !ready || !$("bring").hidden;
  $("holds").hidden = !ready;
  // What they pressed goes in after the deposit, so there is nothing to choose meanwhile.
  $("ticket").hidden = settingUp;
  const isWaiting = isIdle && !!who && !isLooked;
  if (isWaiting) say("One moment", "Looking up what you have here.");
  isIdle ||= isWaiting;
  $("state").hidden = isIdle && !isWaiting;
  const held = document.activeElement;
  $("cash").hidden = !ready || !money.xlm;
  $("cash-dollars").hidden = !ready || !money.dollars;
  if (held instanceof HTMLElement && held.hidden) $($("bring").hidden ? "send" : "deposit").focus({ preventScroll: true });
  if (!who || $("bring").hidden) return;
  $("bringing").textContent = settingUp ? "Setting up" : "Deposit again to trade on";
  $("from").textContent = brief(who.address);
  $("signs").textContent = `${who.how === "wallet" ? "Your wallet" : "Your device"} asks you to approve exactly this, once.`;
  action = `Deposit ${START.toLocaleString("en")} test XLM`;
  $("then").textContent = wanted ? `Then your order goes in if the price still stands: ${said(wanted)}.` : "";
  if (isPrepared) $("deposit").textContent = action;
  else void prepare();
}

const said = ({ buy, price, lots, rest }: NewOrder) => `${buy ? "buy" : "sell"} ${xlmOf(lots)} XLM${rest ? ` at ${priceOf(price)}` : ""}`;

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

/** What the player has in all at the price now, in the dollar's smallest unit. */
const all = () => worth({ lots: Number(money.xlm) / LOT, dollars: Number(money.dollars) }, staying(), prices.at(-1)?.price ?? NaN);
/** Only this browser knows it. */
const since = startSince(() => trader?.sinceAt);
function showWorth() {
  const now = all();
  put("all", Number.isFinite(now) ? `$${dollarsOf(now)}` : "–");
  if (due === "price" && Number.isFinite(now)) {
    due = undefined;
    since.begin(now);
  }
  const change = isAdding || due || trader?.isMoreComing ? undefined : since.change(now);
  put("change", change === undefined ? "" : `${changeOf(change)} since your last deposit or cash-out`);
}

/** Shows `money` and `mine`. */
function drawMine() {
  showWorth();
  const { xlm, dollars } = money;
  amountIn("xlm", xlm);
  amountIn("dollars", dollars);
  $("open").hidden = !mine.length;
  const held = [...$("offers").children].find((item) => item.contains(document.activeElement))?.id;
  $("offers").replaceChildren(...mine.map((order) => {
    const item = Object.assign(document.createElement("li"), { id: `offer-${order.id}` });
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    cancel.ariaLabel = `Cancel ${order.buy ? "buying" : "selling"} ${xlmOf(order.lots)} XLM at ${priceOf(order.price)}`;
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
      await trader!.cancel(order.id).then(() => say(`${Math.round(performance.now() - cancelledAt)} ms`, `Cancelled: ${order.buy ? "buy" : "sell"} ${xlmOf(order.lots)} XLM at ${priceOf(order.price)}. What it held is back.`, { time: true }), (e) => {
        console.warn(e);
        say(...why(e));
        mine = mine.map((o) => (o === leaving ? order : o));
        back();
      });
      guess.end();
      void showMine();
    };
    item.append(word(order.buy ? "buy" : "sell"), span(`${xlmOf(order.lots)} XLM`), span(priceOf(order.price)), cancel);
    return item;
  }));
  // The list is made anew. The keyboard's place stays with its offer, never with another that moved up.
  if (held) ($(held)?.querySelector<HTMLButtonElement>("button:enabled") ?? $("send")).focus({ preventScroll: true });
  showNow();
}

const span = (text: string, className = "") => Object.assign(document.createElement("span"), { textContent: text, className });
const word = (side: "buy" | "sell") => span(side === "buy" ? "Buy" : "Sell", side);

function showTrades() {
  const today = new Date().toDateString();
  $("trades").replaceChildren(...trades.slice(-LISTED).reverse().map((t) => {
    const item = document.createElement("li");
    if (t.side) item.className = "mine";
    // Their own trades from their own side, which is the other one when somebody took their offer.
    const bought = t.side ? t.side === "bought" : t.buy;
    const when = !t.at ? "" : new Date(t.at).toDateString() === today ? clock(t.at, true) : new Date(t.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    item.append(span(when), word(bought ? "buy" : "sell"), nameTag(t.who), span(priceOf(t.price), bought ? "buy" : "sell"), span(shortXlm(t.lots)));
    item.title = `${t.side ? `You ${t.side}` : t.ours ? "With our market maker" : "Between two traders"}: ${xlmOf(t.lots)} XLM${t.at ? `, ${new Date(t.at).toLocaleString("en-GB")}` : ""}`;
    return item;
  }));
  const ours = trades.filter((t) => t.ours).length;
  $("share").textContent = trades.length
    ? `Our market maker was on one side of ${ours === trades.length ? "all" : `${ours} of`} the last ${trades.length}.`
    : "No trades lately. New ones show here.";
  chart.wake();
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
  const at = (step: number) => ($("said").textContent = $("step").textContent = steps(who.how)[step] ?? "");
  const began = performance.now();
  $("spent").textContent = "";
  const counting = setInterval(() => ($("spent").textContent = `${Math.round((performance.now() - began) / 1000)} s`), 1000);
  since.forget();
  let isDone = false;
  at(0);
  showCards();
  const flyby = await session;
  const sent = (hash: string) => log(`Deposited ${START} XLM on Stellar`, explorer(flyby, "tx", hash));
  try {
    await prepare();
    able(button, false);
    for (;;) {
      try {
        await (isResuming ? trader.finish(who, at, sent) : trader.bring(who, at, sent));
        isDone = true;
        break;
      } catch (e) {
        if (!isFaucetEmpty(e)) throw e;
        $("said").textContent = "The faucet is empty. This page tries again every 30 seconds.";
        for (let left = 30; left; left--) {
          $("step").textContent = `The faucet is empty. Your XLM is safe. Next try in ${left} s`;
          await new Promise((done) => setTimeout(done, 1000));
        }
      }
    }
  } catch (e) {
    console.error(e);
    if (!(isResuming && (e instanceof WalletError || e instanceof TooLittle))) say("Not finished", whyNot(e));
  }
  clearInterval(counting);
  settingUp = false;
  able(button, true);
  // One without an answer may still come, and would look like a gain.
  await (isDone ? moneyMoved() : look().catch(() => void showMine()));
  if (!ready) {
    // It was hidden meanwhile, and lost the keyboard its place.
    if (!isResuming && document.activeElement === document.body) button.focus({ preventScroll: true });
    return;
  }
  if (document.activeElement === button || document.activeElement === document.body) $("send").focus({ preventScroll: true });
  goOn();
}
/** A further deposit has left Stellar or is about to, and is not in the balance yet. */
let isAdding = false;

/** Brings more from Stellar to one who can trade already, and lets them trade meanwhile. With `isResuming` it goes on with a
 * deposit from before a reload. */
async function addMore(isResuming = false) {
  const { who } = signIn;
  if (isAdding || !who || !trader) return;
  isAdding = true;
  const button = $<HTMLButtonElement>("more");
  able(button, false);
  const HEAD = "Depositing";
  /** Not over what they did meanwhile. */
  const go = (head: string, text: string) => {
    if (isIdle || $("head").textContent === HEAD) say(head, text);
  };
  const flyby = await session;
  isIdle ||= !isResuming;
  try {
    go(HEAD, "Getting your account on Stellar ready.");
    if (!isResuming) await payable(flyby.status.network, who, flyby.status.tokens[0]!.stellar, (text) => go(HEAD, `${text}.`));
    if (!isResuming) go(HEAD, `Approve ${START.toLocaleString("en")} test XLM ${who.how === "wallet" ? "in your wallet" : "with your passkey"}.`);
    let line: Node | undefined;
    const isMine = await trader.bringMore(who, (hash) => {
      line = log(`Deposited ${START} XLM on Stellar`, explorer(flyby, "tx", hash));
      go(HEAD, "Stellar has it. It's in your balance in a few seconds.");
    }, moneyMoved, isResuming);
    if (line) line.textContent = `Deposited ${START} XLM from Stellar`;
    if (isMine) go("Deposited", `${START.toLocaleString("en")} XLM is here.`);
  } catch (e) {
    console.warn(e);
    if (!(isResuming && e instanceof WalletError)) go("Not finished", whyNot(e));
  }
  isAdding = false;
  // It ended without a word: another tab saw it through, or nobody was asked.
  if ($("head").textContent === HEAD) isIdle = true;
  able(button, true);
  showCards();
  showWorth();
}
$("more").onclick = () => {
  if ($("more").ariaDisabled !== "true") void addMore();
};
$("deposit").onclick = () => {
  if ($("deposit").ariaDisabled === "true") return;
  void (trader?.isMoreComing ? addMore() : bring());
};
// The keyboard scrolls the list, which has no bar to scroll it back.
$("trades").addEventListener("focusout", (e) => {
  if (!$("trades").contains(e.relatedTarget as Node | null)) $("trades").scrollTop = 0;
});
signIn.onChange(() => void showMine());
// Money came or went in another tab.
addEventListener("storage", (e) => {
  if (e.key && e.key === trader?.sinceAt) void showMine();
});
showCards();

// What Stellar has of the market

let kept: Kept | undefined;
let isKeptSilent = false;
let keptAt: { tx?: (hash: string) => string | undefined; home?: string } = {};

/** Reads it from Stellar now, and again while the page is looked at: it changes once a minute at most. */
async function followKept(flyby: Flyby, home: string) {
  $("keeping").hidden = false;
  keptAt = { tx: (hash) => explorer(flyby, "tx", hash), home: explorer(flyby, "contract", home) };
  for (;;) {
    if (!document.hidden) {
      await readKept(flyby, home).then((now) => {
        // Without word of the commit, the one known may still be the newest.
        kept = { ...now, commit: now.commit ?? (now.market?.at === kept?.market?.at ? kept?.commit : undefined) };
        isKeptSilent = false;
      }, (e) => {
        console.warn("Could not read Stellar:", e);
        isKeptSilent = true;
      });
      showKept();
    }
    await new Promise((done) => setTimeout(done, 20_000));
  }
}

function showKept() {
  const market = kept?.market;
  $("stored").hidden = !market;
  if (market) $("stored").querySelectorAll("dd").forEach((cell, i) => (cell.textContent = rowsOf(market)[i]!));
  const link = (text: string, href?: string) => (href ? Object.assign(document.createElement("a"), { href, target: "_blank", textContent: text }) : text);
  $("saved").replaceChildren(...(market
    ? ["Saved ", link("", kept!.commit && keptAt.tx?.(kept!.commit.tx)), " in the market's ", link("contract", keptAt.home), ", for other contracts to read."]
    : [isKeptSilent ? "Stellar isn't answering. This page asks again." : "Nothing is saved yet. A save comes about a minute after a trade."]));
  showSaved();
}

/** How long ago the last save was, which goes on by itself. */
function showSaved() {
  const market = kept?.market;
  const at = $("saved").childNodes[1];
  if (!market || !at) return;
  const text = agoOf(engineNow() / 1000 - Number(market.at));
  if (at.textContent !== text) at.textContent = text;
}

const isFaucetEmpty = (e: unknown) => /Too many faucet|session tokens/.test(String(e));

// From the start: a page from before a new session must not go on with it.
whenMoved("/market.json", () => location.reload());

async function open() {
  const market = await fetch("/market.json").then((r) => r.json() as Promise<{ hub: string; operator: number; app: string; maker: string; home?: string }>);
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
      side: bought === undefined ? undefined : bought ? "bought" : "sold",
      taken: offered === me,
      who: toBase58(took === maker ? event.topics.maker : event.topics.taker),
    };
  };

  const readBook = keeping(async () => {
    const [{ value }, makers] = await Promise.all([
      Exchange.v0_1.depth.view({ client, address: app, args: undefined }),
      Exchange.v0_1.orders.view({ client, address: app, args: { owner: engineAddress(market.maker) } }),
    ]);
    const side = (levels: { price: bigint; lots: bigint }[]) => levels.map((l) => ({ price: Number(l.price), lots: Number(l.lots) }));
    [bids, asks] = [side(value.bids), side(value.asks)];
    // Those whose time is over are still in there, but nobody can take them.
    const lasting = (orders: { price: bigint; lots: bigint; until: bigint }[]) => side(orders.filter((o) => !o.until || Number(o.until) * 1000 > engineNow()));
    ours = { bids: lasting(makers.value.bids), asks: lasting(makers.value.asks) };
    isBookRead = true;
    showNow();
  }, 80);

  const point = (e: Parameters<typeof PriceEvent.decode>[0], block: number) => {
    const quote = PriceEvent.decode(e);
    return quote ? { at: Number(quote.fields.at / 1_000_000n), price: fromFeed(Number(quote.fields.price)), block } : undefined;
  };

  const page = async (start: { kind: "atEnd" } | { kind: "atHeight"; blockHeight: bigint }, most = 200) => {
    const { events } = await client.getEvents({ filters: [PriceEvent.filter({ addresses: [feed] })], limit: most, start: { order: "descending", anchor: start } });
    return events.flatMap(({ event, blockHeight }) => point(event, Number(blockHeight)) ?? []);
  };
  const ranges = new Map<string, Range | undefined>();
  const range = async (second: number, seconds: number) => {
    const at = `${second} ${seconds}`;
    if (ranges.has(at)) return ranges.get(at);
    const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(second), seconds: BigInt(seconds) } });
    const found = value ? { low: fromFeed(Number(value.low)), high: fromFeed(Number(value.high)) } : undefined;
    ranges.set(at, found);
    return found;
  };

  async function connected() {
    void readBook();
    void showMine();
    // Enough for a price at once. The rest takes some seconds.
    const latest = (await page({ kind: "atEnd" })).reverse();
    if (!prices.length) prices.push(...latest);
    if (latest.length) ahead = Math.max(ahead, latest.at(-1)!.at - Date.now());
    const find = finder((block) => page({ kind: "atHeight", blockHeight: BigInt(block) }, 80), latest);
    read = async (every, many) => (every > 5000 ? earlier({ find, range }, every, many, engineNow()) : []);
    isRead.clear();
    showNow();
    showPrice();
    void readHistory();
    const before = new Set(trades);
    const points = await past(client, [PriceEvent.filter({ addresses: [feed] })], (e, block) => point(e, Number(block)), (p) => p.at(-1)!.at < p[0]!.at - PAST);
    const later = prices.filter((p) => p.block > (points[0]?.block ?? 0));
    prices.splice(0, prices.length, ...points.reverse(), ...later);
    showPrice();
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
    // For those from before that the price right before them says it.
    await inParallel(trades.filter((t) => !t.at).slice(-LISTED), async (trade) => {
      trade.at = (await page({ kind: "atHeight", blockHeight: BigInt(trade.block) }, 1).catch(() => []))[0]?.at ?? 0;
    });
    showTrades();
  }

  flyby.follow({
    contracts: [feed, app],
    connected,
    take: (events) => {
      let [book, own, traded, priced] = [false, false, false, false];
      for (const e of events) {
        const block = Number(e.block);
        const quote = point(e, block);
        if (quote) {
          ahead = clockGap(ahead, quote.at - Date.now());
          prices.push(quote);
          priced = true;
          // A hidden page draws nothing, and would have hours of them to drop at once.
          forget(prices, quote.at - PAST);
          continue;
        }
        const trade = readTrade(e, block, engineNow());
        if (trade) {
          trades = [...trades, trade].slice(-COUNTED);
          traded = true;
          if (trade.side) player.changed(BigInt(e.block));
          own ||= !!trade.side;
          if (trade.taken) {
            play("taken");
            say("Offer taken", `You ${trade.side} ${xlmOf(trade.lots)} XLM at ${priceOf(trade.price)}.`);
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
      if (book || traded) void readBook();
      if (own) void showMine();
      if (traded) showTrades();
      if (priced) showPrice();
    },
  });

  /** Sends all they have of a coin to the account they signed in with, and nothing asks where to. */
  const cashOut = async (symbol: "XLM" | "TESTUSD") => {
    const isXlm = symbol === "XLM";
    const buttons = [$<HTMLButtonElement>("cash"), $<HTMLButtonElement>("cash-dollars")];
    if (buttons.some((b) => b.ariaDisabled === "true") || (isXlm ? money.xlm : money.dollars) <= 0n) return;
    for (const b of buttons) able(b, false);
    let isSending = false;
    let isKnown = false;
    try {
      const who = await signIn.need();
      await payable(status.network, who, status.tokens.find((t) => t.symbol === symbol)!.stellar, (text) => say("Cashing out", `${text}.`));
      isSending = true;
      const account = onTestnet(flyby) ? pageOf(who.address) : undefined;
      const paid = () => {
        if (line) line.textContent = `${sum} back on Stellar`;
        if ($("head").textContent === "Cashing out") say("Cashed out", `${sum} is back in your account on Stellar.`);
      };
      let line: Node | undefined;
      let sent = 0n;
      guess.begin();
      since.forget();
      try {
        sent = await (isXlm ? player.cashOut(who.address, paid) : player.cashOutDollars(who.address, paid));
        money = isXlm ? { ...money, xlm: money.xlm - sent } : { ...money, dollars: money.dollars - sent };
      } finally {
        guess.end();
      }
      isKnown = true;
      const sum = `${count(units(sent), 2)} ${symbol}`;
      line = log(`${sum} on its way back to Stellar`, account);
      say("Cashing out", `${sum} is on its way to ${brief(who.address)} on Stellar.`);
      drawMine();
    } catch (e) {
      console.error(e);
      isKnown = isSending && (!!refusal(e) || e instanceof NotTaken);
      say(
        "Not cashed out",
        e instanceof NotTaken || e instanceof WalletError ? whyNot(e) : !isSending
          ? "Your account isn't ready yet, so nothing was sent. Try again."
          : refusal(e)
          ? "The session refused the cash-out. Your balance is untouched."
          : "No answer yet. Your balance will show whether it went through.",
      );
    } finally {
      for (const b of buttons) able(b, true);
      void (isKnown ? moneyMoved() : showMine());
    }
  };
  $("cash").onclick = () => void cashOut("XLM");
  $("cash-dollars").onclick = () => void cashOut("TESTUSD");
  void pressedBefore();
  if (market.home) void followKept(flyby, market.home);
  setInterval(() => {
    showChain();
    showSaved();
    if (!document.hidden) showWorth();
    const quiet = !document.hidden && prices.length > 0 && engineNow() - prices.at(-1)!.at > 6000;
    const text = quiet ? "The price has stopped. Your offers stay in the book, and this page goes on once it's back." : prices.length ? "" : "Opening the order book";
    if ($("closed").textContent !== text) $("closed").textContent = text;
    // An offer whose time is over leaves without an event.
    if (!document.hidden) void readBook();
  }, 1000);
}

showForm();
let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  $("closed").textContent = failure instanceof DOMException && failure.name === "SecurityError"
    ? "This browser doesn't let the site keep your key, so you can't trade. Allow site data and reload."
    : silent(failure, "The exchange isn't running");
  await new Promise((done) => setTimeout(done, 3000));
}
