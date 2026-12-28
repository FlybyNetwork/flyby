import { engineAddress, type Flyby, openFlyby, refusal, TOKEN } from "@flyby/sdk";
import { Alone } from "../../alone.ts";
import { $ } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { silent, whenClosing } from "../../closing.ts";
import { xlm } from "../../money.ts";
import { whenMoved } from "../../moved.ts";
import { nameOf, nameTag } from "../../names.ts";
import { patient } from "../../patient.ts";
import { NotSignedIn, startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { brief } from "../../who.ts";
import { Example } from "./example.ts";
import { best, Game, type Gone } from "./game.ts";
import { letter, Minimap, Painter } from "./painter.ts";
import { Player, START } from "./player.ts";
import { ARENA, BEAT_MS, between, FAR, length, middles, radius, SEATS, SHUT_MS, side, type Spot, STAKE, STILL, type Wish } from "./rules.ts";
import { type Shown, Sight } from "./sight.ts";
import { startSounds } from "./sounds.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
/** Between two calls that say where one steers, and at most between two that say that one is still there. */
const PACE_MS = 50;
const PULSE_MS = 1000;
/** Calls are numbered by the time, so that a page opened anew goes on where the last one stopped. */
const EPOCH = Date.UTC(2026, 0, 1);

type Contracts = { hub: string; operator: number; app: string; home: string; bots: string[] };
const panel = $("panel"), canvas = $<HTMLCanvasElement>("arena"), start = $<HTMLButtonElement>("play");
const map = new Minimap($<HTMLCanvasElement>("map"));
const painter = new Painter(canvas), sight = new Sight(), play = startSounds($<HTMLButtonElement>("mute"));

let here!: (one: { flyby: Flyby; contracts: Contracts }) => void;
const joined = new Promise<{ flyby: Flyby; contracts: Contracts }>((done) => (here = done));
let me: Player | undefined, balance = 0n, owed = 0n;
let bots: string[] = [];

const money = (worth: number) => (worth / Number(TOKEN)).toFixed(2);
const signIn = startSignIn({
  app: "engulf", name: "Engulf", line: `You get ${START} test XLM to play with.`,
  arrival: async () => {
    await joined;
    return me!.arrival($("purse"));
  },
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => (balance + owed + BigInt(seat() < 0 ? 0 : worthOf(seat())) ? `${xlm(balance + owed + BigInt(seat() < 0 ? 0 : worthOf(seat())))} XLM` : undefined),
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

const game = new Game({
  step: (frame) => sight.step(frame, game.now() - performance.now()),
  connected: () => {
    sight.reset(game.dots);
    if (seat() < 0) sight.begin(undefined);
    show();
  },
  seats: () => show(),
  out: (out) => left(out),
  round: (round, winner) => {
    if (!round.isOver) return isPlaying && play("in");
    void standings();
    if (winner && winner.name === me?.name && result) (result.line = `You won the round with ${money(winner.worth)} XLM.`), show();
    else if (winner) notice(`${nameOf(winner.name)} won the round with ${money(winner.worth)}`, 5500);
  },
});
const seat = () => game.seatOf(me?.name);
const worthOf = (of: number) => [...(game.frames.at(-1)?.pieces.values() ?? [])].reduce((sum, p) => (Math.floor(p.id / 8) === of ? sum + p.worth : sum), 0);

/** Whether the player has a cell in the arena, as far as the page knows. */
let isPlaying = false;
let isEntering = false, isAlone = false, isElsewhere = false;
const alone = new Alone("engulf");
let taking: Promise<boolean> | undefined;
/** Asks again every second, until the other window is closed or its player is out. */
function take() {
  return (taking ??= alone.hold().then((has) => {
    isAlone = has;
    isElsewhere = !has;
    if (has) taking = undefined;
    else setTimeout(() => { taking = undefined; show(); }, 1000);
    show();
    return has;
  }));
}
let result: { title: string; line: string; isWon?: boolean } | undefined;

// What the player wants, and what of it was sent.
let wish: Wish = STILL, sent: Wish = STILL, call = 0, sentAt = 0, isDue = false;
const number = () => Math.max(call + 1, Math.floor((Date.now() - EPOCH) / 50));

function want(change: Partial<Wish>, isUrgent = false) {
  wish = { ...wish, ...change };
  if (!isPlaying || !me) return;
  const now = performance.now();
  sight.wish(call + 1, wish, now);
  if (isUrgent || now - sentAt >= PACE_MS) send(now);
  else isDue = true;
}
function send(now: number) {
  const of = seat();
  if (of < 0 || !me) return;
  // As the page showed it since the press, under the number that it is sent with.
  sight.renumber(call + 1, (call = number()), now);
  sentAt = now;
  sent = wish;
  isDue = false;
  me.steer(of, call, wish).catch((e) => refusal(e) || console.warn("A call was lost:", e));
}
function pulse(now: number) {
  if (!isPlaying) return;
  if ((isDue && now - sentAt >= PACE_MS) || now - sentAt > PULSE_MS) send(now);
}
/** Whether the pointer has moved by enough to say so. */
const turns = (a: Spot, b: Spot) => length(between(a, b)) > 24 + 0.02 * length(a);

const USED = "engulf-used-";
/** With a keyboard, a key is shown until it was used once. */
function used(key: "split" | "shoot") {
  $(key).classList.add("used");
  try {
    localStorage.setItem(USED + key, "yes");
  } catch {
    // Then it is shown again next time.
  }
}
for (const key of ["split", "shoot"] as const) $(key).classList.toggle("used", localStorage.getItem(USED + key) !== null);
const split = () => isPlaying && (want({ splits: number() }, true), play("split"), used("split"));
const shoot = () => isPlaying && (want({ shots: number() }, true), play("shoot"), used("shoot"));
const leave = () => isPlaying && want({ leaves: !wish.leaves }, true);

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
  if (turns(wish.aim, aim)) want({ aim });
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
  if (!isPlaying || e.altKey || e.ctrlKey || e.metaKey || document.querySelector("dialog[open]")) return;
  const does = { " ": split, w: shoot, c: leave }[e.key.toLowerCase()];
  if (!does && !(e.key in ARROWS)) return;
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
for (const [id, does] of [["split", split], ["shoot", shoot], ["leave", leave]] as const) {
  // At the press, not when the finger is lifted.
  $(id).onpointerdown = (e) => { e.preventDefault(); does(); };
  $(id).onclick = (e) => { if (!e.detail) does(); };
}

function left({ name, why, by, worth }: Gone) {
  const eater = game.sitters[by]?.name;
  if (name !== me?.name) {
    if (why === "eaten" && isPlaying && eater === me?.name) {
      play("ate", { size: worth / STAKE });
      if (followed) painter.wave(followed, radius(STAKE), 3 * radius(STAKE), { text: `+${money(worth)}`, isHot: true });
      notice(`You ate ${nameOf(name)}`, 1800);
    }
    return;
  }
  isPlaying = isAlone = false;
  alone.free();
  // It is taken off the ground, or taken over.
  if (followed) painter.wave(followed, why === "eaten" ? radius(STAKE) : 4 * radius(most), why === "eaten" ? 5 * radius(STAKE) : 0, { ms: why === "eaten" ? 500 : 350, isHot: why !== "eaten", text: why === "eaten" ? undefined : money(worth) });
  const gain = worth - STAKE, change = `${gain < 0 ? "−" : "+"}${money(Math.abs(gain))}`;
  result = why === "eaten" ? { title: `${eater ? nameOf(eater) : "Someone"} ate you`, line: "You had your stake in it." }
    : { title: `${change} XLM`, line: `You got out with ${money(worth)} XLM.`, isWon: gain > 0 };
  if (why === "eaten") result.line = `Your cell was worth ${money(most)} XLM at its biggest.`;
  if (why === "over") result.line = `The round is over. You got ${money(worth)} XLM.`;
  play(why === "eaten" ? "eaten" : why === "left" ? "out" : "over");
  // The payment comes a step or a few later.
  for (const ms of [200, 600, 1500, 4000]) setTimeout(() => void purse(), ms);
  show();
}

async function purse() {
  if (!me) return;
  [balance, owed] = await Promise.all([me.balance(), me.owed()]).catch(() => [balance, owed]);
  show();
}

function show() {
  const of = seat(), isSeated = of >= 0, isIn = isSeated && !!game.sitters[of]?.isIn;
  if (isIn && !isAlone) void take();
  if (isIn && !isPlaying && isAlone) {
    isPlaying = true;
    most = 0;
    result = undefined;
    wish = { ...STILL, aim: wish.aim };
    sight.begin(of);
    painter.cut();
    play("in");
    canvas.focus({ preventScroll: true });
    want({}, true);
  }
  $("panel").hidden = isPlaying;
  $("hand").hidden = $("map").hidden = !isPlaying;
  $("panel").classList.toggle("won", !!result?.isWon);
  put("title", result?.title ?? "Eat, grow, cash out");
  put("line", result?.line ?? "4 of your 5 test XLM are your cell, 1 is scattered as dots. What you eat is yours once you get out.");
  const isFull = game.isRead && !isSeated && game.sitters.every(Boolean);
  if (!isEntering) {
    start.disabled = !me || !game.isRead || isFull || isSeated;
    put("play", isFull ? `All ${SEATS} places taken` : isSeated ? (isElsewhere ? "Playing in another window" : isIn ? "Entering" : "You are in the next round") : result ? "Play again for 5 XLM" : "Play for 5 XLM");
  }
  $("purse").hidden = !signIn.who;
  put("balance", `${xlm(balance + owed)} XLM`);
}

function why(text = "", isBad = false) {
  put("why", text);
  $("why").classList.toggle("bad", isBad);
}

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
    if (!(await take())) throw new Error("You are playing in another window");
    if (owed) await me.collect();
    if (balance < BigInt(STAKE) || !(await me.approved())) {
      put("play", "Getting your test XLM");
      await patient(() => me!.start(() => {}, () => {}), (text) => why(text));
      why();
      await purse();
    }
    put("play", "Entering");
    for (let tries = 0; seat() < 0; tries++) {
      const free = game.sitters.flatMap((s, i) => (s ? [] : [i]));
      if (!free.length) throw new Error(`All ${SEATS} places are taken. Try again in a moment`);
      try {
        await me.enter(free[tries % free.length]!);
        break;
      } catch (e) {
        if ((e as Error).message !== "SeatTaken" || tries > 4) throw e;
      }
    }
    void purse();
  } catch (e) {
    console.warn(e);
    why(`${(e as Error).message}.`.replace(/\.\.$/, "."), true);
  } finally {
    isEntering = false;
    start.ariaBusy = "false";
    show();
  }
}
start.onclick = () => void enter();

$("home").onclick = async () => {
  const button = $<HTMLButtonElement>("home"), { flyby } = await joined;
  button.disabled = true;
  try {
    const who = await signIn.need();
    await payable(flyby.status.network, who, flyby.status.tokens[0]!.stellar, (text) => notice(text, 0));
    if (owed) await me!.collect();
    notice(`Cashing out to ${brief(who.address)}`, 0);
    notice(await cashOut(me!, flyby, purse), 15_000);
  } catch (e) {
    console.warn(e);
    if (!(e instanceof NotSignedIn)) notice(`${(e as Error).message}.`, 6000);
  } finally {
    button.disabled = false;
  }
};

function row(place: string, name: string, worth: string) {
  const li = document.createElement("li"), who = document.createElement("span");
  li.classList.toggle("me", name === me?.name);
  who.textContent = nameOf(name);
  const tag = name === me?.name ? "you" : bots.includes(name) ? "bot" : "";
  if (tag) who.append(" ", Object.assign(document.createElement("small"), { textContent: tag }));
  li.append(Object.assign(document.createElement("em"), { textContent: place }), who, Object.assign(document.createElement("b"), { textContent: worth }));
  return li;
}
let ranked = "", rankedAt = 0;
function ranking(now: number) {
  if (now - rankedAt < 500) return;
  rankedAt = now;
  const all = isExample ? [] : game.sitters.flatMap((s, n) => (s?.isIn ? [{ n, name: s.name, worth: worthOf(n) }] : [])).sort((a, b) => b.worth - a.worth);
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
  $("best").hidden = !all.length;
  $("standings").replaceChildren(...all.map(({ name, worth }, i) => row(String(i + 1), name, money(worth))));
}

let example: Example | undefined, exampleSight: Sight | undefined, exampleAt = 0, isExample = false;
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

let drawnAt = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now(), passed = Math.min(100, now - drawnAt);
  drawnAt = now;
  pulse(now);
  if (quietAt && now > quietAt) notice("", 0);
  isExample = !isPlaying && !game.sitters.some(Boolean);
  let scene, reach = ARENA;
  if (isExample) {
    example ??= new Example();
    exampleSight ??= new Sight();
    if (now - exampleAt > 1000) exampleAt = now - BEAT_MS;
    while (now - exampleAt >= BEAT_MS) {
      exampleAt += BEAT_MS;
      const step = example.step();
      exampleSight.step({ ...step, time: exampleAt }, 0);
    }
    scene = exampleSight.scene(now, 0, 0);
  } else {
    reach = game.round.isOver ? ARENA : side(game.round.ends - game.now());
    scene = sight.scene(now, game.now() - now, game.late, reach);
  }
  const hot = isPlaying ? seat() : watch(scene.pieces, now);
  if (hot !== undefined && scene.pieces.some((p) => p.seat === hot)) {
    const own = scene.pieces.filter((p) => p.seat === hot), at = middleOf(own, hot);
    const wide = Math.max(Math.sqrt(own.reduce((sum, p) => sum + p.radius ** 2, 0)), ...own.map((p) => (length(between(at, p.at)) + p.radius) * 0.7));
    if (isPlaying) followed = at;
    else followed = followed ? { x: followed.x + (at.x - followed.x) * (1 - Math.exp(-passed / 500)), y: followed.y + (at.y - followed.y) * (1 - Math.exp(-passed / 500)) } : at;
    painter.look(followed, isPlaying ? wide : wide * 2.2, now);
    if (isPlaying) {
      const worth = own.reduce((sum, p) => sum + p.worth, 0);
      most = Math.max(most, worth);
      shownWorth += (worth - shownWorth) * (1 - Math.exp(-passed / 90));
      if (Math.abs(worth - shownWorth) < 50_000) shownWorth = worth;
      put("sum", money(shownWorth));
      steer();
    }
  } else if (!followed) painter.look({ x: 0, y: 0 }, radius(STAKE), now);
  const leaving = game.frames.at(-1)?.players.get(hot ?? -1)?.leaving;
  $("leave").classList.toggle("on", wish.leaves);
  put("leaves", isPlaying && wish.leaves ? `Getting out ${Math.max(0, (3000 - (leaving ?? 0)) / 1000).toFixed(1)} s` : "Cash out");
  // Beside the panel, or above it.
  const box = isPlaying ? undefined : panel.getBoundingClientRect();
  painter.middle = !box ? { x: 0, y: 0 } : box.width > innerWidth * 0.7 ? { x: 0, y: (box.top - innerHeight) / 2 } : { x: box.right / 2, y: 0 };
  // Green is this player, so who is only watched is not.
  const mine = isPlaying || isExample ? hot : undefined;
  painter.draw(scene, { hot: mine, side: reach, touch, worth: (p) => money(p.worth) });
  if (isPlaying) map.draw(scene.pieces, scene.viruses, reach, mine);
  clock();
  ranking(now);
}

function clock() {
  const { round } = game, left = round.ends - game.now(), isQuiet = game.isRead && !isExample && game.quiet() > 2500;
  const isRunning = game.isRead && !isExample && round.ends > 0;
  const seconds = Math.max(0, Math.ceil(left / 1000));
  $("left").hidden = isExample;
  put("left", !isRunning || isQuiet ? "–" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
  put("phase", trouble || (!game.isRead ? "Connecting" : isQuiet ? "No connection. Trying again" : isExample ? "Example" : round.isOver ? "Next round" : left < 30_000 ? "The arena draws in" : `Round ${round.number}`));
  $("clock").classList.toggle("ends", isRunning && !round.isOver && left < 30_000);
  if (!isPlaying && !isEntering && isRunning && !round.isOver && left < SHUT_MS && seat() < 0 && !$("why").classList.contains("bad")) why("This round is nearly over. You start in the next one.");
  else if ($("why").textContent!.startsWith("This round") && (round.isOver || left > SHUT_MS)) why();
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
whenMoved("/game.json", () => location.reload());
for (;;) {
  try {
    const contracts: Contracts = await (await fetch("/game.json", { cache: "no-store" })).json();
    const flyby = await openFlyby(GATEWAY, { expect: contracts });
    whenClosing(flyby);
    me = new Player(flyby, contracts.app);
    me.isIn = () => seat() >= 0;
    bots = contracts.bots;
    here({ flyby, contracts });
    game.follow(flyby, engineAddress(contracts.app));
    $<HTMLAnchorElement>("contract").href = `https://testnet.steexp.com/contract/${contracts.home}`;
    trouble = "";
    break;
  } catch (e) {
    console.warn(e);
    trouble = silent(e, "The session is not running right now");
    await new Promise((done) => setTimeout(done, 3000));
  }
}
void standings();
void purse();
signIn.onChange(() => void purse());
// What was pressed before the page started over for whoever signed in.
if (signIn.wanted()) {
  for (let i = 0; i < 100 && !game.isRead; i++) await new Promise((done) => setTimeout(done, 100));
  void enter();
}
