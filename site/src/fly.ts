import "./shell.ts";
import { engineAddress, type Flyby, NotTaken, openFlyby, refusal, type StellarSigner } from "@flyby/sdk";
import { able } from "../../apps/buttons.ts";
import { startOver } from "../../apps/moved.ts";
import { Told } from "../../apps/money.ts";
import { connect as connectWallet, WalletError } from "../../apps/wallet.ts";
import { whyNot } from "../../apps/why.ts";
import { hero } from "./hero.ts";
import { forget, keep, keepLast, kept, keptOf, lastTrip, leftBehind, whereIs } from "./kept.ts";
import { learnNames, nameOf, ownContracts, txLink } from "./entries.ts";
import { BACK, type Entry, readHub } from "./ledger.ts";
import { GATEWAY, isLow, isResting, type Ledger, onBlock, onLedger, onSession, outOfReach, paceText, way } from "./pulse.ts";
import { Practice } from "./practice.ts";
import { noticeOn } from "./taps.ts";
import { TIMER, Trip } from "../../apps/starter/src/trip.ts";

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
const notice = noticeOn($("notice"));
let trip: Trip | undefined;
/** Whether Stellar may have been asked to lock the trip's counter. Before that, another account can still take its place. */
let isSent = false;
/** For watching: a page left open must not keep the session at full speed. */
let quiet: Flyby;
/** Below nought while it is not known. */
let onStellar = 0n;
let onSessionNow = 0n;
let adds: number[] = [];
/** What the page says an add takes. */
let perTap = 0;
let busy = false;
/** All that this operator's users did in the last `BACK` ledgers, as a counter found after a reload can be any of them. */
const recent: Entry[] = [];

const spent = (ms: number) => (ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Adds a line on top, or rewrites the one with this `id`. */
function log(what: string, value: string | Node, id?: string, list = $("log")) {
  const old = id && document.getElementById(id);
  const line = old || document.createElement("li");
  if (id) line.id = id;
  const [name, result] = [document.createElement("span"), document.createElement("b")];
  name.textContent = what;
  result.append(value);
  line.replaceChildren(name, result);
  if (!old) list.prepend(line);
}

function showLast() {
  // The list of steps has the one that this page just saw.
  const last = trip || lastFlight !== undefined ? undefined : lastTrip(session);
  $("last").hidden = !last;
  if (!last) return;
  const at = last.at === undefined ? "" : `, ${new Date(last.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  $("ended").textContent = `Ended with ${last.count}${at}`;
  $("steps").replaceChildren();
  for (const { what, value, tx } of last.lines.toReversed()) log(what, tx ? txLink(tx) : value, undefined, $("steps"));
}

/** Once it's home, and again when Stellar tells of its release. A page that wasn't there then adds that with `tellLast`. Another tab's trip that
 * ended after this one stays. */
function keepTrip() {
  const before = lastTrip(session);
  const isSame = before?.waits ? before.waits.delegation === String(lastFlight) : before?.at !== undefined && before.at === releasedAt?.getTime();
  // Stellar's times go with Stellar's, and this device's with its own. If nobody saw this one land, it was at any time since it began.
  if (before && !isSame && (releasedAt && !before.waits && before.at !== undefined ? before.at > +releasedAt : (before.keptAt ?? 0) > (landedAt ?? beganAt))) return;
  const lines = [...$("log").children].map(({ children: [what, value] }) => (
    { what: what!.textContent!, value: value!.textContent!, tx: (value!.children[0] as HTMLAnchorElement | undefined)?.href.slice(-64) }));
  // The tab that made the trip knows more of it than one that only saw it land.
  if (isSame && before!.lines.length > lines.length) return;
  keepLast({ session, count: String(onStellar), at: releasedAt?.getTime() ?? landedAt, keptAt: landedAt ?? Date.now(), lines, ...(!releasedAt && lastFlight! >= 0n && { waits: { delegation: String(lastFlight), lockedIn } }) });
}

/** Writes the event into the last trip that was kept, if it's about that one and came after it. */
function tellLast(e: Entry) {
  const last = lastTrip(session);
  if (!last?.waits || String(flightOf(e)) !== last.waits.delegation) return;
  const link = txLink(e.tx);
  const line = { what: said(e), value: link.textContent!, tx: (link as HTMLAnchorElement).href?.slice(-64) };
  const lines = last.lines.some(({ what, tx }) => what === line.what && tx === line.tx) ? last.lines : [line, ...last.lines];
  const lockedIn = e.name === "delegated" ? e.ledger : last.waits.lockedIn;
  if (!isEnd(e)) keepLast({ ...last, lines, waits: { ...last.waits, lockedIn } });
  else keepLast({ session, count: last.count, at: +e.at, keptAt: last.keptAt, lines: lockedIn ? [{ what: MEANWHILE, value: String(e.ledger - lockedIn) }, ...lines] : lines });
  showLast();
}

function show() {
  const isKnown = onStellar >= 0n;
  $("there").textContent = isKnown ? String(onStellar) : "–";
  $("here").textContent = trip?.delegation === undefined || !isKnown ? "–" : String(onSessionNow);
  able($("commit"), !busy && onSessionNow !== onStellar);
  able($("home"), !busy);
  if (quiet) for (const id of ["go", "own"]) able($(id), !busy);
  // A trip that did not get away is tried again with the account it began with, or with a wallet, which needs nothing of Stellar's faucet.
  $("own").hidden = trip ? busy || isSent : !$("practice").hidden;
  showLast();
}

/** Runs one step at a time and says what went wrong if it fails. */
async function step(waiting: string, work: () => Promise<void>, failed: (e: unknown) => void) {
  if (busy) return;
  busy = true;
  notice.begin(waiting);
  show();
  const start = performance.now();
  const clock = setInterval(() => ($("waited").textContent = `${Math.floor((performance.now() - start) / 1000)} s`), 1000);
  try {
    await work();
    notice.say("");
  } catch (e) {
    console.error(e);
    failed(e);
    notice.say(whyNot(e));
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
      await quiet.turn();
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

function play(work: () => Promise<unknown>, done: (ms: number) => void) {
  const start = performance.now();
  return notice.tap(() => work().then(() => done(performance.now() - start)), (e) => {
    console.error(e);
    return e instanceof NotTaken || /Another session/.test(String(e)) ? whyNot(e) : refusal(e) ? "The session refused that. Try again." : "No answer. If it went through, it will show here.";
  });
}

const middle = (all: number[]) => all.toSorted((a, b) => a - b)[all.length >> 1]!;

function added(ms: number) {
  adds.push(ms);
  perTap = middle(adds);
  log(`Added 1, ${adds.length} time${adds.length > 1 ? "s" : ""}`, `${spent(perTap)} each`, "adds");
  $("tap").textContent = spent(perTap);
}

/** Something to count on while the visitor's own counter is being locked. Its number is shown and told apart from that one's. */
let practice: Practice | undefined;

async function practise(flying: Trip) {
  const now = new Practice(flying.player, engineAddress(flying.flyby.status.tokens[0]!.engine));
  const taps: number[] = [];
  practice = now;
  const draw = () => {
    if (practice !== now) return;
    $("practised").textContent = String(now.count);
    if (taps.length) log("Practice, not on Stellar", `${now.count} in all, ${spent(middle(taps))} each`, "practice-log");
  };
  $("try").onclick = () => void play(async () => {
    const start = performance.now();
    await now.add();
    taps.push(performance.now() - start);
    await now.read(flying.flyby.client);
    draw();
  }, () => {});
  try {
    await flying.fund();
    // One that was locked in vain before goes on where it was.
    await now.read(flying.flyby.client);
  } catch (e) {
    // Whatever keeps it from starting keeps the real one too, and is said there.
    return console.warn("No practice counter:", e);
  }
  if (practice !== now) return;
  draw();
  const isHeld = [$("go"), $("own")].includes(document.activeElement as HTMLElement);
  arrival("Your counter is on its way.");
  $("practice").hidden = $("practised-line").hidden = false;
  $("own").hidden = true;
  if (isHeld) $("try").focus({ preventScroll: true });
}

function endPractice() {
  if (!practice) return;
  practice = undefined;
  $("practice").hidden = $("practised-line").hidden = true;
  // Taps that are still out were not for the real one.
  notice.forget();
}

/** Says beside the practice what became of the visitor's own counter, and what the button there does. */
function arrival(text: string, does = "") {
  $("arrived").textContent = text;
  $("use").textContent = does;
  $("use").hidden = !does;
  $("arrival").hidden = false;
}

/** Shows the controls that come after the practice. Whoever is practising goes on until they press `does`, so that no tap meant for the
 * practice lands on a button that has come to its place. */
function after(text: string, does: string, controls: () => void) {
  if ($("practice").hidden) {
    endPractice();
    $("arrival").hidden = true;
    return controls();
  }
  arrival(text, does);
  $("use").onclick = () => {
    endPractice();
    arrival(text);
    controls();
    show();
    $($("aboard").hidden ? "go" : "add").focus({ preventScroll: true });
  };
}
const stop = () => after("It isn't here yet.", "Stop practising", () => {});

async function choose() {
  notice.begin("");
  try {
    return await connectWallet(WALLET_LOOK);
  } catch (e) {
    console.warn(e);
    notice.say(e instanceof WalletError ? "No wallet connected." : "The wallet list didn't load. Try again.");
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

function follow(delegation?: bigint) {
  [lastFlight, lockedIn, releasedAt] = [delegation, undefined, undefined];
  // Stellar's events may have told of it before this page knew its number.
  recent.forEach(logFlight);
}

function aboard(flying: Trip) {
  hero.away();
  follow(flying.delegation);
  after("Your counter is on Flyby.", "Go to your counter", () => {
    $("go").hidden = true;
    $("aboard").hidden = false;
  });
  void watchCount(flying);
}

/** Goes on with a counter whose keys were kept, or says how it came home. Otherwise says why there is nothing to go on with. */
async function goOn(flying: Trip, contracts: Contracts) {
  const found = keptOf(contracts, flying);
  if (!found) return "never";
  beganAt = found.sent;
  const where = await whereIs(flying, found);
  if (where === "home") {
    const count = await flying.there();
    // None is known of one that an older page kept.
    follow(found.delegation ?? -1n);
    landed(count, undefined, false);
  }
  if (where !== "up") return where;
  keep(contracts, flying, true);
  [onStellar, onSessionNow] = await Promise.all([flying.there(), flying.here()]);
  hero.leave(String(onStellar));
  aboard(flying);
  hero.change(String(onSessionNow));
  log("Found your counter on Flyby", String(onSessionNow));
  return where;
}

/** After a reload. */
function pickUp(flying: Trip, contracts: Contracts) {
  [trip, onStellar, isSent] = [flying, -1n, true];
  return step(
    LOOKING,
    async () => {
      if (!keptOf(contracts, flying)?.wasUp) void practise(flying);
      const where = await goOn(flying, contracts);
      if (where === "not yet") throw new Told("Your counter didn't start. Try again.");
      if (where !== "never") return;
      forget(flying);
      stop();
      [trip, onStellar] = [undefined, 0n];
    },
    stop,
  );
}

function sendUp(flyby: Flyby, contracts: Contracts, wallet?: StellarSigner) {
  const start = performance.now();
  const again = !wallet && !trip ? earlier(flyby, contracts) : undefined;
  return step(
    wallet ? "Preparing your counter" : again || (trip && keptOf(contracts, trip)) ? LOOKING : "Making you a test account on Stellar",
    async () => {
      if (wallet && !isSent) trip = undefined;
      if (!trip) {
        $("log").replaceChildren();
        // What Stellar still tells of the last flight is not about this one.
        [lastFlight, releasedAt] = [undefined, undefined];
        [onStellar, onSessionNow, adds] = [again ? -1n : 0n, 0n, []];
        notice.forget();
        trip = again ?? ((!wallet && spare) || new Trip(flyby, contracts, wallet));
        spare = undefined;
        isSent = again !== undefined;
        show();
      }
      if (!keptOf(contracts, trip)?.wasUp) void practise(trip);
      // One that is not locked yet is locked with the same account, so Stellar takes only one of two tries.
      const where = await goOn(trip, contracts);
      if (where === "up" || where === "home") return;
      await trip.prepare();
      onStellar = onSessionNow = await trip.there();
      notice.say("Locking it on Stellar, so that only Flyby can change it. This takes another 2 to 10 seconds");
      await flyby.hasRoom();
      // From here on it may be locked, whatever the answer is.
      if (!keep(contracts, trip)) {
        trip = undefined;
        throw new Told("Another tab has just started a counter. Reload this page to see it.");
      }
      beganAt = Date.now();
      isSent = true;
      hero.leave(String(onStellar));
      await trip.handOver();
      keep(contracts, trip, true);
      aboard(trip);
      log("Your counter reached Flyby", spent(performance.now() - start));
      if ($("practice").hidden) $("add").focus({ preventScroll: true });
    },
    (e) => {
      stop();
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
    "Sending the total back to Stellar. This takes 8 to 18 seconds",
    async () => {
      $("aboard").inert = true;
      notice.forget();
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

/** `start` is when its release was asked for, if this page did. Without `isSeen` it was home already when the page opened. */
function landed(count: bigint, start?: number, isSeen = true) {
  landedAt = isSeen ? Date.now() : undefined;
  onStellar = count;
  forget(trip!);
  notice.forget();
  hero.land(String(count));
  log(`Back on Stellar with ${onStellar}`, start === undefined ? "" : spent(performance.now() - start));
  trip = undefined;
  const wasAboard = !$("aboard").hidden;
  keepTrip();
  $("aboard").inert = false;
  $("aboard").hidden = true;
  $("go").hidden = false;
  $("go").textContent = "Start another";
  after("It's back on Stellar.", "Stop practising", () => {});
  // On a page that has only just opened, nobody is at the controls yet.
  if (!wasAboard) return;
  // While a step runs it is off, and what is off takes no focus.
  $<HTMLButtonElement>("go").disabled = false;
  $("go").focus({ preventScroll: true });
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
    notice.begin("");
    show();
  }
}

let lastFlight: bigint | undefined;
let lockedIn: number | undefined;
let releasedAt: Date | undefined;
/** By this device's clock, when the lock of the trip under way was about to be sent. */
let beganAt = 0;
/** By this device's clock, when this page saw it land. */
let landedAt: number | undefined;
let session = "";

const MEANWHILE = "Stellar ledgers closed while it was away";
const said = (e: Entry) => `${nameOf(e)}, in ledger ${e.ledger}`;
const isEnd = (e: Entry) => !!e.fields.released || e.name === "rolled_back";
/** A hand-over's place in line is the record's number from then on. */
const flightOf = (e: Entry) => e.fields.delegation ?? (e.name === "delegated" ? e.fields.arrival : undefined);

/** Writes the event in the visitor's log if it is about their flight. */
function logFlight(e: Entry) {
  const flight = flightOf(e);
  if (flight === undefined || flight !== lastFlight) return;
  if (e.name === "delegated" || e.fields.released) hero.told(e.ledger, !!e.fields.released);
  log(said(e), txLink(e.tx), e.id);
  if (isEnd(e)) releasedAt = e.at;
  if (e.name === "delegated") lockedIn = e.ledger;
  if (isEnd(e) && lockedIn) log(MEANWHILE, String(e.ledger - lockedIn), "meanwhile");
  if (trip?.delegation !== flight) return;
  if (isEnd(e)) void landLate(trip);
  else if (e.name === "committed") void reread(trip);
}

function takeEntries(entries: Entry[]) {
  for (const e of entries) {
    logFlight(e);
    tellLast(e);
    // Another tab's may have ended after this one was asked for, and before it was home.
    if (!trip && isEnd(e) && flightOf(e) === lastFlight) keepTrip();
  }
  recent.push(...entries);
  recent.splice(0, recent.findIndex((e) => e.ledger > recent.at(-1)!.ledger - BACK));
}

const NO_COUNTER = "The counter on this page isn't set up. Trying again.";

async function start() {
  const expect = await ownContracts().catch(() => {
    throw new Error(NO_COUNTER);
  });
  startOver("/counter.json", expect.app);
  // A session in the place of the one that this page was made for has no such counter.
  const flyby = await openFlyby(GATEWAY, { expect });
  quiet = await openFlyby(GATEWAY, { background: true, expect });
  const contracts = await learnNames(flyby.status);
  session = [flyby.status.network.passphrase, contracts.hub, contracts.operator, contracts.home, contracts.app].join();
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
  // A key held down on one button must not press the one that gets the focus next.
  let heldOn: EventTarget | null = null;
  $("controls").addEventListener("keydown", (e) => {
    if (!e.repeat) heldOn = e.target;
    else if (e.key === "Enter" && e.target !== heldOn) e.preventDefault();
  });
  $("add").onclick = () => trip && void play(trip.add, added);
  $("timer").onclick = () =>
    trip && void play(trip.count, (ms) => log(`Timer set: ${TIMER.times} adds, ${TIMER.ms} ms apart`, spent(ms)));
  $("roll").onclick = () => trip && void play(trip.roll, (ms) => log("Asked for a dice roll", spent(ms)));
  $("commit").onclick = () => trip && onSessionNow !== onStellar && void commit(trip);
  $("home").onclick = () => trip && void bringHome(trip);
  show();
  notice.say("");
  if (leftBehind(contracts)) log("The session that held your last counter has ended", "");
  const flying = earlier(flyby, contracts);
  if (flying) void pickUp(flying, contracts);
}

$("still").onclick = () => {
  hero.paused = !hero.paused;
  $("still").textContent = hero.paused ? "Play" : "Pause";
};
onBlock((block) => ($("block").textContent = block), () => hero.paused || matchMedia("(prefers-reduced-motion: reduce)").matches);
onSession((s, crowded) => {
  $("pace").textContent = !s
    ? crowded ? "Too many calls from your network" : "Not answering"
    : s.perSecond === undefined ? "Measuring its pace" : s.perSecond === 0 ? "No new blocks" : isResting(s)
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
    notice.say(e.message === NO_COUNTER ? NO_COUNTER : `${outOfReach(e instanceof NotTaken)}.${e instanceof NotTaken ? "" : " Trying again."}`);
    setTimeout(connect, 3000);
  });
void connect();
