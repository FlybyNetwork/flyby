import "./shell.ts";
import { type Flyby, engineAddress, NotTaken, openFlyby, refusal, type StellarSigner } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { able } from "../../apps/buttons.ts";
import { whenMoved } from "../../apps/moved.ts";
import { connect as connectWallet, WalletError } from "../../apps/wallet.ts";
import { hero } from "./hero.ts";
import { learnNames, nameOf, ownContracts, txLink } from "./entries.ts";
import { type Entry, readHub } from "./ledger.ts";
import { GATEWAY, isLow, isResting, type Ledger, onBlock, onLedger, onSession, outOfReach, paceText } from "./pulse.ts";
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
let onStellar = 0n;
let onSessionNow = 0n;
let adds: number[] = [];
/** Changes on this flight, also those of a timer and a die. */
let changes = 0;
/** When the last timer was set. */
let timed = -Infinity;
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
  $("there").textContent = String(onStellar);
  $("here").textContent = trip?.delegation === undefined ? "–" : String(onSessionNow);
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
    const why = e instanceof Error ? e.message : String(e);
    $("notice").textContent =
      e instanceof WalletError
        ? "Your wallet did not sign, so nothing was sent. Try again."
        : e instanceof NotTaken ? `${why}.` : `That did not work: ${why.slice(0, 160)}. Try again.`;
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
      // On its way home the session forgets the count before Stellar has it.
      const now = document.hidden || $("aboard").inert ? onSessionNow : await flying.here(quiet.client);
      if (trip === flying && !$("aboard").inert && now !== onSessionNow) {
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

async function play(work: () => Promise<unknown>, done: (ms: number) => void) {
  const start = performance.now();
  try {
    await work();
    done(performance.now() - start);
  } catch (e) {
    console.error(e);
    $("notice").textContent = e instanceof NotTaken ? `${e.message}.` : refusal(e) ? "The session refused that. Try again." : "No answer. If it landed, it will show here.";
  }
}

function added(ms: number) {
  adds.push(ms);
  changes++;
  const middle = adds.toSorted((a, b) => a - b)[adds.length >> 1]!;
  log(`Added 1, ${adds.length} time${adds.length > 1 ? "s" : ""}`, `${spent(middle)} each`, "adds");
  $("tap").textContent = spent(middle);
}

async function choose() {
  $("notice").textContent = "";
  try {
    return await connectWallet(WALLET_LOOK);
  } catch (e) {
    console.warn(e);
    $("notice").textContent =
      e instanceof WalletError ? "No wallet connected." : "The wallet list did not load. Try again.";
  }
}

/** Where this tab keeps the keys to its test counter while that is away. */
const FLYING = "counter-flying";
/** Stellar may take a hand-over this long after it was sent, also when the page that sent it is gone. */
const LANDS_MS = 60_000;

const isTest = (flying?: Trip) => flying?.owner instanceof Keypair;

/** `sent` is when its hand-over was sent, and 0 once that has landed. */
function keep({ owner, key, contracts }: Trip, sent: number) {
  if (!(owner instanceof Keypair)) return;
  const kept = { home: contracts.home, sent, stellar: [...owner.rawSecretKey()], engine: [...key] };
  try {
    sessionStorage.setItem(FLYING, JSON.stringify(kept));
  } catch (e) {
    console.warn("A reload will lose the counter:", e);
  }
}

function kept(flyby: Flyby, contracts: { home: string; app: string }) {
  try {
    const { home, sent, stellar, engine } = JSON.parse(sessionStorage.getItem(FLYING) ?? "{}");
    if (home !== contracts.home) return;
    const found = new Trip(flyby, contracts, Keypair.fromRawEd25519Seed(Uint8Array.from(stellar)), Uint8Array.from(engine));
    return { found, sent: Number(sent) };
  } catch (e) {
    console.warn("No counter to go on with:", e);
  }
}

const forget = () => {
  try {
    sessionStorage.removeItem(FLYING);
  } catch {
    // Then there was none.
  }
};

/** Goes on with the test counter that this tab had up before a reload, or tells how it came home. */
async function pickUp(flyby: Flyby, contracts: { home: string; app: string }) {
  const { found, sent } = kept(flyby, contracts) ?? {};
  if (!found) return;
  const looking = "Looking for your counter";
  $("notice").textContent = looking;
  // Unless the visitor sends up another one meanwhile.
  for (; !trip; await new Promise((done) => setTimeout(done, 2000))) {
    if (busy || document.hidden) continue;
    try {
      const isUp = await found.resume();
      const isComing = !isUp && !!sent && Date.now() - sent < LANDS_MS;
      const [count, now] = await Promise.all([found.there(), isUp ? found.here(quiet.client) : 0n]);
      if (trip) return;
      if (busy || isComing) continue;
      if ($("notice").textContent === looking) $("notice").textContent = "";
      if (isUp) {
        [trip, onStellar, onSessionNow] = [found, count, now];
        keep(found, 0);
        lastFlight = found.delegation;
        // How many ledgers closed since it left is not known.
        leftAt = Infinity;
        log("Your counter is still on the session", String(now));
        recent.forEach(logFlight);
        aboard(found);
        // The reload may have come just after it was asked home.
        void landLate(found);
      } else {
        forget();
        // One whose hand-over never landed was not away.
        if (!sent) {
          onStellar = count;
          log(`Home with ${count}`, "");
        }
      }
      return show();
    } catch (e) {
      console.warn("Could not look for the counter:", e);
    }
  }
}

function aboard(flying: Trip) {
  $("go").hidden = true;
  $("aboard").hidden = false;
  void watchCount(flying);
}

/** Made for a visitor whose pointer is on the button, so that it is ready when they press it. */
let spare: Trip | undefined;

function sendUp(flyby: Flyby, contracts: { home: string; app: string }, wallet?: StellarSigner) {
  const start = performance.now();
  return step(
    wallet ? "Getting your counter ready" : "Making you a test account on Stellar",
    async () => {
      if (!trip) {
        $("log").replaceChildren();
        [onStellar, onSessionNow, adds, changes] = [0n, 0n, [], 0];
        trip = (!wallet && spare) || new Trip(flyby, contracts, wallet);
        spare = undefined;
        show();
      }
      await trip.prepare();
      onStellar = onSessionNow = await trip.there();
      $("notice").textContent = "Handing the counter over. This one is a Stellar transaction, so it takes a ledger or two";
      // What Stellar still tells of the last flight is not about this one.
      lastFlight = undefined;
      hero.leave(String(onStellar));
      keep(trip, Date.now());
      await trip.handOver();
      hero.away();
      keep(trip, 0);
      lastFlight = trip.delegation;
      // Stellar's events may have told of it before the call returned.
      recent.forEach(logFlight);
      leftAt = ledger;
      log("Counter handed over", spent(performance.now() - start));
      aboard(trip);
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
    "Writing the count to Stellar. Keep adding, nothing waits",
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
    "Bringing it home. The session signs the last count, and Stellar takes it in one of its next ledgers",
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

function landed(count: bigint, start?: number) {
  onStellar = count;
  if (isTest(trip)) forget();
  hero.land(String(count));
  log(`Home with ${onStellar}`, start === undefined ? "" : spent(performance.now() - start));
  if (ledger > leftAt) log("Stellar ledgers closed during the flight", String(ledger - leftAt));
  // Stellar closes a ledger about every five seconds. For a few changes the way there and back takes as long.
  if (changes >= 10) log(`On Stellar alone, sent one by one, these ${changes} changes take about`, spent(changes * 5000));
  trip = undefined;
  $("aboard").inert = false;
  $("aboard").hidden = true;
  $("go").hidden = false;
  $("go").textContent = "Send another up";
  $("go").focus({ preventScroll: true });
}

/** A counter that was given up on, or asked home before a reload, may still land. */
async function landLate(flying: Trip, start?: number) {
  while (trip === flying) {
    await new Promise((done) => setTimeout(done, 2000));
    if (busy || document.hidden) continue;
    const count = await flying.isAway().then((away) => (away ? undefined : flying.there())).catch(() => undefined);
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
}

function takeEntries(entries: Entry[], latest: number) {
  ledger = latest;
  for (const e of entries) {
    logFlight(e);
  }
  recent.push(...entries);
  recent.splice(0, recent.length - SHOWN);
}

/** The price from the session's feed, while it is on the screen. */
async function watchPrice() {
  const feed = quiet.status.feeds[0];
  if (!feed) return;
  const ask = { client: quiet.client, address: engineAddress(feed.engine) };
  const said = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const prices: number[] = [];
  let visible = false;
  let last = { at: 0n, heard: 0 };
  new IntersectionObserver(([e]) => (visible = e!.isIntersecting)).observe($("price"));
  for (;;) {
    if (visible && !document.hidden) {
      const value = await FlybyFeed.v0_1.quote.view(ask).then((q) => q.value, () => null);
      if (value && value.at !== last.at) last = { at: value.at, heard: performance.now() };
      // Some clocks are off by seconds, and a price that stopped long ago is new to this page.
      const stopped = performance.now() - last.heard > 5000 || Date.now() - Number(last.at / 1_000_000n) > 60_000;
      const price = value && Number(value.price) / 1e8;
      $("price").textContent = price ? `${feed.name} ${stopped ? "has stopped. It was " : ""}${said.format(price)}${stopped ? "." : ""}` : `${feed.name}: waiting for a price`;
      if (price) drawLine(prices, price);
    }
    await new Promise((done) => setTimeout(done, 400));
  }
}

function drawLine(prices: number[], price: number) {
  prices.push(price);
  if (prices.length > 61) prices.shift();
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  const points = prices.map((p, i) => `${240 - (prices.length - 1 - i) * 4},${high > low ? 100 - ((p - low) / (high - low)) * 80 : 60}`);
  document.getElementById("line")!.setAttribute("points", points.join(" "));
}

const NO_COUNTER = "The counter on this page is not set up. Trying again.";

async function start() {
  const expect = await ownContracts().catch(() => {
    throw new Error(NO_COUNTER);
  });
  // A session in the place of the one that this page was made for has no such counter.
  const flyby = await openFlyby(GATEWAY, { expect });
  quiet = await openFlyby(GATEWAY, { background: true, expect });
  const contracts = await learnNames(flyby.status);
  watchPrice().catch((e) => {
    console.warn("No price:", e);
    $("price").textContent = "";
  });
  void readHub(flyby.status, takeEntries);
  $("alone").hidden = !!flyby.status.council;

  const near = () => {
    if (trip || spare) return;
    spare = new Trip(flyby, contracts);
    // If it fails it is tried again, and said, once they press.
    spare.prepare().catch(console.warn);
  };
  // Each is one of the few accounts that the faucet makes for a network in an hour, so not for whoever only passes by.
  $("go").addEventListener("pointerenter", near, { once: true });
  $("go").onclick = () => void sendUp(flyby, contracts);
  $("own").onclick = async () => {
    if (busy) return;
    const wallet = await choose();
    if (!wallet) return;
    // It was found while the list was open.
    if (isTest(trip)) $("notice").textContent = "Your test counter is still on the session. Bring it home first.";
    else void sendUp(flyby, contracts, wallet);
  };
  $("add").onclick = () => trip && void play(trip.add, added);
  $("timer").onclick = () =>
    trip && void play(trip.count, (ms) => {
      // It replaces the one before, with what that had left to add.
      changes += Math.min(Number(TIMER.times), Math.floor((performance.now() - timed) / Number(TIMER.ms)));
      timed = performance.now();
      log(`Timer set: ${TIMER.times} adds, ${TIMER.ms} ms apart`, spent(ms));
    });
  $("roll").onclick = () => trip && void play(trip.roll, (ms) => (changes++, log("Asked for a dice roll", spent(ms))));
  $("commit").onclick = () => trip && onSessionNow !== onStellar && void commit(trip);
  $("home").onclick = () => trip && void bringHome(trip);
  show();
  $("notice").textContent = "";
  void pickUp(flyby, contracts);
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
  if (!l) return ($("layer").textContent = "Stellar is not answering");
  $("ledger").textContent = l.sequence.toLocaleString("en");
  if (hero.paused) tellLedger();
});
let closed: Ledger | undefined;
setInterval(() => hero.paused || tellLedger(), 100);
function tellLedger() {
  if (!closed) return;
  const every = closed.everyMs ? `One every ${(closed.everyMs / 1000).toFixed(1)} s, the` : "The";
  $("layer").textContent = `${every} last ${Math.max(0, (performance.now() - closed.at) / 1000).toFixed(1)} s ago`;
}
const connect = () =>
  start().catch((e) => {
    console.error(e);
    $("notice").textContent = e.message === NO_COUNTER ? NO_COUNTER : `${outOfReach(e instanceof NotTaken)}.${e instanceof NotTaken ? "" : " Trying again."}`;
    $("price").textContent = "";
    setTimeout(connect, 3000);
  });
void connect();
