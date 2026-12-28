// The dock behind the front door, with whoever plays there: a match that is on, some seconds late so that nobody aims by
// it, or one recorded earlier while nobody plays.
import { engineAddress, openFlyby } from "@flyby/sdk";
import type { Arena } from "../../../src/arenas.ts";
import { Match } from "../../../src/game.ts";
import { around, between, evenly, EVERY_MS, type Recorded, Recorder, type Scene, type Trace } from "../../../src/replay.ts";
import type { Game } from "../../../src/session.ts";
import { called, machines } from "../link/names.ts";
import { clock } from "../net/scoreboard.ts";
import { drawDock, type Frame, framed, onFrame, type Spot } from "./dockDrawing.ts";

const BEHIND_MS = 10_000;
const SHOT_MS = 450,
  FALL_MS = 1800,
  /** Before the recording starts over. */
  PAUSE_MS = 1500;

/** What is on: the scenes and shots around `at`, by one clock. */
interface Showing {
  isLive: boolean;
  title: string;
  at: number;
  ends: number;
  scenes: readonly Scene[];
  shots: readonly Trace[];
  names: (string | null)[];
}

const metres = (p: readonly number[]): Spot => [p[0] / 100, p[1] / 100, p[2] / 100];
const day = (on: string) =>
  new Date(`${on}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** Those on the score list, best first, by seat. */
const ranked = (names: (string | null)[], kills: readonly number[]) =>
  names.flatMap((name, seat) => (name ? [{ name, seat, kills: kills[seat] ?? 0 }] : [])).sort((a, b) => b.kills - a.kills || a.seat - b.seat);

/** One region's match, as it comes in. */
function live(arena: Arena) {
  let recorder: Recorder | undefined,
    match: Match | undefined,
    unfollow = () => {},
    timer: ReturnType<typeof setInterval> | undefined,
    stopped = false;
  const clocked = evenly();
  void (async () => {
    const game: Game = await fetch(`${arena.site}/game.json`, { cache: "no-store" }).then((r) => r.json());
    game.bots.forEach((name) => machines.add(name));
    const flyby = await openFlyby(arena.gateway, { background: true, expect: game });
    if (stopped) return;
    match = new Match({ shot: (s) => recorder?.shot(s) });
    recorder = new Recorder(match, BEHIND_MS + 5000);
    unfollow = match.follow(flyby, engineAddress(game.app));
    timer = setInterval(() => {
      if (match!.isRead) recorder!.look();
    }, EVERY_MS);
  })().catch((e: unknown) => console.warn("The match cannot be shown:", e));
  return {
    /** Once there is as much of it as it is shown late, and while somebody is there. */
    showing(t: number): Showing | undefined {
      const first = recorder?.scenes[0];
      if (!first || !match) return undefined;
      const at = clocked(match.now() - BEHIND_MS, t);
      if (first.time > at) return undefined;
      const { scenes, shots } = recorder!,
        { names, ends } = around(scenes, at)![1];
      if (!names.some(Boolean)) return undefined;
      return { isLive: true, title: `Live, ${BEHIND_MS / 1000} s behind`, at, ends, scenes, shots, names };
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      unfollow();
    },
  };
}

export interface ArenaView {
  /** Shows the match of this region, or the recorded one if there is none to show. */
  watch(arena: Arena | undefined): void;
  stop(): void;
}

/** Draws into `stage`, and writes who is there into `list`. */
export function arenaView(stage: HTMLElement, list: HTMLElement): ArenaView {
  const canvas = document.createElement("canvas"),
    dock = document.createElement("canvas"),
    g = canvas.getContext("2d")!;
  canvas.setAttribute("aria-hidden", "true");
  stage.append(dock, canvas);
  const head = document.createElement("p"),
    title = document.createElement("span"),
    time = document.createElement("b"),
    rows = document.createElement("ol");
  head.append(title, time);
  list.append(head, rows);

  let frame: Frame = { k: 1, x: 0, y: 0 },
    wide = 0,
    high = 0,
    scale = 0,
    isResized = false;
  const fit = () => {
    const { width: w, height: h } = stage.getBoundingClientRect();
    isResized = false;
    if (!w || !h || (w === wide && h === high && scale === devicePixelRatio)) return false;
    [wide, high, scale] = [w, h, devicePixelRatio];
    for (const c of [canvas, dock]) {
      c.width = Math.floor(w * scale);
      c.height = Math.floor(h * scale);
      // As wide as its own pixels: one that is stretched by half a pixel is blurred. And never wider than the stage, or the page scrolls.
      c.style.width = `${c.width / scale}px`;
      c.style.height = `${c.height / scale}px`;
      c.getContext("2d")!.scale(scale, scale);
    }
    frame = framed(w, h);
    drawDock(dock.getContext("2d")!, frame);
    return true;
  };
  const sized = new ResizeObserver(() => void (isResized = true));
  sized.observe(stage);

  let recorded: Recorded | undefined,
    began = 0,
    on: { arena: Arena; feed: ReturnType<typeof live> } | undefined,
    raf = 0,
    last = 0,
    stopped = false,
    said = "",
    told: { scene: Scene; board: ReturnType<typeof ranked>; most: number } | undefined;
  /** Those whose number would lie on a better one's. */
  const covered = new Set<number>();
  let shown: Showing | undefined;
  void fetch("/match.json")
    .then((r) => r.json())
    .then(
      (match: Recorded) => {
        // Only computer players are in it.
        match.names.forEach((name) => name && machines.add(name));
        recorded = match;
        began = performance.now();
      },
      () => {},
    );
  const again = (t: number): Showing | undefined => {
    if (!recorded) return undefined;
    const { scenes, shots, names, ends, on: date } = recorded,
      long = scenes.at(-1)!.time,
      at = Math.max(0, t - began) % (long + PAUSE_MS);
    return { isLive: false, title: `Recorded ${day(date)}`, at: Math.min(at, long), ends, scenes, shots, names };
  };

  const tell = (now: Showing, scene: Scene) => {
    const left = clock(Math.max(0, Math.ceil((now.ends - now.at) / 1000)));
    if (time.textContent !== left) time.textContent = left;
    if (told?.scene === scene) return told;
    const board = ranked(now.names, scene.kills),
      most = board[0]?.kills || Number.POSITIVE_INFINITY;
    title.textContent = now.title;
    list.classList.toggle("on", now.isLive);
    const text = JSON.stringify(board);
    if (text !== said) {
      said = text;
      rows.replaceChildren(
        ...board.map(({ name, kills }, i) => {
          const row = document.createElement("li"),
            place = document.createElement("i"),
            who = document.createElement("span"),
            count = document.createElement("b");
          place.textContent = String(i + 1);
          who.textContent = called(name);
          count.textContent = String(kills);
          if (kills === most) row.className = "best";
          row.append(place, who, count);
          return row;
        }),
      );
    }
    return (told = { scene, board, most });
  };

  const paint = (now: Showing) => {
    const scenes = around(now.scenes, now.at);
    if (!scenes) return;
    const { board, most } = tell(now, scenes[1]);
    g.clearRect(0, 0, wide, high);
    g.lineWidth = 1;
    for (const s of now.shots) {
      const age = now.at - s.time;
      if (age < 0) continue;
      if (age < SHOT_MS) {
        g.strokeStyle = `rgb(253 218 36 / ${0.9 * (1 - age / SHOT_MS)})`;
        g.beginPath();
        g.moveTo(...onFrame(frame, metres(s.from)));
        g.lineTo(...onFrame(frame, metres(s.to)));
        g.stroke();
      }
      if (s.isKill && age < FALL_MS) {
        const [x, y] = onFrame(frame, metres(s.to)),
          r = 4 + (age / FALL_MS) * 10;
        g.strokeStyle = `rgb(255 125 102 / ${1 - age / FALL_MS})`;
        g.beginPath();
        g.arc(x, y, r, 0, 2 * Math.PI);
        g.stroke();
      }
    }
    const places = between(scenes, now.at),
      tall = Math.max(12, Math.min(20, frame.k * 3));
    g.font = '500 12px "Geist Mono Variable", ui-monospace, monospace';
    g.textAlign = "center";
    // Or the numbers go from one whole pixel to the next.
    g.textRendering = "geometricPrecision";
    const numbered: [number, number][] = [];
    for (const seat of covered) if (!places[seat]) covered.delete(seat);
    board.forEach(({ seat, kills }, i) => {
      const p = places[seat];
      if (!p) return;
      const [x, y] = onFrame(frame, metres(p)),
        look = (p[3] * Math.PI) / 180,
        ahead = onFrame(frame, [p[0] / 100 - Math.sin(look) * 4, p[1] / 100 - Math.cos(look) * 4, p[2] / 100]);
      g.strokeStyle = g.fillStyle = kills === most ? "#dcab55" : "#f7f8f8";
      g.beginPath();
      g.moveTo(...ahead);
      g.lineTo(x, y);
      g.lineTo(x, y - tall);
      g.stroke();
      g.beginPath();
      g.arc(x, y, 2, 0, 2 * Math.PI);
      g.fill();
      // Of two side by side, the better one has the number. The other one gets it back only when they are well apart.
      const room = covered.has(seat) ? 8 : 0;
      if (numbered.some(([a, b]) => Math.abs(a - x) < 12 + room && Math.abs(b - y) < 14 + room)) return void covered.add(seat);
      covered.delete(seat);
      numbered.push([x, y]);
      g.fillText(String(i + 1), x, y - tall - 4);
    });
  };
  // Still pictures, one a second, for whoever asked for less motion.
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const turn = (t: number) => {
    raf = requestAnimationFrame(turn);
    const isDue = !calm.matches || t - last >= 1000,
      isCleared = (isResized || scale !== devicePixelRatio) && fit();
    if (!wide || (!isDue && !isCleared)) return;
    if (isDue) {
      last = t;
      const now = on?.feed.showing(t) ?? again(t);
      // Another match, or the same one from its start.
      if (!now || !shown || now.scenes !== shown.scenes || now.at < shown.at) covered.clear();
      shown = now;
    }
    if (shown) paint(shown);
  };
  fit();
  stage.classList.add("on");
  raf = requestAnimationFrame(turn);
  return {
    watch(arena) {
      if (stopped || on?.arena === arena) return;
      on?.feed.stop();
      on = arena && { arena, feed: live(arena) };
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      sized.disconnect();
      on?.feed.stop();
      on = undefined;
    },
  };
}
