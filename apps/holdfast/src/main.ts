import "@fontsource-variable/familjen-grotesk";
import "@fontsource/bungee";
import "./style.css";
import { engineAddress, NotTaken, openFlyby, openRpc, refusal } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import { whenClosing } from "../../closing.ts";
import { whenMoved } from "../../moved.ts";
import { type Point, wall } from "./arena.ts";
import { Body } from "./body.ts";
import {
  BACK_MS, best as winners, DELAY_MS, type Fighter, HEALTH, look, Match, RELOAD_MS, SEATS, Shooter, type Shot,
} from "./game.ts";
import { COLOURS } from "./paint.ts";
import { Stage } from "./scene.ts";
import { Sound } from "./sound.ts";
import type { Keys } from "./walk.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const KEY = "holdfast-test-key";
const SETTINGS = "holdfast-settings";
const FIRST = ["Lucky", "Dizzy", "Tin", "Sticky", "Loud", "Wobbly", "Golden", "Rusty", "Giddy", "Stray", "Velvet", "Candy", "Crooked", "Brass", "Jolly", "Sleepy"];
const LAST = ["Duck", "Barker", "Goose", "Juggler", "Popcorn", "Teapot", "Drummer", "Goldfish", "Waltzer", "Bunting", "Toffee", "Cannon", "Pigeon", "Coconut", "Ringer", "Balloon"];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("arena");
const stage = (() => {
  try {
    return new Stage(canvas);
  } catch (e) {
    $("trouble").textContent = "Your browser cannot draw the arena. Holdfast needs WebGL, which may be turned off in its settings.";
    throw e;
  }
})();
const sound = new Sound();
const settings = { speed: 1, volume: 0.6, ...remembered() };

let me: Shooter | undefined;
let bots: string[] = [];
let body: Body | undefined;
let backAt = 0;
let spawning = false;
let ending = 0;
let winner: { name?: string; played: boolean; until: number } | undefined;
let killer = "";
/** Whether the player pressed the button: a seat from before the page was loaded is not enough. */
let playing = false;
/** When the player last did something. */
let active = 0;
const keys = new Set<string>();
let trigger = false;
/** R was pressed, and the gun has yet to get to it. */
let asked = false;
let turned = { x: 0, y: 0 };

function remembered() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS) ?? "{}");
  } catch {
    // `open` says so if the browser keeps nothing.
    return {};
  }
}

const mySeat = () => (me ? [...match.fighters.values()].find((f) => f.name === me!.name)?.seat : undefined);

/** From the address alone, so everybody sees the same name and it never changes. */
function called(address: string) {
  const [a, b, c] = engineAddress(address);
  return `${FIRST[a! % 16]} ${LAST[b! % 16]} ${c! + 1}`;
}

function tag(address: string) {
  const name = document.createElement("span");
  name.textContent = called(address);
  const small = document.createElement("small");
  small.textContent = address === me?.name ? " you" : bots.includes(address) ? " bot" : "";
  name.append(small);
  return name;
}

const match = new Match({ shot: seen, spawned, round: over, seats: scores, connected });

function connected() {
  void standings();
  const f = match.fighters.get(mySeat() ?? -1);
  if (!f?.alive || !playing) body = undefined;
  // Here from before, or the stream was lost.
  else if (body?.seat !== f.seat) enter(f);
}

/** Puts the player on this page where the session has them. */
function enter(f: Fighter) {
  body = new Body(match, me!, f.seat, f.trail.at(-1)!.at, f.rounds);
  // Towards the middle.
  const { x, y } = body.walker.at;
  body.yaw = Math.atan2(-x, -y);
  stage.arm(f.seat);
}

function away(p: Point) {
  const [x, y] = [p.x - stage.camera.position.x * 100, p.y + stage.camera.position.z * 100];
  const far = Math.hypot(x, y) / 100;
  const side = body ? (x * Math.cos(body.yaw) - y * Math.sin(body.yaw)) / 100 / Math.max(1, far) : 0;
  return { gain: 1 / (1 + far * 0.13), side };
}

function seen(shot: Shot) {
  const mine = shot.seat === body?.seat;
  // One's own is on the screen already.
  if (!mine) {
    stage.shot(shot.seat, shot.from, shot.to, false);
    if (playing && !document.hidden) sound.play("shot", away(shot.from));
  }
  if (!shot.hit) return;
  const { seat, head, health } = shot.hit;
  stage.burst(shot.to, health ? 14 : 90, health ? 1.6 : 3);
  if (mine) {
    mark(head, !health);
    sound.bell(health ? (head ? 1500 : 1050) : 780, health ? 0.12 : 0.3);
  }
  if (seat === body?.seat) {
    $("hurt").classList.remove("on");
    void $("hurt").offsetWidth;
    $("hurt").classList.add("on");
    if (!health) fall(shot.seat);
  }
  if (!health) feed(shot.seat, seat, head);
}

function mark(head: boolean, down: boolean) {
  const cross = $("cross");
  cross.classList.remove("hit", "head", "down");
  void cross.offsetWidth;
  cross.classList.add("hit", ...(head ? ["head"] : []), ...(down ? ["down"] : []));
}

function feed(by: number, who: number, head: boolean) {
  const [a, b] = [match.fighters.get(by), match.fighters.get(who)];
  if (!a || !b) return;
  const row = document.createElement("li");
  const how = document.createElement("i");
  how.textContent = head ? "hat off" : "popped";
  const [x, y] = [tag(a.name), tag(b.name)];
  x.style.color = COLOURS[by]!;
  y.style.color = COLOURS[who]!;
  row.append(x, how, y);
  $("feed").prepend(row);
  while ($("feed").children.length > 4) $("feed").lastElementChild!.remove();
  setTimeout(() => row.remove(), 5000);
}

function fall(by: number) {
  const f = match.fighters.get(by);
  killer = f ? called(f.name) : "";
  body = undefined;
  backAt = performance.now() + BACK_MS + 50;
}

function spawned(seat: number) {
  if (seat !== mySeat() || !me || !playing) return;
  killer = "";
  enter(match.fighters.get(seat)!);
}

function over(name: string | undefined, block: number, played: boolean) {
  winner = { name, played, until: match.round.starts };
  body = undefined;
  killer = "";
  if (name) stage.burst({ x: 0, y: 0, z: 420 }, 500, 7);
  if (name === me?.name) [660, 830, 990, 1320].forEach((p, i) => setTimeout(() => sound.bell(p, 0.3), i * 130));
  if (name) void standings({ name, block });
}

function scores() {
  $("scores").replaceChildren(...match.scores().map((f) => {
    const row = document.createElement("li");
    row.style.setProperty("--seat", COLOURS[f.seat]!);
    row.classList.toggle("me", f.name === me?.name);
    row.classList.toggle("away", f.away);
    const kills = document.createElement("b");
    kills.textContent = String(f.kills);
    const name = tag(f.name);
    if (f.away) name.querySelector("small")!.textContent += " away";
    row.append(name, kills);
    return row;
  }));
  const seated = playing && mySeat() !== undefined;
  if (playing && !seated && document.body.classList.contains("in")) {
    $("trouble").textContent = "You were away, and someone took your place.";
    return stop();
  }
  if (!seated) body = undefined;
  document.body.classList.toggle("in", seated);
}

const wanted = (): Keys => ({
  forward: (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0),
  right: (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0),
  jump: keys.has("Space"),
  slow: keys.has("ShiftLeft"),
});

const locked = () => document.pointerLockElement === canvas;
let last = performance.now();
let walked = 0;
/** When the others stood where the screen has them. */
let drawn = 0;
let foot = 0;

function frame() {
  const now = performance.now();
  // Whoever only watches needs no more than 30 pictures a second.
  if (!playing && now < last + 30) return void requestAnimationFrame(frame);
  const seconds = Math.min(0.25, (now - last) / 1000);
  // A hidden page draws nothing: whoever looks at it again plays on.
  if (now > last + 5000) active = now;
  last = now;
  const time = match.now();
  const shown = time - DELAY_MS;
  const { round } = match;
  const seat = mySeat();
  const mine = seat === undefined || !playing ? undefined : match.fighters.get(seat);
  const on = time >= round.starts && time < round.ends;

  if (!mine?.alive) body = undefined;
  if (body?.turnedAway) turnedAway(body.turnedAway);
  asked &&= !!body;
  if (body && mine) {
    const from = { ...body.walker.at };
    const stood = body.walker.landed;
    body.move(seconds, locked() ? wanted() : { forward: 0, right: 0, jump: false, slow: false });
    const { at, landed } = body.walker;
    stage.eye(at, body.yaw, body.pitch);
    const far = Math.hypot(at.x - from.x, at.y - from.y);
    walked = seconds ? far / 100 / seconds : 0;
    foot += landed ? far : 0;
    if (foot > 210 || (landed && !stood)) {
      foot = 0;
      sound.play("step", { gain: landed && !stood ? 0.7 : 0.35, side: 0 });
    }
    // Before the next shot, or whoever holds the trigger would never get to it.
    if (asked && performance.now() >= body.busy) {
      asked = false;
      reload(body);
    }
    if (trigger && locked() && on) shoot(body, drawn);
  } else stage.circle(now / 1000);

  // Whoever is seated comes back by themselves, and ends a round that is over.
  if (me && seat !== undefined && mine && !mine.alive && on && !spawning && now >= backAt) {
    spawning = true;
    me.spawn(seat).catch((e) => {
      if (e instanceof NotTaken) turnedAway(e);
      else if (!refusal(e)) console.warn("Could not come back:", e);
    }).finally(() => {
      spawning = false;
      backAt = performance.now() + 300;
    });
  }
  if (me && mine && round.ends && time > round.ends + 200 && now > ending) {
    ending = now + 1500 + Math.random() * 1500;
    me.end().catch((e) => refusal(e) || console.warn("Could not end the round:", e));
  }

  // Someone who stopped playing makes room: without steps from here, others may take the seat.
  if (playing && mySeat() !== undefined && now > active + 45_000) {
    stop();
    $("trouble").textContent = "You did nothing for a while. Your place and score are yours until someone needs the place.";
  }

  drawn = shown;
  const best = winner && time < winner.until ? winner.name : undefined;
  const people = match.here().filter((f) => f.deaths || f.alive || f.name === best).map((f) => ({
    seat: f.seat, name: f.name, at: Match.placed(f, shown), yaw: f.yaw, pitch: f.pitch, alive: f.alive || f.name === best, safe: time < f.shield,
  }));
  stage.people(people, body?.seat, seconds, best);
  const left = body ? (body.busy - now) / RELOAD_MS : 0;
  stage.draw(seconds, body && { speed: walked, reloading: body.reloading && left > 0 ? 1 - left : 0, turned });
  turned = { x: turned.x * 0.7, y: turned.y * 0.7 };
  hud(mine, on, time, now);
  requestAnimationFrame(frame);
}

function reload(body: Body) {
  if (!body.reload()) return;
  sound.play("open", { gain: 0.8 });
  setTimeout(() => sound.play("load", { gain: 0.8 }), RELOAD_MS * 0.7);
}

function shoot(body: Body, shown: number) {
  const { yaw, pitch } = body;
  const was = body.reloading;
  if (!body.fire(shown)) {
    if (body.reloading && !was) sound.play("empty", { gain: 0.8 });
    return;
  }
  // Shown at once; what it hit is for the session to say.
  const from = { ...body.walker.at, z: body.walker.at.z + 162 };
  const ray = look(yaw, pitch);
  const far = wall(match.blocks, { x: Math.round(from.x), y: Math.round(from.y), z: Math.round(from.z) }, ray) / (1 << 20);
  stage.shot(body.seat, from, { x: from.x + ray.x * far, y: from.y + ray.y * far, z: from.z + ray.z * far }, true);
  sound.play("shot", { gain: 0.8 });
  body.pitch = Math.min(1.5, body.pitch + 0.0055);
  body.yaw += (Math.random() - 0.5) * 0.005;
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
function say(big: string, small = "") {
  if ($("big").textContent !== big) $("big").textContent = big;
  if ($("small").textContent !== small) $("small").textContent = small;
}

function hud(mine: Fighter | undefined, on: boolean, time: number, now: number) {
  const { round } = match;
  $("clock").textContent = !round.number ? "" : on ? clock(round.ends - time) : "0:00";
  if (!mine) return say("");
  const health = body ? mine.health : 0;
  $("health").style.setProperty("--left", String(health / HEALTH));
  $("health").firstElementChild!.textContent = String(health);
  $("rounds").textContent = body ? (body.reloading && now < body.busy ? "loading" : `${body.rounds}`) : "";
  $("speed").textContent = body?.took ? `Last shot confirmed in ${Math.round(body.took)} ms` : "";
  if (winner && time < winner.until) {
    const who = winner.name === me?.name ? "You win the round" : winner.name ? `${called(winner.name)} wins` : winner.played ? "No winner this round" : "A new round";
    const why = who === "No winner this round" ? "It was a draw, whoever led has left, or the arena has closed. " : "";
    return say(who, `${why}Next round in ${Math.ceil((winner.until - time) / 1000)}`);
  }
  if (time < round.starts) return say("A new round", `Starts in ${Math.ceil((round.starts - time) / 1000)}`);
  if (body && !locked()) return say("Click to play", "W A S D to move, space to jump, R to reload, Esc to let go");
  if (!body && on) return say(killer ? `${killer} got you` : "Get ready", backAt > now ? `Back in ${Math.ceil((backAt - now) / 1000)}` : "");
  say("");
}

canvas.onclick = () => {
  if (body && !locked()) void canvas.requestPointerLock();
};
document.addEventListener("mousemove", (e) => {
  if (!locked()) return;
  active = performance.now();
  if (!body) return;
  const by = 0.0021 * settings.speed;
  body.yaw += e.movementX * by;
  body.pitch = Math.max(-1.5, Math.min(1.5, body.pitch - e.movementY * by));
  turned = { x: turned.x + e.movementX * by, y: turned.y - e.movementY * by };
});
document.addEventListener("mousedown", (e) => {
  if (!locked()) return;
  active = performance.now();
  if (e.button === 0) trigger = true;
});
document.addEventListener("mouseup", () => (trigger = false));
document.addEventListener("keydown", (e) => {
  if (!locked()) return;
  active = performance.now();
  keys.add(e.code);
  if (e.code === "KeyR") asked = true;
  if (e.code !== "Escape") e.preventDefault();
});
document.addEventListener("keyup", (e) => keys.delete(e.code));
document.body.classList.add("paused");
document.addEventListener("pointerlockchange", () => {
  document.body.classList.toggle("paused", !locked());
  if (locked()) {
    active = performance.now();
    // The browser gave the mouse only after it turned out that this window cannot play.
    if (!playing && !$<HTMLButtonElement>("play").disabled) document.exitPointerLock();
    return;
  }
  keys.clear();
  trigger = false;
});

for (const name of ["speed", "volume"] as const) {
  const input = $<HTMLInputElement>(name === "speed" ? "aim" : "volume");
  input.value = String(settings[name]);
  input.oninput = () => {
    settings[name] = Number(input.value);
    active = performance.now();
    try {
      localStorage.setItem(SETTINGS, JSON.stringify(settings));
    } catch {
      // Then they last as long as the page.
    }
    if (name === "volume") sound.set(settings.volume);
  };
}
sound.set(settings.volume);

function key() {
  const saved = localStorage.getItem(KEY);
  if (saved) return Uint8Array.from(JSON.parse(saved));
  const fresh = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(KEY, JSON.stringify([...fresh]));
  return fresh;
}

/** Held while this window plays, as another one with the same key would steer the same player. */
let release: (() => void) | undefined;

/** Whether this window may play. A browser that cannot tell lets it. */
const alone = () => new Promise<boolean>((may) => {
  if (!navigator.locks || release) return may(true);
  void navigator.locks.request("holdfast", { ifAvailable: true }, (lock) => {
    may(Boolean(lock));
    return lock && new Promise<void>((done) => (release = done));
  });
});

/** Back to the start page. */
function stop() {
  playing = false;
  body = undefined;
  killer = "";
  release?.();
  release = undefined;
  if (locked()) document.exitPointerLock();
  scores();
}

/** A full session takes no steps, so nobody is left walking where nothing counts. */
function turnedAway(e: NotTaken) {
  stop();
  $("trouble").textContent = `${e.message}.`;
}

let standings: (win?: { name: string; block: number }) => Promise<void> = async () => {};

async function open() {
  // Only the session this page was made for, whatever answers at the gateway's address.
  const found = fetch("/game.json").then((r) => r.json() as Promise<{ hub: string; operator: number; app: string; home: string; bots: string[] }>);
  const [flyby, game] = await Promise.all([found.then((expect) => openFlyby(GATEWAY, { expect })), found, stage.load()]);
  bots = game.bots;
  const player = new Shooter(flyby, game.app, key());
  whenMoved("/game.json", () => location.reload(), game.app);
  whenClosing(flyby);
  me = player;
  const app = engineAddress(game.app);
  const { network } = flyby.status;
  const home = new Standings({
    contractId: game.home,
    networkPassphrase: network.passphrase,
    rpcUrl: network.rpcUrl,
    server: openRpc(network),
    allowHttp: network.rpcUrl.startsWith("http:"),
  });
  const link = $<HTMLAnchorElement>("contract");
  if (network.passphrase.startsWith("Test")) link.href = `https://stellar.expert/explorer/testnet/contract/${game.home}`;
  else link.hidden = true;

  let turn = 0;
  let shown = "";
  const listed = (all: { name: string; wins: number }[]) => JSON.stringify(all.map((w) => [w.name, w.wins]));
  /** Shows the standings on Stellar until they match the session's, which count every win already. */
  standings = async (win) => {
    const now = ++turn;
    const from = performance.now();
    const say = (text: string) => ($("saved").textContent = text);
    if (win) say("Writing the win to Stellar…");
    let counted: { name: string; wins: number }[] | undefined;
    for (;;) {
      const [session, stellar] = await Promise.all([
        // Read once, as the next win starts this anew: every call keeps the session at full speed.
        counted ? undefined : winners(flyby, app).catch(() => undefined),
        home.standings().then((r) => r.result.unwrap().map((w) => ({ name: toBase58(w.player), wins: Number(w.wins) })))
          .catch((e) => void console.warn("Could not read the standings:", e)),
      ]);
      if (now !== turn) return;
      if (stellar && listed(stellar) !== shown) {
        shown = listed(stellar);
        $("standings").replaceChildren(...stellar.slice(0, 5).map((w) => {
          const row = document.createElement("li");
          const wins = document.createElement("b");
          wins.textContent = String(w.wins);
          row.append(tag(w.name), wins);
          return row;
        }));
      }
      const took = performance.now() - from;
      if (session && session.block >= (win?.block ?? 0)) counted = session.winners;
      if (win && counted && !counted.some((w) => w.name === win.name)) {
        return void say("The winner needs more wins to enter the standings.");
      }
      if (counted && stellar && listed(counted) === shown) {
        return void say(win ? `The last win was on Stellar ${(took / 1000).toFixed(1)} s later.` : shown === "[]" ? "Nobody has won a round yet." : "");
      }
      if (took > 30_000) say(stellar ? "The latest wins may be missing." : "Stellar did not answer, so past wins are missing.");
      await new Promise((done) => setTimeout(done, took > 30_000 ? 10_000 : 500));
    }
  };

  match.follow(flyby, app);
  for (let waits = 0; !match.isRead; waits++) {
    if (waits === 200) $("trouble").textContent = "The session does not send its news. It may be full, or this network has too many of its pages open. Still trying.";
    await new Promise((done) => setTimeout(done, 50));
  }
  $("trouble").textContent = canPlay ? "" : NO_HANDS;
  stage.build(match.blocks);

  const play = $<HTMLButtonElement>("play");
  play.disabled = false;
  play.textContent = canPlay ? "Step right up" : "Watch";
  play.onclick = async () => {
    if (!canPlay) return ($("door").hidden = true);
    play.disabled = true;
    $("trouble").textContent = "";
    void sound.start();
    active = performance.now();
    // Asked for now, while the click still counts.
    const lock = canvas.requestPointerLock() as Promise<void> | undefined;
    lock?.catch(() => {});
    try {
      if (!(await alone())) {
        $("trouble").textContent = "You are playing in another window.";
        return stop();
      }
      playing = true;
      // One who was here before has funds, and `join` tells if not.
      await player.fund().catch((e) => console.warn("No new funds:", e));
      const mine = mySeat();
      if (mine !== undefined) {
        // Whoever has a seat gets no other, but hears if the arena is closed or the session full.
        await player.join((mine + 1) % SEATS).catch((e) => {
          if (e.message === "WrongRoom" || e instanceof NotTaken) throw e;
        });
      }
      // That can take a while, and someone may have taken their place.
      if (!playing) return;
      active = performance.now();
      const seat = mySeat();
      if (seat !== undefined) {
        const f = match.fighters.get(seat)!;
        // If they were away for too long, their first step says so.
        if (f.alive && !body) enter(f);
        return scores();
      }
      const { empty, away } = match.free();
      for (const seat of [...empty, ...away]) {
        const done = await player.join(seat).then(() => true, (e) => {
          if (!refusal(e) || e.message === "WrongRoom") throw e;
          return e.message === "AlreadySeated";
        });
        if (done) return;
      }
      stop();
      $("trouble").textContent = "All eight places are taken. Try again in a moment.";
    } catch (e) {
      console.warn(e);
      stop();
      $("trouble").textContent = e instanceof Error && e.message === "WrongRoom"
        ? "The arena is closed: its standings went home to Stellar."
        : e instanceof NotTaken ? `${e.message}.` : "Could not get you a place. Try again.";
    } finally {
      play.disabled = false;
    }
  };
}

setInterval(scores, 2000);
// Phones have neither, and their browsers cannot hold a pointer.
const NO_HANDS = "Holdfast needs a mouse and a keyboard. You can watch, and tap the arena to come back here.";
const canPlay = matchMedia("(any-pointer: fine)").matches && "requestPointerLock" in canvas;
if (!canPlay) {
  $("trouble").textContent = NO_HANDS;
  canvas.addEventListener("click", () => ($("door").hidden = false));
}
requestAnimationFrame(frame);
let failure: unknown;
while (!(await open().then(() => true, (e) => (failure = e, console.warn(e))))) {
  $("trouble").textContent = failure instanceof DOMException && failure.name === "SecurityError"
    ? "Your browser blocks this site from storing your key, so you cannot play. Allow site data and reload."
    : "The arena cannot be reached. Trying again.";
  await new Promise((done) => setTimeout(done, 3000));
  $("trouble").textContent = canPlay ? "" : NO_HANDS;
}
