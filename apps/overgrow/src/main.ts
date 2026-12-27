import { engineAddress, type Flyby, NotTaken, openFlyby, openRpc, refusal } from "@flyby/sdk";
import { Client as StellarOvergrow } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import { playerKeys } from "../../account.ts";
import { silent, whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { NotSignedIn, startSignIn } from "../../signin.ts";
import {
  BEAT_MS,
  type Board,
  around,
  Gardener,
  hasRoom,
  leader,
  leaders,
  type Players,
  REST,
  ROUND,
  SEATS,
  SEED_MS,
  SIDE,
  sizes,
  watch,
} from "./garden.ts";
import { Overgrow } from "./overgrow.ts";
import { letter, Painter, swatch } from "./painter.ts";
import { Pretend } from "./pretend.ts";
import { startSounds } from "./sounds.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const KEY = "overgrow-test-key";
const FIRST = ["Bold", "Cold", "Dark", "Far", "Fast", "High", "Late", "Lone", "Low", "Odd", "Prime", "Quiet", "Sharp", "Still", "Thin", "Wide"];
/** A press this long before the next seed is ready counts, and waits for it. */
const EARLY_MS = 400;
const LAST = ["Array", "Beacon", "Carrier", "Cipher", "Delta", "Lattice", "Mesh", "Node", "Orbit", "Phase", "Prism", "Pulse", "Relay", "Sector", "Vector", "Vertex"];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("garden");
const start = $<HTMLButtonElement>("play");
/** Whether a seat is being taken, why the last try failed, and when the next goes by itself, if it does. */
let taking = false;
let denied = "";
let retryAt: number | undefined;
/** An empty faucet is asked again after this long. */
const RETRY_MS = 30_000;
const painter = new Painter(canvas);
const play = startSounds($<HTMLButtonElement>("mute"));
/** The session, and what takes a seat in its garden, once both are here. */
const { promise: joined, resolve: isHere } = Promise.withResolvers<{ flyby: Flyby; sit: () => Promise<void> }>();
/** How many rounds this player has won, as Stellar has it. */
let wins = 0;
/** Before the player's key is read. */
const signIn = startSignIn({
  app: "overgrow",
  name: "Overgrow",
  line: "You get a name and a seat. The 20 best players are kept on Stellar.",
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => (wins ? `Your ${wins === 1 ? "win" : `${wins} wins`}` : undefined),
});
let board: Board | undefined;
let grownAt = 0;
/** When this player last asked for a board that stopped to go on. */
let wokenAt = Number.NEGATIVE_INFINITY;
/** When the session was last out of reach: the garden is read again right after. */
let lostAt = Number.NEGATIVE_INFINITY;
/** When the garden was first read. */
let firstAt = 0;
/** When the session was last heard, which goes on while the garden sleeps. */
let heardAt = 0;
/** Since when the page is looked at. What was missed before that tells nothing. */
let lookedAt = 0;
let frameAt = -Infinity;
/** When the garden that sleeps now had last grown. */
let sleptAt: number | undefined;
let players: Players = [];
let bots: string[] = [];
let me: Gardener | undefined;
let planting = false;
let readyAt = 0;
/** Whether this player has planted a seed since the page was opened. */
let planted = false;
/** The least that a seed took, there and back. */
let quickest = Infinity;
let noticeTimer = 0;
/** Until when the page says that a press came too early. */
let refusedAt = Number.NEGATIVE_INFINITY;
/** Why there is no session, if so. */
let trouble = "";
/** Since when each place in the list of players stands. */
let rankedAt = 0;

const seatOf = (name?: string) => (name ? players.indexOf(name) : -1);

function called(address: string): string {
  // From the address alone, so everybody sees the same name and it never changes.
  const [a, b, c] = engineAddress(address);
  return `${FIRST[a! % 16]} ${LAST[b! % 16]} ${c! + 1}`;
}

/** Only what has changed: most of this is asked for in every frame. */
function put(id: string, text: string) {
  if ($(id).textContent !== text) $(id).textContent = text;
}

function notice(text: string, ms = 2500, isBad = false) {
  $("notice").textContent = text;
  $("notice").classList.toggle("bad", isBad);
  $("notice").classList.add("on");
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => $("notice").classList.remove("on"), ms);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** For a screen reader, which cannot see the garden. */
const say = (text: string) => {
  $("said").textContent = text;
};

function describe(cell: number) {
  if (pretending) return "Nobody is playing. Press Play to start a round.";
  const plant = board?.cells[cell];
  const holder = plant && players[plant - 1];
  const held = !plant ? "empty" : !holder ? "held by someone who left" : holder === me?.name ? "yours" : called(holder);
  return `Row ${Math.floor(cell / SIDE) + 1}, column ${(cell % SIDE) + 1}: ${held}.`;
}

function person(address: string) {
  const name = document.createElement("span");
  name.textContent = called(address);
  const tag = address === me?.name ? "you" : bots.includes(address) ? "bot" : "";
  if (tag) name.append(" ", Object.assign(document.createElement("small"), { textContent: tag }));
  return name;
}

function showPlayers() {
  $("players").replaceChildren(
    ...players.flatMap((address, seat) => {
      if (!address) return [];
      const row = document.createElement("li");
      row.classList.toggle("me", address === me?.name);
      row.dataset.seat = String(seat);
      row.append(swatch(seat, 20, 2, "#8a8f98", "#121316"), Object.assign(document.createElement("em"), { textContent: letter(seat) }), person(address), document.createElement("b"));
      return [row];
    }),
  );
  rankedAt = 0;
  const seat = seatOf(me?.name);
  painter.mine = seat < 0 ? undefined : seat;
  // A seat is lost by sitting a round out.
  $("intro").hidden = seat >= 0;
  $("hand").hidden = seat < 0;
  const taken = players.filter(Boolean).length;
  $("players").style.setProperty("--count", String(taken));
  $("nobody").hidden = taken > 0;
  put("seats", `${taken} of ${SEATS} seats taken`);
  if (!taking) {
    start.disabled = seat < 0 && taken === SEATS;
    start.textContent = start.disabled ? "All 8 seats taken" : "Play";
    put("why", denied || (start.disabled ? "One frees up when a player sits a round out." : "No money in this one."));
    $("why").classList.toggle("bad", !!denied);
  }
  showSizes();
}

const percent = (cells: number) => `${Math.round((100 * cells) / (SIDE * SIDE))}%`;

function showSizes() {
  if (!board) return;
  const held = sizes(board.cells), now = performance.now();
  const rows = [...($("players").children as HTMLCollectionOf<HTMLElement>)];
  // Two that are level would change places with every beat.
  const isDue = now - rankedAt > 1000;
  if (isDue) rankedAt = now;
  const order = rows.map((row) => Number(row.dataset.seat)).sort((a, b) => held[b]! - held[a]!);
  for (const row of rows) {
    const seat = Number(row.dataset.seat);
    if (isDue) row.style.setProperty("--place", String(order.indexOf(seat)));
    row.classList.toggle("hot", seat === painter.watched);
    row.style.setProperty("--share", String(held[seat]! / (SIDE * SIDE)));
    row.querySelector("b")!.textContent = percent(held[seat]!);
  }
}

/** The round of somebody who sits, in a number and a line. */
function showHand(seat: number, step: number, isStill: boolean) {
  const held = sizes(board!.cells), mine = held[seat]!;
  const first = leader(board!.cells), isOver = step >= ROUND, won = isOver && first === seat;
  const place = held.filter((other) => other > mine).length + 1;
  const [th, count] = [["st", "nd", "rd"][place - 1] ?? "th", players.filter(Boolean).length];
  const by = first === undefined ? undefined : players[first];
  put("share", !isOver ? percent(mine) : won ? "You won" : first === undefined ? "A draw" : by ? `${called(by)} won` : "Round over");
  put("place", !isOver
    ? count > 1 ? `of the board is yours, ${place}${th} of ${count}` : "of the board is yours"
    : won ? `with ${percent(mine)} of the board` : first === undefined ? "Two shared the lead, so nobody won" : `with ${percent(held[first]!)}. You came ${place}${th} with ${percent(mine)}`);
  $("hand").className = !isOver ? "" : won ? "won" : "over";

  const wait = (readyAt - performance.now()) / 1000, isFull = !isOver && !hasRoom(board!.cells, seat), isKept = painter.kept !== undefined;
  const isRefused = performance.now() - refusedAt < 900;
  painter.ready = Math.max(0, Math.min(1, 1 - (wait * 1000) / SEED_MS));
  $("seed").style.setProperty("--ready", String(isOver || isStill ? 0 : painter.ready));
  $("seed").classList.toggle("bad", isRefused);
  put("wait", isStill ? "Waiting for the board" : isOver ? (isKept ? "First seed set" : "Next round") : isRefused ? "Not ready yet" : wait > 0 ? `Next seed in ${wait.toFixed(1)} s` : "Seed ready");
  const opens = `${Math.ceil((ROUND + REST - step) * (BEAT_MS / 1000))} s`;
  put("hint", isStill ? "" : isKept
    ? isFull ? `The board is full, so your seed goes in again on the empty one, in ${opens}.` : "It goes in when the empty board opens."
    : isFull ? `The board is full, and a new seed is soon pushed out. Tap where yours goes on the empty one, in ${opens}.`
    : isOver ? "The board starts empty. Tap where your first seed goes."
    : planted ? "" : step > ROUND * 0.8 ? `Tap the board. This round is nearly over: an empty board opens in ${opens}.` : `Tap the board. A seed takes 9 cells, and you get one every ${SEED_MS / 1000} seconds.`);
}

const frame = [...document.querySelectorAll<SVGPathElement>("#frame path")];
new ResizeObserver(([entry]) => {
  const { width: size } = entry!.contentRect, [near, far] = [1, size - 1];
  for (const path of frame) path.setAttribute("d", `M${size / 2} ${near}H${far}V${far}H${near}V${near}Z`);
}).observe($("frame"));
/** The time that is left runs around the board. */
function showTime(step: number | undefined) {
  const isOver = step !== undefined && step >= ROUND;
  const part = step === undefined ? 0 : isOver ? (step - ROUND) / REST : 1 - step / ROUND;
  $("frame").classList.toggle("over", isOver);
  frame.at(-1)!.style.strokeDashoffset = (1 - Math.min(1, part)).toFixed(4);
}

const pretend = new Pretend();
/** For those who want nothing to move, a picture of one half grown. */
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
if (still) for (let beat = 0; beat < ROUND / 2; beat++) pretend.grow();
let pretending = false;
/** Instead of an empty garden, or one that stopped, one the page makes up. Not for a player, who has to see the real one. */
function showPretend(on: boolean) {
  if (pretending !== on) document.body.classList.toggle("example", on);
  if (on && still) {
    if (!pretending) painter.show(pretend.cells);
  } else if (on) {
    const grown = pretend.at(performance.now());
    if (grown) painter.show(grown.cells);
    for (const { seat, cell } of grown?.seeds ?? []) painter.seed(seat, cell);
  } else if (pretending && board) painter.show(board.cells);
  pretending = on;
}

function showClock() {
  const now = performance.now();
  if (now - frameAt > 1000) lookedAt = now;
  frameAt = now;
  const isLost = !!board && now - Math.max(heardAt, lookedAt) > 3000;
  if (isLost) lostAt = now;
  // One that is awake grows four times a second.
  const asleep = !!board && !isLost && (sleptAt === grownAt || now - Math.max(grownAt || firstAt, lookedAt, lostAt) > (grownAt ? 3000 : 1000));
  sleptAt = asleep ? grownAt : undefined;
  showPretend(asleep && players.every((player) => !player));
  const isStill = !board || isLost || (asleep && !pretending);
  const step = pretending ? pretend.step : Number(board?.step ?? 0), cells = pretending ? pretend.cells : board?.cells;
  const left = Math.ceil(((step < ROUND ? ROUND : ROUND + REST) - step) * (BEAT_MS / 1000));
  painter.over = !isStill && step >= ROUND && cells ? { seat: leader(cells) } : undefined;
  document.body.classList.toggle("still", isStill);
  // A picture of a round has no time that goes by.
  const isPicture = pretending && still;
  put("left", isStill ? "\u2013" : isPicture ? "60" : String(left));
  put("phase", isLost || trouble ? "Trying again" : !board ? "Connecting" : isStill ? "The board has stopped" : isPicture ? "seconds a round" : `${left === 1 ? "second" : "seconds"} ${step < ROUND ? "left" : "to the next round"}`);
  // Between two beats it goes on, and never back.
  const beat = pretending || still ? 0 : Math.min(1, (now - grownAt) / BEAT_MS);
  showTime(isStill ? undefined : step < ROUND ? Math.min(ROUND - 0.01, step + beat) : step + beat);
  const seat = seatOf(me?.name);
  put("tag", isLost ? "Can't reach the session. Trying again." : trouble || (!asleep ? "" : pretending ? "Example round. Press Play to start a real one." : seat < 0 ? "The board has stopped. Press Play to start it." : "Starting the board."));
  if (retryAt !== undefined && !taking) {
    put("why", `${denied} Trying again in ${Math.max(0, Math.ceil((retryAt - now) / 1000))} s.`);
    if (now > retryAt) void plantKept();
  }
  if (board && seat >= 0) showHand(seat, step, isStill);
  requestAnimationFrame(showClock);
}
requestAnimationFrame(showClock);

async function plant(cell: number) {
  const seat = seatOf(me?.name);
  if (!me || seat < 0 || !board) return say("Take a seat before you plant.");
  const early = readyAt - performance.now();
  const over = Number(board.step) >= ROUND;
  if (over || !hasRoom(board.cells, seat)) {
    painter.kept = cell;
    say("Your seed goes in when an empty board opens.");
    // In a full garden it goes in now as well: a seat is lost by planting nothing for a round.
    if (over || planting || early > EARLY_MS) return play("plant");
  }
  if (planting || early > EARLY_MS) {
    play("refused");
    refusedAt = performance.now();
    painter.refuse(cell);
    return say("Your next seed is not ready yet.");
  }
  planting = true;
  const { cells } = board;
  const takes = around(cell, 1).filter((near) => cells[near] !== seat + 1);
  // All of it shows before the session answers.
  play("plant", { gain: takes.length });
  const answered = painter.sow(seat, cell, takes);
  let taken = false;
  if (early > 0) await sleep(early);
  const from = performance.now();
  const before = readyAt;
  readyAt = from + SEED_MS;
  try {
    for (let tries = 0; ; tries++) {
      const sent = performance.now();
      try {
        await me.plant(seat, cell);
        const answered = performance.now();
        quickest = Math.min(quickest, answered - sent);
        // It landed no later than this, and the session counts from there.
        readyAt = answered - quickest / 2 + SEED_MS;
        break;
      } catch (e) {
        // This call may have been quicker on its way than the last.
        if (!(e instanceof Error && e.message === "TooSoon") || tries === 3) throw e;
        await sleep(50);
      }
    }
    taken = planted = true;
    say("Planted.");
  } catch (e) {
    console.warn(e);
    // Nothing was planted, so the next one can go at once.
    if (refusal(e) || e instanceof NotTaken) {
      play("refused");
      painter.refuse(cell);
      // By the session's clock it may be a little longer still.
      readyAt = e instanceof Error && e.message === "TooSoon" ? performance.now() + BEAT_MS : before;
    }
    if (e instanceof Error && e.message === "RoundOver") notice("The round ended before your seed got there.", 2500, true);
    if (e instanceof Error && e.message === "TooSoon") notice("Your next seed isn't ready yet.", 2500, true);
    else if (e instanceof NotTaken) notice(`${e.message}.`, 5000, true);
    else if (!refusal(e)) notice("No answer. If your seed was placed, it shows on the board.", 5000, true);
  } finally {
    answered(taken);
    planting = false;
  }
}

/** Takes a seat for one who has none, and plants what was kept. */
async function plantKept() {
  if (seatOf(me?.name) < 0) {
    await take();
    for (let tries = 0; tries < 20 && seatOf(me?.name) < 0; tries++) await sleep(100);
  }
  const cell = painter.kept;
  painter.kept = undefined;
  if (cell !== undefined) await plant(cell);
}

/** A press on the button, or on a cell of the garden. Nothing goes out before they have signed in. */
async function press(cell?: number) {
  try {
    await signIn.need(String(cell ?? ""));
  } catch (e) {
    if (e instanceof NotSignedIn) return;
    throw e;
  }
  if (cell !== undefined && seatOf(me?.name) >= 0) return plant(cell);
  if (start.disabled && !taking) return notice("All 8 seats are taken. Try again next round.", 2500, true);
  painter.kept = cell ?? painter.kept;
  // Whoever is about to sit down plants the last cell they pressed.
  if (!start.disabled) await plantKept();
}

canvas.onpointermove = (e) => {
  painter.aim = e.pointerType === "mouse" ? painter.cellAt(e) : undefined;
};
canvas.onpointerleave = () => {
  painter.aim = undefined;
};
// Unlike "pointerdown", never a right-click or a pinch.
canvas.onfocus = () => {
  if (canvas.matches(":focus-visible")) painter.aim ??= (SIDE * SIDE + SIDE) / 2;
};
canvas.onclick = (e) => void press(painter.cellAt(e));
canvas.onkeydown = (e) => {
  const aim = painter.aim ?? (SIDE * SIDE + SIDE) / 2;
  const [x, y] = [aim % SIDE, Math.floor(aim / SIDE)];
  const to = { ArrowLeft: [x - 1, y], ArrowRight: [x + 1, y], ArrowUp: [x, y - 1], ArrowDown: [x, y + 1] }[e.key];
  if (e.key === "Enter" || e.key === " ") void (e.repeat || press(aim));
  else if (!to) return;
  else {
    if (to.every((n) => n! >= 0 && n! < SIDE)) painter.aim = to[1]! * SIDE + to[0]!;
    say(describe(painter.aim ?? aim));
  }
  e.preventDefault();
};

const key = () => Uint8Array.from(JSON.parse(playerKeys(KEY, () => JSON.stringify([...crypto.getRandomValues(new Uint8Array(32))]))));

// From the start: a page from before a new session must not go on with it.
whenMoved("/game.json", () => location.reload());

/** Takes a seat, once the session is here. A press before that waits for it. */
async function take() {
  taking = start.disabled = true;
  start.ariaBusy = "true";
  denied = "";
  retryAt = undefined;
  start.textContent = "Joining";
  await (await joined).sit();
}
start.onclick = () => void press();
start.disabled = false;
// What was pressed before the page started over for whoever signed in.
const wanted = signIn.wanted();
if (wanted !== undefined) void press(wanted ? Number(wanted) : undefined);

async function open() {
  const game = await fetch("/game.json").then((r) => r.json() as Promise<{ hub: string; operator: number; app: string; home: string; bots: string[] }>);
  const flyby = await openFlyby(GATEWAY, { expect: game });
  bots = game.bots;
  const player = new Gardener(flyby, game.app, key());
  whenClosing(flyby);
  me = player;
  trouble = "";
  const { network } = flyby.status;
  const home = new StellarOvergrow({
    contractId: game.home,
    networkPassphrase: network.passphrase,
    rpcUrl: network.rpcUrl,
    server: openRpc(network),
    allowHttp: network.rpcUrl.startsWith("http:"),
  });
  const link = $<HTMLAnchorElement>("contract");
  if (network.passphrase.startsWith("Test")) {
    link.href = `https://testnet.steexp.com/contract/${game.home}`;
  }

  const at = { client: flyby.client, address: engineAddress(game.app), args: undefined };
  let shown = "";
  const listed = (winners: { player: Uint8Array; wins: number | bigint }[]) =>
    JSON.stringify(winners.map((w) => [toBase58(w.player), Number(w.wins)]));

  function show(winners: { player: Uint8Array; wins: number | bigint }[]) {
    if (listed(winners) === shown) return;
    shown = listed(winners);
    wins = Number(winners.find((w) => toBase58(w.player) === player.name)?.wins ?? 0);
    $("standings").replaceChildren(
      ...leaders(winners, player.name).map((w) => {
        const row = document.createElement("li");
        row.classList.toggle("me", toBase58(w.player) === player.name);
        row.append(Object.assign(document.createElement("em"), { textContent: w.place }), person(toBase58(w.player)), Object.assign(document.createElement("b"), { textContent: w.wins }));
        return row;
      }),
    );
  }

  let turn = 0;
  /** Shows the standings on Stellar until they match the session's, which count every win already. */
  async function standings(win?: { winner: string; block: number }) {
    const now = ++turn;
    const from = performance.now();
    const say = (text: string) => {
      $("saved").textContent = text;
    };
    if (win) say("Writing the win to Stellar…");
    let wanted: string | undefined;
    for (;;) {
      const [session, stellar] = await Promise.all([
        // Read once, as the next win starts this anew: every call keeps the session at full speed.
        wanted ? undefined : Overgrow.v0_1.standings.view(at).catch(() => undefined),
        home.standings().then((r) => r.result.unwrap()).catch((e) => console.warn("Could not read the standings:", e)),
      ]);
      if (now !== turn) return;
      if (stellar) show(stellar);
      const took = performance.now() - from;
      if (session && Number(session.stateBlockHeight) >= (win?.block ?? 0)) wanted = listed(session.value);
      if (wanted) {
        if (win && !wanted.includes(win.winner)) return say("That win isn't enough for the top 20 yet.");
        if (stellar && listed(stellar) === wanted) {
          if (win) return say(`Last win on Stellar in ${(took / 1000).toFixed(1)} s`);
          return say(shown === "[]" ? "Nobody has won a round yet." : "");
        }
      }
      const late = took > 30_000;
      if (!stellar && !shown) say("Stellar did not answer, so past wins are missing.");
      else if (late) say(win ? "The last win has not reached Stellar yet." : "The latest wins may be missing.");
      await new Promise((done) => setTimeout(done, late ? 10_000 : 500));
    }
  }

  /** The seats are known. */
  let found = () => {};
  const here = new Promise<void>((ok) => (found = ok));
  watch(flyby, engineAddress(game.app), {
    connected: () => void standings(),
    heard: () => (heardAt = performance.now()),
    grow: (next) => {
      // The first reading may be old: a sleeping garden is not growing.
      if (board && next.step !== board.step) grownAt = performance.now();
      const isNew = !!board && next.round !== board.round;
      if (isNew && seatOf(player.name) >= 0) (notice("New round", 1200), play("grow"));
      board = next;
      if (isNew && painter.kept !== undefined && !start.disabled) void plantKept();
      firstAt ||= performance.now();
      if (!pretending) painter.show(next.cells);
      showSizes();
    },
    seats: (next) => {
      if (seatOf(player.name) >= 0 && !next.includes(player.name)) notice("You sat a round out, so your seat is free again.", 6000);
      players = next;
      showPlayers();
      found();
    },
    seed: (seat, cell) => painter.seed(seat, cell),
    round: (winner, block) => {
      const isMine = winner === player.name;
      if (seatOf(player.name) >= 0) play(isMine ? "won" : "over");
      if (!winner) return;
      if (seatOf(winner) >= 0) painter.cheer(seatOf(winner));
      void standings({ winner, block });
    },
  });

  // Whoever is seated keeps the garden awake.
  setInterval(() => {
    if (seatOf(player.name) >= 0 && performance.now() - Math.max(grownAt, wokenAt) > 3000) {
      player.wake().catch((e) => console.warn("Could not wake the board:", e));
      wokenAt = performance.now();
    }
  }, 500);

  const sit = async () => {
    let unfunded: NotTaken | undefined;
    try {
      // A press can be quicker than the board.
      if (!players.length) await Promise.race([here, sleep(8000)]);
      if (!players.length) return void (denied = "The board isn't here yet. Try again in a moment.");
      // Or an early press asks for a second one.
      if (seatOf(player.name) >= 0) return;
      const free = players.flatMap((p, seat) => (p ? [] : [seat]));
      if (!free.length) return void (denied = "All 8 seats are taken. Try again next round.");
      // One who was here before has funds, and `join` tells if not.
      await player.fund().catch((e) => {
        console.warn("No new funds:", e);
        if (!(e instanceof NotTaken)) return;
        unfunded = e;
      });
      for (;;) {
        const [seat] = free.splice(Math.floor((Math.random() * free.length) / 2), 1);
        try {
          await player.join(seat!);
          break;
        } catch (e) {
          // Someone else sat down there in the same moment.
          if (!free.length || !(e instanceof Error) || e.message !== "SeatTaken") throw e;
        }
      }
      grownAt = wokenAt = Number.NEGATIVE_INFINITY;
      say("You have a seat.");
      // Not from someone who went elsewhere meanwhile.
      if (document.activeElement === document.body || document.activeElement === start) canvas.focus({ preventScroll: true });
    } catch (e) {
      console.warn(e);
      if (unfunded && !refusal(e) && /session tokens/.test(String(e))) {
        denied = "The faucet has no test tokens for your network right now.";
        retryAt = performance.now() + RETRY_MS;
        say(`${denied} Trying again in ${RETRY_MS / 1000} seconds.`);
      }
      else denied = e instanceof NotTaken ? `${e.message}.` : "Couldn't take a seat. Try again.";
    } finally {
      taking = false;
      start.ariaBusy = null;
      showPlayers();
    }
  };
  isHere({ flyby, sit });
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  trouble = failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot play. Allow site data and reload."
    : silent(failure, "Can't reach the session");
  await new Promise((done) => setTimeout(done, 3000));
}
