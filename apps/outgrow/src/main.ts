import { engineAddress, type Flyby, openFlyby, refusal, TOKEN } from "@flyby/sdk";
import { Alone } from "../../alone.ts";
import { $, whyNot } from "../../buttons.ts";
import { CELL } from "../../cell.ts";
import { noKey, silent, whenClosing } from "../../closing.ts";
import { pageOf } from "../../explorer.ts";
import { Told, xlm } from "../../money.ts";
import { hasLoaded, type Names, startOver, whenMoved } from "../../moved.ts";
import { nameOf, nameTag } from "../../names.ts";
import { startMoney } from "../../panel.ts";
import { NotSignedIn, startSignIn } from "../../signin.ts";
import { CAUGHT_MS, Example } from "./example.ts";
import { best, Game, gain, type Gone, money } from "./game.ts";
import { Life } from "./life.ts";
import { letter, Minimap, Painter } from "./painter.ts";
import { Player, START } from "./player.ts";
import { ARENA, BEAT_MS, between, FAR, length, middles, radius, SAFE_MS, SEATS, SHUT_MS, side, type Spot, STAKE, STILL, type Wish } from "./rules.ts";
import { type Shown, Sight } from "./sight.ts";
import { startSounds } from "./sounds.ts";

const GATEWAY = import.meta.env?.VITE_GATEWAY ?? "http://127.0.0.1:8787";
/** Between two calls that say where one steers, and at most between two that say that one is still there. */
const PACE_MS = 50;
const PULSE_MS = 1000;
/** For how long an arena that a round left empty is shown before the example. */
const RESULT_MS = 10_000;
const SHOOT_MS = 60;

type Contracts = { hub: string; operator: number; app: string; home: string; rounds?: string; bots: string[] };
const panel = $("panel"), canvas = $<HTMLCanvasElement>("arena"), start = $<HTMLButtonElement>("play");
const map = new Minimap($<HTMLCanvasElement>("map"));
const painter = new Painter(canvas), sight = new Sight(), play = startSounds($<HTMLButtonElement>("mute"));

let here!: (one: { flyby: Flyby; contracts: Contracts }) => void;
const joined = new Promise<{ flyby: Flyby; contracts: Contracts }>((done) => (here = done));
let me: Player | undefined, balance = 0n, owed = 0n;
let bots: string[] = [];

const signIn = startSignIn({
  app: "outgrow", name: CELL, line: `You get ${START} test XLM to play with.`,
  arrival: async () => {
    await joined;
    return me!.arrival($("purse"));
  },
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  keeps: "Your XLM is kept by this browser. Withdraw before you clear its data.",
  stays: () => {
    const out = BigInt(game.worthOf(seat()));
    return [out && `${xlm(out)} XLM in the arena`, owed && `${xlm(owed)} XLM that isn't collected yet`].filter(Boolean).join(" and ") || undefined;
  },
});

/** Only what has changed: most of this is asked for in every frame. */
function put(id: string, text: string) {
  if ($(id).textContent !== text) $(id).textContent = text;
}
let quietAt = 0;
function notice(text: string, ms = 2500) {
  $("notice").textContent = text;
  quietAt = ms ? performance.now() + ms : 0;
}

/** What arrived from Stellar or there, until it was there to read for long enough, and what the notice says of one. */
let outcome: (string | Node)[] | undefined, told = "";
const isOnCash = () => ["", told].includes($("notice").textContent);
/** While its player plays on, or the page says something else, it waits. */
function tell(...what: (string | Node)[]) {
  outcome = what;
  if (isPlaying() || !isOnCash()) return;
  notice("", 15_000);
  $("notice").replaceChildren(...what);
  told = $("notice").textContent;
}

const named = (name: string) => `${nameOf(name)}${bots.includes(name) ? " (bot)" : ""}`;

const game = new Game({
  step: (frame) => {
    sight.step(frame, game.now() - performance.now());
    // A hidden page draws nothing, and its timers rest for a minute at a time. The news still comes.
    if (document.hidden) pulse(performance.now());
  },
  connected: () => {
    sight.reset(game.dots);
    if (life.isGone(game.sitters)) void missed();
    show();
  },
  seats: () => show(),
  out: (out) => left(out),
  round: (round, winner) => {
    if (!round.isOver) return isPlaying() && play("in");
    overAt = performance.now();
    void standings();
    if (winner && winner.name === me?.name && result) (result.line = `You won the round with ${money(winner.worth)} XLM.`), show();
    else if (winner) notice(`${named(winner.name)} won the round with ${money(winner.worth)}`, 5500);
  },
});
const seat = () => game.seatOf(me?.name);

const life = new Life();
/** Whether the player has a cell in the arena, as far as the page knows. */
const isPlaying = () => !!life.held;
let isEntering = false, isAlone = false, isElsewhere = false;
/** Whether the session takes money in, and whether the arena has stopped with this player in it. */
let isOpen = true, isStuck = false;
const alone = new Alone("outgrow");
let taking: Promise<boolean> | undefined;
/** Asks again every second, until the other window is closed or its player is out. */
function take() {
  if (taking) return taking;
  const mine: Promise<boolean> = alone.hold().then((has) => {
    // Their life ended before the browser answered.
    if (taking !== mine) return has;
    isAlone = has;
    isElsewhere = !has;
    if (has) taking = undefined;
    else setTimeout(() => { if (taking === mine) taking = undefined, show(); }, 1000);
    show();
    return has;
  });
  return (taking = mine);
}
let result: { title: string; line: string; isWon?: boolean } | undefined;

let isBeginning = false;
/** Goes on with the player's cell where it stands: this page may have been opened, or have got its turn, in the middle of a life. */
async function begin(of: number) {
  isBeginning = true;
  const held = { seat: of, life: game.sitters[of]!.life };
  const goes = await life.take(held, me!.keptOf).catch((e) => void console.warn("The seat was not read:", e));
  if (!goes) return void setTimeout(() => { isBeginning = false; show(); }, 300);
  isBeginning = false;
  // It may have ended while it was read.
  if (life.isGone(game.sitters)) return void missed();
  result = undefined;
  sight.begin(of, life.call, life.wish);
  painter.cut();
  // It would lie on the arena. What arrived is said again after it.
  if (isOnCash()) notice("", 0);
  // What would lie on the arena: their money, the card of somebody in the list, or the list of apps.
  purses?.close();
  for (const open of document.querySelectorAll<HTMLElement>(".sign-card, #apps-list")) open.hidePopover?.();
  play("in");
  canvas.focus({ preventScroll: true });
  want({}, true);
  show();
  if (hasSeen("peace") || !game.frames.at(-1)?.players.get(of)?.safe) return;
  notice(`For ${SAFE_MS / 1000} seconds nobody can eat you, and you can't eat them. Splitting or shooting ends that.`, 6000);
  seen("peace");
}

/** When the wish was last sent. */
let sentAt = 0, isDue = false;
function want(change: Partial<Wish>, isUrgent = false) {
  life.wish = { ...life.wish, ...change };
  if (!isPlaying()) return;
  const now = performance.now();
  sight.wish(life.call + 1, life.wish, now);
  if (isUrgent || now - sentAt >= PACE_MS) send(now);
  else isDue = true;
}
function send(now: number) {
  if (!life.held || !me) return;
  sight.wish(++life.call, life.wish, now);
  sentAt = now;
  isDue = false;
  me.steer(life.held, life.call, life.wish).catch((e) => refusal(e) || console.warn("A call was lost:", e));
}
function pulse(now: number) {
  if (!isPlaying()) return;
  if ((isDue && now - sentAt >= PACE_MS) || now - sentAt > PULSE_MS) send(now);
}
/** Whether the pointer has moved by enough to say so. */
const turns = (a: Spot, b: Spot) => length(between(a, b)) > 24 + 0.02 * length(a);

function hasSeen(what: string) {
  return localStorage.getItem(`outgrow-used-${what}`) !== null;
}
function seen(what: string) {
  try {
    localStorage.setItem(`outgrow-used-${what}`, "yes");
  } catch {
    // Then it is shown again next time.
  }
}
const split = () => isPlaying() && (want({ splits: life.wish.splits + 1 }, true), play("split"));
let shotAt = 0;
function shoot() {
  // A held key repeats faster than the arena steps, and what is left over would go on after it.
  if (!isPlaying() || performance.now() - shotAt < SHOOT_MS) return;
  shotAt = performance.now();
  want({ shots: life.wish.shots + 1 }, true);
  play("shoot");
}
const leave = () => isPlaying() && (want({ leaves: !life.wish.leaves }, true), void unstick());

/** Nothing at all comes from the session. */
const isQuiet = () => game.quiet() > 2500;
let wokenAt = Number.NEGATIVE_INFINITY, isUnsticking = false;
/** Without steps nobody is let out by the timer. They can go by themselves, also from a session with no room left. */
async function unstick() {
  const was = isStuck;
  isStuck = !!me && seat() >= 0 && !isElsewhere && !isQuiet() && game.isStopped();
  if (isStuck !== was) show();
  if (was && !isStuck) notice("", 0);
  if (!isStuck || isUnsticking) return;
  isUnsticking = true;
  try {
    if (life.wish.leaves) return await me!.leave();
    if (!was && isPlaying()) notice("The arena has stopped. Get out to get your XLM at once.", 0);
    // The timer may only have been dropped.
    if (performance.now() - wokenAt < 10_000) return;
    wokenAt = performance.now();
    await me!.wake();
  } catch (e) {
    console.warn("The arena stands still:", e);
  } finally {
    isUnsticking = false;
  }
}

/** What the page's file names now, once that is another arena, and when this player was last out. */
let purses: ReturnType<typeof startMoney> | undefined;
let newer: Names | undefined, outAt = Number.NEGATIVE_INFINITY, isMoving = false;
/** Goes over to it once nothing of this player is left in the old one. In another session nothing can be. */
async function moveOn() {
  if (!newer || isMoving || isEntering || purses?.isInUse()) return;
  // It is to be read first.
  if (outcome && !isPlaying()) return;
  isMoving = true;
  try {
    const { status } = (await joined).flyby;
    // The page may have opened on it since.
    if (hasLoaded("/game.json", newer)) {
      newer = undefined;
      return show();
    }
    if (newer.hub === status.hub && newer.operator === status.operator) {
      // The payment comes a step or a few later, and how it went is to be read.
      if (!game.isRead || seat() >= 0 || performance.now() - outAt < 5000) return;
      if (await me!.owed()) await me!.collect();
    }
    location.reload();
  } catch (e) {
    console.warn("Not over to the new arena yet:", e);
  } finally {
    isMoving = false;
  }
}
setInterval(() => (void unstick(), void moveOn()), 2000);

// Steering: where a mouse is, how far a finger has gone from where it came down, or the arrow keys.
let pointer: Spot | undefined, touch: { id: number; from: Spot; to: Spot } | undefined;
const held = new Set<string>();
const ARROWS: Record<string, Spot> = { ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 } };
function steer() {
  let aim: Spot | undefined;
  if (held.size) {
    const all = [...held].reduce((sum, key) => ({ x: sum.x + ARROWS[key]!.x, y: sum.y + ARROWS[key]!.y }), { x: 0, y: 0 });
    aim = { x: all.x * ARENA, y: all.y * ARENA };
  } else if (touch) aim = { x: ((touch.to.x - touch.from.x) * 5) / painter.scale, y: ((touch.to.y - touch.from.y) * 5) / painter.scale };
  else if (pointer) aim = { x: (pointer.x - innerWidth / 2) / painter.scale, y: (pointer.y - innerHeight / 2) / painter.scale };
  if (!aim) return;
  const far = length(aim), part = Math.min(1, FAR / Math.max(1, far));
  aim = { x: Math.round(aim.x * part), y: Math.round(aim.y * part) };
  if (turns(life.wish.aim, aim)) want({ aim });
}
addEventListener("pointermove", (e) => {
  if (e.pointerType === "mouse") pointer = { x: e.clientX, y: e.clientY };
  else if (touch?.id === e.pointerId) touch.to = { x: e.clientX, y: e.clientY };
  steer();
});
canvas.onpointerdown = (e) => {
  canvas.focus({ preventScroll: true });
  if (e.pointerType === "mouse") return void (pointer = { x: e.clientX, y: e.clientY });
  touch ??= { id: e.pointerId, from: { x: e.clientX, y: e.clientY }, to: { x: e.clientX, y: e.clientY } };
};
// They go on the way they went.
for (const end of ["pointerup", "pointercancel"] as const) addEventListener(end, (e) => { if (touch?.id === e.pointerId) touch = undefined; });
canvas.oncontextmenu = (e) => e.preventDefault();
addEventListener("keydown", (e) => {
  if (!isPlaying() || e.altKey || e.ctrlKey || e.metaKey || document.querySelector("dialog[open]")) return;
  const does = { " ": split, w: shoot, c: leave }[e.key.toLowerCase()];
  if (!does && !(e.key in ARROWS)) return;
  // Whoever goes through the page by keyboard presses a button with it.
  if (e.key === " " && (e.target as Element).closest("button, a, input")) return;
  e.preventDefault();
  if (e.key in ARROWS) {
    pointer = undefined;
    held.add(e.key);
    steer();
  } else if (!e.repeat || does === shoot) does!();
});
addEventListener("keyup", (e) => {
  if (held.delete(e.key) && held.size) steer();
});
addEventListener("blur", () => held.clear());
// After a mouse has pressed a button, the keys are for the arena again. A keyboard's press has no `detail`.
addEventListener("click", (e) => {
  if (e.detail && isPlaying() && (e.target as Element).closest("button")) canvas.focus({ preventScroll: true });
});
for (const [id, does] of [["split", split], ["shoot", shoot], ["leave", leave]] as const) {
  // At the press, not when the finger is lifted.
  $(id).onpointerdown = (e) => { e.preventDefault(); does(); };
  $(id).onclick = (e) => { if (!e.detail) does(); };
}

/** The life ended while the page had no connection, as in a locked phone. */
async function missed() {
  const held = life.sits;
  const end = await me!.end().catch((e) => void console.warn("How it ended was not read:", e));
  // Its news may have come after all.
  if (!held || life.sits !== held) return;
  if (end?.life === held.life && end.seat === held.seat) return left(end, end.eater);
  stop();
  result = { title: "Your cell is gone", line: "The page had no connection, so it can't show how it ended. If you got out, the XLM is in your balance." };
  void purse();
}
function stop() {
  isAlone = isElsewhere = false;
  taking = undefined;
  outAt = performance.now();
  // The next life may be over before this page has drawn it.
  most = 0;
  if (isStuck) isStuck = false, notice("", 0);
  life.end();
  sight.end();
  alone.free();
}

function left({ name, why, by, worth }: Gone, eater = game.sitters[by]?.name) {
  if (name !== me?.name) {
    if (why === "eaten" && isPlaying() && eater === me?.name) {
      play("ate", { size: worth / STAKE });
      if (followed) painter.wave(followed, radius(STAKE), 3 * radius(STAKE), { text: `+${money(worth)}`, isHot: true });
      notice(`You ate ${named(name)}`, 1800);
    }
    return;
  }
  const biggest = most;
  stop();
  // The payment comes a step or a few later.
  for (const ms of [200, 600, 1500, 4000]) setTimeout(() => void purse(), ms);
  if (why === "back") {
    result = { title: "Your stake is back", line: `You got your ${money(worth)} XLM back, as your round hadn't begun.` };
    return show();
  }
  // It is taken off the ground, or taken over.
  if (followed) painter.wave(followed, why === "eaten" ? radius(STAKE) : 4 * radius(biggest), why === "eaten" ? 5 * radius(STAKE) : 0, { ms: why === "eaten" ? 500 : 350, isHot: why !== "eaten", text: why === "eaten" ? undefined : money(worth) });
  const more = gain(worth), change = `${more < 0 ? "−" : "+"}${money(Math.abs(more))}`;
  result = why === "eaten" ? { title: `${eater ? named(eater) : "Someone"} ate you`, line: `You lost your ${STAKE / Number(TOKEN)} XLM.` }
    : { title: `${change} XLM`, line: `You got out with ${money(worth)} XLM.`, isWon: more > 0 };
  if (why === "eaten" && biggest) result.line += ` Your cell was worth ${money(biggest)} at its biggest.`;
  if (why === "over") result.line = `The round is over. You got ${money(worth)} XLM.`;
  play(why === "eaten" ? "eaten" : why === "left" ? "out" : "over");
  if (why === "left") void standings();
  show();
}

async function purse() {
  if (!me) return;
  [balance, owed] = await Promise.all([me.balance(), me.owed()]).catch(() => [balance, owed]);
  show();
}

function show() {
  const of = seat(), isSeated = of >= 0, isIn = isSeated && !!game.sitters[of]?.isIn;
  if (isSeated) life.sits ??= { seat: of, life: game.sitters[of]!.life };
  if (isSeated && !isAlone) void take();
  if (isIn && !isPlaying() && isAlone && !isBeginning) void begin(of);
  $("panel").hidden = isPlaying();
  // The list of apps would lie on the arena, and take its keys.
  document.querySelector("h1")!.inert = isPlaying();
  $("hand").hidden = $("map").hidden = !isPlaying();
  $("panel").classList.toggle("won", !!result?.isWon);
  $("how").hidden = !!result;
  put("title", result?.title ?? "Eat, grow, get out");
  put("line", result?.line ?? "You enter with 5 test XLM: 4 are your cell and 1 is scattered as dots. What you eat is yours if you get out.");
  const isFull = game.isRead && !isSeated && game.sitters.every(Boolean);
  if (!isEntering) {
    const goesBack = isStuck && isSeated && !isIn;
    start.disabled = !me || !game.isRead || (isSeated ? !goesBack : isFull || !isOpen || !!newer);
    put("play", newer && !isSeated ? "Opening the new version" : goesBack ? `Get your ${STAKE / Number(TOKEN)} XLM back` : !isSeated && !isOpen ? "The arena is closed" : isFull ? `All ${SEATS} places taken` : isSeated ? (isElsewhere ? "Playing in another window" : isIn ? "Entering" : "You are in the next round") : result ? "Play again for 5 XLM" : "Play for 5 XLM");
  }
  $("back").hidden = !isSeated || isIn || isElsewhere || isStuck || isEntering;
  $("purse").hidden = !signIn.who;
  put("balance", `${xlm(balance + owed)} test XLM`);
}

function why(text = "", isBad = false) {
  put("why", text);
  $("why").classList.toggle("bad", isBad);
}

const REFUSED = {
  SeatTaken: "Others took the free places first. Try again.",
  AlreadyIn: "You are in already, maybe from another window.",
  WrongRoom: "The arena is closed right now, so nothing was sent.",
};
async function enter() {
  if (isEntering || !me) return;
  try {
    await signIn.need("play");
  } catch (e) {
    if (e instanceof NotSignedIn) return;
    throw e;
  }
  isEntering = true;
  start.disabled = true;
  start.ariaBusy = "true";
  why();
  try {
    if (!(await take())) throw new Told("You are playing in another window.");
    // What it knows may be old, right after a round.
    await purse();
    if (owed) await me.collect();
    if (balance < BigInt(STAKE) || !(await me.approved())) {
      put("play", "Getting your test XLM");
      await signIn.moneyAgain((text) => why(text));
      why();
      await purse();
    }
    put("play", "Entering");
    life.isNew = true;
    for (let tries = 0; seat() < 0; tries++) {
      const free = game.sitters.flatMap((s, i) => (s ? [] : [i]));
      if (!free.length) throw new Told(`All ${SEATS} places are taken. Try again in a moment.`);
      try {
        await me.enter(free[tries % free.length]!);
        break;
      } catch (e) {
        if ((e as Error).message !== "SeatTaken" || tries > 4) throw e;
      }
    }
    void purse();
  } catch (e) {
    why(whyNot(e, REFUSED), true);
    // Another window may try.
    if (seat() < 0) stop();
  } finally {
    isEntering = false;
    start.ariaBusy = "false";
    show();
  }
}
start.onclick = () => {
  if (!isStuck) return void enter();
  life.wish = { ...life.wish, leaves: true };
  void unstick();
};

/** Takes a stake back that waits for the next round. */
$("back").onclick = async () => {
  const of = seat(), sitter = game.sitters[of], button = $<HTMLButtonElement>("back");
  if (!sitter || sitter.isIn) return;
  button.disabled = true;
  // If the round begins first, the page reads this wish and goes on with it.
  life.isNew = false;
  try {
    const kept = await me!.keptOf(of);
    await me!.steer({ seat: of, life: sitter.life }, (kept?.life === sitter.life ? kept.call : 0) + 1, { ...STILL, leaves: true });
  } catch (e) {
    why(whyNot(e, REFUSED), true);
  } finally {
    button.disabled = false;
  }
};


function row(place: string, name: string, worth: string, called: Node | string = nameOf(name)) {
  const li = document.createElement("li"), who = document.createElement("span");
  li.classList.toggle("me", name === me?.name);
  who.append(called);
  const tag = name === me?.name ? "you" : bots.includes(name) ? "bot" : "";
  if (tag) who.append(" ", Object.assign(document.createElement("small"), { textContent: tag }));
  li.append(Object.assign(document.createElement("em"), { textContent: place }), who, Object.assign(document.createElement("b"), { textContent: worth }));
  return li;
}
let ranked = "", rankedAt = 0;
function ranking(now: number) {
  if (now - rankedAt < 500) return;
  rankedAt = now;
  const all = isExample ? [] : game.sitters.flatMap((s, n) => (s?.isIn ? [{ n, name: s.name, worth: game.worthOf(n) }] : [])).sort((a, b) => b.worth - a.worth);
  const top = all.filter(({ name }, i) => i < 5 || name === me?.name);
  const text = JSON.stringify(top);
  if (text === ranked) return;
  ranked = text;
  $("ranking").replaceChildren(...top.map(({ n, name, worth }) => row(letter(n), name, money(worth))));
}

async function standings() {
  const { flyby, contracts } = await joined;
  const all = await best(flyby, engineAddress(contracts.app)).catch(() => undefined);
  if (!all) return;
  const people = all.filter(({ name }) => !contracts.bots.includes(name));
  $("none").hidden = !!people.length;
  $("standings").replaceChildren(...people.map(({ name, worth }, i) => row(String(i + 1), name, money(worth), nameTag(name))));
}

/** For whoever wants no motion the example is a picture, of the moment when the first is caught. */
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const exampleSight = new Sight();
let example: Example | undefined, exampleAt = 0, exampleNow = 0, isExample = false, overAt = Number.NEGATIVE_INFINITY;
/** Watching, the page follows whoever is biggest. */
let followed: Spot | undefined;
let watched: number | undefined, watchedAt = 0;
/** Stays with one for a while, or it would jump about with every change of the lead. */
function watch(pieces: Shown[], now: number) {
  if (now - watchedAt > 8000 || !pieces.some((p) => p.seat === watched)) [watched, watchedAt] = [biggest(pieces), now];
  return watched;
}
let most = 0, shownWorth = 0;

function middleOf(pieces: Shown[], of: number): Spot {
  const own = pieces.filter((p) => p.seat === of), all = own.reduce((sum, p) => sum + p.worth, 0) || 1;
  return own.reduce((sum, p) => ({ x: sum.x + (p.at.x * p.worth) / all, y: sum.y + (p.at.y * p.worth) / all }), { x: 0, y: 0 });
}
function biggest(pieces: Shown[]) {
  const sums = new Map<number, number>();
  for (const p of pieces) sums.set(p.seat, (sums.get(p.seat) ?? 0) + p.worth);
  return [...sums].sort((a, b) => b[1] - a[1])[0]?.[0];
}

let askOpen = async () => {};
let drawnAt = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now(), passed = Math.min(100, now - drawnAt);
  drawnAt = now;
  pulse(now);
  if (quietAt && now > quietAt) {
    if (isOnCash()) outcome = undefined;
    notice("", 0);
  }
  if (outcome && !isPlaying() && !$("notice").textContent) tell(...outcome);
  const wasExample = isExample;
  isExample = !isPlaying() && !game.sitters.some(Boolean) && !(game.round.isOver && now - overAt < RESULT_MS);
  // Everybody is out at once also when the session closes, and nothing in the arena says that.
  if (isExample && !wasExample) void askOpen();
  let scene, reach = ARENA;
  if (isExample) {
    if (!calm.matches || !example) exampleNow = now;
    if (!example) {
      example = new Example();
      exampleSight.reset(example.arena.dots);
      exampleAt = now - (calm.matches ? CAUGHT_MS : BEAT_MS);
    } else if (exampleNow - exampleAt > 1000) exampleAt = now - BEAT_MS;
    while (exampleNow - exampleAt >= BEAT_MS) {
      exampleAt += BEAT_MS;
      const step = example.step();
      exampleSight.step({ ...step, time: exampleAt }, 0);
    }
    scene = exampleSight.scene(exampleNow, 0, 0);
    // In a picture that would never be over.
    if (calm.matches) scene.swallowed = [];
  } else {
    reach = game.round.isOver ? ARENA : side(game.round.ends - game.now());
    scene = sight.scene(now, game.now() - now, game.late, reach);
  }
  const hot = isPlaying() ? seat() : watch(scene.pieces, now);
  if (hot !== undefined && scene.pieces.some((p) => p.seat === hot)) {
    const own = scene.pieces.filter((p) => p.seat === hot), at = middleOf(own, hot);
    const wide = Math.max(Math.sqrt(own.reduce((sum, p) => sum + p.radius ** 2, 0)), ...own.map((p) => (length(between(at, p.at)) + p.radius) * 0.7));
    if (isPlaying()) followed = at;
    else followed = followed ? { x: followed.x + (at.x - followed.x) * (1 - Math.exp(-passed / 500)), y: followed.y + (at.y - followed.y) * (1 - Math.exp(-passed / 500)) } : at;
    painter.look(followed, isPlaying() ? wide : wide * 2.2, now);
    if (isPlaying()) {
      const worth = own.reduce((sum, p) => sum + p.worth, 0);
      most = Math.max(most, worth);
      shownWorth += (worth - shownWorth) * (1 - Math.exp(-passed / 90));
      if (Math.abs(worth - shownWorth) < 50_000) shownWorth = worth;
      put("sum", money(shownWorth));
      steer();
    }
  } else if (!followed) painter.look({ x: 0, y: 0 }, radius(STAKE), now);
  const leaving = game.frames.at(-1)?.players.get(hot ?? -1)?.leaving;
  $("leave").classList.toggle("on", life.wish.leaves);
  put("leaves", isPlaying() && life.wish.leaves ? `Getting out ${Math.max(0, (3000 - (leaving ?? 0)) / 1000).toFixed(1)} s` : "Get out");
  // Beside the panel, or above it.
  const box = isPlaying() ? undefined : panel.getBoundingClientRect();
  painter.middle = !box ? { x: 0, y: 0 } : box.width > innerWidth * 0.7 ? { x: 0, y: (box.top - innerHeight) / 2 } : { x: box.right / 2, y: 0 };
  // Green is this player, so who is only watched is not.
  const mine = isPlaying() || isExample ? hot : undefined;
  painter.draw(scene, { hot: mine, side: reach, touch, worth: (p) => money(p.worth) });
  if (isPlaying()) map.draw(scene.pieces, scene.viruses, reach, mine);
  clock();
  ranking(now);
}

function clock() {
  const { round } = game, left = round.ends - game.now();
  // A session at rest is heard every 1.5 s only.
  const isLost = game.isRead && (game.sitters.some(Boolean) ? isQuiet() : game.quiet() > 5000);
  // Only a step tells the session's time.
  const isRunning = game.isRead && !isExample && round.ends > 0 && game.frames.length > 0;
  const seconds = Math.max(0, Math.ceil(left / 1000));
  $("left").hidden = isExample;
  $("nobody").hidden = !isExample || !game.isRead || isLost || !isOpen || !!newer;
  put("left", !isRunning || isLost || isStuck ? "–" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
  const line = trouble || (!game.isRead ? "Connecting" : isLost ? "No connection. Trying again" : "");
  put("phase", isExample ? ["Example", line].filter(Boolean).join(". ") : line || (isStuck ? "Stopped" : round.isOver ? "Next round" : left < 30_000 ? "The arena draws in" : `Round ${round.number}`));
  $("clock").classList.toggle("ends", isRunning && !round.isOver && left < 30_000);
  const isClosing = isRunning && !round.isOver && left < SHUT_MS;
  if (!isPlaying() && !isEntering && isClosing && seat() < 0 && !$("why").classList.contains("bad")) why("This round is nearly over. You start in the next one.");
  // An empty arena begins a whole round with whoever comes.
  else if ($("why").textContent!.startsWith("This round") && !isClosing) why();
}

let trouble = "";
let bitten = 0, bittenAt = 0;
sight.onBite = () => {
  const now = performance.now();
  bitten = now - bittenAt < 700 ? bitten + 1 : 0;
  bittenAt = now;
  play("dot", { row: bitten });
};
requestAnimationFrame(frame);
function moved(now: Names) {
  newer = now;
  // While somebody plays on, the next session may come.
  whenMoved("/game.json", moved, now.app);
  if (seat() >= 0) notice("A new version is ready. It opens once you're out.", 8000);
  show();
  void moveOn();
}
for (;;) {
  try {
    const contracts: Contracts = await (await fetch("/game.json", { cache: "no-store" })).json();
    startOver("/game.json", contracts.app, moved);
    $("rounds").hidden = !contracts.rounds;
    const flyby = await openFlyby(GATEWAY, { expect: contracts });
    me = new Player(flyby, contracts.app);
    // Once it has the player's key: each try without it would leave another watch.
    askOpen = whenClosing(flyby, (open) => { isOpen = open; show(); });
    me.isIn = () => seat() >= 0;
    bots = contracts.bots;
    // What it may take is brought back to the limit here, as they may never press play.
    void me.approved().catch(console.warn);
    here({ flyby, contracts });
    game.follow(flyby, engineAddress(contracts.app));
    $<HTMLAnchorElement>("contract").href = pageOf(contracts.home);
    trouble = "";
    break;
  } catch (e) {
    console.warn(e);
    trouble = noKey(e, "play") ?? silent(e, "The session isn't answering");
    await new Promise((done) => setTimeout(done, 3000));
  }
}
{
  const { flyby } = await joined;
  purses = startMoney({
    flyby, me: me!, signIn, name: "outgrow", coins: ["XLM"], say: tell, changed: () => void purse(),
    collect: async () => {
      if (await me!.owed()) await me!.collect();
      await purse();
    },
    inPlay: () => [
      owed ? `${xlm(owed)} XLM more is yours and not collected yet. Open this again to collect it.` : "",
      seat() >= 0 ? `${money(game.worthOf(seat()))} XLM is in the arena.` : "",
    ].filter(Boolean).join(" "),
  });
  $("home").onclick = () => void purses!.open();
}
void standings();
void purse();
signIn.onChange(() => void purse());
// What was pressed before the page started over for whoever signed in.
if (signIn.wanted()) {
  for (let i = 0; i < 100 && !game.isRead; i++) await new Promise((done) => setTimeout(done, 100));
  show();
  start.click();
}
