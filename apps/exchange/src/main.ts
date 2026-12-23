import "@fontsource-variable/spline-sans";
import "@fontsource-variable/spline-sans-mono";
import "./style.css";
import { engineAddress, type Flyby, openFlyby, refusal, type StellarSigner, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import type { ContractAddress } from "@thruputchain/client";
import { TooLittle } from "../../account.ts";
import { clockGap } from "../../clock.ts";
import { whenMoved } from "../../moved.ts";
import { connect, WalletError } from "../../wallet.ts";
import { Chart, type Level, PAST, type Trade } from "./chart.ts";
import { Exchange, exchange } from "./exchange.ts";
import { FEED, fromFeed, LOT, LOTS_PER_XLM, toDollars } from "./market.ts";
import { type NewOrder, START, steps as setUp, Trader } from "./trader.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const AMOUNTS = [10, 100, 500];
/** How much worse than shown an immediate order may trade. */
const SLIP = 0.002;
const COUNTED = 200;
const WALLET_LOOK = {
  background: "#f4f6fc",
  "background-secondary": "#e4e9f5",
  "foreground-strong": "#12163a",
  foreground: "#12163a",
  "foreground-secondary": "#555b80",
  primary: "#12163a",
  "primary-foreground": "#f4f6fc",
  border: "#12163a",
  "border-radius": "0",
  "font-family": '"Spline Sans Variable", sans-serif',
};

interface Seen extends Trade {
  id: string;
  block: number;
  ours: boolean;
  /** The player's own side of it, if they were in it. */
  side?: "bought" | "sold";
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
let mine: { id: bigint; buy: boolean; price: number; lots: number }[] = [];
let amount = AMOUNTS[1]!;
let ahead = Number.NEGATIVE_INFINITY;
let trader: Trader | undefined;
let money = { xlm: 0n, dollars: 0n };
let ready = false;
let settingUp = false;
let noticeTimer = 0;

const engineNow = () => Date.now() + (Number.isFinite(ahead) ? ahead : 0);
const lots = () => amount * LOTS_PER_XLM;

function notice(text: string) {
  $("notice").textContent = text;
  $("notice").classList.add("on");
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => $("notice").classList.remove("on"), Math.max(2500, text.length * 60));
}

const offer = (price: number) => {
  const buy = price < prices.at(-1)!.price;
  return { buy, text: `${buy ? "Buy" : "Sell"} ${amount} at ${label(price)}` };
};

const chart = new Chart($<HTMLCanvasElement>("chart"), (price) => {
  if (ready) void place({ buy: offer(price).buy, price, lots: lots(), rest: true });
});
$("chart").addEventListener("keydown", (e) => {
  if (/^(Arrow|Page)/.test(e.key) && chart.aimed !== undefined) $("said").textContent = offer(chart.aimed).text;
});
requestAnimationFrame(function frame() {
  const now = engineNow();
  while (prices.length > 1 && prices[1]!.at < now - PAST) prices.shift();
  const shown = trades.filter((t) => t.at > now - PAST);
  chart.draw({ now, prices, trades: shown, bids, asks, mine, offer: ready ? offer : undefined, label, amount: xlmOf });
  requestAnimationFrame(frame);
});

for (const choice of AMOUNTS) {
  const button = document.createElement("button");
  button.type = "button";
  button.role = "radio";
  button.textContent = `${choice} XLM`;
  button.ariaChecked = String(choice === amount);
  button.onclick = () => {
    amount = choice;
    for (const b of $("amounts").children) b.ariaChecked = String(b === button);
    showNow();
  };
  $("amounts").append(button);
}

/** What an order for `wanted` lots would trade now, and the worst price it meets. */
function meet(levels: Level[], wanted: number) {
  let [left, cost, worst] = [wanted, 0, 0];
  for (const level of levels) {
    if (!left) break;
    const take = Math.min(left, level.lots);
    left -= take;
    cost += take * level.price;
    worst = level.price;
  }
  return { lots: wanted - left, cost, worst };
}

function showNow() {
  for (const [id, levels] of [["buy", asks], ["sell", bids]] as const) {
    const found = meet(levels, lots());
    const button = $<HTMLButtonElement>(id);
    button.disabled = !ready || !found.lots;
    button.querySelector("span")!.textContent = found.lots
      ? `${xlmOf(found.lots)} XLM for $${count(found.cost / Number(TOKEN), 2)}`
      : "nobody offers any";
  }
}

for (const [id, buy] of [["buy", true], ["sell", false]] as const) {
  $(id).onclick = () => {
    const { lots: found, worst } = meet(buy ? asks : bids, lots());
    if (!worst) return;
    const price = buy ? Math.ceil(worst * (1 + SLIP)) : Math.floor(worst * (1 - SLIP));
    void place({ buy, price, lots: found, rest: false });
  };
}

let placedAt = -Infinity;

async function place(order: NewOrder) {
  // A double click means one order.
  if (performance.now() - placedAt < 400) return;
  const short = order.buy
    ? money.dollars < BigInt(order.price) * BigInt(order.lots)
    : money.xlm < BigInt(order.lots) * BigInt(LOT);
  if (short) return notice(`You have too little ${order.buy ? "TESTUSD" : "XLM"} for that`);
  const from = (placedAt = performance.now());
  try {
    const done = await trader!.place(order);
    $("speed").textContent = `Last order confirmed in ${Math.round(performance.now() - from)} ms`;
    const traded = Number(done.traded);
    if (traded) {
      const dollars = count(units(done.quote), 2);
      const rest = done.open ? ` The other ${xlmOf(Number(done.open))} XLM is on offer.` : "";
      notice(`${order.buy ? "Bought" : "Sold"} ${xlmOf(traded)} XLM for ${dollars} TESTUSD.${rest}`);
    } else if (done.open) $("said").textContent = `${order.buy ? "Buy" : "Sell"} offer placed at ${label(order.price)}.`;
    else notice(order.rest ? "The book is full of better offers. Try closer to the price." : "The price moved first. Nothing was traded.");
  } catch (e) {
    console.warn(e);
    notice(why(e));
  }
  showMine();
}

function why(e: unknown) {
  if (!refusal(e)) return "No answer to that. If it landed, it will show here.";
  const text = e instanceof Error ? e.message : "";
  if (text.includes("TooManyOrders")) return "You have 16 offers open. Cancel one first.";
  if (text.includes("NoOrder")) return "That offer was already gone.";
  return "That was refused. Your balance is untouched.";
}

const short = (account: string) => `${account.slice(0, 4)}…${account.slice(-4)}`;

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

/** The account the cash-out button names. */
let cashTo = "";

const showMine = keeping(async () => {
  const player = trader!;
  const [xlm, dollars, allowed, orders] = await Promise.all([
    player.balance(), player.dollars(), player.mayTrade(), player.orders(),
  ]);
  money = { xlm, dollars };
  $("xlm").textContent = count(units(xlm), 2);
  $("dollars").textContent = count(units(dollars), 2);
  const side = (buy: boolean) => (o: { id: bigint; price: bigint; lots: bigint }) => ({
    id: o.id, buy, price: Number(o.price), lots: Number(o.lots),
  });
  mine = [...orders.asks.map(side(false)).reverse(), ...orders.bids.map(side(true))];
  ready = !settingUp && allowed >= BigInt(START) * TOKEN && (xlm > 0n || dollars > 0n || mine.length > 0);
  if (!settingUp) $("start").hidden = ready;
  $("have").hidden = !ready;
  $("cash").hidden = !ready || !xlm;
  cashTo = player.account;
  $("cash").textContent = player.chosen ? `Cash out XLM to ${short(cashTo)}` : "Cash out XLM";
  $("open").hidden = !mine.length;
  $("offers").replaceChildren(...mine.map((order) => {
    const item = document.createElement("li");
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    cancel.ariaLabel = `Cancel ${order.buy ? "buying" : "selling"} ${xlmOf(order.lots)} XLM at ${label(order.price)}`;
    cancel.onclick = async () => {
      cancel.disabled = true;
      await player.cancel(order.id).catch((e) => (console.warn(e), notice(why(e))));
      void showMine();
    };
    item.append(word(order.buy ? "buy" : "sell"), span(`${xlmOf(order.lots)} XLM`), span(label(order.price)), cancel);
    return item;
  }));
  showNow();
});

const span = (text: string, className = "") => Object.assign(document.createElement("span"), { textContent: text, className });
const word = (side: "buy" | "sell") => span(side === "buy" ? "Buy" : "Sell", side);

function showTrades() {
  $("trades").replaceChildren(...trades.slice(-12).reverse().map((t) => {
    const item = document.createElement("li");
    if (t.side) item.className = "mine";
    const who = t.side ? `you ${t.side}` : t.ours ? "market maker" : "two traders";
    item.append(word(t.buy ? "buy" : "sell"), span(`${xlmOf(t.lots)} XLM`), span(label(t.price)), span(who));
    return item;
  }));
  const ours = trades.filter((t) => t.ours).length;
  $("share").textContent = trades.length
    ? `Our own market maker was on one side of ${ours} of the last ${trades.length}.`
    : "No trades yet. Yours could be the first.";
}

function log(text: string, link?: string) {
  const item = document.createElement("li");
  const inner = link ? Object.assign(document.createElement("a"), { href: link, target: "_blank" }) : item;
  inner.textContent = text;
  if (inner !== item) item.append(inner);
  $("log").prepend(item);
  while ($("log").children.length > 2) $("log").lastChild!.remove();
}

const onTestnet = ({ status }: Flyby) => status.network.passphrase.startsWith("Test");

function explorer(flyby: Flyby, kind: string, id: string) {
  if (onTestnet(flyby)) return `https://stellar.expert/explorer/testnet/${kind}/${id}`;
}

async function begin(flyby: Flyby, choose?: () => Promise<StellarSigner>) {
  const buttons = [$<HTMLButtonElement>("play"), $<HTMLButtonElement>("connect")];
  const steps = $("steps");
  for (const button of buttons) button.disabled = true;
  let wallet: StellarSigner | undefined;
  try {
    wallet = await choose?.();
  } catch (e) {
    console.warn(e);
    notice(e instanceof WalletError ? "No wallet connected." : "The wallet list did not load. Try again.");
    for (const button of buttons) button.disabled = false;
    return;
  }
  settingUp = true;
  steps.hidden = false;
  steps.replaceChildren(
    ...setUp(!!wallet).map((text) => Object.assign(document.createElement("li"), { textContent: text })),
  );
  try {
    await trader!.start(
      (step) => {
        [...steps.children].forEach((li, i) => {
          li.className = i < step ? "" : i === step ? "now" : "todo";
        });
      },
      (hash) => log(`Deposited ${START} XLM on Stellar`, explorer(flyby, "tx", hash)),
      wallet,
    );
    $("chart").focus();
  } catch (e) {
    console.error(e);
    notice(whyNot(e));
  } finally {
    settingUp = false;
    for (const button of buttons) button.disabled = false;
    steps.hidden = true;
    void showMine();
  }
}

function whyNot(e: unknown) {
  const text = String(e);
  if (e instanceof TooLittle) return `That account has too little test XLM for a deposit of ${START}. Add some, or trade with test money.`;
  if (e instanceof WalletError) return "Your wallet did not sign the deposit, so nothing was sent.";
  if (text.includes("did not sign this transaction")) {
    return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you chose.";
  }
  if (text.includes("OverCap")) return "This session holds all the XLM it may, so it cannot take your deposit.";
  return "Setting up did not finish. Press the button to try again.";
}

async function open() {
  const [flyby, market] = await Promise.all([
    openFlyby(GATEWAY),
    fetch("/market.json").then((r) => r.json() as Promise<{ app: string; maker: string }>),
  ]);
  const { client, status } = flyby;
  const app = engineAddress(market.app);
  const maker = engineAddress(market.maker).join();
  const feed = engineAddress(status.feeds.find((f) => f.name === FEED)!.engine);
  const { PriceEvent } = flyby_engine.v0_1;
  const { BookEvent, PushedOutEvent, TradeEvent } = exchange.v0_1;
  const player = new Trader(flyby, app);
  trader = player;
  const me = player.address.join();
  whenMoved("/market.json", () => location.reload(), market.app);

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
    };
  };

  /** The newest events of one kind, newest first, until `enough`. */
  async function past<T>(filter: ReturnType<typeof TradeEvent.filter>, read: (e: never, block: number) => T | undefined, enough: (seen: T[]) => boolean) {
    const seen: T[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 40; page++) {
      const answer: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor
          ? { filters: [filter], cursor }
          : { filters: [filter], start: { order: "descending", anchor: { kind: "atEnd" } } },
      );
      for (const { event, blockHeight } of answer.events) {
        const one = read(event as never, Number(blockHeight));
        if (one) seen.push(one);
      }
      cursor = answer.nextCursor;
      // A page can be empty and not the last.
      if (!cursor || (seen.length && enough(seen))) break;
    }
    return seen;
  }

  const showBook = keeping(async () => {
    const { value } = await Exchange.v0_1.depth.view({ client, address: app, args: undefined });
    const side = (levels: { price: bigint; lots: bigint }[]) => levels.map((l) => ({ price: Number(l.price), lots: Number(l.lots) }));
    [bids, asks] = [side(value.bids), side(value.asks)];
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
    const [points, seen] = await Promise.all([
      past(PriceEvent.filter({ addresses: [feed] }) as never, point, (p) => p.at(-1)!.at < p[0]!.at - PAST),
      past(TradeEvent.filter({ addresses: [app] }), (e, block) => readTrade(e, block, 0), (t) => t.length >= COUNTED),
    ]);
    const later = prices.filter((p) => p.block > (points[0]?.block ?? 0));
    prices.splice(0, prices.length, ...points.reverse(), ...later);
    if (!heard && points.length) ahead = Math.max(ahead, points.at(-1)!.at - Date.now());
    // An event says only its block, and the prices around it say when that was.
    let next = 0;
    const old = seen.slice(0, COUNTED).reverse();
    for (const trade of old) {
      while (next < points.length && points[next]!.block < trade.block) next++;
      if (next > 0 || points[0]?.block === trade.block) trade.at = (points[next] ?? points.at(-1)!).at;
    }
    const known = new Set(old.map((t) => t.id));
    // A trade from before that is no longer listed was undone by a restart.
    trades = [...old, ...trades.filter((t) => !before.has(t) && !known.has(t.id))].slice(-COUNTED);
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
          continue;
        }
        const trade = readTrade(e, block, engineNow());
        if (trade) {
          trades = [...trades, trade].slice(-COUNTED);
          traded = true;
          if (trade.side && !own) player.changed(BigInt(e.block));
          own ||= trade.mine;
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
    },
  });

  $("play").onclick = () => void begin(flyby);
  $<HTMLButtonElement>("play").disabled = false;
  $("connect").onclick = () => void begin(flyby, () => connect(WALLET_LOOK));
  $("connect").hidden = !onTestnet(flyby);
  $("cash").onclick = async () => {
    const button = $<HTMLButtonElement>("cash");
    button.disabled = true;
    try {
      const to = cashTo;
      const sent = await player.cashOut(to);
      log(`${count(units(sent), 2)} XLM on its way back to Stellar`, explorer(flyby, "account", to));
    } catch (e) {
      console.error(e);
      notice(
        refusal(e)
          ? "The cash-out was refused. Your balance is untouched."
          : "No answer to the cash-out. Your balance will show whether it went through.",
      );
    } finally {
      button.disabled = false;
      void showMine();
    }
  };
  $("closed").textContent = "";
  setInterval(() => {
    const quiet = !document.hidden && prices.length > 0 && engineNow() - prices.at(-1)!.at > 6000;
    const text = quiet ? "The price has stopped. Offers stay where they are." : "";
    if ($("closed").textContent !== text) $("closed").textContent = text;
  }, 1000);
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  $("closed").textContent = failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot trade. Allow site data and reload."
    : "The exchange is not running right now. Trying again.";
  await new Promise((done) => setTimeout(done, 3000));
}
