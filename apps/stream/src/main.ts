import { engineAddress, needsMemo, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { StrKey } from "@stellar/stellar-sdk";
import { countUp } from "../../arrival.ts";
import { $, buttons } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { Told, typed, xlm } from "../../money.ts";
import { past } from "../../past.ts";
import { patient, together } from "../../patient.ts";
import { ended } from "../../send.ts";
import { NotSignedIn, pageOf, type SignedIn, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { earned, LONGEST, Payer, START } from "./payer.ts";
import { stream } from "./stream.ts";

const SHOWN = 6;

/** What the player has, and the last stream they opened. Nothing while nobody is signed in. */
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<typeof read>>["found"];

/** The lines from one to the other, each with a coin on its way while the pay runs. */
const LINES = 23;
document.getElementById("flow")!.innerHTML = Array.from({ length: LINES }, (_, i) => {
  const off = i - (LINES - 1) / 2, [near, far] = [150 + off * 2, 150 + off * 12.5];
  const line = `d="M0 ${near}C170 ${near} 150 ${far} 300 ${far}S430 ${near} 600 ${near}" pathLength="100"`;
  return `<path ${line}/><path class="coin" ${line} style="animation-delay:${-((i * 7) % LINES) / 6}s"/>`;
}).join("");

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "stream",
  name: "Stream",
  arrival: async () => (await joined, me.arrival($("balance"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => [balance >= TOKEN ? `${xlm(balance)} XLM` : "", now && !now.over ? "the pay that is running" : ""].filter(Boolean).join(" and ") || undefined,
});
const { flyby, contracts } = await joined;
const app = engineAddress(contracts.app);
const me = new Payer(flyby, contracts);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const { CollectEvent } = stream.v0_1;

/** Seconds until it ends. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);
/** Its timer should have ended it by now. */
const late = () => left() < -5;
/** What went into it, seen while it ran: once it is over, only what was paid is left of that. */
let put = 0n;
/** It is over, and no money ever came. */
const isUnpaid = () => !!now?.over && !put && !now.paid;
const all = () => (!now || isUnpaid() ? 0n : !now.over ? now.left + now.owed + now.paid : put || (now.per_second * now.time) / 1_000_000_000n);
const total = () => (now?.over ? now.paid : now ? earned(now, clock.now()) : 0n);
/** What it takes to pay for all that they fill in. */
const plan = () => {
  try {
    return typed(value("rate")) * BigInt(Math.max(0, Math.round(Number(value("time")))));
  } catch {
    return 0n;
  }
};
const { network, tokens } = flyby.status;
const xlmOnStellar = tokens[0]!.stellar;
const confirm = ({ how }: SignedIn) => (how === "wallet" ? "approve it in your wallet." : "confirm it with your passkey.");
/** What they fill in before they press "open". */
const FIELDS = ["rate", "time", "to"];
const RUNS = "You are in. A stream of yours is running already.";
const value = (id: string) => $<HTMLInputElement>(id).value;

/** When "open" was last pressed by a person. A browser asks for a passkey only right after that. */
let pressedAt = -Infinity;
$("open").addEventListener("click", (e) => { if (e.isTrusted) pressedAt = performance.now(); });
/** Everything is ready, and waits for a press to ask for the passkey. */
let isAsking = false;
const isTooLate = ({ how }: SignedIn) => (isAsking = how === "passkey" && performance.now() - pressedAt > 2000);
const READY = "Ready. Press Approve, and your device asks for your passkey.";

/** What the contract refuses, in words. */
const REFUSED = {
  TooLittle: "Too little is earned for a payout yet. Wait a few seconds.",
  TooLate: "The stream's time is up. Everyone gets paid out now.",
  NotAllowed: "The first money has to come from the browser that opened the stream.",
  NotHere: "This stream is over. Start a new one.",
  NotOver: "The stream still runs. Try again in a few seconds.",
  BadAmount: "The stream can't take that amount.",
};

const { on, say, draw } = buttons(() => [
  ...(balance >= TOKEN ? ["out"] : []),
  ...(!now || now.over ? ["open"] : []),
  ...(ready && left() > 0 && all() === 0n ? ["fund"] : []),
  ...(left() > 0 && total() - now!.paid >= TOKEN / 10n ? ["collect"] : []),
  ...(left() > 0 ? ["end"] : []),
  ...(late() ? ["close"] : []),
], () => {
  const isOpen = !!now && !now.over, isDry = left() > 0 && all() === 0n;
  $("balance").hidden = !signIn.who;
  countUp($("has"), balance, TOKEN, xlm);
  $("state").textContent = !now ? "" : isDry ? "Signed. The pay starts once you add the money" : left() > 0 ? `${xlm(now.per_second)} XLM a second, for another ${left()} s` : isOpen ? "Its time is up" : isUnpaid() ? "It never started, as no money was put in." : "";
  $("payer").textContent = isUnpaid() ? "Paid in" : now?.over ? "Returned" : "You pay";
  $("holds").textContent = isUnpaid() ? "" : now?.over ? "on Stellar" : isOpen ? "still yours" : "to pay";
  $("paid").textContent = xlm(now?.paid ?? 0n);
  $("flow").classList.toggle("runs", left() > 0 && !isDry && total() < all());
  // What makes no sense now is not there.
  for (const part of document.querySelectorAll<HTMLElement>(".plan")) part.hidden = isOpen;
  $("open").hidden = isOpen;
  $("open").textContent = `${isAsking ? "Approve" : "Start paying"} ${plan() ? `${xlm(plan())} XLM` : ""}`;
  $("back").hidden = !now?.over || isUnpaid() || !signIn.who || !network.passphrase.startsWith("Test");
  if (signIn.who) $<HTMLAnchorElement>("back").href = pageOf(signIn.who.address);
  $("out").hidden = balance < TOKEN;
  $("fund").hidden = !isDry;
  $("end").hidden = left() <= 0;
  $("collect").hidden = left() <= 0 || isDry;
  $("close").hidden = !late();
}, REFUSED);

/** Between two calls nothing reaches the page, and nothing has to: the rate is known. */
function count() {
  // Before there is one, the left side has what the one they fill in would cost.
  const sum = total(), whole = now ? all() : plan();
  const coins = (amount: bigint) => (Number(amount) / Number(TOKEN)).toFixed(amount < 1000n * TOKEN ? 4 : 2);
  $("earned").textContent = coins(sum);
  $("rest").textContent = coins(whole - sum);
  const share = (part: bigint) => (now && whole ? String(Number((part * 10_000n) / whole) / 10_000) : "0");
  $("tape").style.setProperty("--earned", share(sum));
  $("tape").style.setProperty("--paid", share(now?.paid ?? 0n));
  requestAnimationFrame(count);
}

async function read() {
  if (!signIn.who) return { mine: 0n, approved: false, found: undefined };
  const place = me.place;
  const [mine, approved, found] = await Promise.all([me.balance(), me.approved(), place && me.look(place.session)]);
  return { mine, approved, found: found && { ...found, id: place!.session } };
}

function show({ mine, approved, found }: Awaited<ReturnType<typeof read>>) {
  // Once the next one is on its way, the last one is gone.
  if (found?.over && !$("steps").hidden) found = undefined;
  // The list of another stream goes at once: finding this one's can take a while.
  if (found?.id !== now?.id) {
    $("payouts").replaceChildren();
    put = me.put;
  }
  [balance, ready, now] = [mine, approved && mine >= TOKEN, found];
  if (now && !now.over && put !== all()) me.put = put = all();
  draw();
  void list();
}

let listing = false;
/** Far back in the past it can take a while to find, and nothing else waits for it. One at a time, and again if there was news meanwhile. */
async function list() {
  if (listing) return;
  listing = true;
  try {
    for (let of: typeof now | null = null; of !== now; ) {
      of = now;
      const sent = of ? await payouts(of).catch((e) => console.warn("Could not read what was sent:", e)) : [];
      if (!sent) {
        await new Promise((done) => setTimeout(done, 2000));
        of = null;
        continue;
      }
      if (of?.id !== now?.id) continue;
      $("payouts").replaceChildren(...sent.slice(0, SHOWN).map((amount) => {
        const row = document.createElement("li");
        row.textContent = `${xlm(amount)} XLM`;
        return row;
      }));
    }
  } finally {
    listing = false;
  }
}

/** Of a stream that is over, which changes no more: its payouts take the whole of the past to find. */
let final: { id: bigint; paid: bigint; sent: bigint[] } | undefined;

/** What was sent to the worker so far, newest first. */
async function payouts({ id, paid, over }: NonNullable<typeof now>) {
  if (!paid) return [];
  if (over && final?.id === id && final.paid === paid) return final.sent;
  // What none of them paid went out as it ended.
  const rest = (seen: bigint[]) => paid - seen.reduce((sum, amount) => sum + amount, 0n);
  const collected = await past(
    flyby.client,
    [CollectEvent.filter({ addresses: [app], topics: { stream: id } })],
    (event) => CollectEvent.decode(event)?.fields.amount,
    (seen) => rest(seen) <= 0n || (!over && seen.length >= SHOWN),
    Infinity,
  );
  if (!over) return collected;
  const last = rest(collected);
  final = { id, paid, sent: last > 0n ? [last, ...collected] : collected };
  return final.sent;
}

on("out", "Cashing out", async () => {
  await payable(network, await signIn.need(), xlmOnStellar, say);
  return cashOut(me, flyby, again);
});
const isAddress = (text: string) => StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);
const NO_ADDRESS = "That isn't a Stellar address. One has 56 letters and digits, and starts with G or C.";
/** Says so as soon as it cannot become one, or once they are done with it. */
function check(isDone: boolean) {
  const text = value("to").trim();
  $("wrong").textContent = !text || isAddress(text) || (!isDone && /^[GC][A-Z2-7]{0,54}$/.test(text)) ? "" : NO_ADDRESS;
}
$("to").addEventListener("input", () => check(false));
$("to").addEventListener("change", () => check(true));

/** What is waited for between the press and the first coin, one after the other. */
function reached(step: number) {
  $("steps").hidden = false;
  [...$("steps").children].forEach((one, i) => { one.className = i < step ? "done" : i === step ? "now" : ""; });
}
on("open", "", () => start().finally(() => { $("steps").hidden = !isAsking; }));
async function start() {
  const [rate, time] = [typed(value("rate")), Math.round(Number(value("time")))];
  if (!(time > 0)) throw new Told("Enter for how many seconds it runs.");
  if (time > LONGEST) throw new Told(`It can run for ${LONGEST.toLocaleString("en")} seconds at most, just under three days.`);
  const named = value("to").trim();
  if (named && !isAddress(named)) return NO_ADDRESS;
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
  reached(0);
  await again();
  if (!ready) {
    say("Getting your test money");
    await signIn.moneyAgain(say);
    await again();
  }
  if (rate * BigInt(time) > balance) throw new Told(`This takes ${xlm(rate * BigInt(time))} XLM, and you have ${xlm(balance)}. Enter less, or cash out: your next stream then starts with ${START} again.`);
  if (named && (await needsMemo(network, named))) throw new Told("That address needs a memo, as an exchange's does, and this pay can't carry one. Enter another.");
  // Side by side, as the device asks for a passkey only soon after the press.
  await together(say, (say) => payable(network, who, xlmOnStellar, say), (say) => patient(() => me.prepare(), say));
  reached(1);
  if (isTooLate(who)) return READY;
  say(`Signing the terms on Stellar: ${confirm(who)}`);
  const id = await me.open(who, named || who.address, rate, time);
  reached(2);
  say("Signed. Putting the money in, then it pays");
  await again();
  await me.fund(id, clock.now());
  await again();
  say("");
  return "";
}
on("fund", "Adding the money", async () => {
  await me.fund(me.place!.session, clock.now());
  await again();
  say("");
  return "";
});
on("collect", "Sending it to Stellar", async () => {
  await me.collect(me.place!.session);
  // Until that is read, there seems to be as much to send as before.
  await again();
  return "On its way to the worker's Stellar account. The pay keeps running.";
});
on("end", "Asking Stellar to end it", async () => {
  const { session } = me.place!;
  const who = await signIn.need();
  say(`Asking Stellar to end it: ${confirm(who)}`);
  await me.end(who);
  say("Stellar has your request. Waiting for the session to act on it");
  const over = await ended(() => me.look(session));
  if (!over) return "Stellar has your request, but the session hasn't acted on it. Until it does, the worker goes on earning.";
  await again();
  say("");
  return "";
});

on("close", "Paying what was earned", async () => {
  await me.close(me.place!.session);
  await again();
  say("");
  return "";
});

const { again } = flyby.watch({
  contracts: [app, engineAddress(flyby.status.feeds[0]!.engine)],
  read,
  show,
  take: (events) => {
    let ours = false;
    for (const e of events) {
      const quote = PriceEvent.decode(e);
      if (quote) clock.heard(quote.fields.at);
      else ours = true;
    }
    return ours;
  },
});

signIn.onChange(() => void again());
setInterval(draw, 250);
$("notice").textContent = "";
draw();
count();

// The page started over for whoever signed in, so what they pressed is pressed again.
const wanted = signIn.wanted();
if (wanted !== undefined) {
  // They may be watching their first money come, or close that.
  const isIn = await signIn.need().then(again).then(() => true, () => false);
  FIELDS.forEach((id, i) => { $<HTMLInputElement>(id).value = JSON.parse(wanted)[i]; });
  if (now && !now.over) say(RUNS);
  else if (isIn) $("open").click();
}
