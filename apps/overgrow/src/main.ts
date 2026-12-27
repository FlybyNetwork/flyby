import "@fontsource-variable/figtree";
import "@fontsource/caprasimo";
import "./style.css";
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
  leaders,
  type Players,
  REST,
  ROUND,
  SEED_MS,
  SIDE,
  sizes,
  watch,
} from "./garden.ts";
import { Overgrow } from "./overgrow.ts";
import { Painter, PLANTS } from "./painter.ts";
import { Pretend } from "./pretend.ts";
import { startSounds } from "./sounds.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const KEY = "overgrow-test-key";
const FIRST = ["Bold", "Shy", "Wild", "Late", "Mossy", "Sunny", "Tall", "Stray", "Quiet", "Greedy", "Lucky", "Dusty", "Sweet", "Tangled", "Brave", "Sleepy"];
/** A press this long before the next seed is ready counts, and waits for it. */
const EARLY_MS = 400;
const LAST = ["Bramble", "Clover", "Fern", "Poppy", "Thistle", "Nettle", "Marrow", "Ivy", "Sorrel", "Gourd", "Dahlia", "Radish", "Teasel", "Bindweed", "Yarrow", "Turnip"];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("garden");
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
  line: "You get a garden name and a seat. The 20 best players are kept on Stellar.",
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => (wins ? `Your ${wins === 1 ? "win" : `${wins} wins`}` : undefined),
});
let board: Board | undefined;
let grownAt = 0;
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

const seatOf = (name?: string) => (name ? players.indexOf(name) : -1);

function called(address: string): string {
  // From the address alone, so everybody sees the same name and it never changes.
  const [a, b, c] = engineAddress(address);
  return `${FIRST[a! % 16]} ${LAST[b! % 16]} ${c! + 1}`;
}

function notice(text: string, ms = 2500) {
  $("notice").textContent = text;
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
  if (pretending) return "The garden is asleep. Take a seat to wake it.";
  const plant = board?.cells[cell];
  const holder = plant && players[plant - 1];
  const held = !plant ? "bare ground" : !holder ? "left by someone who is gone" : holder === me?.name ? "yours" : called(holder);
  return `Row ${Math.floor(cell / SIDE) + 1}, column ${(cell % SIDE) + 1}: ${held}.`;
}

function person(address: string) {
  const name = document.createElement("span");
  name.textContent = called(address);
  const tag = address === me?.name ? " you" : bots.includes(address) ? " computer" : "";
  const small = document.createElement("small");
  small.textContent = tag;
  name.append(small);
  return name;
}

function showPlayers() {
  const list = $("players");
  list.replaceChildren(
    ...players.flatMap((address, seat) => {
      if (!address) return [];
      const row = document.createElement("li");
      row.classList.toggle("me", address === me?.name);
      row.dataset.seat = String(seat);
      row.style.setProperty("--plant", PLANTS[seat]![0]);
      row.append(person(address), document.createElement("b"), document.createElement("i"));
      return [row];
    }),
  );
  const seat = seatOf(me?.name);
  painter.mine = seat < 0 ? undefined : seat;
  // A seat is lost by sitting a round out.
  $("intro").hidden = seat >= 0;
  $("hand").hidden = seat < 0;
  if (seat >= 0) $("you").innerHTML = `You are <b>${called(me!.name)}</b>`;
  showSizes();
}

function showSizes() {
  if (!board) return;
  const held = sizes(board.cells);
  for (const row of $("players").children as HTMLCollectionOf<HTMLElement>) {
    const share = held[Number(row.dataset.seat)]! / (SIDE * SIDE);
    row.style.setProperty("--share", String(share));
    row.querySelector("b")!.textContent = `${Math.round(share * 100)}%`;
  }
}

const pretend = new Pretend();
/** For those who want nothing to move, a picture of one half grown. */
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
if (still) for (let beat = 0; beat < ROUND / 2; beat++) pretend.step();
let pretending = false;
/** Instead of an empty garden, or one that stopped, one the page makes up. Not for a player, who has to see the real one. */
function showPretend(on: boolean) {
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
  const step = Number(board?.step ?? 0);
  const left = Math.ceil(((step < ROUND ? ROUND : ROUND + REST) - step) * (BEAT_MS / 1000));
  $("left").textContent = asleep || isLost || !board ? "" : `${left} s`;
  if (board) {
    $("phase").textContent = isLost ? "The garden cannot be reached. Trying again." : asleep
      ? pretending ? "The garden is asleep, so this one is made up. Take a seat to wake the real one." : "The garden is asleep. Take a seat to wake it."
      : step < ROUND ? "left in this round" : "to the next round";
  }
  const ready = Math.min(1, 1 - (readyAt - performance.now()) / SEED_MS);
  $("seed").style.setProperty("--ready", `${ready * 100}%`);
  $("seed").lastElementChild!.textContent = ready >= 1 ? "Seed ready" : "Next seed";
  const seat = seatOf(me?.name);
  const full = !!board && seat >= 0 && step < ROUND && !hasRoom(board.cells, seat);
  const kept = painter.kept !== undefined;
  $("hint").hidden = (planted && !full && !kept) || asleep || isLost || !board || seat < 0;
  if (!$("hint").hidden) {
    const opens = `${Math.ceil((ROUND + REST - step) * (BEAT_MS / 1000))} s`;
    const hint = full && kept
      ? `This garden is full, so your seed goes in again when an empty one opens, in ${opens}.`
      : full ? `This garden is full, and a new seed is soon crowded out. Tap where yours goes in the empty one that opens in ${opens}.`
      : kept ? `Your seed goes in when a new, empty garden opens, in ${opens}.`
      : step >= ROUND
      ? `A new, empty garden opens in ${left} s. Tap it to plant.`
      : step > ROUND * 0.8 ? `Tap the garden to plant. This round is nearly over: an empty garden opens in ${left + (REST * BEAT_MS) / 1000} s.` : `Tap the garden to plant. You get a seed every ${SEED_MS / 1000} seconds.`;
    if ($("hint").textContent !== hint) $("hint").textContent = hint;
  }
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
    say("Your seed goes in when a new, empty garden opens.");
    // In a full garden it goes in now as well: a seat is lost by planting nothing for a round.
    if (over || planting || early > EARLY_MS) return play("plant");
  }
  if (planting || early > EARLY_MS) {
    play("refused");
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
    $("speed").textContent = `Last seed confirmed in ${Math.round(performance.now() - from)} ms`;
  } catch (e) {
    console.warn(e);
    // Nothing was planted, so the next one can go at once.
    if (refusal(e) || e instanceof NotTaken) {
      play("refused");
      // By the session's clock it may be a little longer still.
      readyAt = e instanceof Error && e.message === "TooSoon" ? performance.now() + BEAT_MS : before;
    }
    if (e instanceof Error && e.message === "RoundOver") notice("The round ended first");
    if (e instanceof Error && e.message === "TooSoon") notice("Your next seed is not ready yet.");
    else if (e instanceof NotTaken) notice(`${e.message}.`);
    else if (!refusal(e)) notice("No answer. If your seed took, it will show in the garden.");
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

const start = $<HTMLButtonElement>("play");
/** Takes a seat, once the session is here. A press before that waits for it. */
async function take() {
  start.disabled = true;
  start.textContent = "Taking a seat";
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
  } else link.hidden = true;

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
        const name = person(toBase58(w.player));
        name.prepend(`${w.place}. `);
        const wins = document.createElement("b");
        wins.textContent = String(w.wins);
        row.append(name, wins);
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
        if (win && !wanted.includes(win.winner)) return say("That win is not enough for the standings yet.");
        if (stellar && listed(stellar) === wanted) {
          if (win) return say(`Last win on Stellar in ${(took / 1000).toFixed(1)} s`);
          return say(shown === "[]" ? "Nobody has won a round in this session yet." : "");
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
      if (isNew && seatOf(player.name) >= 0) (notice("Grow!", 1200), play("grow"));
      board = next;
      if (isNew && painter.kept !== undefined && !start.disabled) void plantKept();
      firstAt ||= performance.now();
      if (!pretending) painter.show(next.cells);
      showSizes();
    },
    seats: (next) => {
      players = next;
      showPlayers();
      found();
    },
    seed: (seat, cell) => painter.seed(seat, cell),
    round: (winner, block) => {
      const isMine = winner === player.name;
      if (seatOf(player.name) >= 0) play(isMine ? "won" : "over");
      if (!winner) return notice("Nobody wins this round.", 4000);
      if (isMine && painter.mine !== undefined) painter.cheer(painter.mine);
      notice(isMine ? "You win the round" : `${called(winner)} wins the round`, 4000);
      void standings({ winner, block });
    },
  });

  // Whoever is seated keeps the garden awake.
  setInterval(() => {
    if (seatOf(player.name) >= 0 && performance.now() - grownAt > 3000) {
      player.wake().catch((e) => console.warn("Could not wake the garden:", e));
      grownAt = performance.now();
    }
  }, 500);

  const sit = async () => {
    let unfunded: NotTaken | undefined;
    try {
      // A press can be quicker than the garden.
      if (!players.length) await Promise.race([here, sleep(8000)]);
      if (!players.length) return notice("The garden is not here yet. Try again in a moment.");
      // Or an early press asks for a second one.
      if (seatOf(player.name) >= 0) return;
      const free = players.flatMap((p, seat) => (p ? [] : [seat]));
      if (!free.length) return notice("All eight seats are taken. Try again next round.");
      // One who was here before has funds, and `join` tells if not.
      await player.fund().catch((e) => {
        console.warn("No new funds:", e);
        if (!(e instanceof NotTaken)) return;
        unfunded = e;
        // Without tokens, it takes the next call many seconds to fail.
        notice("No new tokens for your network right now. Trying anyway.", 8000);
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
      grownAt = Number.NEGATIVE_INFINITY;
      say("You have a seat.");
      // Not from someone who went elsewhere meanwhile.
      if (document.activeElement === document.body || document.activeElement === start) canvas.focus({ preventScroll: true });
    } catch (e) {
      console.warn(e);
      if (unfunded && !refusal(e) && /session tokens/.test(String(e))) notice(unfunded.message.startsWith("Too many faucet") ? "Too many new players from your network. Try again in a few minutes." : `${unfunded.message}.`, 8000);
      else notice(e instanceof NotTaken ? `${e.message}.` : "Could not take a seat. Try again.");
    } finally {
      start.disabled = false;
      start.textContent = "Grow something";
    }
  };
  isHere({ flyby, sit });
}

let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  $("phase").textContent = failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot play. Allow site data and reload."
    : silent(failure, "The garden cannot be reached");
  await new Promise((done) => setTimeout(done, 3000));
}
