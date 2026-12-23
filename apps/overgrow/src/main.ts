import "@fontsource-variable/figtree";
import "@fontsource/caprasimo";
import "./style.css";
import { engineAddress, openFlyby, openRpc } from "@flyby/sdk";
import { Client as StellarOvergrow } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import {
  BEAT_MS,
  type Board,
  Gardener,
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

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const KEY = "overgrow-test-key";
const FIRST = ["Bold", "Shy", "Wild", "Late", "Mossy", "Sunny", "Tall", "Stray", "Quiet", "Greedy", "Lucky", "Dusty", "Sweet", "Tangled", "Brave", "Sleepy"];
const LAST = ["Bramble", "Clover", "Fern", "Poppy", "Thistle", "Nettle", "Marrow", "Ivy", "Sorrel", "Gourd", "Dahlia", "Radish", "Teasel", "Bindweed", "Yarrow", "Turnip"];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("garden");
const painter = new Painter(canvas);
let board: Board | undefined;
let grownAt = 0;
let players: Players = [];
let bots: string[] = [];
let me: Gardener | undefined;
let planting = false;
let readyAt = 0;
let noticeTimer = 0;

const seatOf = (name?: string) => (name ? players.indexOf(name) : -1);

function called(address: string): string {
  const [a, b] = engineAddress(address);
  const name = (step: number) => `${FIRST[a! % 16]} ${LAST[(b! + step) % 16]}`;
  // Two players in one garden never share a name: the later seat takes another.
  const seat = seatOf(address);
  const taken = players.slice(0, Math.max(seat, 0)).map((p) => p && called(p));
  let step = 0;
  while (taken.includes(name(step)) && step < 15) step++;
  return name(step);
}

function notice(text: string, ms = 2500) {
  $("notice").textContent = text;
  $("notice").classList.add("on");
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => $("notice").classList.remove("on"), ms);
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

function showClock() {
  const asleep = performance.now() - grownAt > 3000;
  const step = Number(board?.step ?? 0);
  const left = Math.ceil(((step < ROUND ? ROUND : ROUND + REST) - step) * (BEAT_MS / 1000));
  $("left").textContent = asleep || !board ? "" : `${left} s`;
  if (board) {
    $("phase").textContent = asleep
      ? "The garden is asleep. Take a seat to wake it."
      : step < ROUND ? "left in this round" : "to the next round";
  }
  const ready = Math.min(1, 1 - (readyAt - performance.now()) / SEED_MS);
  $("seed").style.setProperty("--ready", `${ready * 100}%`);
  $("seed").lastElementChild!.textContent = ready >= 1 ? "Seed ready" : "Next seed";
  requestAnimationFrame(showClock);
}
requestAnimationFrame(showClock);

async function plant(cell: number) {
  const seat = seatOf(me?.name);
  if (!me || seat < 0 || planting || performance.now() < readyAt || !board) return;
  if (Number(board.step) >= ROUND) return;
  planting = true;
  const from = performance.now();
  try {
    await me.plant(seat, cell);
    readyAt = performance.now() + SEED_MS;
    $("speed").textContent = `Last seed confirmed in ${Math.round(performance.now() - from)} ms`;
  } catch (e) {
    console.warn(e);
    if (!(e instanceof Error && ["TooSoon", "RoundOver"].includes(e.message))) {
      notice("That seed was lost. Try again.");
    }
  } finally {
    planting = false;
  }
}

canvas.onpointermove = (e) => {
  painter.aim = e.pointerType === "mouse" ? painter.cellAt(e) : undefined;
};
canvas.onpointerleave = () => {
  painter.aim = undefined;
};
canvas.onpointerdown = (e) => void plant(painter.cellAt(e));
canvas.onkeydown = (e) => {
  const aim = painter.aim ?? (SIDE * SIDE + SIDE) / 2;
  const [x, y] = [aim % SIDE, Math.floor(aim / SIDE)];
  const to = { ArrowLeft: [x - 1, y], ArrowRight: [x + 1, y], ArrowUp: [x, y - 1], ArrowDown: [x, y + 1] }[e.key];
  if (e.key === "Enter" || e.key === " ") void plant(aim);
  else if (!to) return;
  else if (to.every((n) => n! >= 0 && n! < SIDE)) painter.aim = to[1]! * SIDE + to[0]!;
  e.preventDefault();
};

function key() {
  const saved = localStorage.getItem(KEY);
  if (saved) return Uint8Array.from(JSON.parse(saved));
  const fresh = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(KEY, JSON.stringify([...fresh]));
  return fresh;
}

async function open() {
  const [flyby, game] = await Promise.all([
    openFlyby(GATEWAY),
    fetch("/game.json").then((r) => r.json() as Promise<{ app: string; home: string; bots: string[] }>),
  ]);
  bots = game.bots;
  const player = new Gardener(flyby, game.app, key());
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
    link.href = `https://stellar.expert/explorer/testnet/contract/${game.home}`;
  } else link.hidden = true;

  const session = { client: flyby.client, address: engineAddress(game.app), args: undefined };
  let shown = "";
  const listed = (winners: { player: Uint8Array; wins: number | bigint }[]) =>
    JSON.stringify(winners.map((w) => [toBase58(w.player), Number(w.wins)]));

  /** Shows the standings as Stellar has them, and returns them. */
  async function standings() {
    const winners = (await home.standings()).result.unwrap();
    const now = listed(winners);
    if (now === shown) return now;
    shown = now;
    $("standings").replaceChildren(
      ...winners.slice(0, 5).map((w) => {
        const row = document.createElement("li");
        const wins = document.createElement("b");
        wins.textContent = String(w.wins);
        row.append(person(toBase58(w.player)), wins);
        return row;
      }),
    );
    return now;
  }
  let rounds = 0;
  void standings()
    .catch((e) => console.warn("Could not read the standings:", e))
    .then(() => {
      if (rounds) return;
      $("saved").textContent = !shown ? "Stellar did not answer, so past wins are missing." : shown === "[]" ? "Nobody has won a round yet." : "";
    });

  watch(flyby, engineAddress(game.app), {
    grow: (next) => {
      // The first reading may be old: a sleeping garden is not growing.
      if (board && next.step !== board.step) grownAt = performance.now();
      if (board && next.round !== board.round && seatOf(player.name) >= 0) notice("Grow!", 1200);
      board = next;
      painter.show(next.cells);
      showSizes();
    },
    seats: (next) => {
      players = next;
      showPlayers();
    },
    seed: (seat, cell) => painter.seed(seat, cell),
    round: async (winner, block) => {
      if (!winner) return notice("A draw. Nobody wins.", 4000);
      const now = ++rounds;
      const say = (text: string) => {
        if (now === rounds) $("saved").textContent = text;
      };
      notice(winner === player.name ? "You win the round" : `${called(winner)} wins the round`, 4000);
      say("Writing the win to Stellar…");
      const from = performance.now();
      let wanted: string | undefined;
      for (let i = 0; i < 60 && now === rounds; i++) {
        // The session's own standings count this win already.
        if (!wanted) {
          const read = await Overgrow.v0_1.standings.view(session).catch(() => undefined);
          if (read && Number(read.stateBlockHeight) >= block) wanted = listed(read.value);
          if (wanted && !wanted.includes(winner)) return say("That win is not enough for the standings yet.");
        }
        if (wanted && (await standings().catch(() => "")) === wanted) {
          return say(`Last win on Stellar in ${((performance.now() - from) / 1000).toFixed(1)} s`);
        }
        await new Promise((done) => setTimeout(done, 500));
      }
      say("The last win has not reached Stellar yet.");
    },
  });

  // Whoever is seated keeps the garden awake.
  setInterval(() => {
    if (seatOf(player.name) >= 0 && performance.now() - grownAt > 3000) {
      player.wake().catch((e) => console.warn("Could not wake the garden:", e));
      grownAt = performance.now();
    }
  }, 500);

  const play = $<HTMLButtonElement>("play");
  play.onclick = async () => {
    play.disabled = true;
    try {
      const free = players.flatMap((p, seat) => (p ? [] : [seat]));
      if (!players.length) return notice("The garden is not here yet. Try again in a moment.");
      if (!free.length) return notice("All eight seats are taken. Try again next round.");
      // One who was here before has funds, and `join` tells if not.
      await player.fund().catch((e) => console.warn("No new funds:", e));
      await player.join(free[Math.floor((Math.random() * free.length) / 2)]!);
      grownAt = Number.NEGATIVE_INFINITY;
    } catch (e) {
      console.warn(e);
      notice("Could not take a seat. Try again.");
    } finally {
      play.disabled = false;
    }
  };
}

while (!(await open().then(() => true, (e) => console.warn(e)))) {
  $("phase").textContent = "The garden cannot be reached. Trying again.";
  await new Promise((done) => setTimeout(done, 3000));
}
