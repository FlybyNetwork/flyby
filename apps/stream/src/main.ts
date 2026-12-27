import "@fontsource-variable/archivo/wdth.css";
import { engineAddress, needsMemo, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { past } from "../../past.ts";
import { ended } from "../../send.ts";
import { Earner } from "./earner.ts";
import { earned, Payer } from "./payer.ts";
import { stream } from "./stream.ts";

const SHOWN = 6;

const { flyby, contracts } = await join();
const app = engineAddress(contracts.app);
const me = new Payer(flyby, contracts);
const earner = new Earner(flyby, app);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const { CollectEvent } = stream.v0_1;

let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<typeof read>>["found"];

/** Seconds until it ends. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);
/** Its timer should have ended it by now. */
const late = () => left() < -5;
/** What it holds and ever held. */
const all = () => (now ? now.left + now.owed + now.paid : 0n);
const total = () => (now?.over ? now.paid : now ? earned(now, clock.now()) : 0n);
const value = (id: string) => $<HTMLInputElement>(id).value;

const { on, say, draw } = buttons(() => [
  ...(ready ? [] : ["start"]),
  ...(balance >= TOKEN ? ["out"] : []),
  ...(ready && (!now || now.over) ? ["open"] : []),
  ...(ready && left() > 0 && all() === 0n ? ["fund"] : []),
  ...(left() > 0 && total() - now!.paid >= TOKEN / 10n ? ["collect"] : []),
  ...(left() > 0 ? ["end"] : []),
  ...(late() ? ["close"] : []),
  "sendon",
], () => {
  $("close").hidden = !late();
  $("balance").textContent = xlm(balance);
  $("fund").hidden = !(left() > 0 && all() === 0n);
  $("state").textContent = !now
    ? "Nobody is being paid yet."
    : now.over ? `It is over. ${xlm(now.paid)} XLM went to the worker, and the rest came back.`
    : all() === 0n ? "Signed. It pays once there is money in it."
    : left() > 0 ? `Pays for another ${left()} s.` : "Its time is up.";
  $("paid").textContent = xlm(now?.paid ?? 0n);
});

/** Between two calls nothing reaches the page, and nothing has to: the rate is known. */
function count() {
  const sum = total();
  $("earned").textContent = (Number(sum) / Number(TOKEN)).toFixed(4);
  const share = (part: bigint) => (all() ? String(Number((part * 10_000n) / all()) / 10_000) : "0");
  $("tape").style.setProperty("--earned", share(sum));
  $("tape").style.setProperty("--paid", share(now?.paid ?? 0n));
  requestAnimationFrame(count);
}

async function read() {
  const place = me.place;
  const [mine, approved, found] = await Promise.all([me.balance(), me.approved(), place && me.look(place.session)]);
  return { mine, approved, found: found && { ...found, id: place!.session } };
}

function show({ mine, approved, found }: Awaited<ReturnType<typeof read>>) {
  // The list of another stream goes at once: finding this one's can take a while.
  if (found?.id !== now?.id) $("payouts").replaceChildren();
  [balance, ready, now] = [mine, approved && mine >= TOKEN, found];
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
        row.textContent = `${xlm(amount)} XLM sent to Stellar`;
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
on("open", "Signing the terms on Stellar", async () => {
  const [rate, time] = [typed(value("rate")), Math.round(Number(value("time")))];
  if (!(time > 0)) throw new Error("Enter how long it runs");
  // The contract takes three days, by a clock that can be some seconds behind.
  if (time > 259_000) throw new Error("Pay runs for 259,000 seconds at most, just under three days");
  if (rate * BigInt(time) > balance) throw new Error("You do not have that much");
  const to = value("to").trim() || earner.account;
  if (await needsMemo(flyby.status.network, to)) throw new Error("That address needs a memo, as an exchange's does, which this pay cannot carry");
  await earner.ready();
  const id = await me.open(to, rate, Math.floor(clock.now() / 1000) + time);
  await again();
  await me.fund(id, clock.now());
  await again();
  return "The pay is running.";
});
on("fund", "Adding the money", async () => {
  await me.fund(me.place!.session, clock.now());
  await again();
  return "The money is in, and the pay is running.";
});
on("collect", "Sending it to Stellar", async () => {
  await earner.collect(me.place!.session);
  await again();
  return "On its way to the worker's Stellar account. The pay keeps running.";
});
on("sendon", "Sending it on Stellar", async () => {
  const to = value("away").trim();
  return `Sent ${xlm(await earner.sendOn(to))} XLM to ${to.slice(0, 4)}…${to.slice(-4)}.`;
});
on("end", "Asking Stellar to end it", async () => {
  const { id, session } = me.place!;
  await me.end(id);
  say("Stellar has your request. Waiting for the session to act on it.");
  const over = await ended(() => me.look(session));
  if (!over) return "Stellar has your request, but the session has not acted on it. Until it does, the worker goes on earning.";
  await again();
  return `It is over. The worker earned ${xlm(over.paid)} XLM in all, and the rest is on its way back to you.`;
});

on("close", "Paying what was earned", async () => {
  await me.close(me.place!.session);
  await again();
  return "What was earned is paid, and the rest is on its way back to you on Stellar.";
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

setInterval(draw, 250);
$("notice").textContent = "";
$<HTMLInputElement>("to").placeholder = `${earner.account.slice(0, 6)}…${earner.account.slice(-6)}, made for this page`;
draw();
count();
