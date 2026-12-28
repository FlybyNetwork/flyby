import { engineAddress, TOKEN } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { countUp } from "../../arrival.ts";
import { $, buttons, whyNot } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { Told, typed, xlm } from "../../money.ts";
import { patient, together } from "../../patient.ts";
import { ended } from "../../send.ts";
import { NotSignedIn, type SignedIn, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { isWaiting, Owner, START } from "./owner.ts";
import { newest, type Payment, PRICE, Shop } from "./shop.ts";

const SHOWN = 8;
/** The most cells on the board. */
const CELLS = 240n;

/** What the player has, and the last budget they opened. Nothing while nobody is signed in. */
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<Owner["look"]>>;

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
  stays: () => [balance >= TOKEN ? `${xlm(balance)} XLM` : "", now && !now.over ? "the open budget" : ""].filter(Boolean).join(" and ") || undefined,
});
const { flyby, contracts } = await joined;
const app = engineAddress(contracts.app);
const me = new Owner(flyby, contracts);
const till = flyby.wallet(me.shopKey).account.address;
const shop = new Shop(flyby, contracts.app, till);
const feed = engineAddress(flyby.status.feeds[0]!.engine);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;

let earned = 0n;
/** What went into the budget, seen while it ran: once it is over, only what was spent is left of that. */
let put = 0n;
let price: bigint | undefined;
let running = false;
/** The loop that spends. One that was stopped may still be asleep when the next starts. */
let working: symbol | undefined;

/** Seconds until the program has to stop. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);

/** Its timer should have ended it by now. */
const late = () => left() < -5;

/** When "open" was last pressed by a person. A browser asks for a passkey only right after that. */
let pressedAt = -Infinity;
$("open").addEventListener("click", (e) => { if (e.isTrusted) pressedAt = performance.now(); });
/** Everything is ready, and waits for a press to ask for the passkey. */
let isAsking = false;
const isTooLate = ({ how }: SignedIn) => (isAsking = how === "passkey" && performance.now() - pressedAt > 2000);
const READY = "Ready. Press Approve, and your device asks for your passkey.";

/** What the contract refuses, in words. */
const REFUSED = {
  NotEnough: "The budget is spent. Add to it, or open the next one once it ends.",
  TooLate: "The budget's time is up. What's left goes back to you.",
  NotAllowed: "The first money has to come from the browser that opened the budget.",
  NotHere: "This budget is over. Open a new one.",
  TooFast: "The budget is at its limit. Wait a moment and try again.",
  NotOver: "The budget still runs. Try again in a few seconds.",
  BadAmount: "The budget can't take that amount. Try a smaller one.",
};

const { on, say, draw } = buttons(() => [
  ...(balance >= TOKEN ? ["out"] : []),
  ...(!now || now.over ? ["open"] : []),
  ...(ready && left() > 0 ? ["add"] : []),
  ...(running || (left() > 0 && now!.left >= PRICE) ? ["run"] : []),
  ...(left() > 0 ? ["end"] : []),
  ...(late() ? ["close"] : []),
], () => {
  const open = !!now && !now.over, secs = Math.max(0, left());
  $("balance").hidden = !signIn.who;
  countUp($("has"), balance, TOKEN, xlm);
  $("left").textContent = xlm(now?.left ?? 0n);
  $("spent").textContent = xlm(now?.spent ?? 0n);
  $("ends").textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const isEmpty = open && isWaiting(now!);
  $("until").textContent = isEmpty ? "Closes in" : "Ends in";
  $("state").textContent = !now?.over ? (isEmpty ? "Signed. Its time starts once you add the money. If none comes, it closes." : "") : `The last one is over and spent ${xlm(now.spent)} XLM. ${
    put > now.spent ? `The other ${xlm(put - now.spent)} XLM goes to your Stellar account.` : ""}`;
  // What was said of it while it ran is no longer so.
  if (now?.over && RUNNING.includes($("notice").textContent)) $("notice").textContent = "";
  $("run").textContent = running ? "Stop the program" : "Start the program";
  $("earned").textContent = xlm(earned);

  // Before there is a budget, the board shows the one they are filling in.
  const [amount, limit] = open ? [now!.left + now!.spent, now!.per_minute] : [plan("amount"), plan("limit")];
  const can = !open ? Number(amount < limit ? amount : limit) : secs ? allowed(now!) : 0;
  $("can").textContent = (can / Number(TOKEN)).toFixed(2);
  $("now").textContent = open ? `of ${xlm(limit)} XLM it can spend now` : "XLM it could spend at once";
  $("none").hidden = !!$("orders").childElementCount;
  board(amount, open ? now!.spent : 0n, can);

  // What makes no sense now is not there.
  for (const part of document.querySelectorAll<HTMLElement>(".plan")) part.hidden = open;
  for (const part of document.querySelectorAll<HTMLElement>(".live")) part.hidden = !open;
  $("out").hidden = balance < TOKEN;
  $("open").hidden = open;
  $("open").textContent = isAsking ? `Approve ${xlm(amount)} XLM, ${xlm(limit)} at once` : "Open the budget";
  $("add").hidden = $("end").hidden = !secs;
  $("close").hidden = !late();
}, REFUSED);

const [MORE, STOPPED] = ["The program has more to spend now.", "The program has stopped buying."];
const RUNNING = [MORE, STOPPED];
/** What they fill in before they press "open". */
const FIELDS = ["amount", "limit", "time"];
const value = (id: string) => $<HTMLInputElement>(id).value;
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
  if (!signIn.who) return { mine: 0n, approved: false, shops: 0n, found: undefined, stored: undefined };
  const place = me.place;
  const [mine, approved, shops, found, , quote] = await Promise.all([
    me.balance(),
    me.approved(),
    flyby.balance(engineAddress(flyby.status.tokens[0]!.engine), till),
    place && me.look(place.session),
    shop.look(SHOWN),
    // The stream only has what comes next, and prices may have stopped for now.
    price === undefined ? FlybyFeed.v0_1.quote.view({ client: flyby.client, address: feed, args: undefined }) : undefined,
  ]);
  return { mine, approved, shops, found, stored: quote?.value?.price };
}

function show({ mine, approved, shops, found, stored }: Awaited<ReturnType<typeof read>>) {
  price ??= stored;
  if (price !== undefined) for (const payment of shop.take()) receipt(payment, price);
  [balance, ready, earned, now] = [mine, approved && mine >= TOKEN, shops, found];
  if (now && !now.over) me.put = now.left + now.spent;
  put = me.put;
  draw();
}

function start(id: bigint) {
  running = true;
  $("pace").textContent = "";
  say("");
  work(id).catch((e) => { running = false; say(whyNot(e, REFUSED)); });
  return "";
}

/** Buys as fast as it is let, until it is stopped or its budget is done. */
async function work(id: bigint) {
  const mine = (working = Symbol());
  const { program } = me;
  // One that was stopped while it paid says nothing more.
  const pace = (text: string) => { if (running && working === mine) $("pace").textContent = text; };
  while (running && working === mine) {
    const order = BigInt(Date.now());
    try {
      await program.pay(id, till, PRICE, order);
      pace("Buying as fast as it can.");
    } catch (e) {
      if ((e as Error).message !== "TooFast") {
        pace(`The program stopped. ${whyNot(e, REFUSED)}`);
        running = false;
        break;
      }
      pace("It's at its limit and waits for more.");
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  await again();
}

/** The shop's answers, so that a page opened again shows the prices that were bought. */
const ANSWERS = `budget-answers-${toBase58(till)}`;
const answers: Record<string, string> = JSON.parse(localStorage.getItem(ANSWERS) ?? "{}");
/** The shop's answer to an order. */
function receipt({ budget, amount, order }: Payment, now: bigint) {
  const key = `${budget}/${order}`;
  const price = BigInt((answers[key] ??= String(now)));
  localStorage.setItem(ANSWERS, JSON.stringify(newest(answers, 2 * SHOWN)));
  const row = document.createElement("li");
  const dollars = (Number(price) / 1e8).toLocaleString("en", { style: "currency", currency: "USD" });
  row.append(...[`No. ${String(order % 100_000n).padStart(5, "0")}`, dollars, `${xlm(amount)} XLM`].map((text) => Object.assign(document.createElement("span"), { textContent: text })));
  $("orders").prepend(row);
  while ($("orders").children.length > SHOWN) $("orders").lastElementChild!.remove();
}

const RUNS = "You are in. A budget of yours is open already.";

const { network, tokens } = flyby.status;
const xlmOnStellar = tokens[0]!.stellar;
const confirm = ({ how }: SignedIn) => (how === "wallet" ? "approve it in your wallet." : "confirm it with your passkey.");

on("out", "Cashing out", async () => {
  await payable(network, await signIn.need(), xlmOnStellar, say);
  return cashOut(me, flyby, again);
});
on("open", "", async () => {
  const [amount, perMinute] = [typed(value("amount")), typed(value("limit"))];
  const time = Number(value("time"));
  if (perMinute < PRICE) throw new Told(`One purchase costs ${xlm(PRICE)} XLM, so allow at least that at once.`);
  if (!signIn.who) {
    // Before anything else: who does not sign in leaves nothing behind.
    try {
      await signIn.need(JSON.stringify(FIELDS.map(value)));
    } catch (e) {
      if (e instanceof NotSignedIn) return "";
      throw e;
    }
    await again();
    if (now && !now.over) return RUNS;
  }
  const who = await signIn.need();
  if (!ready) {
    say("Getting your test money");
    await signIn.moneyAgain(say);
    await again();
  }
  if (amount > balance) throw new Told(`You have ${xlm(balance)} XLM. Enter less, or cash out: your next budget then starts with ${START} again.`);
  // Side by side, as the device asks for a passkey only soon after the press.
  await together(say, (say) => payable(network, who, xlmOnStellar, say), (say) => patient(() => me.prepare(), say));
  if (isTooLate(who)) return READY;
  say(`Signing the limits on Stellar: ${confirm(who)}`);
  const id = await me.open(who, perMinute, time);
  say("Putting the money in");
  // Shown already if the money fails to go in: it waits for that, and a second one is not needed.
  await again();
  await me.fund(id, amount);
  await again();
  start(id);
  return "";
});
on("add", "Adding to the budget", async () => {
  const amount = typed(value("amount"));
  await me.fund(me.place!.session, amount);
  // What it changed is read while the next button works again.
  void again();
  return MORE;
});
on("run", "", async () => {
  if (!running) return start(me.place!.session);
  running = false;
  $("pace").textContent = "";
  return STOPPED;
});
on("close", "Taking back what's left", async () => {
  await me.close(me.place!.session);
  await again();
  say("");
  return "";
});
on("end", "Asking Stellar to end it", async () => {
  const { session } = me.place!;
  const who = await signIn.need();
  say(`Asking Stellar to end it: ${confirm(who)}`);
  await me.end(who);
  say("Stellar has your request. Waiting for the session to act on it");
  if (!(await ended(() => me.look(session)))) {
    return "Stellar has your request, but the session hasn't acted on it. Until it does, the program can go on spending within your limits.";
  }
  await again();
  say("");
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
        price = quote.fields.price;
        continue;
      }
      ours = true;
    }
    return ours;
  },
});

signIn.onChange(() => void again());
setInterval(draw, 250);
$("notice").textContent = "";
draw();

// The page started over for whoever signed in, so what they pressed is pressed again.
const wanted = signIn.wanted();
if (wanted !== undefined) {
  // They may be watching their first money come, or close that.
  const isIn = await signIn.need().then(again).then(() => true, () => false);
  FIELDS.forEach((id, i) => { $<HTMLInputElement>(id).value = JSON.parse(wanted)[i]; });
  if (now && !now.over) say(RUNS);
  else if (isIn) $("open").click();
}
