import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { type Flyby, openFlyby } from "@flyby/sdk";
import { Chart } from "./chart.ts";
import { type Entry, readHub } from "./ledger.ts";
import { TIMER, Trip } from "./trip.ts";

const { VITE_GATEWAY, VITE_TAPLINE, VITE_OVERGROW } = import.meta.env;
const GATEWAY = VITE_GATEWAY ?? "http://127.0.0.1:8787";
const NAMES: Record<string, string> = {
  operator_registered: "Operator joined",
  delegated: "Handed over",
  deposited: "Tokens in",
  committed: "Committed",
  action_ran: "Contract called",
  undelegation_requested: "Asked for back",
  rolled_back: "Taken back",
  cashed_out: "Tokens out",
};
const SHOWN = 8;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const chart = new Chart();
let trip: Trip | undefined;
let onStellar = 0n;
let onSession = 0n;
let adds: number[] = [];
let ledger = 0;
let leftAt = 0;
let busy = false;
let explorer = "";
/** Names for the contracts and tokens in Stellar's events. */
const known = new Map<string, string>();
const recent: Entry[] = [];

for (const [name, url] of [
  ["tapline", VITE_TAPLINE ?? "http://localhost:5173"],
  ["overgrow", VITE_OVERGROW ?? "http://localhost:5174"],
]) {
  $<HTMLAnchorElement>(name).href = url;
  $<HTMLAnchorElement>(`${name}-card`).href = url;
}

const spent = (ms: number) => (ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`);

function link(path: string, text: string) {
  if (!explorer) return document.createTextNode(text);
  const a = document.createElement("a");
  Object.assign(a, { href: `${explorer}/${path}`, target: "_blank", rel: "noreferrer", textContent: text });
  return a;
}
const txLink = (tx: string) => link(`tx/${tx}`, `${tx.slice(0, 8)}…`);
const nameOf = (e: Entry) => (e.fields.released ? "Returned" : (NAMES[e.name] ?? e.name));

/** Adds a line on top, or rewrites the one with this `id`. */
function log(what: string, value: string | Node, id?: string) {
  const old = id && document.getElementById(id);
  const row = old || document.createElement("li");
  if (id) row.id = id;
  const [name, result] = [document.createElement("span"), document.createElement("b")];
  name.textContent = what;
  result.append(value);
  row.replaceChildren(name, result);
  if (!old) $("log").prepend(row);
}

function show() {
  $("there").textContent = String(onStellar);
  $("here").textContent = trip?.delegation === undefined ? "–" : String(onSession);
  $<HTMLButtonElement>("commit").disabled = busy || onSession === onStellar;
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
      if (trip === flying && now !== onSession) {
        onSession = now;
        chart.count(Number(now));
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
}

function sendUp(flyby: Flyby, contracts: { home: string; app: string }) {
  const start = performance.now();
  return step(
    "Making you a test account on Stellar",
    async () => {
      if (!trip) {
        $("log").replaceChildren();
        [onStellar, onSession, adds] = [0n, 0n, []];
        chart.count(0);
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
      $("go").hidden = false;
      $("go").textContent = "Send another up";
    },
    () => {
      $("aboard").inert = false;
      chart.stay("orbit");
    },
  );
}

let lastFlight: bigint | undefined;
function takeEntries(entries: Entry[], latest: number) {
  ledger = latest;
  if (trip?.delegation !== undefined) lastFlight = trip.delegation;
  for (const e of entries) {
    // A hand-over's place in line is the record's number from then on.
    const flight = e.fields.delegation ?? (e.name === "delegated" ? e.fields.arrival : undefined);
    if (flight !== undefined && flight === lastFlight) {
      log(`${nameOf(e)}, in ledger ${e.ledger}`, txLink(e.tx), e.id);
    }
  }
  if (entries.length === 0) return;
  recent.push(...entries);
  recent.splice(0, recent.length - SHOWN);
  $("entries").replaceChildren(
    ...recent.toReversed().map((e) => {
      const row = document.createElement("tr");
      const about = e.about ?? "";
      const app = known.get(about) ?? (about && `${about.slice(0, 4)}…${about.slice(-4)}`);
      for (const value of [nameOf(e), app, e.at.toLocaleTimeString(), txLink(e.tx)]) {
        const cell = document.createElement("td");
        cell.append(value);
        row.append(cell);
      }
      return row;
    }),
  );
}

async function start() {
  const [flyby, contracts] = await Promise.all([
    openFlyby(GATEWAY),
    fetch("/counter.json").then((r) => r.json() as Promise<{ home: string; app: string }>),
  ]);
  const { network, hub, tokens, blockMs } = flyby.status;
  const testnet = network.passphrase.startsWith("Test");
  if (testnet) explorer = "https://stellar.expert/explorer/testnet";
  for (const { stellar, symbol } of tokens) known.set(stellar, symbol);
  known.set(contracts.home, "This page's counter");
  void readHub(network, hub, takeEntries);
  $("hub").append("The hub contract: ", link(`contract/${hub}`, hub));
  $("here-note").textContent = `A block every ${blockMs} ms`;

  $("go").onclick = () => void sendUp(flyby, contracts);
  $("add").onclick = () => trip && void play(trip.add, added);
  $("timer").onclick = () =>
    trip && void play(trip.count, (ms) => log(`Timer set: ${TIMER.times} adds, ${TIMER.ms} ms apart`, spent(ms)));
  $("roll").onclick = () => trip && void play(trip.roll, (ms) => log("Asked for a dice roll", spent(ms)));
  $("commit").onclick = () => trip && void commit(trip);
  $("home").onclick = () => trip && void bringHome(trip);
  $<HTMLButtonElement>("go").disabled = false;

  for (;;) {
    try {
      const { block } = (await (await fetch(`${GATEWAY}/status`)).json()) as { block: number };
      $("clock").textContent = `${testnet ? "Testnet" : "Local network"}, block ${block.toLocaleString("en")}`;
    } catch {
      $("clock").textContent = "Session out of reach";
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
}

start().catch((e) => {
  console.error(e);
  $("clock").textContent = "Session out of reach";
  $("notice").textContent = "The session is not answering. Reload in a moment.";
});
