import "./shell.ts";
import { type Flyby, engineAddress, NotTaken, openFlyby, refusal, type StellarSigner } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { able } from "../../apps/buttons.ts";
import { whenMoved } from "../../apps/moved.ts";
import { connect as connectWallet, WalletError } from "../../apps/wallet.ts";
import { Chart } from "./chart.ts";
import { aboutLink, detail, direction, learnNames, link, nameOf, ownContracts, row, showRows, txLink } from "./entries.ts";
import { type Entry, readHub } from "./ledger.ts";
import { GATEWAY, isResting, onLedger, onSession, outOfReach, paceText } from "./pulse.ts";
import { showReadings } from "./readings.ts";
import { showStep } from "./steps.ts";
import { TIMER, Trip } from "../../apps/starter/src/trip.ts";

const SHOWN = 8;
const WALLET_LOOK = {
  background: "#e6ebe4",
  "background-secondary": "#d5ddd2",
  "foreground-strong": "#14231f",
  foreground: "#14231f",
  "foreground-secondary": "#4c5c56",
  primary: "#14231f",
  "primary-foreground": "#e6ebe4",
  border: "#14231f",
  "border-radius": "0.4rem",
  "font-family": '"Archivo Variable", sans-serif',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const chart = new Chart();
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
        : `That did not work: ${why.slice(0, 160)}. Try again.`;
  } finally {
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
        chart.beat();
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
  $("tap-note").textContent = "Signed to confirmed, your median, with the way to our server and back";
  showStep("play");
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

function sendUp(flyby: Flyby, contracts: { home: string; app: string }, wallet?: StellarSigner) {
  const start = performance.now();
  return step(
    wallet ? "Getting your counter ready" : "Making you a test account on Stellar",
    async () => {
      if (!trip) {
        $("log").replaceChildren();
        [onStellar, onSessionNow, adds, changes] = [0n, 0n, [], 0];
        trip = new Trip(flyby, contracts, wallet);
        show();
      }
      await trip.prepare();
      onStellar = onSessionNow = await trip.there();
      $("notice").textContent = "Handing the counter over. This one is a Stellar transaction, so it takes a ledger or two";
      chart.leave();
      await trip.handOver();
      lastFlight = trip.delegation;
      // Stellar's events may have told of it before the call returned.
      recent.forEach(logFlight);
      chart.arrive();
      leftAt = ledger;
      log(wallet ? "Counter handed over" : "Account made, counter handed over", spent(performance.now() - start));
      $("go").hidden = true;
      $("aboard").hidden = false;
      $("flight").classList.add("aloft");
      $("add").focus({ preventScroll: true });
      void watchCount(trip);
    },
    (e) => {
      chart.stay("home");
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
      chart.sending(true);
      onStellar = await flying.commit();
      chart.sending(false);
      log(`Stellar now holds ${onStellar}`, spent(performance.now() - start));
      showStep("commit");
    },
    () => chart.sending(false),
  );
}

function bringHome(flying: Trip) {
  const start = performance.now();
  return step(
    "Bringing it home",
    async () => {
      $("aboard").inert = true;
      chart.comeBack();
      landed(await flying.bringHome(), start);
    },
    () => {
      $("aboard").inert = false;
      chart.stay("orbit");
      void landLate(flying, start);
    },
  );
}

function landed(count: bigint, start: number) {
  onStellar = count;
  chart.land();
  log(`Home with ${onStellar}`, spent(performance.now() - start));
  if (ledger > leftAt) log("Stellar ledgers closed during the flight", String(ledger - leftAt));
  // Stellar closes a ledger about every five seconds.
  if (changes > 1) log(`${changes} changes. With one in each Stellar ledger, they take about`, spent(changes * 5000));
  trip = undefined;
  $("aboard").inert = false;
  $("aboard").hidden = true;
  $("flight").classList.remove("aloft");
  $("go").hidden = false;
  $("go").textContent = "Send another up";
  $("go").focus({ preventScroll: true });
  showStep("home");
}

/** A counter that was given up on may still come home. */
async function landLate(flying: Trip, start: number) {
  while (trip === flying) {
    await new Promise((done) => setTimeout(done, 2000));
    if (busy) continue;
    const count = await flying.isAway().then((away) => (away ? undefined : flying.there())).catch(() => undefined);
    if (count === undefined || busy || trip !== flying) continue;
    landed(count, start);
    $("notice").textContent = "";
    show();
  }
}

let lastFlight: bigint | undefined;
let caughtUp = false;

/** Writes the event in the visitor's log if it is about their flight. */
function logFlight(e: Entry) {
  // A hand-over's place in line is the record's number from then on.
  const flight = e.fields.delegation ?? (e.name === "delegated" ? e.fields.arrival : undefined);
  if (flight === undefined || flight !== lastFlight) return false;
  log(`${nameOf(e)}, in ledger ${e.ledger}`, txLink(e.tx), e.id);
  return true;
}

function takeEntries(entries: Entry[], latest: number, done: boolean) {
  ledger = latest;
  for (const e of entries) {
    chart.mark(e.ledger);
    const way = direction(e);
    if (!logFlight(e) && caughtUp && way) chart.passBy(way);
  }
  caughtUp ||= done;
  if (entries.length === 0) return;
  recent.push(...entries);
  recent.splice(0, recent.length - SHOWN);
  showRows($("entries"), recent.toReversed().map((e) => ({
    id: e.id,
    make: () => row([nameOf(e), aboutLink(e), detail(e), e.at.toLocaleTimeString(), txLink(e.tx)]),
  })));
}

/** The price from the session's feed, while it is on the screen. */
async function watchPrice() {
  const feed = quiet.status.feeds[0];
  if (!feed) return;
  const ask = { client: quiet.client, address: engineAddress(feed.engine) };
  let visible = false;
  let last = { at: 0n, heard: 0 };
  new IntersectionObserver(([e]) => (visible = e!.isIntersecting)).observe($("price"));
  for (;;) {
    if (visible && !document.hidden) {
      const value = await FlybyFeed.v0_1.quote.view(ask).then((q) => q.value, () => null);
      if (value && value.at !== last.at) last = { at: value.at, heard: performance.now() };
      // Some clocks are off by seconds, and a price that stopped long ago is new to this page.
      const stopped = performance.now() - last.heard > 5000 || Date.now() - Number(last.at / 1_000_000n) > 60_000;
      $("price").textContent = value
        ? `${feed.name} ${stopped ? "has stopped. It was " : ""}${(Number(value.price) / 1e8).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${stopped ? "." : ""}`
        : `${feed.name}: waiting for a price`;
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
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
  const { hub } = flyby.status;
  void readHub(flyby.status, takeEntries);
  $("alone").hidden = !!flyby.status.council;
  $("hub").append("The hub contract: ", link(`contract/${hub}`, hub));

  $("go").onclick = () => void sendUp(flyby, contracts);
  $("own").onclick = async () => {
    if (busy) return;
    const wallet = await choose();
    if (wallet) void sendUp(flyby, contracts, wallet);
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
  document.getElementById("session")!.onclick = () => $("aboard").hidden || $("aboard").inert || $("add").click();
  show();
  $("notice").textContent = "";
}

$("still").onclick = () => {
  chart.paused = !chart.paused;
  $("still").textContent = chart.paused ? "Play" : "Pause";
};
showReadings();
whenMoved("/counter.json", () => location.reload());
onSession((s, crowded) => {
  $("pace").textContent = !s
    ? crowded ? "Too many calls from your network" : "Not answering"
    : isResting(s)
      ? `Resting at ${paceText(s)} blocks a second`
      : `${paceText(s)} blocks a second now`;
  if (s) $("target").textContent = s.status.onDemand ? "More while calls keep coming" : `Target: one every ${s.status.blockMs} ms`;
});
onLedger((l) => {
  if (!l) return;
  chart.close(l.sequence);
  $("layer").textContent = `Ledger ${l.sequence.toLocaleString("en")}`;
});
const connect = () =>
  start().catch((e) => {
    console.error(e);
    $("notice").textContent = e.message === NO_COUNTER ? NO_COUNTER : `${outOfReach(e instanceof NotTaken)}.${e instanceof NotTaken ? "" : " Trying again."}`;
    $("price").textContent = "";
    setTimeout(connect, 3000);
  });
void connect();
