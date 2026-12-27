import { engineAddress, TOKEN } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { ended } from "../../send.ts";
import { NotSignedIn, type SignedIn, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { Owner } from "./owner.ts";
import { PRICE, Shop } from "./shop.ts";

const SHOWN = 8;

/** What the player has, and the last budget they opened. Nothing while nobody is signed in. */
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<Owner["look"]>>;

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "budget",
  name: "Pocket money",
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
const money = () => (coming ??= me.start(() => {}, () => {}).finally(() => { coming = undefined; }));

/** Seconds until the program has to stop. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);

/** Its timer should have ended it by now. */
const late = () => left() < -5;

const { on, say, draw } = buttons(() => [
  ...(balance >= TOKEN ? ["out"] : []),
  ...(!now || now.over ? ["open"] : []),
  ...(ready && left() > 0 ? ["add"] : []),
  ...(running || (left() > 0 && now!.left >= PRICE) ? ["run"] : []),
  ...(left() > 0 ? ["end"] : []),
  ...(late() ? ["close"] : []),
], () => {
  $("balance").textContent = !signIn.who ? "100 test XLM to begin with" : coming && !ready ? "100 test XLM on the way" : `You have ${xlm(balance)} test XLM`;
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
  $("out").hidden = balance < TOKEN;
  $("open").hidden = open;
  $("add").hidden = $("end").hidden = left() <= 0;
  $("close").hidden = !late();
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

/** What they fill in before they press "open". */
const FIELDS = ["amount", "limit", "time"];
const RUNS = "You are in. A budget of yours is open already.";
const value = (id: string) => $<HTMLInputElement>(id).value;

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
