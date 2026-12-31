import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { engineAddress, type Flyby, NotTaken, openFlyby, refusal, TOKEN } from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { txPage } from "../../explorer.ts";
import { patient } from "../../patient.ts";
import { past } from "../../past.ts";
import { able, choices, guesses, whyNot } from "../../buttons.ts";
import { Told } from "../../money.ts";
import { onlyCloses } from "../../keypad.ts";
import { clockGap } from "../../clock.ts";
import { noKey, silent, whenClosing } from "../../closing.ts";
import { startOver } from "../../moved.ts";
import { startMoney } from "../../panel.ts";
import { TooLittle } from "../../account.ts";
import { nameTag } from "../../names.ts";
import { NotSignedIn, pageOf, startSignIn } from "../../signin.ts";
import { GATEWAY } from "../../gateway.ts";
import { CONFIRM, payable } from "../../trust.ts";
import { Unproven } from "../../passkey.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { count, dollarsOf, farOf, partOf, priceOf, readAmount, readPrice, shortOf, shortXlm, worth, xlmOf } from "./amount.ts";
import { foresee, forget, inTheWay, isMakers, type Level, limit, meet, type Offer, programs, programsAt, rejoin, rows, shareOf, type Trade, withNew } from "./book.ts";
import { type Candle, earlier, finder, followed, inParallel, joined, keptRanges, type Point } from "./candles.ts";
import { Chart, clock, SHOWN } from "./chart.ts";
import { Depth } from "./depth.ts";
import { Exchange, exchange } from "./exchange.ts";
import { follower } from "./follow.ts";
import { agoOf, type Kept, readKept, rowsOf } from "./kept.ts";
import { FEED, fromFeed, LEAST, LOT, LOTS_PER_XLM } from "./market.ts";
import { Practice } from "./practice.ts";
import { startSounds } from "./sounds.ts";
import { type NewOrder, START, Trader } from "./trader.ts";

const COUNTED = 200;
/** The page reads the book every second. From one older than this no practice order trades. */
const BOOK_MS = 4000;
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
  /** The accounts of whoever had the offer and whoever took it. */
  offered: string;
  took: string;
  /** The player's own side of it, if they were in it. */
  side?: "bought" | "sold";
  /** It was their offer that somebody took. */
  taken: boolean;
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
let purse: ReturnType<typeof startMoney> | undefined;
/** The test money that everybody starts with is on its way. */
let arriving = false;
let money = { xlm: 0n, dollars: 0n };
/** They have money here, and the exchange may take what is traded. */
let ready = false;
let isBookRead = false;
let bookAt = -Infinity;
/** The exchange is being let take it. */
let settingUp = false;
/** This tab asks for a deposit, or waits for one. */
let isBringing = false;
/** A deposit is on its way, from this tab or any other, or from "Your money". Until it is here nobody is asked for one. */
const isComing = () => isBringing || !!trader?.isComing || !!purse?.coming();
/** The head of what is said of it, which goes once it is here. */
const DEPOSITING = "Depositing";
const sayComing = () => say(DEPOSITING, "Your deposit isn't here yet. Press again once it is.");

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
        try {
          await given.bring(...how);
        } finally {
          arriving = false;
        }
        await look();
      },
    };
  },
  network: async () => (await session).status.network,
  button: $("account"),
  keeps: "Your money and your offers are kept by this browser. Cancel the offers and withdraw before you clear its data.",
  stays: () => {
    const parts = [
      mine.length ? (mine.length > 1 ? `${mine.length} open offers` : "an open offer") : "",
      trader?.isComing ? "a deposit on its way" : "",
    ].filter(Boolean);
    return parts.length ? parts.join(", ").replace(/, ([^,]*)$/, " and $1") : undefined;
  },
});

/** Whoever has not signed in trades with practice money, which only this page has. What is real stays in the variables above, so that
 * neither is ever taken for the other. */
const practice = new Practice();
const isPractising = () => !signIn.who;
/** What the button said when it was last drawn, which decides what a press on it does. */
let saysPractice = isPractising();
/** Somebody has just signed in, and what they have here isn't read yet. */
let isEntering = false;
/** What the page shows them to have. */
const own = () => (isPractising() ? { money: practice.money, offers: practice.offers as Offer[], ready: true } : { money, offers: staying(), ready });
/** Their offers that the real book has in it. */
const inBook = () => (isPractising() ? [] : mine);

const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);

/** Nothing has happened yet that is worth saying. */
let isIdle = true;
/** Says what happened, under the button, where it stays until something else does. An order without an answer yet keeps that place. */
function say(head: string, text: string, { detail = "", time = false } = {}) {
  if (placing) return false;
  isIdle = false;
  $("state").hidden = false;
  $("head").textContent = head;
  $("head").className = time ? "time" : "";
  $("notice").textContent = text;
  $("detail").textContent = detail;
  inView.show();
}

const inView = follower($("state"), "#send, #deposit, #more, #real, #holds button");

/** Shows an order as sent. The frames count its time. */
function sending(text: string) {
  isIdle = false;
  $("head").textContent = still.matches ? "Sent" : "0 ms";
  $("head").className = "time sent";
  $("notice").textContent = text;
  $("detail").textContent = "";
  $("state").hidden = false;
  inView.show();
}
const still = matchMedia("(prefers-reduced-motion: reduce)");

// The charts

let every: keyof typeof EVERY = "1m";
/** Candles by their length. Each price is counted into all of them, as single prices are not kept for long. */
const candles = new Map(Object.values(EVERY).map((length) => [length, [] as Candle[]]));
/** Lengths of which the candles from before this page were read, or are being read. */
const isRead = new Set<number>();
let reading = 0;
let read: ((every: number, many: number) => ReturnType<typeof earlier>) | undefined;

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
  const [wanted, from] = [EVERY[every], read];
  if (!from || isRead.has(wanted)) return;
  isRead.add(wanted);
  reading++;
  // The latest ones first, as all of them take some seconds. What fails is asked for again, until the page connects anew.
  for (let many = 16, pause = 1000; read === from; many = SHOWN) {
    const { candles: found, failed } = await from(wanted, many);
    if (read !== from) break;
    candles.set(wanted, joined(candles.get(wanted)!, found));
    showPrice();
    if (failed) {
      console.warn("Could not read all older prices, trying once more:", failed);
      await new Promise((done) => setTimeout(done, pause));
      pause = Math.min(2 * pause, 30_000);
    } else if (many === SHOWN) break;
  }
  reading--;
  chart.wake();
}
function showPrice() {
  const last = prices.at(-1);
  if (!last) return;
  for (const [length, those] of candles) candles.set(length, followed(those, prices, length).slice(-2 * SHOWN));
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
  const { offers } = own();
  chart.draw({ isPractice: isPractising(),
    candles: candles.get(EVERY[every])!, every: EVERY[every], isReading: reading > 0, label, offers, named: kind === "Limit" ? readPrice(typedPrice.value).value : undefined,
    trades: trades.filter((t) => t.side && t.at).map((t) => ({ ...t, buy: t.side === "bought" })),
  });
  depth.draw({ bids: withNew(bids, unread(), true), asks: withNew(asks, unread(), false), offers, label, amount: xlmOf });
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
/** What each market maker of a friend offers. */
let friends: Record<"asks" | "bids", Level[]>[] = [];
/** The accounts of the market makers that run our program: ours, and those that friends of ours run. */
const makers = { ours: "", friends: [] as string[] };
/** What friends.json said last. An operator writes it on the server, so it has a file of its own, and no mistake in it holds the page up. */
let listed = "[]";
let named: Promise<void> | undefined;
async function readFriends() {
  try {
    const text = await fetch("/friends.json", { cache: "no-store", signal: AbortSignal.timeout(5000) }).then((r) => r.text());
    if (text === listed) return;
    listed = text;
    const good = (JSON.parse(text) as unknown[]).map((one) => String(one).trim()).filter((one) => {
      try {
        return engineAddress(one);
      } catch (e) {
        console.warn("Passed over in friends.json:", e);
      }
    });
    makers.friends = [...new Set(good)].filter((one) => one !== makers.ours);
    if (trades.length) showTrades();
  } catch (e) {
    console.warn("Could not read friends.json:", e);
  } finally {
    // Only now, or an answer that comes late would bring an old list back.
    setTimeout(readFriends, 15_000);
  }
}
/** Offers of theirs to add to what the book says. */
const unread = () => (isPractising() ? practice.offers : mine);
function showBook() {
  const { offers } = own();
  const sides = { asks: rows(withNew(asks, unread(), false), offers, LADDER), bids: rows(withNew(bids, unread(), true), offers, LADDER) };
  const yours = isPractising() ? "your practice offer" : "yours";
  const most = Math.max(1, ...Object.values(sides).map((side) => side.at(-1)?.total ?? 0));
  for (const side of ["asks", "bids"] as const) {
    ladders[side].forEach((row, i) => {
      const level = sides[side][i];
      row.value = level ? String(level.price) : "";
      row.disabled = !level;
      const theirs = friends.map((one) => one[side]);
      const by = level && ours && isMakers(level, [...ours[side], ...theirs.flat()]) && programsAt([{ levels: [level], ours: ours[side], friends: theirs }]);
      row.className = level?.mine ? "mine" : by ? "ours" : "";
      const texts = level ? [priceOf(level.price), shortXlm(level.lots), shortXlm(level.total)] : ["", "", ""];
      texts.forEach((text, k) => {
        const cell = row.children[k]!;
        if (cell.textContent !== text) cell.textContent = text;
      });
      row.style.setProperty("--part", String(level ? level.total / most : 0));
      row.title = level?.mine ? `${xlmOf(level.mine)} XLM of it is ${yours}` : by ? `Offered by ${by}` : "";
      row.ariaLabel = level ? `${priceOf(level.price)}, ${xlmOf(level.lots)} XLM${level.mine ? `, ${xlmOf(level.mine)} of it ${yours}` : !by ? "" : by === "our market maker" ? ", our market maker's" : `, offered by ${by}`}. Use this price` : "Empty";
    });
  }
  const [bid, ask] = [bids[0]?.price, asks[0]?.price];
  put("middle", bid && ask ? priceOf((bid + ask) / 2) : "–");
  put("spread", bid && ask ? `Spread ${priceOf(ask - bid)}, ${(((ask - bid) * 200) / (ask + bid)).toFixed(2)}%` : isBookRead ? "One side has no offers" : "");
  if (ours) {
    const its = ours;
    // Of the real book, without what the visitor practises.
    const both = ([["asks", asks], ["bids", bids]] as const).map(([side, levels]) => ({ levels: levels.slice(0, LADDER), ours: its[side], friends: friends.map((one) => one[side]) }));
    const [share, by] = [shareOf(both), programsAt(both)];
    put("whose", share === undefined ? "Nobody has an offer in the book now." : !by ? "None of the best offers are our market maker's." : `Marked: ${by === "our market maker" ? "our market maker's program" : by}, ${share}% of the offers at the best ${LADDER} prices on each side.`);
    $("whose").classList.toggle("known", !!by);
  }
  depth.wake();
}

// The order form

let buy = true;
let kind: "Market" | "Limit" = "Market";
const typedPrice = $<HTMLInputElement>("price");
const typedAmount = $<HTMLInputElement>("amount");
const markSide = choices($("side"), ["Buy", "Sell"], "Buy", String, (one) => {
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
const has = () => {
  const { ready, money } = own();
  return ready ? { lots: Math.floor(Number(money.xlm) / LOT), dollars: Number(money.dollars) } : undefined;
};

const typed = (lots: number) => (lots / LOTS_PER_XLM).toFixed(lots % LOTS_PER_XLM ? 2 : 0);

/** A part of what they have, or before they have anything a few usual amounts. */
const parts = [[0.25, 10], [0.5, 100], [1, 500]].map(([part, xlm]) => {
  const button = Object.assign(document.createElement("button"), { type: "button" });
  button.onclick = () => {
    const own = has();
    const lots = own ? partOf(own, part!, buy, kind === "Limit" ? readPrice(typedPrice.value).value : undefined, asks, inBook()) : xlm! * LOTS_PER_XLM;
    typedAmount.value = typed(lots);
    showForm();
  };
  return { button, part: part!, xlm: xlm! };
});
$("parts").append(...parts.map((p) => p.button));

/** What pressing Buy or Sell would trade now at the best prices. */
function quote(lots: number) {
  const found = meet(buy ? asks : bids, lots, inBook());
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
  const at = order && isLimit ? meet((buy ? asks : bids).filter((l) => (buy ? l.price <= order.price : l.price >= order.price)), order.lots, inBook()) : undefined;
  put("average", isLimit ? "Trades at once" : "Average price");
  put("averaged", !order ? "–" : at ? (at.lots ? `${xlmOf(at.lots)} XLM at ${priceOf(at.cost / at.lots)}` : "Nothing") : priceOf(cost / order.lots));
  put("worst", isLimit ? "Waits in the book" : "Worst price");
  put("limit", !order ? "–" : at ? `${xlmOf(order.lots - at.lots)} XLM` : priceOf(order.price));
  const asked = readAmount(typedAmount.value).value ?? 0;
  put("short", (wrong ?? shortOf(buy, asked, cost, own, isLimit ? asked : order!.lots)) || (isLimit ? farOf(buy, order!.price, (buy ? asks : bids)[0]?.price) : ""));
  put("send", order ? `${isPractising() ? `Practice: ${verb.toLowerCase()}` : verb} ${xlmOf(order.lots)} XLM${isLimit ? ` at ${priceOf(order.price)}` : ` for $${dollarsOf(cost)}`}` : isPractising() ? `Practice: ${verb.toLowerCase()}` : verb);
  saysPractice = isPractising();
  able($("send"), !!order && !isEntering && (!own || (buy ? own.dollars >= cost : own.lots >= order.lots)));
  // It only says that it's off, as a disabled one doesn't hear a press begin.
  if (isEntering) $<HTMLButtonElement>("send").disabled = false;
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
onlyCloses(typedPrice, typedAmount);
const saying = () => (isEntering ? "nothing yet" : saysPractice ? "practice" : "real");
/** What the button said when the press on it began: that may be what brought the page to the front, and with it the news of a sign-in. */
let began: ReturnType<typeof saying> | undefined;
$("send").onpointerdown = $("send").onkeydown = () => void (began = saying());
$("send").onclick = () => {
  const said = began ?? saying();
  began = undefined;
  // Practice never becomes a real order, nor the other way round.
  if (said !== (isPractising() ? "practice" : "real")) {
    if (saysPractice !== isPractising()) showSignedIn();
    return;
  }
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
/** When another offer last came to the place of one in the list. */
let shiftedAt = -Infinity;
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

/** Trades with practice money. Nothing of it goes to the session. */
function practise(order: NewOrder) {
  // A double click means one order, as for a real one.
  if (performance.now() - placedAt < 400) return;
  if (performance.now() - bookAt > BOOK_MS) return say("Practice", "The order book isn't up to date right now, so nothing was traded. Try again in a moment.");
  placedAt = performance.now();
  const done = practice.place(order, order.buy ? asks : bids);
  if (done === "too little") return say("Practice", `You don't have enough practice ${order.buy ? "TESTUSD" : "XLM"} for this. Choose less.`);
  if (done === "too many") return say("Practice", "You have 16 practice offers open. Cancel one first.");
  play(done.lots ? (order.buy ? "bought" : "sold") : "placed");
  const parts = [
    done.gaveWay ? "Your own practice offer was in the way, so it was taken back." : "",
    done.lots ? `${order.buy ? "Bought" : "Sold"} ${xlmOf(done.lots)} XLM for ${dollarsOf(done.cost)} TESTUSD.` : "",
    done.open ? `${done.lots ? "The other" : "Your offer of"} ${xlmOf(done.open)} XLM waits at ${priceOf(order.price)}.` : "",
  ];
  say("Practice", parts.filter(Boolean).join(" "), { detail: "Nothing was sent, so the real book hasn't changed." });
  drawMine();
}

/** Shows what the real book, or a real trade, did to the practice offers. */
function showPractised(traded: ReturnType<Practice["look"]>) {
  for (const { buy, lots, price } of traded) {
    play("taken");
    say("Practice", `The market came to your offer: ${buy ? "bought" : "sold"} ${xlmOf(lots)} XLM at ${priceOf(price)}.`);
  }
}

/** Has them sign in, which brings their first test money. The order in the form is there again after that. */
$("real").onclick = async () => {
  const { order } = draft();
  try {
    await signIn.need(order && JSON.stringify(order));
    await look();
  } catch (e) {
    if (!(e instanceof NotSignedIn)) say("No answer", "The exchange isn't answering. Try again in a moment.");
    return;
  }
  // The dialog gives the focus back to this button, which is gone.
  if (document.activeElement === document.body) $("send").focus({ preventScroll: true });
  await supply(signIn.moneyAgain);
};

/** Places an order for whoever is ready to trade. Whoever has signed in and has nothing gets test money first, and then presses again. */
async function press(order: NewOrder, cost?: number) {
  if (isPractising()) return practise(order);
  try {
    if (!ready && (!isLooked || !isComing())) await look();
  } catch (e) {
    if (!(e instanceof NotSignedIn)) say("No answer", "The exchange isn't answering, so nothing was sent. Try again in a moment.");
    return;
  }
  if (ready) return place(order, cost);
  await supply(signIn.moneyAgain);
}

const sayReady = () => say("Ready to trade", buy && !money.dollars && !mine.some((o) => o.buy) ? "You have no TESTUSD yet. Sell some XLM to get it." : $("send").ariaDisabled === "true" ? "The exchange can take what you trade now." : `Press ${buy ? "Buy" : "Sell"} to send your order.`);

/** Has them get test money if they have none to trade with. */
async function supply(money: typeof signIn.money) {
  if (!ready && isComing()) return sayComing();
  // `finish` has said what it's at, and says when it's done.
  if (!ready && settingUp) return;
  if (!ready) {
    say("One moment", "Your test money is on its way.");
    try {
      await money((text) => say("One moment", `${text}.`));
      await look();
    } catch (e) {
      console.warn(e);
      return say("Not finished", whyNot(e));
    }
  }
  if (ready) return sayReady();
  // Whoever had their first money gets more only by a press here.
  if (!settingUp) say("Not sent", `Press again if you still want it. If you have no test XLM left, you get ${START.toLocaleString("en")} first.`);
}

/** Puts back into the form what was pressed before the page started over for whoever signed in. */
async function pressedBefore() {
  const text = signIn.wanted();
  if (text === undefined) return;
  inView.begin();
  const order: NewOrder = JSON.parse(text);
  buy = order.buy;
  markSide(buy ? "Buy" : "Sell");
  typedAmount.value = typed(order.lots);
  if (order.rest) name(order.price);
  showForm();
  try {
    // They may be watching their first money come, or close that.
    await signIn.need();
    await look();
  } catch {
    return;
  }
  if (!settingUp) await supply(signIn.money);
}

/** `cost` is what the order trades for at the prices on screen. */
async function place(order: NewOrder, cost = order.price * order.lots) {
  // A double click means one order, and so does a second click while the first has no answer.
  const since = performance.now() - placedAt;
  if (placing || since < 400) {
    early.order = true;
    return sayEarly("order");
  }
  early.order = false;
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
    guess.end();
    sayEarly("order");
    // What came meanwhile had no room to be said, and leaves the order its own time.
    setTimeout(() => purse?.purse.tellEnds(), 5000);
  }
  showMine();
}

/** Whether a press sent nothing since the last order, or the last cancel, that was sent. */
const early = { order: false, cancel: false };
function sayEarly(what: keyof typeof early) {
  // An order on its way has the place to itself.
  if (!early[what] || (what === "cancel" && placing)) return;
  $("detail").textContent = `Next press not sent: wait 0.4 s${what === "order" ? " and for the answer" : ""}`;
  inView.show();
}

function why(e: unknown): [head: string, text: string] {
  if (e instanceof NotTaken) return ["Not sent", whyNot(e)];
  if (!refusal(e) && /Another session/.test(String(e))) return ["New session", whyNot(e)];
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

/** Whether this page has let the exchange take what is traded, which it does once by itself. */
let isFinished = false;

async function look() {
  const player = trader, { mark } = guess;
  if (!player || !signIn.who) {
    drawMine();
    return showCards();
  }
  const [xlm, dollars, allowed, orders] = await Promise.all([
    player.balance(), player.dollars(), player.mayTrade(), player.orders(),
  ]);
  // Whoever made the guess reads again.
  if (guess.isOld(mark)) return;
  isEntering = false;
  money = { xlm, dollars };
  const side = (buy: boolean) => (o: { id: bigint; price: bigint; lots: bigint }) => ({
    id: o.id, buy, price: Number(o.price), lots: Number(o.lots),
  });
  const now: Offer[] = [...orders.asks.map(side(false)).reverse(), ...orders.bids.map(side(true))];
  // The same list stays, or a press on one of its buttons could be lost.
  const text = (offers: Offer[]) => offers.map((o) => `${o.id} ${o.lots} ${!!o.leaves}`).join();
  if (text(now) !== text(mine)) mine = now;
  const isHere = xlm > 0n || dollars > 0n || mine.length > 0;
  ready = !settingUp && allowed >= BigInt(START) * TOKEN && isHere;
  drawMine();
  isLooked = true;
  if (!ready && !isFinished && !arriving && isHere) void finish();
  if (player.isComing) void bring();
  showCards();
}

const showMine = keeping(async () => {
  if (signIn.who) await trader?.turn();
  await look();
});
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
  // Without XLM they can still buy some, but may rather bring more.
  $("bring").hidden = !who || !isLooked || arriving || settingUp || isComing() || !(ready || trader?.wasHere) || money.xlm >= TOKEN || mine.length > 0;
  $("purse").hidden = !!who && !isLooked;
  $("holds").hidden = !own().ready;
  $("practising").hidden = !!who;
  document.body.dataset.money = who ? "real" : "practice";
  put("opening", who ? "Your open offers" : "Your practice offers");
  put("holding", who ? "Your money" : "Your practice money");
  const isWaiting = isIdle && !!who && !isLooked;
  if (isWaiting) say("One moment", "Looking up what you have here.");
  isIdle ||= isWaiting;
  $("state").hidden = isIdle && !isWaiting;
  const held = document.activeElement;
  if (held?.closest("[hidden]")) $($("bring").hidden ? "send" : "deposit").focus({ preventScroll: true });
  if (!who || $("bring").hidden) return;
  $("from").textContent = brief(who.address);
  $("signs").textContent = `${who.how === "wallet" ? "Your wallet" : "Your device"} asks you to approve exactly this, once.`;
  action = `Deposit ${START.toLocaleString("en")} test XLM`;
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
    able(button, true);
  })());
}

/** Shows a balance, and which way it went. */
function amountIn(id: string, amount: bigint) {
  const [box, text] = [$(id), count(units(amount), 2)];
  const [was, now] = [box.textContent!, text].map((t) => Number(t.replace(/[^\d.]/g, "")));
  if (box.textContent === text) return;
  box.textContent = text;
  if (own().ready) box.animate([{ color: `var(--${now! > was! ? "own" : "soft"})` }, { color: "inherit" }], { duration: 700 });
}

/** What the player has in all at the price now, in the dollar's smallest unit. */
const all = () => {
  const { money, offers } = own();
  return worth({ lots: Number(money.xlm) / LOT, dollars: Number(money.dollars) }, offers, prices.at(-1)?.price ?? NaN);
};
function showWorth() {
  const now = all();
  put("all", Number.isFinite(now) ? `$${dollarsOf(now)}` : "–");
}

/** The offers on the page. */
let drawn: Offer[] | undefined;
/** Shows what they have and offer. */
function drawMine() {
  showWorth();
  const { xlm, dollars } = own().money, list = unread(), isPractice = isPractising();
  amountIn("xlm", xlm);
  amountIn("dollars", dollars);
  if (list === drawn) return showNow();
  if (drawn?.some((o, i) => list[i] && list[i].id !== o.id)) shiftedAt = performance.now();
  drawn = list;
  $("open").hidden = !list.length;
  const held = [...$("offers").children].find((item) => item.contains(document.activeElement))?.id;
  $("offers").replaceChildren(...list.map((order) => {
    const item = Object.assign(document.createElement("li"), { id: `offer-${order.id}` });
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    cancel.ariaLabel = `Cancel ${order.buy ? "buying" : "selling"} ${xlmOf(order.lots)} XLM at ${priceOf(order.price)}`;
    // One that is on its way has no number to cancel it by.
    cancel.disabled = !isPractice && (order.id < 0n || !!order.leaves);
    if (order.leaves) item.className = "leaves";
    cancel.onclick = async () => {
      // The next offer moves up once one is gone, and the second half of a double click, or a press meant for that one, would land on it.
      const isEarly = performance.now() - Math.max(cancelledAt, shiftedAt) < 400;
      // As it was when this button was made.
      if (isPractice) {
        if (isEarly) return;
        cancelledAt = performance.now();
        // It may have traded since the list was drawn, and the page has said that then.
        if (!practice.cancel(order.id)) return drawMine();
        play("cancelled");
        say("Practice", `Cancelled: ${order.buy ? "buy" : "sell"} ${xlmOf(order.lots)} XLM at ${priceOf(order.price)}. What it held is back.`);
        return drawMine();
      }
      early.cancel = isEarly;
      if (early.cancel) return sayEarly("cancel");
      const from = (cancelledAt = performance.now());
      play("cancelled");
      const leaving = { ...order, leaves: true };
      mine = mine.map((o) => (o === order ? leaving : o));
      const back = order.buy ? moved(0, order.lots * order.price) : moved(order.lots, 0);
      guess.begin();
      await trader!.cancel(order.id).then(() => say(`${Math.round(performance.now() - from)} ms`, `Cancelled: ${order.buy ? "buy" : "sell"} ${xlmOf(order.lots)} XLM at ${priceOf(order.price)}. What it held is back.`, { time: true }), (e) => {
        console.warn(e);
        // One that worked is gone from the list, and the page stays, as the next press may be another cancel.
        inView.begin();
        say(...why(e));
        mine = mine.map((o) => (o === leaving ? order : o));
        back();
      });
      guess.end();
      sayEarly("cancel");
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

/** The market makers with our program that were in these trades. */
function programsIn(some: Seen[]) {
  const isIn = (account: string) => some.some((t) => t.offered === account || t.took === account);
  return programs(isIn(makers.ours), makers.friends.filter(isIn).length);
}

function showTrades() {
  const isProgram = (account: string) => account === makers.ours || makers.friends.includes(account);
  const today = new Date().toDateString();
  $("trades").replaceChildren(...trades.slice(-LISTED).reverse().map((t) => {
    const item = document.createElement("li");
    if (t.side) item.className = "mine";
    // Their own trades from their own side, which is the other one when somebody took their offer.
    const bought = t.side ? t.side === "bought" : t.buy;
    const when = !t.at ? "" : new Date(t.at).toDateString() === today ? clock(t.at, true) : new Date(t.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    // Of two, the one who took the other's offer, unless that is such a program and the other isn't.
    const who = isProgram(t.took) ? t.offered : t.took;
    item.append(span(when), word(bought ? "buy" : "sell"), isProgram(who) ? span("Market maker", "maker") : nameTag(who), span(priceOf(t.price), bought ? "buy" : "sell"), span(shortXlm(t.lots)));
    item.title = `${t.side ? `You ${t.side}` : !programsIn([t]) ? "Between two traders" : `${isProgram(who) ? "Between" : "With"} ${programsIn([t])}`}: ${xlmOf(t.lots)} XLM${t.at ? `, ${new Date(t.at).toLocaleString("en-GB")}` : ""}`;
    return item;
  }));
  const [all, ours] = [trades.length, trades.filter((t) => programsIn([t])).length];
  const by = programsIn(trades) ?? "our market maker";
  const last = all === 1 ? "this trade" : `the last ${all} trades`;
  const those = !ours || all === 1 ? last : ours < all ? `${ours} of ${last}` : all === 2 ? "both trades" : `all of ${last}`;
  $("share").textContent = all
    ? `${by[0]!.toUpperCase()}${by.slice(1)}${by.includes(",") ? "," : ""} took ${ours ? "" : "no "}part in ${those}.`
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

function explorer(flyby: Flyby, page: string) {
  if (onTestnet(flyby)) return page;
}

/** Lets the exchange take what they trade, if the page closed before that. */
async function finish() {
  const { who } = signIn, player = trader;
  if (settingUp || !who || !player) return;
  settingUp = isFinished = true;
  say("One moment", "Letting the exchange take what you trade.");
  await patient(() => player.finish(who), (text) => say("One moment", `${text}.`)).catch((e) => {
    console.error(e);
    // They have no XLM here, and nobody asked for any. Or their passkey has to confirm it, which it does with their next press.
    if (e instanceof WalletError || e instanceof TooLittle || e instanceof Unproven) isIdle = true;
    else say("Not finished", whyNot(e));
  });
  settingUp = false;
  await look().catch(() => void showMine());
  if (ready) sayReady();
}

/** The line of each deposit, as one that is slow to arrive is gone on with several times. */
const deposits = new Map<string, Node>();
/** Brings more from Stellar, and lets them trade meanwhile. If a deposit is on its way, from this tab or any other, it goes on
 * with that one and asks for nothing. */
async function bring() {
  const { who } = signIn, player = trader;
  if (isBringing || !who || !player) return;
  const isNew = !player.isComing;
  if (isNew && isComing()) {
    sayComing();
    return showCards();
  }
  isBringing = true;
  /** Not over what they did meanwhile. */
  const go = (head: string, text: string) => {
    if (isIdle || $("head").textContent === DEPOSITING) say(head, text);
  };
  isIdle ||= isNew;
  const sum = `${START.toLocaleString("en")} test XLM`;
  go(DEPOSITING, `${sum} from your account on Stellar.`);
  showCards();
  const flyby = await session;
  const { network, tokens } = flyby.status;
  let line: Node | undefined;
  try {
    const isMine = await player.bring(who, {
      prepare: isNew ? async () => void (await payable(network, who, tokens[0]!.stellar, (text) => go(DEPOSITING, `${text}.`))) : undefined,
      proves: () => go(DEPOSITING, `${CONFIRM}.`),
      asks: () => go(DEPOSITING, `Approve ${sum} ${who.how === "wallet" ? "in your wallet" : "with your passkey"}.`),
      waits: () => go(DEPOSITING, "Your other tab is at it. If it asks you to approve, do that there."),
      sent: (hash) => {
        line = deposits.get(hash) ?? log(`Deposited ${START} XLM on Stellar`, explorer(flyby, txPage(hash)));
        deposits.set(hash, line);
        go(DEPOSITING, "Stellar has it. It's in your balance in a few seconds.");
        showCards();
      },
    });
    if (line) line.textContent = `Deposited ${START} XLM from Stellar`;
    // What was asked before is too old.
    guess.begin();
    guess.end();
    await look().catch(() => void showMine());
    if (isMine) go("Deposited", `${START.toLocaleString("en")} XLM is here.`);
  } catch (e) {
    console.warn(e);
    // One that is still kept may come, and the next look goes on with it.
    if (!player.isComing) go("Not finished", whyNot(e));
  }
  isBringing = false;
  // Another tab saw it through.
  if (!player.isComing && $("head").textContent === DEPOSITING) isIdle = true;
  showCards();
}
// The account counts as ready for a minute, and they may have looked at the market for longer.
$("deposit").onpointerenter = $("deposit").onfocus = () => {
  if (isPrepared && signIn.who?.how === "passkey") signIn.who.signer().catch(console.warn);
};
$("deposit").onclick = () => {
  if ($("deposit").ariaDisabled !== "true") void bring();
};
// The keyboard scrolls the list, which has no bar to scroll it back.
$("trades").addEventListener("focusout", (e) => {
  if (!$("trades").contains(e.relatedTarget as Node | null)) $("trades").scrollTop = 0;
});
/** Shows at once whose money it is now. The button waits until that is read. */
function showSignedIn() {
  isEntering = !isPractising();
  // What was said of practice orders isn't about the real ones.
  isIdle ||= $("head").textContent === "Practice";
  showCards();
  drawMine();
  void showMine();
}
signIn.onChange(showSignedIn);
// Another tab may have brought or taken money.
addEventListener("storage", (e) => {
  if (/^exchange-(more|in)-/.test(e.key ?? "")) void showMine();
});
for (const seen of ["visibilitychange", "focus"]) {
  addEventListener(seen, () => {
    if (!document.hidden) void showMine();
  });
}
if (isPractising()) drawMine();
showCards();

// What Stellar has of the market

let kept: Kept | undefined;
let isKeptSilent = false;
/** What the line under the market was drawn for. Drawn again, it would take the keyboard off its links. */
let keptFor = "";
let keptAt: { tx?: (hash: string) => string | undefined; home?: string } = {};

/** Reads it from Stellar now, and again while the page is looked at: it changes once a minute at most. */
async function followKept(flyby: Flyby, home: string) {
  $("keeping").hidden = false;
  keptAt = { tx: (hash) => explorer(flyby, txPage(hash)), home: explorer(flyby, pageOf(home)) };
  for (;;) {
    if (!document.hidden) {
      await readKept(flyby, home, kept).then((now) => {
        kept = now;
        isKeptSilent = false;
      }, (e) => {
        console.warn("Could not read Stellar:", e);
        isKeptSilent = true;
      });
      showKept();
    }
    await new Promise<unknown>((done) => (document.hidden ? addEventListener("visibilitychange", done, { once: true }) : setTimeout(done, 20_000)));
  }
}

function showKept() {
  const market = kept?.market;
  $("stored").hidden = !market;
  if (market) $("stored").querySelectorAll("dd").forEach((cell, i) => (cell.textContent = rowsOf(market)[i]!));
  const now = `${!!market} ${kept?.commit?.tx} ${isKeptSilent && !market}`;
  if (now === keptFor) return showSaved();
  keptFor = now;
  const link = (text: string, href?: string) => (href ? Object.assign(document.createElement("a"), { href, target: "_blank", textContent: text }) : text);
  $("saved").replaceChildren(...(market
    ? ["Saved ", link("", kept!.commit && keptAt.tx?.(kept!.commit.tx)), " in the market's ", link("contract", keptAt.home), ", for other contracts to read. Read ", ""]
    : [isKeptSilent ? "Stellar isn't answering. This page asks again." : "Nothing is saved yet. A save comes about a minute after a trade."]));
  showSaved();
}

/** How long ago the last save and the last read were, which goes on by itself. */
function showSaved() {
  const market = kept?.market;
  const parts = $("saved").childNodes;
  if (!market) return;
  const texts = { 1: agoOf(engineNow() / 1000 - Number(market.at)), 5: `${agoOf((Date.now() - kept!.at) / 1000)} at ledger ${kept!.ledger}.` };
  for (const [i, text] of Object.entries(texts)) if (parts[+i] && parts[+i]!.textContent !== text) parts[+i]!.textContent = text;
}

async function open() {
  const market = await fetch("/market.json", { cache: "no-store" }).then((r) => r.json() as Promise<{ hub: string; operator: number; app: string; maker: string; home?: string }>);
  startOver("/market.json", market.app);
  makers.ours = market.maker;
  named ??= readFriends();
  // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
  const flyby = await openFlyby(GATEWAY, { expect: market });
  opened(flyby);
  const { client, status } = flyby;
  const app = engineAddress(market.app);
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
      offered: toBase58(event.topics.maker), took: toBase58(event.topics.taker),
      side: bought === undefined ? undefined : bought ? "bought" : "sold",
      taken: offered === me,
    };
  };

  const readBook = keeping(async () => {
    await flyby.turn();
    const [{ value }, its, ...theirs] = await Promise.all([
      Exchange.v0_1.depth.view({ client, address: app, args: undefined }),
      ...[market.maker, ...makers.friends].map((one) => Exchange.v0_1.orders.view({ client, address: app, args: { owner: engineAddress(one) } })),
    ]);
    const side = (levels: { price: bigint; lots: bigint }[]) => levels.map((l) => ({ price: Number(l.price), lots: Number(l.lots) }));
    [bids, asks] = [side(value.bids), side(value.asks)];
    // Those whose time is over are still in there, but nobody can take them.
    const lasting = (orders: { price: bigint; lots: bigint; until: bigint }[]) => side(orders.filter((o) => !o.until || Number(o.until) * 1000 > engineNow()));
    [ours, ...friends] = [its!, ...theirs].map((one) => ({ bids: lasting(one.value.bids), asks: lasting(one.value.asks) }));
    isBookRead = true;
    bookAt = performance.now();
    if (isPractising()) showPractised(practice.look(bids, asks));
    if (isPractising()) drawMine();
    else showNow();
  }, 80);

  const point = (e: Parameters<typeof PriceEvent.decode>[0], block: number) => {
    const quote = PriceEvent.decode(e);
    return quote ? { at: Number(quote.fields.at / 1_000_000n), price: fromFeed(Number(quote.fields.price)), block } : undefined;
  };

  const page = async (start: { kind: "atEnd" } | { kind: "atHeight"; blockHeight: bigint }, most = 200) => {
    const { events } = await client.getEvents({ filters: [PriceEvent.filter({ addresses: [feed] })], limit: most, start: { order: "descending", anchor: start } });
    return events.flatMap(({ event, blockHeight }) => point(event, Number(blockHeight)) ?? []);
  };
  const range = keptRanges(async (second, seconds) => {
    const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(second), seconds: BigInt(seconds) } });
    return value ? { low: fromFeed(Number(value.low)), high: fromFeed(Number(value.high)) } : undefined;
  }, engineNow);

  async function connected() {
    void readBook();
    void showMine();
    // Enough for a price at once. The rest takes some seconds.
    const latest = (await page({ kind: "atEnd" })).reverse();
    if (!prices.length) prices.push(...latest);
    if (latest.length) ahead = Math.max(ahead, latest.at(-1)!.at - Date.now());
    const find = finder((block) => page(block < Infinity ? { kind: "atHeight", blockHeight: BigInt(block) } : { kind: "atEnd" }, 80), latest);
    read = async (every, many) => (every > 5000 ? earlier({ find, range }, every, many, engineNow()) : { candles: [] });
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
    // Or a friend's market maker would be called a trader first.
    await named;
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
          if (isPractising()) showPractised(practice.passed(trade));
          if (trade.side) player.changed(BigInt(e.block));
          own ||= !!trade.side;
          if (trade.taken) {
            play("taken");
            say("Offer taken", `You ${trade.side} ${xlmOf(trade.lots)} XLM at ${priceOf(trade.price)}.`);
          }
          continue;
        }
        const pushed = PushedOutEvent.decode(e);
        const change = BookEvent.decode(e) ?? pushed;
        if (!change) continue;
        book = true;
        if (change.topics.owner.join() !== me) continue;
        if (pushed) say("Offer pushed out", `The book was full, and your offer of ${xlmOf(Number(pushed.fields.lots))} XLM made way for a larger one. Its money is back.`);
        player.changed(BigInt(e.block));
        own = true;
      }
      if (book || traded) void readBook();
      if (own) void showMine();
      if (traded) showTrades();
      if (priced) showPrice();
    },
  });

  const moneyMoved = () => {
    // What was asked before is too old.
    guess.begin();
    guess.end();
    void showMine();
  };
  purse = startMoney({
    flyby, me: player, signIn, name: "exchange", coins: ["XLM", "TESTUSD"], comes: () => (player.isComing ? BigInt(START) * TOKEN : 0n), changed: moneyMoved, say: (text) => say("Your money", text),
    inPlay: () => {
      const [asks, bids] = [mine.filter(({ buy }) => !buy), mine.filter(({ buy }) => buy)];
      const sums = [
        asks.length ? `${xlmOf(asks.reduce((sum, { lots }) => sum + lots, 0))} XLM` : "",
        bids.length ? `${dollarsOf(bids.reduce((sum, { lots, price }) => sum + lots * price, 0))} TESTUSD` : "",
      ].filter(Boolean);
      return sums.length ? `${sums.join(" and ")} more is in open offers. Cancel them to withdraw it.` : "";
    },
  });
  for (const id of ["more", "ways"]) $(id).onclick = () => void purse!.open();
  void pressedBefore();
  if (market.home) void followKept(flyby, market.home);
  setInterval(() => {
    showChain();
    showSaved();
    if (!document.hidden) showWorth();
    const quiet = !document.hidden && prices.length > 0 && engineNow() - prices.at(-1)!.at > 6000;
    const text = quiet ? `The price has stopped. ${isPractising() ? "This page" : "Your offers stay in the book, and this page"} goes on once it's back.` : prices.length ? "" : "Opening the order book";
    if ($("closed").textContent !== text) $("closed").textContent = text;
    // An offer whose time is over leaves without an event.
    if (!document.hidden) void readBook();
  }, 1000);
  // Money comes and goes without an event here, and in other windows too.
  setInterval(() => {
    if (!document.hidden) void showMine();
  }, 4000);
}

showForm();
let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  $("closed").textContent = noKey(failure, "trade") ?? silent(failure, "The session isn't answering");
  await new Promise((done) => setTimeout(done, 3000));
}
