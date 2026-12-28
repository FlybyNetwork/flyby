// A coin in fine lines, seen from above. It is tossed, turns in the air for as long as the answer takes, and comes down on
// the side it is told.

/** Seconds: from the hand to the top, from the top to the table, and until it lies still. */
const [RISE, FALL, REST] = [0.28, 0.34, 0.6];
/** Turns a second, in radians, and how high it goes, in radii. */
const SPIN = 26;
const HIGH = 1.7;
/** How far the camera looks down, and how thick the coin is. */
const DOWN = 0.92;
const THICK = 0.09;
const TURN = 2 * Math.PI;

/** How to get from an angle, turning at `SPIN`, to lying on a side at the end of a fall: always onwards, and at much the same pace. */
export function landing(from: number, heads: boolean) {
  const side = heads ? 0 : Math.PI;
  const least = from + SPIN * FALL * 0.75;
  const to = side + Math.ceil((least - side) / TURN) * TURN;
  /** Goes on at the pace it had and is slower at the table. `share` is of the fall. */
  const angle = (share: number) => {
    const [s, t] = [share, share * share];
    const [out, into] = [SPIN * FALL, (to - from) * 0.6];
    return from * (2 * t * s - 3 * t + 1) + out * (t * s - 2 * t + s) + to * (3 * t - 2 * t * s) + into * (t * s - t);
  };
  return { to, angle };
}

/** What each side shows, in radii from its middle. */
function face(c: CanvasRenderingContext2D, heads: boolean) {
  const line = (...points: number[]) => {
    c.moveTo(points[0]!, points[1]!);
    for (let i = 2; i < points.length; i += 2) c.lineTo(points[i]!, points[i + 1]!);
  };
  const round = (x: number, y: number, a: number, b = a, tilt = 0) => {
    c.moveTo(x + a * Math.cos(tilt), y + a * Math.sin(tilt));
    c.ellipse(x, y, a, b, tilt, 0, TURN);
  };
  round(0, 0, 0.88);
  for (let i = 0; i < 72; i++) {
    const [x, y] = [Math.cos((i / 72) * TURN), Math.sin((i / 72) * TURN)];
    line(0.92 * x, 0.92 * y, 0.96 * x, 0.96 * y);
  }
  if (heads) {
    // A planet with its orbit.
    round(0, -0.14, 0.33);
    round(0, -0.14, 0.13, 0.33);
    round(0, -0.14, 0.33, 0.11);
    round(0, -0.14, 0.62, 0.17, -0.42);
  } else {
    // A comet with its tail.
    round(0.27, -0.36, 0.13);
    for (let i = -2; i <= 2; i++) {
      const [x, y] = [0.27 - 0.1 * Math.cos(i * 0.6) + 0.08 * i, -0.36 + 0.1 * Math.cos(i * 0.6) + 0.08 * i];
      const long = 0.62 - Math.abs(i) * 0.14;
      line(x, y, x - long, y + long * 0.8);
    }
  }
}

export function startCoin(canvas: HTMLCanvasElement) {
  const c = canvas.getContext("2d")!;
  const isStill = matchMedia("(prefers-reduced-motion: reduce)");
  const colour = (name: string) => getComputedStyle(canvas).getPropertyValue(name).trim();
  const [ink, soft, edge, line, ground, mine, bad, flying, font] = ["--ink", "--soft", "--edge", "--line", "--bg", "--mine", "--bad", "--flying", "--mono"].map(colour) as [string, string, string, string, string, string, string, string, string];
  const now = () => performance.now() / 1000;
  /** The angle about the axis across: 0 is heads up, half a turn is tails up. */
  let angle = 0;
  /** When it left the hand, what came of it, and when it hit the table. */
  let tossed: number | undefined, last = 0;
  /** Has the coin that falls no longer wait for the page to be left. */
  let left: AbortController | undefined;
  let fall: { from: number; way: ReturnType<typeof landing>; hit: () => void } | undefined;
  let hitAt = -Infinity;
  /** Turned by hand to another side. */
  let turning: { from: number; to: number; at: number } | undefined;
  let look: "" | "won" | "lost" = "";
  let frame = 0;

  const go = () => { frame ||= requestAnimationFrame(draw); };

  function move() {
    const t = now();
    const step = Math.min(0.05, t - last);
    last = t;
    if (tossed !== undefined && !fall) {
      angle += SPIN * step;
      return HIGH * (t < tossed + RISE ? 1 - (1 - (t - tossed) / RISE) ** 2 : 1 - 0.03 * (1 - Math.cos((t - tossed - RISE) * 5)));
    }
    if (fall && t < fall.from) {
      angle += SPIN * step;
      return HIGH * (1 - (1 - (t - tossed!) / RISE) ** 2);
    }
    if (fall) {
      const share = Math.min(1, (t - fall.from) / FALL);
      angle = fall.way.angle(share);
      if (share < 1) return HIGH * (1 - share * share);
      const { hit, way } = fall;
      angle = way.to % TURN;
      [fall, tossed, hitAt] = [undefined, undefined, t];
      hit();
    }
    if (turning) {
      const share = Math.min(1, (t - turning.at) / 0.35);
      angle = turning.from + (turning.to - turning.from) * (1 - (1 - share) ** 3);
      if (share === 1) [angle, turning] = [angle % TURN, undefined];
      return 0.5 * Math.sin(share * Math.PI);
    }
    // Two small hops.
    const since = t - hitAt;
    return since < 0.2 ? 0.16 * Math.sin((since / 0.2) * Math.PI) : since < 0.32 ? 0.04 * Math.sin(((since - 0.2) / 0.12) * Math.PI) : 0;
  }

  function draw() {
    frame = 0;
    const sharp = Math.min(2, devicePixelRatio);
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const [wide, tall] = [Math.round(w * sharp), Math.round(h * sharp)];
    if (canvas.width !== wide || canvas.height !== tall) [canvas.width, canvas.height] = [wide, tall];
    const high = move();
    const since = now() - hitAt;
    const [sin, cos] = [Math.sin(DOWN), Math.cos(DOWN)];
    const r = Math.min(w * 0.29, h * 0.27);
    const [mx, my] = [w / 2, h * 0.63];
    const plain = () => c.setTransform(sharp, 0, 0, sharp, 0, 0);
    const stroke = (style: string, alpha: number, wide = 1) => {
      // The path keeps its shape, and the line its width.
      plain();
      [c.strokeStyle, c.globalAlpha, c.lineWidth] = [style, alpha, wide];
      c.stroke();
      c.globalAlpha = 1;
    };
    plain();
    c.clearRect(0, 0, w, h);

    // The table: rings around the place it lands on, with a wave that goes out when it does.
    const flat = (a: number) => {
      c.beginPath();
      c.ellipse(mx, my, a * r, a * r * sin, 0, 0, TURN);
    };
    for (const a of [1.18, 1.5]) {
      flat(a);
      stroke(a < 1.4 ? edge : line, 1);
    }
    c.beginPath();
    for (let i = 0; i < 60; i++) {
      const [x, y] = [Math.cos((i / 60) * TURN), Math.sin((i / 60) * TURN) * sin];
      const out = i % 5 ? 1.22 : 1.28;
      c.moveTo(mx + 1.18 * r * x, my + 1.18 * r * y);
      c.lineTo(mx + out * r * x, my + out * r * y);
    }
    stroke(edge, 1);
    for (const [x, y] of [[1, 0], [0, 1]] as const) {
      const fade = c.createLinearGradient(mx - x * 2.6 * r, my - y * 2.6 * r * sin, mx + x * 2.6 * r, my + y * 2.6 * r * sin);
      for (const [at, style] of [[0, "transparent"], [0.25, edge], [0.75, edge], [1, "transparent"]] as const) fade.addColorStop(at, style);
      c.setLineDash([2, 4]);
      c.beginPath();
      c.moveTo(mx - x * 2.6 * r, my - y * 2.6 * r * sin);
      c.lineTo(mx + x * 2.6 * r, my + y * 2.6 * r * sin);
      stroke(fade as never, 1);
      c.setLineDash([]);
    }
    const lit = look === "won" ? mine : look === "lost" ? bad : edge;
    if (since < 0.9 && !isStill.matches) {
      flat(1 + since * 1.6);
      stroke(lit, 0.9 - since);
    }
    if (tossed !== undefined) {
      // What is on its way runs around the ring.
      const from = (now() * 5) % TURN;
      c.beginPath();
      c.ellipse(mx, my, 1.18 * r, 1.18 * r * sin, 0, from, from + 1.3);
      stroke(flying, 1, 1.5);
      // Its shadow is smaller the higher it is.
      flat(1 - 0.16 * high);
      stroke(soft, 0.35);
    }

    // It rolls on its edge a little before it lies still.
    const shake = isStill.matches || since > REST ? 0 : 0.2 * Math.exp(-since * 7) * Math.sin(since * 34);
    const tilt = angle + shake;
    /** A place on the coin, on the screen. `y` is along its axis. */
    const place = (x: number, y: number, z: number): [number, number] => {
      const up = y * Math.cos(tilt) - z * Math.sin(tilt) + high + THICK;
      const near = y * Math.sin(tilt) + z * Math.cos(tilt);
      return [mx + r * (x + shake * 0.12 * z), my + r * (near * sin - up * cos)];
    };
    /** Draws a side as if it lay flat before you. */
    const onto = (heads: boolean) => {
      const y = heads ? THICK : -THICK;
      const [ox, oy] = place(0, y, 0), [ax, ay] = place(1, y, 0), [bx, by] = place(0, y, heads ? 1 : -1);
      c.setTransform(sharp * (ax - ox), sharp * (ay - oy), sharp * (bx - ox), sharp * (by - oy), sharp * ox, sharp * oy);
    };
    const rim = (heads: boolean) => {
      onto(heads);
      c.beginPath();
      c.arc(0, 0, 1, 0, TURN);
    };
    const headsUp = Math.cos(tilt) * sin + Math.sin(tilt) * cos > 0;
    const main = look === "won" && tossed === undefined ? mine : look === "lost" && tossed === undefined ? bad : ink;
    // The far side and the edge first, then the side to be seen, over a ground that lets a little through.
    rim(!headsUp);
    c.globalAlpha = 0.85;
    c.fillStyle = ground;
    plain();
    c.fill();
    stroke(soft, 0.8);
    c.beginPath();
    for (let i = 0; i < 90; i++) {
      const [x, z] = [Math.cos((i / 90) * TURN), Math.sin((i / 90) * TURN)];
      c.moveTo(...place(x, THICK, z));
      c.lineTo(...place(x, -THICK, z));
    }
    stroke(soft, 0.55);
    rim(headsUp);
    c.globalAlpha = 0.9;
    c.fillStyle = "#0f1011";
    plain();
    c.fill();
    if (look === "won" && tossed === undefined) [c.shadowColor, c.shadowBlur] = [mine, 14];
    stroke(main, 1, 1.5);
    c.shadowBlur = 0;
    onto(headsUp);
    c.beginPath();
    face(c, headsUp);
    stroke(main, 0.8);
    onto(headsUp);
    c.scale(0.01, 0.01);
    [c.fillStyle, c.font, c.textAlign, c.letterSpacing] = [main, `500 15px ${font}`, "center", "4px"];
    c.fillText(headsUp ? "HEADS" : "TAILS", 2, 62);
    plain();

    if (tossed !== undefined || turning || since < 1) go();
  }

  new ResizeObserver(go).observe(canvas);
  // The words on it are in a font that may come later.
  document.fonts.load(`500 15px ${font}`).then(go, go);
  go();

  return {
    /** Lays it on a side, by hand. */
    lay(heads: boolean) {
      look = "";
      const to = heads ? 0 : Math.PI;
      /** Where it lies, or will once it has turned. */
      const lies = turning?.to ?? angle;
      if (tossed === undefined && Math.cos(lies) * Math.cos(to) < 0) {
        if (isStill.matches) angle = to;
        else [turning, hitAt] = [{ from: angle, to: lies + Math.PI, at: now() }, -Infinity];
      }
      go();
    },
    toss() {
      [look, turning, last] = ["", undefined, now()];
      tossed ??= last;
      go();
    },
    /** Brings it down on a side. Done when it hits the table. */
    land(heads: boolean, how: "won" | "lost"): Promise<void> {
      left?.abort();
      return new Promise((done) => {
        const hit = () => {
          left?.abort();
          look = how;
          done();
        };
        const lie = () => {
          [tossed, fall, angle] = [undefined, undefined, heads ? 0 : Math.PI];
          hit();
          go();
        };
        // One that nobody looks at gets no frames, also if they leave while it comes down.
        if (isStill.matches || document.hidden || tossed === undefined) return lie();
        document.addEventListener("visibilitychange", () => document.hidden && lie(), { signal: (left = new AbortController()).signal });
        const from = Math.max(now(), tossed + RISE);
        fall = { from, way: landing(angle + SPIN * (from - last), heads), hit };
        go();
      });
    },
    /** It never landed: back to where it was. */
    drop(heads: boolean) {
      left?.abort();
      [tossed, fall, look, angle] = [undefined, undefined, "", heads ? 0 : Math.PI];
      go();
    },
  };
}
