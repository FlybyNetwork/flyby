import { engineAddress, TOKEN } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { past } from "../../past.ts";
import { ended } from "../../send.ts";
import { budget } from "./budget.ts";
import { Owner } from "./owner.ts";
import { Program } from "./program.ts";

/** What the shop asks for one look at the price. */
const PRICE = TOKEN / 20n;
const SHOWN = 8;

const { flyby, contracts } = await join();
const app = engineAddress(contracts.app);
const me = new Owner(flyby, contracts);
const program = new Program(flyby, app, key("program"));
const shop = flyby.wallet(key("shop")).account.address;
const feed = engineAddress(flyby.status.feeds[0]!.engine);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const { PayEvent } = budget.v0_1;

let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let earned = 0n;
let now: Awaited<ReturnType<Owner["look"]>>;
let price: bigint | undefined;
let running = false;
/** The loop that spends. One that was stopped may still be asleep when the next starts. */
let working: symbol | undefined;
const served = new Set<bigint>();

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

/** A key of its own, kept in this browser. */
function key(name: string) {
  const place = `budget-key-${name}`;
  const saved = localStorage.getItem(place);
  if (saved) return Uint8Array.from(JSON.parse(saved));
  const fresh = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(place, JSON.stringify([...fresh]));
  return fresh;
}

async function read() {
  const place = me.place;
  const [mine, approved, shops, found, paid, quote] = await Promise.all([
    me.balance(),
    me.approved(),
    flyby.balance(engineAddress(flyby.status.tokens[0]!.engine), shop),
    place && me.look(place.session),
    orders(),
    // The stream only has what comes next, and prices may have stopped for now.
    price === undefined ? FlybyFeed.v0_1.quote.view({ client: flyby.client, address: feed, args: undefined }) : undefined,
  ]);
  return { mine, approved, shops, found, paid, stored: quote?.value?.price };
}

function show({ mine, approved, shops, found, paid, stored }: Awaited<ReturnType<typeof read>>) {
  price ??= stored;
  paid.forEach(serve);
  [balance, ready, earned, now] = [mine, approved && mine >= TOKEN, shops, found];
  draw();
}

/** Buys as fast as it is let, until it is stopped or its budget is done. */
async function work(id: bigint) {
  const mine = (working = Symbol());
  while (running && working === mine) {
    const order = BigInt(Date.now());
    try {
      await program.pay(id, shop, PRICE, order);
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

/** What the shop was paid for and has not answered yet, oldest first. Read from the session's
 * history, so an order paid while this page was cut off is answered too. */
async function orders() {
  const found = await past(
    flyby.client,
    [PayEvent.filter({ addresses: [app], topics: { to: shop } })],
    (event) => PayEvent.decode(event)?.fields,
    (seen) => seen.length >= SHOWN && (served.size === 0 || served.has(seen.at(-1)!.order)),
  );
  return found.filter(({ order }) => !served.has(order)).reverse();
}

/** The shop answers an order once it sees the money, which needs no account or API key. */
function serve({ amount, order }: { amount: bigint; order: bigint }) {
  if (amount < PRICE || served.has(order) || price === undefined) return;
  served.add(order);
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
  await program.ready();
  const id = await me.open(program.address, perMinute, Math.floor(clock.now() / 1000) + Number(value("time")));
  await me.fund(id, amount);
  await again();
  return "The program can spend now, within your limits.";
});
on("add", "Adding to the budget", async () => {
  await me.fund(me.place!.session, typed(value("amount")));
  await again();
});
on("run", "", async () => {
  running = !running;
  if (running) work(me.place!.session).catch((e) => { running = false; say(e.message); });
  else $("pace").textContent = "";
});
on("close", "Taking back what is left", async () => {
  await me.close(me.place!.session);
  await again();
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
