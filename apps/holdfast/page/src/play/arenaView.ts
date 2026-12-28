// The dock behind the front door, with a match on it that was recorded earlier and plays over and over.
import { around, between, type Recorded, type Scene } from "../../../src/replay.ts";
import { called, machines } from "../link/names.ts";
import { clock } from "../net/scoreboard.ts";
import { drawDock, type Frame, framed, onFrame, type Spot } from "./dockDrawing.ts";

const SHOT_MS = 450,
  FALL_MS = 1800,
  /** Everyone fades out before the start and in after it, or they would hop there. */
  FADE_MS = 600;

const metres = (p: readonly number[]): Spot => [p[0] / 100, p[1] / 100, p[2] / 100];
/** Those on the score list, best first, by seat. */
const ranked = (names: (string | null)[], kills: readonly number[]) =>
  names.flatMap((name, seat) => (name ? [{ name, seat, kills: kills[seat] ?? 0 }] : [])).sort((a, b) => b.kills - a.kills || a.seat - b.seat);

/** More pixels than that cost power and are not seen. */
const sharp = () => Math.min(2, devicePixelRatio);

/** Draws into `stage`, and writes who is there into `list`. */
export function arenaView(stage: HTMLElement, list: HTMLElement) {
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
  title.textContent = "A recorded match";

  let frame: Frame = { k: 1, x: 0, y: 0 },
    wide = 0,
    high = 0,
    scale = 0,
    isResized = false;
  const fit = () => {
    const { width: w, height: h } = stage.getBoundingClientRect();
    isResized = false;
    if (!w || !h || (w === wide && h === high && scale === sharp())) return false;
    [wide, high, scale] = [w, h, sharp()];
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
    at = 0,
    raf = 0,
    last = 0,
    told: { scene: Scene; board: ReturnType<typeof ranked>; most: number } | undefined;
  /** Those whose number would lie on a better one's. */
  const covered = new Set<number>();
  void fetch("/match.json")
    .then((r) => r.json())
    .then(
      (match: Recorded) => {
        // Only computer players are in it.
        match.names.forEach((name) => name && machines.add(name));
        recorded = match;
        began = performance.now();
        list.append(head, rows);
      },
      () => {},
    );
  const tell = ({ names, ends }: Recorded, scene: Scene, at: number) => {
    const left = clock(Math.max(0, Math.ceil((ends - at) / 1000)));
    if (time.textContent !== left) time.textContent = left;
    if (told?.scene === scene) return told;
    const board = ranked(names, scene.kills),
      most = board[0]?.kills || Number.POSITIVE_INFINITY;
    if (told?.scene.kills.join() !== scene.kills.join())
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
    return (told = { scene, board, most });
  };

  const paint = (match: Recorded) => {
    const scenes = around(match.scenes, at)!,
      { board, most } = tell(match, scenes[1], at);
    g.clearRect(0, 0, wide, high);
    g.lineWidth = 1;
    for (const s of match.shots) {
      const age = at - s.time;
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
    const places = between(scenes, at),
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
      isCleared = (isResized || scale !== sharp()) && fit();
    if (!recorded || !wide || (!isDue && !isCleared)) return;
    if (isDue) {
      last = t;
      const long = recorded.scenes.at(-1)!.time,
        next = Math.max(0, t - began) % long;
      if (next < at) covered.clear();
      at = next;
      const seen = calm.matches ? 1 : Math.min(1, at / FADE_MS, (long - at) / FADE_MS);
      canvas.style.opacity = time.style.opacity = rows.style.opacity = String(seen);
    }
    paint(recorded);
  };
  // Nothing is drawn while the stage is scrolled away.
  const inView = new IntersectionObserver((all) => {
    cancelAnimationFrame(raf);
    if (all.at(-1)!.isIntersecting) raf = requestAnimationFrame(turn);
  });
  fit();
  stage.classList.add("on");
  inView.observe(stage);
  return {
    stop() {
      cancelAnimationFrame(raf);
      sized.disconnect();
      inView.disconnect();
    },
  };
}
