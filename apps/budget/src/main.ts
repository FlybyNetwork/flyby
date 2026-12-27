import { engineAddress, TOKEN } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { patient } from "../../patient.ts";
import { ended } from "../../send.ts";
import { NotSignedIn, type SignedIn, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { Owner } from "./owner.ts";
import { PRICE, Shop } from "./shop.ts";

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
  line: "You get 100 test XLM to hand out.",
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
let price: bigint | undefined;
let running = false;
/** The loop that spends. One that was stopped may still be asleep when the next starts. */
let working: symbol | undefined;
/** The test XLM to begin with, on their way. */
let coming: Promise<void> | undefined;
const money = () => (coming ??= patient(() => me.start(() => {}, () => {}), (text) => say(text)).finally(() => { coming = undefined; }));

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
  $("has").textContent = coming && !ready ? "–" : xlm(balance);
  $("left").textContent = xlm(now?.left ?? 0n);
  $("spent").textContent = xlm(now?.spent ?? 0n);
  $("ends").textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  $("state").textContent = now?.over ? `The last one spent ${xlm(now.spent)} XLM. What was left went back to you on Stellar.` : "";
  $("run").textContent = running ? "Stop the program" : "Start the program";
  $("earned").textContent = xlm(earned);

  // Before there is a budget, the board shows the one they are filling in.
  const [amount, limit] = open ? [now!.left + now!.spent, now!.per_minute] : [plan("amount"), plan("limit")];
  const can = !open ? Number(amount < limit ? amount : limit) : secs ? allowed(now!) : 0;
  $("can").textContent = (can / Number(TOKEN)).toFixed(2);
  $("now").textContent = open ? `of ${xlm(limit)} XLM it can spend now` : "XLM it could spend at once";
  board(amount, open ? now!.spent : 0n, can);

  // What makes no sense now is not there.
  for (const part of document.querySelectorAll<HTMLElement>(".plan")) part.hidden = open;
  for (const part of document.querySelectorAll<HTMLElement>(".live")) part.hidden = !open;
  $("out").hidden = balance < TOKEN;
  $("open").hidden = open;
  $("open").textContent = isAsking ? `Approve ${xlm(amount)} XLM, ${xlm(limit)} at once` : "Open the budget";
  $("add").hidden = $("end").hidden = !secs;
  $("close").hidden = !late();
});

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
  if (price !== undefined) for (const { amount, order } of shop.take()) receipt(amount, order, price);
  [balance, ready, earned, now] = [mine, approved && mine >= TOKEN, shops, found];
  if (!ready && !coming && (!now || now.over) && !$("notice").textContent) say("Opening it brings 100 test XLM, worth nothing");
  draw();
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
      const why = (e as Error).message;
      if (why !== "TooFast") {
        pace(`It stopped: ${{ NotEnough: "the budget is spent", TooLate: "its time is up", NotHere: "the budget is over" }[why] ?? why}.`);
        running = false;
        break;
      }
      pace("It reached its limit, and waits for more.");
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  await again();
}

/** The shop's answer to an order. */
function receipt(amount: bigint, order: bigint, price: bigint) {
  const row = document.createElement("li");
  const dollars = (Number(price) / 1e8).toLocaleString("en", { style: "currency", currency: "USD" });
  row.append(...[`No. ${order % 100_000n}`, dollars, `${xlm(amount)} XLM`].map((text) => Object.assign(document.createElement("span"), { textContent: text })));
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
  if (perMinute < PRICE) throw new Error(`One purchase costs ${xlm(PRICE)} XLM, so allow at least that`);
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
    say("Getting your test money. Stellar takes about 10 seconds.");
    await money();
    await again();
  }
  if (amount > balance) throw new Error(`That is more than the ${xlm(balance)} XLM you have. Cash out, and the next budget starts with 100 again`);
  await payable(network, who, xlmOnStellar, say);
  await patient(() => me.prepare(), say);
  if (isTooLate(who)) return READY;
  say(`Signing the limits on Stellar: ${confirm(who)}`);
  const id = await me.open(who, perMinute, Math.floor(clock.now() / 1000) + time);
  say("Putting the money in");
  await me.fund(id, amount);
  await again();
  return "The program can spend now, within your limits.";
});
on("add", "Adding to the budget", async () => {
  const amount = typed(value("amount"));
  await me.fund(me.place!.session, amount);
  await again();
  return `The program has ${xlm(amount)} XLM more to spend.`;
});
on("run", "", async () => {
  running = !running;
  if (running) work(me.place!.session).catch((e) => { running = false; say(e.message); });
  else $("pace").textContent = "";
  return running ? "" : "The program has stopped buying.";
});
on("close", "Taking back what is left", async () => {
  await me.close(me.place!.session);
  await again();
  return "What was left is on its way to you on Stellar.";
});
on("end", "Asking Stellar to end it", async () => {
  const { session } = me.place!;
  const who = await signIn.need();
  say(`Asking Stellar to end it: ${confirm(who)}`);
  await me.end(who);
  say("Stellar has your request. Waiting for the session to act on it.");
  if (!(await ended(() => me.look(session)))) {
    return "Stellar has your request, but the session has not acted on it. Until it does, the program can go on spending within your limits.";
  }
  await again();
  return "It is over. What was left is on its way to you on Stellar.";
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

signIn.onChange(() => {
  // One that signed in elsewhere gets it there, or with the first press here.
  if (!document.hidden) money().then(again).catch(console.warn);
  void again();
});
setInterval(draw, 250);
$("notice").textContent = "";
draw();

// The page started over for whoever signed in, so what they pressed is pressed again.
const wanted = signIn.wanted();
if (wanted !== undefined) {
  await again();
  FIELDS.forEach((id, i) => { $<HTMLInputElement>(id).value = JSON.parse(wanted)[i]; });
  if (now && !now.over) say(RUNS);
  else $("open").click();
}
