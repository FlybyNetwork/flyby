// How the ball runs. Every browser works it out from the clock and the number, so all see the same.

const TURN = 2 * Math.PI;
/** The pockets of a European wheel, clockwise. */
export const ORDER = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];
export const POCKET = TURN / ORDER.length;
/** Where a number's pocket is on the wheel, clockwise from its zero. */
export const pocketOf = (number: number) => ORDER.indexOf(number) * POCKET;

/** The wheel itself always turns, once in this long. */
const WHEEL_MS = 14_000;
export const wheelAt = (now: number) => ((now % WHEEL_MS) / WHEEL_MS) * TURN;

/** Radians a millisecond at which the ball starts, against the wheel. */
const SPEED = (1.8 * TURN) / 1000;
/** The ball runs free until its number is known, and at least this long. */
export const FREE_MS = 600;
/** After bets close, the ball rests by then. A number that comes late still gets a run of `SLOWING_MS`. */
export const LANDS_MS = 4900;
const SLOWING_MS = 2500;

export interface Run {
  number: number;
  /** Milliseconds after bets closed when the ball starts to slow, and when it rests. */
  from: number;
  lands: number;
}
export const runTo = (number: number, known = 0): Run => {
  const from = Math.max(FREE_MS, known);
  return { number, from, lands: Math.max(LANDS_MS, from + SLOWING_MS) };
};

/** When the ball leaves the track and each time it hits the wheel, as parts of its slowing, and how high it hops then. */
const DROPS = 0.5;
const HOPS = [[0.66, 0.34], [0.8, 0.17], [0.91, 0.06]] as const;

function height(part: number) {
  if (part <= DROPS) return 1;
  if (part < HOPS[0][0]) return 1 - ((part - DROPS) / (HOPS[0][0] - DROPS)) ** 2;
  const hop = HOPS.findLastIndex(([at]) => part >= at);
  const [from, high] = HOPS[hop]!;
  const x = (part - from) / ((HOPS[hop + 1]?.[0] ?? 1) - from);
  return 4 * high * x * (1 - x);
}

/** The ball `t` milliseconds after bets closed: its angle on the wheel, clockwise from the zero, its height from 0 in a pocket
 * to 1 on the track, and how much of its first speed it has. Without a run it goes on as it started. */
export function ballAt(t: number, run?: Run) {
  if (!run || t <= run.from) return { angle: -SPEED * t, height: 1, speed: 1 };
  const { number, from, lands } = run;
  const pocket = pocketOf(number);
  if (t >= lands) return { angle: pocket, height: 0, speed: 0 };
  const length = lands - from;
  const start = -SPEED * from;
  // From its speed to rest on one cubic. It never turns back if the way is at least a third of what its speed would make.
  const least = (SPEED * length) / 3;
  const more = start - least - pocket;
  const way = least + (((more % TURN) + TURN) % TURN);
  const u = (t - from) / length;
  const gone = SPEED * length * (u ** 3 - 2 * u ** 2 + u) + way * (3 * u ** 2 - 2 * u ** 3);
  const speed = (3 * u ** 2 - 4 * u + 1) + (way / (SPEED * length)) * 6 * u * (1 - u);
  return { angle: start - gone, height: height(u), speed };
}

/** Counts what can be heard of a slowing ball: the eight pins it passes on the track, then its hops and its rest. */
export function clicks(t: number, run: Run, now: number) {
  const part = Math.min(1, (t - run.from) / (run.lands - run.from));
  if (part <= 0) return 0;
  const pins = (at: number) => Math.floor(-(ballAt(at, run).angle + wheelAt(now - t + at)) / (TURN / 8));
  if (part < DROPS) return Math.max(0, pins(t) - pins(run.from));
  return 1000 + HOPS.filter(([at]) => part >= at).length + (part === 1 ? 1 : 0);
}
