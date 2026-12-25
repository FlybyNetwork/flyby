import { engineAddress, TOKEN } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { ended } from "../../send.ts";
import { Owner } from "./owner.ts";
import { PRICE, Shop } from "./shop.ts";

const SHOWN = 8;

const { flyby, contracts } = await join();
const app = engineAddress(contracts.app);
const me = new Owner(flyby, contracts);
const till = flyby.wallet(shopKey()).account.address;
const shop = new Shop(flyby, contracts.app, till);
const feed = engineAddress(flyby.status.feeds[0]!.engine);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;

let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let earned = 0n;
let now: Awaited<ReturnType<Owner["look"]>>;
let price: bigint | undefined;
let running = false;
/** The loop that spends. One that was stopped may still be asleep when the next starts. */
let working: symbol | undefined;

/** Seconds until the program has to stop. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);

/** Its timer should have ended it by now. */
const late = () => left() < -5;

const { on, say, draw } = buttons(() => [
  ...(ready ? [] : ["start"]),
  ...(balance >= TOKEN ? ["out"] : []),
  ...(ready && (!now || now.over) ? ["open"] : []),
  ...(ready && left() > 0 ? ["add"] : []),
  ...(running || (left() > 0 && now!.left >= PRICE) ? ["run"] : []),
  ...(left() > 0 ? ["end"] : []),
  ...(late() ? ["close"] : []),
], () => {
  $("balance").textContent = xlm(balance);
  $("run").textContent = running ? "Stop the program" : "Start the program";
  $("state").textContent = !now
    ? "No budget yet."
    : now.over ? "It is over. What was left went back to you on Stellar."
    : left() > 0 ? `It runs for another ${left()} s.` : "Its time is up.";
  $("left").textContent = xlm(now?.left ?? 0n);
  $("spent").textContent = xlm(now?.spent ?? 0n);
  $("earned").textContent = xlm(earned);
  picture();
});

/** What the program may spend at this moment, counted as `pay` in contract/src/lib.rs does. */
function allowed({ per_minute, full_at, left }: NonNullable<typeof now>) {
  const wait = Math.max(0, Number(full_at / 1_000_000n) - clock.now());
  return Math.max(0, Math.min(Number(per_minute) * (1 - wait / 60_000), Number(left)));
}

/** Draws the tank, and leaves out the fields and buttons that make no sense now. */
function picture() {
  const open = !!now && !now.over;
  const can = open && left() > 0 ? allowed(now!) : 0;
  document.querySelector(".can")!.textContent = `${(can / Number(TOKEN)).toFixed(2)} XLM`;
  document.querySelector(".most")!.textContent = open ? `Full at ${xlm(now!.per_minute)} XLM` : "";
  document.querySelector<HTMLElement>(".water")!.style.setProperty("--full", String(open ? can / Number(now!.per_minute) : 0));
  for (const label of document.querySelectorAll<HTMLElement>(".limit")) label.hidden = open;
  $("start").hidden = ready;
  $("out").hidden = balance < TOKEN;
  $("open").hidden = open;
  $("add").hidden = $("end").hidden = left() <= 0;
  $("close").hidden = !late();
}

/** The shop's own key, kept in this browser. */
function shopKey() {
  const place = "budget-key-shop";
  const saved = localStorage.getItem(place);
  if (saved) return Uint8Array.from(JSON.parse(saved));
  const fresh = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(place, JSON.stringify([...fresh]));
  return fresh;
}

async function read() {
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
  draw();
}

/** Buys as fast as it is let, until it is stopped or its budget is done. */
async function work(id: bigint) {
  const mine = (working = Symbol());
  const { program } = me;
  while (running && working === mine) {
    const order = BigInt(Date.now());
    try {
      await program.pay(id, till, PRICE, order);
      $("pace").textContent = "Buying as fast as it can.";
    } catch (e) {
      const why = (e as Error).message;
      if (why !== "TooFast") {
        running = false;
        $("pace").textContent = `It stopped: ${{ NotEnough: "the budget is spent", TooLate: "its time is up", NotHere: "the budget is over" }[why] ?? why}.`;
        break;
      }
      $("pace").textContent = "It reached its limit, and waits for more.";
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  await again();
}

/** The shop's answer to an order. */
function receipt(amount: bigint, order: bigint, price: bigint) {
  const row = document.createElement("li");
  const dollars = (Number(price) / 1e8).toLocaleString("en", { style: "currency", currency: "USD" });
  row.append(line("Receipt", `No. ${order % 100_000n}`), line("Bitcoin is at", dollars, "b"), line("Paid", `${xlm(amount)} XLM`));
  $("orders").prepend(row);
  while ($("orders").children.length > SHOWN) $("orders").lastElementChild!.remove();
}

/** A line of a receipt. */
function line(what: string, much: string, tag = "span") {
  const [row, end] = [document.createElement("span"), document.createElement(tag)];
  end.textContent = much;
  row.append(`${what} `, end);
  return row;
}

const value = (id: string) => $<HTMLInputElement>(id).value;

on("start", "Asking for test money. Stellar takes about 10 seconds.", async () => {
  await me.start(() => {}, () => {});
  await again();
  return "Your test money is here.";
});
on("out", "Cashing out", async () => {
  const amount = await me.cashOut(me.account);
  await again();
  return `${xlm(amount)} XLM is on its way to ${me.account.slice(0, 4)}…${me.account.slice(-4)} on Stellar.`;
});
on("open", "Signing the limits on Stellar", async () => {
  const [amount, perMinute] = [typed(value("amount")), typed(value("limit"))];
  if (amount > balance) throw new Error("You do not have that much");
  if (perMinute < PRICE) throw new Error(`One purchase costs ${xlm(PRICE)} XLM, so allow at least that`);
  const id = await me.open(perMinute, Math.floor(clock.now() / 1000) + Number(value("time")));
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
  return running ? "The program is buying." : "The program has stopped buying.";
});
on("close", "Taking back what is left", async () => {
  await me.close(me.place!.session);
  await again();
  return "What was left is on its way to you on Stellar.";
});
on("end", "Asking Stellar to end it", async () => {
  const { id, session } = me.place!;
  await me.end(id);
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

setInterval(draw, 250);
$("notice").textContent = "";
draw();
