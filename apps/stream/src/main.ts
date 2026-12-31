import { engineAddress, friendbot, fromEngine, isLocked, needsMemo, NoAnswer, openRpc, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { Late } from "../../account.ts";
import { countUp } from "../../arrival.ts";
import { $, buttons, whyNot } from "../../buttons.ts";
import { onlyCloses } from "../../keypad.ts";
import { sessionClock } from "../../clock.ts";
import { closer } from "../../late.ts";
import { exact, Told, typed, xlm } from "../../money.ts";
import { joinOrLeave, markOf } from "../../out.ts";
import { startMoney } from "../../panel.ts";
import { beganAt, past } from "../../past.ts";
import { patient, together } from "../../patient.ts";
import { addressIn, LOCKED, passkeyAt } from "../../recipient.ts";
import { ended } from "../../send.ts";
import { NotSignedIn, pageOf, type SignedIn, startSignIn, txPage } from "../../signin.ts";
import { CONFIRM, payable } from "../../trust.ts";
import { brief, isRefused } from "../../who.ts";
import { type Links, linksOf } from "./links.ts";
import { streams } from "./out.ts";
import { earned, LEAST, LONGEST, Payer, type Place, START } from "./payer.ts";
import { stream } from "./stream.ts";

const SHOWN = 6;

/** What the player has, and the last stream they opened. Nothing while nobody is signed in. */
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let now: Awaited<ReturnType<typeof read>>["found"];
/** Where the payer has the one on the page. Another tab may have opened a later one since. */
let shown: Place | undefined;

/** The lines from one to the other, each with a coin on its way while the pay runs. */
const LINES = 23;
document.getElementById("flow")!.innerHTML = Array.from({ length: LINES }, (_, i) => {
  const off = i - (LINES - 1) / 2, [near, far] = [150 + off * 2, 150 + off * 12.5];
  const line = `d="M0 ${near}C170 ${near} 150 ${far} 300 ${far}S430 ${near} 600 ${near}" pathLength="100"`;
  return `<path ${line}/><path class="coin" ${line} style="animation-delay:${-((i * 7) % LINES) / 6}s"/>`;
}).join("");

/** The stream that a link shows to whoever is paid: whose session it is on, its number there, and the contract. */
const link = new URLSearchParams(location.search).get("stream");
// Whoever has a damaged one is paid as well, by a stream that nobody can tell.
const [, operator, watched, made] = /^(\d+)-(\d+)(?:-(\w+))?$/.exec(link ?? "") ?? (link === null ? [] : ["", "", "0"]);
const { joined, network: net } = joinOrLeave({
  name: "stream",
  who: () => signIn.who,
  // A link shows a stream, and whoever is paid by it needs the file as well.
  owner: () => (watched ? undefined : signIn.who),
  // The pay is where the link says, also once the page is for a later session.
  ...(operator && { link: { operator: Number(operator), mark: made } }),
  records: streams,
  what: "your stream's record",
  lent: "End your stream here, and take its record back in about an hour. Its money comes separately.",
  ask: "ask",
  take: "take",
  idle: (isAway, isEarlier) => (isAway && isEarlier ? "This link is from an earlier version of this page, so if its pay doesn't come by itself, use the file that you saved back then, or ask whoever sent you the link."
    : !isAway || signIn.who ? "" : watched ? "If this stream pays you, log in to save the file for your money." : "If you have a stream open, log in to end it."),
});
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "stream",
  name: "Stream",
  // Whoever is paid needs no money to start with.
  ...(!watched && { arrival: async () => {
    await Promise.race([joined, net.then(() => { throw new Error("The session doesn't answer, so no money can come"); })]);
    return me.arrival($("balance"));
  } }),
  network: () => net,
  button: $("account"),
  names: false,
  keeps: "Your XLM and your stream are kept by this browser. End the stream and withdraw before you clear its data.",
  stays: () => (now && !now.over ? "a running stream" : undefined),
});
const { flyby, contracts } = await joined;
const app = engineAddress(contracts.app);
const me = new Payer(flyby, contracts);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const { CollectEvent, FundEvent } = stream.v0_1;

/** Sets apart the numbers of this contract's streams from those of one that it replaced. */
const mark = markOf(contracts.home);
const isEarlier = !!watched && (Number(operator) !== flyby.status.operator || made !== mark);
if (watched) {
  $("title").textContent = "Someone pays you by the second";
  $("worker").textContent = "You earn";
  $("theirs").textContent = "your Stellar account";
  $("collect").textContent = "Take it out now";
  $("collect").className = "solid";
  $("account").hidden = true;
  $("lead").className = "";
  $("lead").textContent = "The payer can pause or end it at any time. What you've earned by then is yours.";
}

/** Seconds until it ends. */
const left = () => (now && !now.over ? Math.ceil((Number(now.ends / 1_000_000n) - clock.now()) / 1000) : 0);
/** Its timer should have ended it by now. */
const late = () => left() < -5;
/** What went into it, seen while it ran: once it is over, only what was paid is left of that. */
let put = 0n;
/** It is over, and no money ever came. */
const isUnpaid = () => !!now?.over && !put && !now.paid;
/** It is over, and what went into it was not seen here. */
const isUnseen = () => !!now?.over && !put && now.paid > 0n;
/** Only the browser that opened it can add money, and pause it. */
const isMine = () => !watched && !!now && toBase58(now.from) === toBase58(me.address);
/** Whether whoever pays is also paid, as if no account is named. A stream that is over stays on show with its own two. */
const isSelf = () => (now ? fromEngine(now.payer) === fromEngine(now.to) : !value("to").trim());
/** How much of what each stream paid out Stellar has, once that is known. */
const arrived = new Map<bigint, bigint>();
const payoutsOf = ({ id, paid }: Pick<NonNullable<typeof now>, "id" | "paid">) => `${id} ${paid}`;
/** The payouts that the session has let go of. */
let tooOld = "";
const landed = () => (now && arrived.get(now.id)) ?? 0n;
/** Its transactions on Stellar, as far as they were found. */
let links: Links = {};
/** How long it took to pause it or have it go on, from the press until the session had it. */
let took = "";
const all = () => (!now || isUnpaid() ? 0n : !now.over ? now.left + now.owed + now.paid : put || now.paid);
const total = () => (now?.over ? now.paid : now ? earned(now, clock.now()) : 0n);
/** What it takes to pay for all that they fill in. */
const plan = () => {
  try {
    return typed(value("rate")) * BigInt(seconds());
  } catch {
    return 0n;
  }
};
/** The faucet gives `START` at a time, and a stream is paid for in full when it starts. */
const most = () => (balance > BigInt(START) * TOKEN ? balance : BigInt(START) * TOKEN);
const { network, tokens } = flyby.status;
const xlmOnStellar = tokens[0]!.stellar;
const confirm = ({ how }: SignedIn) => (how === "wallet" ? "approve it in your wallet." : "confirm it with your passkey.");
/** What they fill in before they press "open". */
const FIELDS = ["rate", "time", "to"];
const RUNS = "You already have a stream running.";
const value = (id: string) => $<HTMLInputElement>(id).value;
/** How long it is to run, or 0 for what is no whole number: with a comma it could mean either. */
const seconds = () => (/^\s*\d+\s*$/.test(value("time")) ? Number(value("time")) : 0);

/** When "open" was last pressed by a person. A browser asks for a passkey only right after that. */
let pressedAt = -Infinity;
$("open").addEventListener("click", (e) => { if (e.isTrusted) pressedAt = performance.now(); });
/** Everything is ready, and waits for a press to ask for the passkey. */
let isAsking = false;
/** Until when to look for a stream that may be signed. No other is started meanwhile. */
let lookUntil = 0;
const isTooLate = ({ how }: SignedIn) => (isAsking = how === "passkey" && performance.now() - pressedAt > 2000);
const READY = "Ready. Press Approve, and your device asks for your passkey.";

/** What the contract refuses, in words. */
const REFUSED = {
  TooLittle: "Too little is earned for a payout yet. Wait a few seconds.",
  TooLate: "The stream's time is up. Both sides get paid out now.",
  NotAllowed: "Only the browser that opened the stream can add money or pause it.",
  NotHere: `This stream is over.${watched ? "" : " Start a new one."}`,
  NotOver: "The stream still runs. Try again in a few seconds.",
  BadAmount: "The stream can't take that amount.",
};

const { on, say, draw } = buttons(() => [
  ...(signIn.who ? ["out"] : []),
  ...(!watched && !lookUntil && (!now || now.over) && plan() <= most() ? ["open"] : []),
  ...(isMine() && ready && left() > 0 && all() === 0n ? ["fund"] : []),
  ...(left() > 0 && total() - now!.paid >= TOKEN / 10n ? ["collect"] : []),
  ...(isMine() && left() > 0 && all() > 0n ? ["pause"] : []),
  // Also once its time is up, as a session that is silent then pays nobody out.
  ...(!watched && now && !now.over ? ["end"] : []),
  "copy",
  ...(late() ? ["close"] : []),
], (busy) => {
  // What is signed is what they pressed, so it can't be changed until that has ended.
  for (const part of document.querySelectorAll<HTMLElement>(".plan")) part.inert = busy;
  const isOpen = !!now && !now.over, isDry = left() > 0 && all() === 0n, isPaused = left() > 0 && !!now!.paused;
  $("balance").hidden = !signIn.who || !!watched;
  countUp($("has"), balance, TOKEN, xlm);
  $("state").textContent = !now ? (isEarlier ? (operator ? "This link is from an earlier session." : "This link is damaged. Ask for it again.") : watched && isRead ? "There's no such stream on this session." : "")
    : isDry ? `Signed. The pay starts once ${isMine() ? "you add the money" : watched ? "the payer adds the money" : "the money is added in the browser that opened it"}` : isPaused ? `Paused${watched ? " by the payer" : isMine() ? ", also if you leave this page" : ""}. It still ends in ${left()} s` : left() > 0 ? `${exact(now.per_second)} XLM a second, for another ${left()} s` : isOpen ? "Its time is up" : isUnpaid() ? "It never started, as no money was put in." : broken.has(now.id) ? "The session says that more was paid than you signed for, and Stellar refuses that." : watched ? "It has ended" : "";
  $("state").classList.toggle("paused", isPaused);
  $("took").textContent = left() <= 0 ? "" : watched || isMine() || isDry ? took : "Only the browser that started it can pause it.";
  if (!watched) {
    $("worker").textContent = isSelf() ? "You earn it too" : "They earn";
    $("theirs").textContent = `${isSelf() ? "your" : "their"} Stellar account`;
    $("link").textContent = `Open ${isSelf() ? "the worker's" : "their"} page`;
  }
  $("much").textContent = plan() > most() ? `You can put in ${xlm(most())} XLM at most.` : "";
  $("payer").textContent = isUnpaid() ? "Paid in" : isUnseen() ? (watched ? `${brief(fromEngine(now!.payer))} paid` : "You paid") : now?.over ? "Not earned" : !watched ? "You pay" : now ? `${brief(fromEngine(now.payer))} pays` : "";
  $("unearned").hidden = isUnseen();
  $("holds").textContent = isUnpaid() ? "" : now?.over ? `goes back to ${watched ? "them" : "you"}` : isOpen ? (watched ? "not earned yet" : "still yours") : "for a new stream";
  $("how").textContent = isPaused ? "earned, paused" : "earned";
  const isKnown = !now || arrived.has(now.id), isGone = !isKnown && tooOld === payoutsOf(now!);
  $("there").hidden = !isKnown;
  $("paid").textContent = xlm(landed());
  $("coming").hidden = !now || isGone || (isKnown && now.paid <= landed());
  $("gone").hidden = !isGone;
  $("coming").textContent = isKnown ? `${exact((now?.paid ?? 0n) - landed())} XLM on its way to Stellar` : `Asking Stellar how much of ${exact(now!.paid)} XLM has arrived`;
  for (const [id, hash] of [["terms", links.terms], ["payment", links.payout], ["over", links.end]] as const) {
    $(id).hidden = !hash;
    if (hash) $<HTMLAnchorElement>(id).href = txPage(hash);
  }
  $("proof").hidden = !links.terms && !links.payout && !links.end;
  $("hand").hidden = !!watched || !now || isUnpaid();
  if (now) $<HTMLAnchorElement>("link").href = page(now.id);
  // Before there is one, nobody is named yet.
  if (now && network.passphrase.startsWith("Test")) for (const id of ["theirs", "where"]) $<HTMLAnchorElement>(id).href = pageOf(fromEngine(now.to));
  $("flow").classList.toggle("runs", left() > 0 && !isDry && !isPaused && total() < all());
  // What makes no sense now is not there.
  for (const part of document.querySelectorAll<HTMLElement>(".plan")) part.hidden = isOpen || !!watched;
  $("open").hidden = isOpen || !!watched;
  $("open").textContent = `${isAsking ? "Approve" : "Start paying"} ${plan() ? `${exact(plan())} XLM` : ""}`;
  $("back").hidden = !!watched || !now?.over || isUnpaid() || !signIn.who || !network.passphrase.startsWith("Test");
  if (signIn.who) $<HTMLAnchorElement>("back").href = pageOf(signIn.who.address);
  $("out").hidden = !signIn.who;
  $("fund").hidden = !isDry || !isMine();
  $("pause").hidden = !isMine() || left() <= 0 || isDry;
  $("pause").textContent = isPaused ? "Go on" : "Pause";
  $("end").hidden = !!watched || !now || now.over;
  $("collect").hidden = left() <= 0 || isDry;
  $("close").hidden = !late();
}, REFUSED);

/** Between two calls nothing reaches the page, and nothing has to: the rate is known. */
function count() {
  // Before there is one, the left side has what the one they fill in would cost.
  const sum = total(), whole = now ? all() : watched ? 0n : plan();
  const coins = (amount: bigint) => (Number(amount) / Number(TOKEN)).toFixed(amount < 1000n * TOKEN ? 4 : 2);
  $("earned").textContent = coins(sum);
  $("rest").textContent = coins(whole - sum);
  const share = (part: bigint) => (now && whole ? String(Number((part * 10_000n) / whole) / 10_000) : "0");
  $("tape").style.setProperty("--earned", share(sum));
  $("tape").style.setProperty("--paid", share(landed()));
  requestAnimationFrame(count);
}

/** Where whoever is paid sees it, and can take the money out. */
const page = (id: bigint) => `${location.origin}${location.pathname}?stream=${flyby.status.operator}-${id}-${mark}`;

let isRead = false;
async function read() {
  if (watched) {
    const id = BigInt(watched);
    const found = isEarlier ? undefined : await me.look(id);
    return { mine: 0n, approved: false, found: found && { ...found, id }, place: undefined };
  }
  if (!signIn.who) return { mine: 0n, approved: false, found: undefined, place: undefined };
  const place = me.place;
  const [mine, approved, found] = await Promise.all([me.balance(), me.approved(), place && me.look(place.session)]);
  return { mine, approved, found: found && { ...found, id: place!.session }, place };
}

function show({ mine, approved, found, place }: Awaited<ReturnType<typeof read>>) {
  // The list of another stream goes at once: finding this one's can take a while.
  if (found?.id !== now?.id) {
    $("payouts").replaceChildren();
    put = watched ? 0n : me.put;
    took = "";
    [links, proving, sent, awaited] = [{}, undefined, undefined, ""];
  }
  [balance, ready, now, shown, isRead] = [mine, approved && mine >= TOKEN, found, place, true];
  if (now && !now.over && put !== all()) {
    put = all();
    if (!watched) me.put = put;
  }
  if (now && !now.paid) arrived.set(now.id, 0n);
  if (now?.over && place && !checked.has(now.id)) void compare(place);
  if (isAsking && now && !now.over) {
    isAsking = false;
    $("steps").hidden = true;
    say("");
  }
  draw();
  void list();
  void follow();
  void prove();
}

/** What is looked for, and all that Stellar has paid the worker by now. */
let [proving, sent]: [{ what: string } | undefined, bigint | undefined] = [undefined, undefined];
/** Finds its transactions, and goes on ever more slowly while Stellar's servers don't show them. They forget them after about a week. */
async function prove() {
  if (!now || !network.passphrase.startsWith("Test")) return;
  const one = now, total = sent, mine = { what: `${one.id} ${one.over} ${total}` };
  if (proving?.what === mine.what) return;
  proving = mine;
  for (let i = 0; ; i++) {
    const found = await linksOf(flyby.status, { home: contracts.home, app }, { ...one, to: fromEngine(one.to) }, total)
      .catch((e): Links => (console.warn("Could not find its transactions:", e), {}));
    if (proving !== mine) return;
    links = { ...links, ...found };
    draw();
    if (found.terms && (total === undefined || found.payout) && (!one.over || found.end)) return;
    await new Promise((done) => setTimeout(done, Math.min(600_000, 5000 * 2 ** Math.max(0, i - 5))));
    if (proving !== mine) return;
  }
}

/** The payout that is waited for. */
let awaited = "";
/** Says that money is with the worker only once Stellar has paid it. */
async function follow() {
  if (!now?.paid) return;
  const { id, paid, to } = now, mine = payoutsOf(now);
  if (awaited === mine) return;
  awaited = mine;
  const has = (amount: bigint) => {
    // One that the page has not read yet may be on its way as well.
    const there = amount > 0n ? amount : 0n;
    if (!arrived.has(id) || arrived.get(id)! < there) {
      arrived.set(id, there);
      // The link so far is of less money. The search goes on for the others.
      if (now?.id === id && sent !== undefined) {
        [links, sent] = [{ ...links, payout: undefined }, undefined];
        void prove();
      }
    }
    draw();
  };
  try {
    const total = await me.landed(id, fromEngine(to), (coming) => has(paid - coming));
    if (total === undefined) {
      tooOld = mine;
      return draw();
    }
    has(paid);
    // An answer that comes late is of an older payout.
    if (now?.id !== id || arrived.get(id)! > paid) return;
    sent = total;
    void prove();
  } catch (e) {
    console.warn("Could not see the payout on Stellar:", e);
    // Once it is over nothing else happens that would have it looked at again.
    setTimeout(() => {
      if (awaited !== mine) return;
      awaited = "";
      void follow();
    }, 5000);
  }
}

/** Streams that paid more than was signed, as Stellar says, and those it was asked about. */
const broken = new Set<bigint>(), checked = new Set<bigint>();
async function compare(place: Place) {
  checked.add(place.session);
  if (!(await me.broke(place))) return;
  broken.add(place.session);
  draw();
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
      // The line above has a single one.
      $("payouts").replaceChildren(...(sent.length > 1 ? sent.slice(0, SHOWN) : []).map((text) => {
        const row = document.createElement("li");
        row.textContent = text;
        return row;
      }));
    }
  } finally {
    listing = false;
  }
}

/** Of a stream that is over, which changes no more: its payouts take the whole of the past to find. */
let final: { id: bigint; paid: bigint; sent: string[] } | undefined;

/** What was sent to the worker so far, newest first. */
async function payouts({ id, paid, over, ends, time }: NonNullable<typeof now>) {
  if (!paid) return [];
  if (over && final?.id === id && final.paid === paid) return final.sent;
  // What none of them paid went out as it ended.
  const rest = (seen: bigint[]) => paid - seen.reduce((sum, amount) => sum + amount, 0n);
  const told = (amount: bigint) => `${xlm(amount)} XLM`;
  let oldest = undefined as bigint | undefined;
  const collected = await past(
    flyby.client,
    [CollectEvent.filter({ addresses: [app], topics: { stream: id } })],
    (event) => CollectEvent.decode(event)?.fields.amount,
    (seen) => rest(seen) <= 0n || (!over && seen.length >= SHOWN),
    Infinity,
    undefined,
    undefined,
    (block) => { oldest = block; },
  );
  if (!over) return collected.map(told);
  const last = rest(collected);
  // Its time began with its first money, before any payout.
  if (oldest !== undefined && last > 0n && (await beganAt(flyby.client, oldest)) > Number((ends - time) / 1_000_000n)) {
    // Few enough that the long line has room.
    const newest = collected.slice(0, SHOWN / 2);
    final = { id, paid, sent: [...newest.map(told), `${told(rest(newest))} in earlier payouts or at the end`] };
  } else final = { id, paid, sent: (last > 0n ? [last, ...collected] : collected).map(told) };
  return final.sent;
}

const { open } = startMoney({ flyby, me, signIn, name: "stream", coins: ["XLM"], say, changed: () => void again().catch(console.warn), inPlay: () => (!watched && now && !now.over ? "What your stream doesn't pay out goes back to your account on Stellar when it ends." : "") });
$("out").onclick = () => void open();
const isAddress = (text: string) => StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);
const NOT_OURS = "We can't tell whose an address that starts with C is. Only pay one that its owner gave you.";
const NO_ADDRESS = "That isn't a Stellar address. One has 56 letters and digits, and starts with G or C.";
/** Says so as soon as it cannot become one, or once they are done with it. */
function check(isDone: boolean) {
  const text = value("to").trim();
  $("wrong").textContent = StrKey.isValidContract(text) && text !== signIn.who?.address ? NOT_OURS : !text || isAddress(text) || (!isDone && /^[GC][A-Z2-7]{0,54}$/.test(text)) ? "" : NO_ADDRESS;
}
$("to").addEventListener("input", () => check(false));
onlyCloses($("rate"), $("time"), $("to"));
$("to").addEventListener("change", () => check(true));

/** What is waited for between the press and the first coin, one after the other. */
function reached(step: number) {
  $("steps").hidden = false;
  [...$("steps").children].forEach((one, i) => { one.className = i < step ? "done" : i === step ? "now" : ""; });
}
on("open", "", () => start().finally(() => { $("steps").hidden = !isAsking; }));
/** For whom and when Stellar was asked, by a press that came too late for the passkey. */
let looked: { of: string; at: number } | undefined;
async function start() {
  const [rate, time] = [typed(value("rate")), seconds()];
  if (!(time > 0)) throw new Told("Enter for how many seconds it runs, as digits only.");
  if (time > LONGEST) throw new Told(`It can run for ${LONGEST.toLocaleString("en")} seconds at most, just under three days.`);
  if (rate * BigInt(time) < LEAST) throw new Told(`A stream starts with ${exact(LEAST)} XLM at least. Enter more for each second, or a longer time.`);
  const named = value("to").trim() && addressIn(value("to"), flyby.status, true);
  if (isRefused(named)) return "Somebody else may be able to spend from this address, so our apps send nothing to it. Enter another one.";
  if (!signIn.who) {
    // Before anything else: who does not sign in leaves nothing behind.
    try {
      await signIn.need(JSON.stringify(FIELDS.map(value)));
    } catch (e) {
      if (e instanceof NotSignedIn) return "";
      throw e;
    }
  }
  const who = await signIn.need();
  reached(0);
  // On a slow line the passkey would never be asked for in time if the second press asked all of this again. What it asks is
  // whether another one was opened meanwhile, which is a single question.
  const isLooked = looked?.of === `${who.address} ${named}` && performance.now() - looked.at < 60_000;
  const isComing = await found().catch((e) => {
    console.warn("Could not read Stellar:", e);
    throw new Told("Stellar didn't answer, so nothing was started. Try again in a moment.");
  });
  if (now && !now.over) return RUNS;
  if (isComing) {
    isAsking = false;
    lookOut();
    return "You signed a stream that is still on its way to the session. It shows here when it arrives.";
  }
  const takes = rate * BigInt(time);
  let late: Late | undefined;
  if (!ready || (takes > balance && takes <= most())) {
    say("Getting your test money");
    me.takes = takes > TOKEN ? takes : TOKEN;
    try {
      await signIn.moneyAgain(say);
    } catch (e) {
      if (!ready) throw e;
      console.warn("No more test money:", e);
      late = e instanceof Late ? e : undefined;
    }
    await again();
  }
  if (takes > balance) throw late ?? new Told(`This takes ${xlm(takes)} XLM, and you have ${xlm(balance)}. Enter less, or add some from Stellar under "Your money".`);
  const [hasMemo, isStuck] = named && !isLooked ? await Promise.all([
    needsMemo(network, named), isLocked(network, named),
    // Their own is looked at before they pay.
    StrKey.isValidContract(named) && named !== who.address ? passkeyAt(network, named) : undefined,
  ]) : [];
  if (hasMemo) throw new Told("That address needs a memo, as an exchange's does, and a stream can't carry one. Enter another address.");
  if (isStuck) throw new Told(`${LOCKED} Enter another address.`);
  // A payment of less than 1 XLM can't open an account, and a pause or an early end can leave less than that.
  if (named && !isLooked && (await isNew(named))) {
    say("Opening their account on Stellar");
    await patient(() => friendbot(network, named), say);
  }
  // Side by side, as the device asks for a passkey only soon after the press.
  await together(say, async (say) => isLooked || payable(network, who, xlmOnStellar, say), (say) => patient(() => me.prepare(), say));
  reached(1);
  looked = undefined;
  if (isTooLate(who)) {
    looked = { of: `${who.address} ${named}`, at: performance.now() };
    return READY;
  }
  say(`Signing the terms on Stellar: ${confirm(who)}`);
  const id = await me.open(who, named || who.address, rate, time).catch((e) => {
    if (!(e instanceof NoAnswer)) throw e;
    console.warn(e);
  });
  if (id === undefined) {
    lookOut();
    return "No answer yet, so your stream may be signed. This page looks for it, for two minutes at most.";
  }
  reached(2);
  say("Signed. Putting the money in, then it pays");
  await again();
  await me.fund(id, clock.now());
  await again();
  say("");
  return "";
}
/** Whether Stellar has no such account yet. */
async function isNew(address: string) {
  if (!address.startsWith("G")) return false;
  const account = new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() });
  return !(await openRpc(network).getLedgerEntries(xdr.LedgerKey.account(account))).entries.length;
}
on("fund", "Adding the money", async () => {
  const { id } = now!;
  // What is left of it goes to this account.
  await signIn.who?.seenLately?.(() => say(`${CONFIRM}.`));
  await me.fund(id, clock.now());
  await again();
  say("");
  return now?.id === id ? "" : "The money is in the stream that you added it to. This page now shows one that another tab opened since.";
});
/** Whoever only has the link never needed anything of the session before, and one that is nearly full gives them nothing. */
const prepared = (whatElse: string) => patient(() => me.prepare(), say).catch((e) => {
  throw /run out of room/.test(String(e)) ? new Told(`The session is nearly full. ${whatElse}`) : e;
});
on("collect", "Sending it to Stellar", async () => {
  const { id } = now!;
  if (watched) await prepared("Your pay comes by itself when the stream ends, or the payer can press Pay it out now.");
  await me.collect(id);
  // Until that is read, there seems to be as much to send as before.
  await again();
  say("");
  return "";
});
on("pause", "", async () => {
  [held, own] = [undefined, own + 1];
  const isStopping = !now!.paused, from = performance.now();
  await me.pause(now!.id, isStopping);
  took = `The session had it ${((performance.now() - from) / 1000).toFixed(2)} s after your press.`;
  await again();
  return "";
  // Both can wait for Stellar for a while, and the worker goes on earning until then.
}, ["end"]);
$("copy").addEventListener("click", () => {
  navigator.clipboard.writeText(page(now!.id)).then(() => {
    $("copy").textContent = "Copied";
    setTimeout(() => { $("copy").textContent = "Copy link"; }, 1500);
  }, () => say("Your browser doesn't let the page copy. Open their page and copy its address."));
});
/** The stream whose pay an end has stopped, as far as anybody knows, and not the payer. */
let held: bigint | undefined;
/** The stream that Stellar was asked to end, or may have been. Its pay goes on only if the payer presses that. */
let asked: bigint | undefined;
/** How often the payer pressed Pause or Go on. From then on that counts, and not what an end they may decline does with the pay. */
let own = 0;
/** The last press of "end". */
let ending: symbol | undefined;
/** What the session is asked for an end, one after the other. The first is sent at once. */
let asking: Promise<void> | undefined;
function ask(work: () => Promise<void>) {
  const mine = (asking = asking ? asking.then(work) : work());
  void mine.then(() => { if (asking === mine) asking = undefined; });
}
/** Stops the pay for an end that is about to be signed. Gives what has it go on if that is not signed. */
function hold(id: bigint) {
  const mine = (ending = Symbol()), before = own;
  ask(async () => {
    if (own !== before) return;
    try {
      await me.pause(id, true);
      void again();
    } catch (e) {
      console.warn("Could not pause it:", e);
      if (!(e instanceof NoAnswer)) return;
    }
    if (own === before) held = id;
  });
  return (e: unknown) => ask(async () => {
    if (ending !== mine || held !== id) return;
    try {
      await me.pause(id, false);
      held = undefined;
      void again();
    } catch (why) {
      console.warn("Could not go on:", why);
      if (ending === mine && now?.id === id && !now.over) say(`${whyNot(e, REFUSED)} The pay may be paused now. If it is, press Go on.`);
    }
  });
}
on("end", "Asking Stellar to end it", async () => {
  const { id, paused } = now!, place = shown!;
  const who = await signIn.need();
  // Beside the request, as the device asks for a passkey only soon after the press.
  const goOn = isMine() && left() > 0 && all() > 0n && (!paused || held === id) ? hold(id) : undefined;
  say(`${goOn && !paused ? "The pay stops now. " : ""}Asking Stellar to end it: ${confirm(who)}`);
  try {
    await me.end(who, place, () => say(`${CONFIRM}.`));
    asked = id;
  } catch (e) {
    // Without an answer it may end all the same, and then nothing more is to be earned. Else the page doesn't wait for the session.
    if (e instanceof NoAnswer) asked = id;
    else if (asked === id) throw new Told(`${whyNot(e, REFUSED)} What you asked before may still end it.`, { cause: e });
    else goOn?.(e);
    throw e;
  }
  say("Stellar has your request. Waiting for the session to act on it");
  const over = await ended(() => me.look(id));
  if (!over) return `Stellar has your request, but the session hasn't acted on it.${now?.paused || left() <= 0 ? "" : " Until it does, the worker goes on earning."}`;
  await again();
  say("");
  return "";
});

on("close", "Paying what was earned", async () => {
  if (watched) await prepared("The payer can press Pay both sides out.");
  await me.close(now!.id);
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
      const funded = FundEvent.decode(e);
      if (funded) void heard(funded.topics.stream);
    }
    return ours;
  },
});

/** Reads how things stand, and if no stream runs that was opened here, looks for one that another browser opened. */
async function found() {
  await again();
  if (watched || !signIn.who || (now && !now.over)) return false;
  const isComing = await me.find(signIn.who.address);
  await again();
  return isComing;
}
let seeking: ReturnType<typeof setTimeout> | undefined;
/** The same every 5 seconds, as long as Stellar is silent, one is on its way to the session, or one may be signed. */
async function seek() {
  const isComing = await found().catch((e) => (console.warn("Could not read Stellar:", e), true));
  clearTimeout(seeking);
  const isHere = !!now && !now.over;
  if (!isHere && (isComing || performance.now() < lookUntil)) {
    seeking = setTimeout(() => void seek(), 5000);
    return;
  }
  if (lookUntil) say(isHere ? "" : "Stellar shows no stream from you yet. You can start again. If the first one still arrives, it ends by itself after ten minutes, with no money in it.");
  lookUntil = 0;
  draw();
}
/** One may be signed. Stellar can take a while to show it. */
function lookOut() {
  lookUntil = performance.now() + 120_000;
  clearTimeout(seeking);
  seeking = setTimeout(() => void seek(), 5000);
}
/** Money went into a stream. If none runs here, it may be theirs, from another browser. */
async function heard(id: bigint) {
  if (watched || !signIn.who || (now && !now.over)) return;
  const one = await me.look(id).catch((e) => console.warn("Could not see whose stream it is:", e));
  if (!one || one.over || fromEngine(one.payer) !== signIn.who.address) return;
  lookOut();
  await seek();
}
signIn.onChange(() => {
  // Whoever is here now signed nothing.
  lookUntil = 0;
  void seek();
});
void seek();
/** Its timer may never come. By a clock that is fast its time would seem up, so this waits for the session's. */
const closeLate = closer(() => (late() && clock.isTold ? now!.id : undefined), (id) => me.close(id).then(again));
setInterval(() => { draw(); closeLate(); }, 250);
$("notice").textContent = "";
draw();
count();

// The page started over for whoever signed in, so what they pressed is pressed again.
const wanted = signIn.wanted();
if (wanted !== undefined) {
  // They may be watching their first money come, or close that.
  const isIn = await signIn.need().then(seek).then(() => true, () => false);
  FIELDS.forEach((id, i) => { $<HTMLInputElement>(id).value = JSON.parse(wanted)[i]; });
  if (now && !now.over) say(RUNS);
  else if (isIn) $("open").click();
}
