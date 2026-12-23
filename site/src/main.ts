import "./shell.ts";
import { type Flyby, engineAddress, openFlyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Chart } from "./chart.ts";
import { aboutLink, detail, direction, learnNames, link, nameOf, row, txLink } from "./entries.ts";
import { type Entry, readHub } from "./ledger.ts";
import { GATEWAY, isResting, onLedger, onSession, paceText } from "./pulse.ts";
import { showReadings } from "./readings.ts";
import { showStep } from "./steps.ts";
import { TIMER, Trip } from "./trip.ts";

const SHOWN = 8;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const chart = new Chart();
let trip: Trip | undefined;
let onStellar = 0n;
let onSessionNow = 0n;
let adds: number[] = [];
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
  $<HTMLButtonElement>("commit").disabled = busy || onSessionNow === onStellar;
  $<HTMLButtonElement>("home").disabled = busy;
}

/** Runs one step at a time and says what went wrong if it fails. */
async function step(waiting: string, work: () => Promise<void>, failed: () => void) {
  if (busy) return;
  busy = true;
  $("notice").textContent = waiting;
  show();
  try {
    await work();
    $("notice").textContent = "";
  } catch (e) {
    console.error(e);
    failed();
    const why = e instanceof Error ? e.message : String(e);
    $("notice").textContent = `That did not work: ${why.slice(0, 160)}. Try again.`;
  } finally {
    busy = false;
    show();
  }
}

async function watchCount(flying: Trip) {
  while (trip === flying) {
    try {
      const now = await flying.here();
      if (trip === flying && now !== onSessionNow) {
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
    $("notice").textContent = "The session refused that. Try again.";
  }
}

function added(ms: number) {
  adds.push(ms);
  const middle = adds.toSorted((a, b) => a - b)[adds.length >> 1]!;
  log(`Added 1, ${adds.length} time${adds.length > 1 ? "s" : ""}`, `${spent(middle)} each`, "adds");
  $("tap").textContent = spent(middle);
  $("tap-note").textContent = "Signed to confirmed, your median";
  showStep("play");
}

function sendUp(flyby: Flyby, contracts: { home: string; app: string }) {
  const start = performance.now();
  return step(
    "Making you a test account on Stellar",
    async () => {
      if (!trip) {
        $("log").replaceChildren();
        [onStellar, onSessionNow, adds] = [0n, 0n, []];
        trip = new Trip(flyby, contracts);
        show();
      }
      await trip.prepare();
      $("notice").textContent = "Handing the counter over. This one is a Stellar transaction, so it takes a ledger or two";
      chart.leave();
      await trip.handOver();
      chart.arrive();
      leftAt = ledger;
      log("Account made, counter handed over", spent(performance.now() - start));
      $("go").hidden = true;
      $("aboard").hidden = false;
      $("flight").classList.add("aloft");
      $("add").focus({ preventScroll: true });
      void watchCount(trip);
    },
    () => chart.stay("home"),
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
      onStellar = await flying.bringHome();
      chart.land();
      log(`Home with ${onStellar}`, spent(performance.now() - start));
      if (ledger > leftAt) log("Stellar ledgers closed during the flight", String(ledger - leftAt));
      trip = undefined;
      $("aboard").inert = false;
      $("aboard").hidden = true;
      $("flight").classList.remove("aloft");
      $("go").hidden = false;
      $("go").textContent = "Send another up";
      $("go").focus({ preventScroll: true });
      showStep("home");
    },
    () => {
      $("aboard").inert = false;
      chart.stay("orbit");
    },
  );
}

let lastFlight: bigint | undefined;
let caughtUp = false;
function takeEntries(entries: Entry[], latest: number) {
  ledger = latest;
  if (trip?.delegation !== undefined) lastFlight = trip.delegation;
  for (const e of entries) {
    chart.mark(e.ledger);
    // A hand-over's place in line is the record's number from then on.
    const flight = e.fields.delegation ?? (e.name === "delegated" ? e.fields.arrival : undefined);
    const way = direction(e);
    if (flight !== undefined && flight === lastFlight) {
      log(`${nameOf(e)}, in ledger ${e.ledger}`, txLink(e.tx), e.id);
    } else if (caughtUp && way) chart.passBy(way);
  }
  caughtUp ||= entries.length === 0;
  if (entries.length === 0) return;
  recent.push(...entries);
  recent.splice(0, recent.length - SHOWN);
  $("entries").replaceChildren(
    ...recent
      .toReversed()
      .map((e) => row([nameOf(e), aboutLink(e), detail(e), e.at.toLocaleTimeString(), txLink(e.tx)])),
  );
}

/** The price from the session's feed, while it is on the screen. */
async function watchPrice() {
  const flyby = await openFlyby(GATEWAY, { background: true });
  const feed = flyby.status.feeds[0];
  if (!feed) return;
  const ask = { client: flyby.client, address: engineAddress(feed.engine) };
  let visible = false;
  new IntersectionObserver(([e]) => (visible = e!.isIntersecting)).observe($("price"));
  for (;;) {
    if (visible && !document.hidden) {
      const { value } = await FlybyFeed.v0_1.quote.view(ask);
      $("price").textContent = value
        ? `${feed.name} ${(Number(value.price) / 1e8).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : `${feed.name}: waiting for a price`;
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
}

async function start() {
  const flyby = await openFlyby(GATEWAY);
  const contracts = await learnNames(flyby.status);
  const { network, hub } = flyby.status;
  void readHub(network, hub, takeEntries);
  $("hub").append("The hub contract: ", link(`contract/${hub}`, hub));

  $("go").onclick = () => void sendUp(flyby, contracts);
  $("add").onclick = () => trip && void play(trip.add, added);
  $("timer").onclick = () =>
    trip && void play(trip.count, (ms) => log(`Timer set: ${TIMER.times} adds, ${TIMER.ms} ms apart`, spent(ms)));
  $("roll").onclick = () => trip && void play(trip.roll, (ms) => log("Asked for a dice roll", spent(ms)));
  $("commit").onclick = () => trip && void commit(trip);
  $("home").onclick = () => trip && void bringHome(trip);
  document.getElementById("session")!.onclick = () => $("aboard").hidden || $("add").click();
  $<HTMLButtonElement>("go").disabled = false;
}

showReadings();
onSession((s) => {
  $("pace").textContent = !s
    ? "Not answering"
    : isResting(s)
      ? `Resting at ${paceText(s)} blocks a second`
      : `${paceText(s)} blocks a second, measured`;
  if (s) $("target").textContent = `Target: one every ${s.status.blockMs} ms`;
});
onLedger((l) => {
  if (!l) return;
  chart.close(l.sequence);
  $("layer").textContent = `Ledger ${l.sequence.toLocaleString("en")}`;
});
watchPrice().catch((e) => {
  console.warn("No price:", e);
  $("price").textContent = "";
});
start().catch((e) => {
  console.error(e);
  $("notice").textContent = "The session is not answering. Reload in a moment.";
});
