import "./shell.ts";
import { type Flyby, NotTaken, openFlyby, refusal, type StellarSigner } from "@flyby/sdk";
import { able } from "../../apps/buttons.ts";
import { whenMoved } from "../../apps/moved.ts";
import { Told } from "../../apps/money.ts";
import { connect as connectWallet, WalletError } from "../../apps/wallet.ts";
import { whyNot } from "../../apps/why.ts";
import { hero } from "./hero.ts";
import { forget, keep, kept, keptOf, leftBehind, whereIs } from "./kept.ts";
import { learnNames, nameOf, ownContracts, txLink } from "./entries.ts";
import { type Entry, readHub } from "./ledger.ts";
import { GATEWAY, isLow, isResting, type Ledger, onBlock, onLedger, onSession, outOfReach, paceText, way } from "./pulse.ts";
import { tapsOn } from "./taps.ts";
import { TIMER, Trip } from "../../apps/starter/src/trip.ts";

const SHOWN = 8;
const WALLET_LOOK = {
  background: "#0f1011",
  "background-secondary": "#1a1b1e",
  "foreground-strong": "#f7f8f8",
  foreground: "#b4b8c0",
  "foreground-secondary": "#8a8f98",
  primary: "#e9eaeb",
  "primary-foreground": "#08090a",
  border: "#34363c",
  "border-radius": "10px",
  "font-family": '"Geist Variable", sans-serif',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let trip: Trip | undefined;
/** For watching: a page left open must not keep the session at full speed. */
let quiet: Flyby;
/** Below nought while it is not known. */
let onStellar = 0n;
let onSessionNow = 0n;
let adds: number[] = [];
/** What the page says an add takes. */
let perTap = 0;
/** Calls that changed the counter on this flight. A timer or a die is one, whatever it adds. */
let calls = 0;
let ledger = 0;
let leftAt = 0;
let busy = false;
const recent: Entry[] = [];

const spent = (ms: number) => (ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Adds a line on top, or rewrites the one with this `id`. */
function log(what: string, value: string | Node, id?: string) {
  const old = id && document.getElementById(id);
  const line = old || document.createElement("li");
  if (id) line.id = id;
  const [name, result] = [document.createElement("span"), document.createElement("b")];
  name.textContent = what;
  result.append(value);
  line.replaceChildren(name, result);
  if (!old) $("log").prepend(line);
}

function show() {
  const isKnown = onStellar >= 0n;
  $("there").textContent = isKnown ? String(onStellar) : "–";
  $("here").textContent = trip?.delegation === undefined || !isKnown ? "–" : String(onSessionNow);
  able($("commit"), !busy && onSessionNow !== onStellar);
  able($("home"), !busy);
  if (quiet) for (const id of ["go", "own"]) able($(id), !busy);
  // A trip that did not get away is tried again with the account it began with.
  $("own").hidden = trip !== undefined;
}

/** Runs one step at a time and says what went wrong if it fails. */
async function step(waiting: string, work: () => Promise<void>, failed: (e: unknown) => void) {
  if (busy) return;
  busy = true;
  $("notice").textContent = waiting;
  show();
  const start = performance.now();
  const clock = setInterval(() => ($("waited").textContent = `${Math.floor((performance.now() - start) / 1000)} s`), 1000);
  try {
    await work();
    $("notice").textContent = "";
  } catch (e) {
    console.error(e);
    failed(e);
    $("notice").textContent = whyNot(e);
  } finally {
    clearInterval(clock);
    $("waited").textContent = "";
    busy = false;
    show();
  }
}

async function watchCount(flying: Trip) {
  while (trip === flying) {
    try {
      const now = document.hidden || $("aboard").inert ? onSessionNow : await flying.here(quiet.client);
      // On its way home the session forgets the count before Stellar has it.
      if (trip === flying && !$("aboard").inert && now !== onSessionNow && now > 0n) {
        onSessionNow = now;
        hero.change(String(now));
        show();
      }
    } catch (e) {
      console.warn("Could not read the counter:", e);
    }
    await new Promise((done) => setTimeout(done, 60));
  }
}

const taps = tapsOn($("notice"));
function play(work: () => Promise<unknown>, done: (ms: number) => void) {
  const start = performance.now();
  return taps(() => work().then(() => done(performance.now() - start)), (e) => {
    console.error(e);
    return e instanceof NotTaken ? whyNot(e) : refusal(e) ? "The session refused that. Try again." : "No answer. If it went through, it will show here.";
  });
}

function added(ms: number) {
  adds.push(ms);
  calls++;
  perTap = adds.toSorted((a, b) => a - b)[adds.length >> 1]!;
  log(`Added 1, ${adds.length} time${adds.length > 1 ? "s" : ""}`, `${spent(perTap)} each`, "adds");
  $("tap").textContent = spent(perTap);
}

async function choose() {
  $("notice").textContent = "";
  try {
    return await connectWallet(WALLET_LOOK);
  } catch (e) {
    console.warn(e);
    $("notice").textContent =
      e instanceof WalletError ? "No wallet connected." : "The wallet list didn't load. Try again.";
  }
}

/** Made for a visitor whose pointer is on the button, so that it is ready when they press it. */
let spare: Trip | undefined;
/** One for each visit, as the faucet makes only a few accounts for a network in an hour. */
let hadSpare = false;

type Contracts = Awaited<ReturnType<typeof ownContracts>>;
const LOOKING = "Looking for the counter you started";

/** The counter that this browser locked before a reload, or in another tab. */
function earlier(flyby: Flyby, contracts: Contracts) {
  const found = kept(contracts);
  return found && new Trip(flyby, contracts, found.owner, found.key);
}

function aboard(flying: Trip) {
  hero.away();
  lastFlight = flying.delegation;
  // Stellar's events may have told of it before the call returned.
  recent.forEach(logFlight);
  $("go").hidden = true;
  $("aboard").hidden = false;
  void watchCount(flying);
}

/** Goes on with a counter whose keys were kept, or says how it came home. Otherwise says why there is nothing to go on with. */
async function goOn(flying: Trip, contracts: Contracts) {
  const found = keptOf(contracts, flying);
  if (!found) return "never";
  const where = await whereIs(flying, found);
  if (where === "home") landed(await flying.there());
  if (where !== "up") return where;
  keep(contracts, flying, true);
  [onStellar, onSessionNow] = await Promise.all([flying.there(), flying.here()]);
  hero.leave(String(onStellar));
  aboard(flying);
  hero.change(String(onSessionNow));
  // How many ledgers closed since it left is not known.
  leftAt = Infinity;
  log("Your counter is still on Flyby", String(onSessionNow));
  return where;
}

/** After a reload. */
function pickUp(flying: Trip, contracts: Contracts) {
  [trip, onStellar] = [flying, -1n];
  return step(
    LOOKING,
    async () => {
      const where = await goOn(flying, contracts);
      if (where === "not yet") throw new Told("Your counter didn't start. Try again.");
      if (where !== "never") return;
      forget(flying);
      [trip, onStellar] = [undefined, 0n];
    },
    () => {},
  );
}

function sendUp(flyby: Flyby, contracts: Contracts, wallet?: StellarSigner) {
  const start = performance.now();
  const again = !wallet && !trip ? earlier(flyby, contracts) : undefined;
  return step(
    wallet ? "Preparing your counter" : again || (trip && keptOf(contracts, trip)) ? LOOKING : "Making you a test account on Stellar",
    async () => {
      if (!trip) {
        $("log").replaceChildren();
        [onStellar, onSessionNow, adds, calls] = [again ? -1n : 0n, 0n, [], 0];
        trip = again ?? ((!wallet && spare) || new Trip(flyby, contracts, wallet));
        spare = undefined;
        show();
      }
      // One that is not locked yet is locked with the same account, so Stellar takes only one of two tries.
      const where = await goOn(trip, contracts);
      if (where === "up" || where === "home") return;
      await trip.prepare();
      onStellar = onSessionNow = await trip.there();
      $("notice").textContent = "Locking it on Stellar, so that only Flyby can change it. This takes 5 to 10 seconds";
      // What Stellar still tells of the last flight is not about this one.
      lastFlight = undefined;
      await flyby.hasRoom();
      // From here on it may be locked, whatever the answer is.
      if (!keep(contracts, trip)) {
        trip = undefined;
        throw new Told("Another tab has just started a counter. Reload this page to see it.");
      }
      hero.leave(String(onStellar));
      await trip.handOver();
      keep(contracts, trip, true);
      aboard(trip);
      leftAt = ledger;
      log("Your counter is on Flyby", spent(performance.now() - start));
      $("add").focus({ preventScroll: true });
    },
    (e) => {
      hero.stay(false);
      // Nothing was sent, so the next try may be from another account.
      if (e instanceof WalletError) trip = undefined;
    },
  );
}

function commit(flying: Trip) {
  const start = performance.now();
  return step(
    "Saving the count on Stellar. You can keep adding",
    async () => {
      onStellar = await flying.commit();
      log(`Stellar now holds ${onStellar}`, spent(performance.now() - start));
    },
    () => {},
  );
}

function bringHome(flying: Trip) {
  const start = performance.now();
  return step(
    "Sending the total back to Stellar. This takes 5 to 10 seconds",
    async () => {
      $("aboard").inert = true;
      hero.settle();
      landed(await flying.bringHome(), start);
    },
    () => {
      $("aboard").inert = false;
      hero.stay(true);
      void landLate(flying, start);
    },
  );
}

/** `start` is when its release was asked for, if this page did. */
function landed(count: bigint, start?: number) {
  onStellar = count;
  forget(trip!);
  hero.land(String(count));
  log(`Back on Stellar with ${onStellar}`, start === undefined ? "" : spent(performance.now() - start));
  if (ledger > leftAt) log("Stellar ledgers closed while it was away", String(ledger - leftAt));
  // Stellar closes a ledger about every five seconds. For a few calls the way there and back takes as long.
  if (calls >= 10) log(`On Stellar alone, one a ledger, your ${calls} calls take about`, spent(calls * 5000));
  trip = undefined;
  const wasAboard = !$("aboard").hidden;
  $("aboard").inert = false;
  $("aboard").hidden = true;
  $("go").hidden = false;
  $("go").textContent = "Start another";
  // On a page that has only just opened, nobody is at the controls yet.
  if (wasAboard) $("go").focus({ preventScroll: true });
}

/** Reads what Stellar holds after a commit, which another tab may have asked for, or this one before a reload. */
async function reread(flying: Trip) {
  const count = await flying.there().catch(() => 0n);
  if (trip !== flying || count <= onStellar) return;
  onStellar = count;
  show();
}

/** A counter that was given up on may still come home, and one may be released from another tab, or by the session. */
async function landLate(flying: Trip, start?: number) {
  for (let gone = 0; trip === flying; ) {
    await new Promise((done) => setTimeout(done, 2000));
    if (busy || document.hidden) continue;
    const isAway = await flying.isAway().catch(() => true);
    gone = isAway ? 0 : gone + 1;
    // A server of Stellar's may be a ledger behind another.
    if (gone < 3) continue;
    const count = await flying.there().catch(() => undefined);
    if (count === undefined || busy || trip !== flying) continue;
    landed(count, start);
    $("notice").textContent = "";
    show();
  }
}

let lastFlight: bigint | undefined;

/** Writes the event in the visitor's log if it is about their flight. */
function logFlight(e: Entry) {
  // A hand-over's place in line is the record's number from then on.
  const flight = e.fields.delegation ?? (e.name === "delegated" ? e.fields.arrival : undefined);
  if (flight === undefined || flight !== lastFlight) return;
  if (e.name === "delegated" || e.fields.released) hero.told(e.ledger, !!e.fields.released);
  log(`${nameOf(e)}, in ledger ${e.ledger}`, txLink(e.tx), e.id);
  if (trip?.delegation !== flight) return;
  if (e.fields.released || e.name === "rolled_back") void landLate(trip);
  else if (e.name === "committed") void reread(trip);
}

function takeEntries(entries: Entry[], latest: number) {
  ledger = latest;
  for (const e of entries) {
    logFlight(e);
  }
  recent.push(...entries);
  recent.splice(0, recent.length - SHOWN);
}

const NO_COUNTER = "The counter on this page isn't set up. Trying again.";

async function start() {
  const expect = await ownContracts().catch(() => {
    throw new Error(NO_COUNTER);
  });
  // A session in the place of the one that this page was made for has no such counter.
  const flyby = await openFlyby(GATEWAY, { expect });
  quiet = await openFlyby(GATEWAY, { background: true, expect });
  const contracts = await learnNames(flyby.status);
  void readHub(flyby.status, takeEntries);
  onSession((s) => s && flyby.saw(BigInt(s.block), s.asked), 1000);

  const near = () => {
    if (trip || spare || busy || hadSpare || kept(contracts)) return;
    hadSpare = true;
    spare = new Trip(flyby, contracts);
    // If it fails it is tried again, and said, once they press.
    spare.prepare().catch(console.warn);
  };
  // Each is one of the few accounts that the faucet makes for a network in an hour, so not for whoever only passes by.
  $("go").addEventListener("pointerenter", near);
  $("go").onclick = () => void sendUp(flyby, contracts);
  $("own").onclick = async () => {
    if (busy) return;
    const wallet = await choose();
    if (wallet) void sendUp(flyby, contracts, wallet);
  };
  $("add").onclick = () => trip && void play(trip.add, added);
  $("timer").onclick = () =>
    trip && void play(trip.count, (ms) => (calls++, log(`Timer set: ${TIMER.times} adds, ${TIMER.ms} ms apart`, spent(ms))));
  $("roll").onclick = () => trip && void play(trip.roll, (ms) => (calls++, log("Asked for a dice roll", spent(ms))));
  $("commit").onclick = () => trip && onSessionNow !== onStellar && void commit(trip);
  $("home").onclick = () => trip && void bringHome(trip);
  show();
  $("notice").textContent = "";
  if (leftBehind(contracts)) log("The session that held your last counter has ended", "");
  const flying = earlier(flyby, contracts);
  if (flying) void pickUp(flying, contracts);
}

$("still").onclick = () => {
  hero.paused = !hero.paused;
  $("still").textContent = hero.paused ? "Play" : "Pause";
};
whenMoved("/counter.json", () => location.reload());
onBlock((block) => ($("block").textContent = block), () => hero.paused || matchMedia("(prefers-reduced-motion: reduce)").matches);
onSession((s, crowded) => {
  $("pace").textContent = !s
    ? crowded ? "Too many calls from your network" : "Not answering"
    : s.perSecond === undefined ? "Measuring its pace" : isResting(s)
      ? isLow(s.status) ? `${paceText(s)} blocks a second, to save room` : `Resting at ${paceText(s)} blocks a second. Any call wakes it`
      : `${paceText(s)} blocks a second now`;
  if (!s && !closed) $("layer").textContent = "Its address comes from the session";
}, 1000);
onLedger((l) => {
  closed = l;
  if (!l) return ($("layer").textContent = "Stellar isn't answering");
  $("ledger").textContent = l.sequence.toLocaleString("en");
  if (hero.paused) tellLedger();
});
let closed: Ledger | undefined;
setInterval(() => hero.paused || tellLedger(), 100);
setInterval(() => ($("way").textContent = way.text(perTap)), 500);
function tellLedger() {
  if (!closed) return;
  const every = closed.everyMs ? `One every ${(closed.everyMs / 1000).toFixed(1)} s, the` : "The";
  $("layer").textContent = `${every} last ${Math.max(0, (performance.now() - closed.at) / 1000).toFixed(1)} s ago`;
}
const connect = () =>
  start().catch((e) => {
    console.error(e);
    $("notice").textContent = e.message === NO_COUNTER ? NO_COUNTER : `${outOfReach(e instanceof NotTaken)}.${e instanceof NotTaken ? "" : " Trying again."}`;
    setTimeout(connect, 3000);
  });
void connect();
