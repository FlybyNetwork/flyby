// The money that a new player starts with, drawn as it comes: from place to place, and only once it really is there.

/** Where money comes from, what it comes through, and where it lands. */
export type Places = readonly (readonly [name: string, about: string])[];
/** Told each place that it has got to, and the way that it takes. */
type Reach = (place: number, places: Places) => void;

/** From the faucet's stock on the session. */
export const SHORT: Places = [["Flyby", "Test faucet"], ["Your balance", ""]];

/** What an app gives the sign-in, which brings the money and shows it. */
export interface Arrival {
  amount: number;
  /** Writes what has come of the amount, such as "100 XLM". */
  text: (amount: number) => string;
  /** The balance in the header. A small sign of what is on its way stands in it. */
  beside: HTMLElement;
  /** Nothing but that sign shows it, as the dialog would lie over what they press next. */
  isAside?: boolean;
  /** Whether this account has had it. */
  isHere(): Promise<boolean>;
  /** Brings it, or goes on with what was begun before. `isPressed` if a person has just asked for it. */
  bring(at: Reach, say?: (text: string) => void, isPressed?: boolean): Promise<unknown>;
}

/** Whoever looks on while it comes. */
export interface Onlooker {
  reach: Reach;
  say(text: string): void;
}

const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;
const make = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string, ...inside: (Node | string)[]) => {
  const element = Object.assign(document.createElement(tag), { className });
  element.append(...inside);
  return element;
};

const counts = new WeakMap<HTMLElement, { to: bigint }>();
/** Writes a balance, and counts up to it in whole `step`s if it has grown by at least one. */
export function countUp(box: HTMLElement, to: bigint, step: bigint, text: (amount: bigint) => string) {
  const from = counts.get(box)?.to;
  if (from === to) return;
  const mine = { to };
  counts.set(box, mine);
  const start = performance.now();
  if (from === undefined || to < from + step || isStill()) return void (box.textContent = text(to));
  (function count() {
    if (counts.get(box) !== mine) return;
    const share = ease((performance.now() - start) / COUNT_MS);
    const now = from + ((to - from) * BigInt(Math.round(share * 1000))) / 1000n;
    box.textContent = text(share < 1 ? now - (now % step) : to);
    if (share < 1) requestAnimationFrame(count);
  })();
}

/** Beside the balance: a mark for each place, or the seconds until an empty faucet is asked again. */
export function small({ beside, text, amount }: Arrival): Onlooker & { late(why: string): void; remove(): void } {
  const marks = make("span", "");
  const sign = make("span", "sign-coming", marks);
  sign.title = `${text(amount)} on the way`;
  const wait = make("small", "");
  sign.append(wait);
  beside.append(sign);
  return {
    reach(place, places) {
      wait.textContent = "";
      marks.replaceChildren(...places.map((_, i) => make("i", i < place ? "sign-been" : i === place ? "sign-now" : "")));
    },
    say(said) {
      sign.title = said;
      wait.textContent = /\d+ s$/.exec(said)?.[0] ?? "";
    },
    late(why) {
      sign.title = why;
      marks.replaceChildren();
      wait.textContent = "Not here yet";
    },
    remove: () => sign.remove(),
  };
}

/** In the dialog. `view` is what to put there, and `land` is done once the money was counted. */
export function scene({ amount, text }: Arrival, title: string): { view: HTMLElement; reach: Reach; land(): Promise<void>; stop(): void } {
  const from = performance.now();
  let way: Places = [];
  /** When each place was reached, in milliseconds from the start. */
  let reached: number[] = [];
  let rows: HTMLElement[] = [], times: HTMLElement[] = [];
  let landed = Infinity, frame = 0;
  const sum = make("strong", "", text(0));
  sum.ariaHidden = "true";
  const list = make("ol", "");
  list.setAttribute("aria-live", "polite");
  const canvas = document.createElement("canvas");
  const heading = make("h2", "", title);
  heading.tabIndex = -1;
  const view = make("div", "sign-view sign-arrival", heading, make("div", "sign-places", canvas, list));

  function take(places: Places) {
    [way, reached] = [places, []];
    times = way.map(() => make("small", ""));
    rows = way.map(([name, about], i) => make("li", "", make("b", "", name, times[i]!), make("small", "", about)));
    rows.forEach((row, i) => { row.style.top = `calc(var(--edge) + ${i / (way.length - 1)} * (100% - 2 * var(--edge)))`; });
    rows.at(-1)!.append(sum);
    list.replaceChildren(...rows);
  }
  const draw = () => {
    if (way.length) paint(canvas, way.length, reached, landed, performance.now() - from);
    sum.textContent = text(Math.round(amount * (isStill() ? +(landed < Infinity) : ease((performance.now() - from - landed) / COUNT_MS))));
  };
  const loop = () => {
    draw();
    frame = isStill() ? 0 : requestAnimationFrame(loop);
  };
  // Drawn once it has its size, and again for each place if nothing is to move.
  frame = requestAnimationFrame(loop);
  return {
    view,
    reach(place, places) {
      if (places !== way) take(places);
      const at = performance.now() - from;
      for (let i = reached.length; i <= place; i++) {
        reached.push(at);
        rows[i]!.className = "sign-been";
        if (i) times[i]!.textContent = `${(at / 1000).toFixed(1)} s`;
      }
      // It counts once the money has come down.
      if (place === way.length - 1) landed = Math.min(landed, at + (isStill() ? 0 : FALL_MS));
      if (isStill()) requestAnimationFrame(draw);
    },
    land: () => new Promise((done) => setTimeout(done, Math.max(0, landed + COUNT_MS + 400 - (performance.now() - from)))),
    stop: () => cancelAnimationFrame(frame),
  };
}

/** How long it takes from a place to the next once it is there. */
const FALL_MS = 650;
const COUNT_MS = 1000;
/** Lines across a plane. */
const GRID = 10;

function paint(canvas: HTMLCanvasElement, places: number, reached: number[], landed: number, now: number) {
  const c = canvas.getContext("2d");
  const [w, h, sharp] = [canvas.clientWidth, canvas.clientHeight, Math.min(2, devicePixelRatio)];
  if (!c || !w) return;
  if (canvas.width !== w * sharp) [canvas.width, canvas.height] = [w * sharp, h * sharp];
  const look = getComputedStyle(canvas);
  const [ink, live, ground] = ["--sign-ink", "--live", "--sign-ground"].map((name) => look.getPropertyValue(name).trim()) as [string, string, string];
  c.setTransform(sharp, 0, 0, sharp, 0, 0);
  c.clearRect(0, 0, w, h);
  const line = (colour: string, alpha: number, wide = 1) => {
    [c.globalAlpha, c.strokeStyle, c.lineWidth] = [alpha, colour, wide];
    c.stroke();
    c.globalAlpha = 1;
  };
  // Beside the names on a phone too. The edge is as --edge in signin.css.
  const [half, flat, edge] = [Math.min(104, (w - 144) / 2), 0.36, 40];
  const x = w - half - 1;
  const y = (place: number) => edge + (place * (h - 2 * edge)) / (places - 1);
  const place = reached.length - 1;
  const still = isStill();
  const fallen = still ? 1 : ease((now - (reached[place] ?? 0)) / FALL_MS);
  /** Where the money is, in places. It moves only when it has. */
  const at = Math.max(0, place - 1 + fallen);
  const on = (n: number) => (n <= at ? 1 : Math.max(0, 1 - (n - at) * 4));

  for (let n = places - 1; n >= 0; n--) {
    // From the last to the first, so that each hides what is behind it.
    const spot = (i: number, j: number): [number, number] => [x + ((i - j) * half) / 2, y(n) + ((i + j) * half * flat) / 2];
    const lit = on(n);
    c.beginPath();
    for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) c.lineTo(...spot(i, j));
    c.closePath();
    [c.globalAlpha, c.fillStyle] = [0.72, ground];
    c.fill();
    line(ink, 0.2 + 0.5 * lit);
    c.beginPath();
    for (let k = 1; k < GRID; k++) {
      const g = (2 * k) / GRID - 1;
      c.moveTo(...spot(g, -1));
      c.lineTo(...spot(g, 1));
      c.moveTo(...spot(-1, g));
      c.lineTo(...spot(1, g));
    }
    line(ink, 0.06 + 0.08 * lit);
    // Where it waits, cells near it light up and go out again. Where it landed, they light from the middle outwards and stay.
    const isLast = n === places - 1 && landed < Infinity;
    if (n !== Math.round(at) || (n !== place && !isLast)) continue;
    c.fillStyle = live;
    for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
      const [u, v] = [i - GRID / 2 + 0.5, j - GRID / 2 + 0.5];
      const far = Math.hypot(u, v);
      const wave = isLast ? ease((now - landed - far * 70) / 350) * (0.1 + 0.4 * Math.exp(-Math.max(0, now - landed - far * 70) / 500))
        : 0.34 * Math.max(0, Math.sin(now / 420 - far * 0.9)) ** 3 * Math.exp(-far / 3.2);
      if (wave < 0.01 && !still) continue;
      c.beginPath();
      for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) c.lineTo(...spot((2 * (i + a)) / GRID - 1, (2 * (j + b)) / GRID - 1));
      c.closePath();
      c.globalAlpha = still ? (isLast ? 0.14 : 0.22 * Math.exp(-far / 2)) : wave;
      c.fill();
    }
    c.globalAlpha = 1;
  }
  // The way ahead is dashed, and what is asked for runs along it. The way behind is drawn.
  const [top, tip, end] = [y(0), y(at), y(places - 1)];
  const wire = (from: number, to: number) => {
    c.beginPath();
    c.moveTo(x, from);
    c.lineTo(x, to);
  };
  c.setLineDash([2, 4]);
  wire(tip, end);
  line(ink, 0.35);
  if (place < places - 1 && fallen === 1 && !still) {
    c.setLineDash([10, 34]);
    c.lineDashOffset = -now / 22;
    wire(tip, y(place + 1));
    line(live, 0.7);
  }
  c.setLineDash([]);
  wire(top, tip);
  line(live, 0.9);
  const glow = c.createRadialGradient(x, tip, 0, x, tip, 30);
  glow.addColorStop(0, live);
  glow.addColorStop(1, "transparent");
  [c.globalAlpha, c.fillStyle] = [0.3 + (still ? 0 : 0.08 * Math.sin(now / 300)), glow];
  c.fillRect(x - 30, tip - 30, 60, 60);
  c.beginPath();
  c.roundRect(x - 5.5, tip - 5.5, 11, 11, 1.5);
  [c.globalAlpha, c.fillStyle] = [1, ground];
  c.fill();
  [c.globalAlpha, c.fillStyle] = [0.65, live];
  c.fill();
  line(live, 1);
}
