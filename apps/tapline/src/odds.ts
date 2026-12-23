// The contract's pricing rules, for the practice board and the odds page.
// `odds.test.ts` holds this to `contract/src/odds.rs`.

import { COLUMN, ROW } from "./market.ts";

const ONE = 1n << 20n;
const FAIR = 95n;
export const LEAST = 105;
export const MOST = 2500;
/** Rows sold above and below the price. */
export const REACH = 12;

export const TOUCH = [
  1048576n, 944267n, 841574n, 742036n, 647050n, 557812n, 475272n, 400109n, 332724n, 273247n, 221564n,
  177347n, 140105n, 109222n, 84010n, 63746n, 47710n, 35218n, 25637n, 18401n, 13023n, 9086n, 6249n, 4237n,
  2831n, 1864n, 1210n, 774n, 488n, 303n, 185n, 112n, 66n, 39n, 22n, 13n, 7n, 4n, 2n, 1n, 1n,
];

export const WEIGHTS = [
  35n, 92n, 229n, 532n, 1162n, 2384n, 4595n, 8321n, 14154n, 22618n, 33953n, 47882n, 63433n, 78944n, 92295n,
  101366n, 104586n, 101366n, 92295n, 78944n, 63433n, 47882n, 33953n, 22618n, 14154n, 8321n, 4595n, 2384n,
  1162n, 532n, 229n, 92n, 35n,
];

/** Speeds the curve was fitted at: the average five-second move, in fifths of a row. */
export const LEVELS = [3n, 6n, 12n, 24n, 48n];

/** Formula's chance in percent, and the real one at each speed, in 20 binary places. */
export const CURVE: [bigint, bigint[]][] = [
  [0n, [8068n, 5722n, 6222n, 8299n, 8886n]],
  [1n, [52451n, 19817n, 17048n, 16978n, 21851n]],
  [2n, [52451n, 25327n, 20273n, 29480n, 31247n]],
  [4n, [71397n, 38981n, 27315n, 40038n, 41615n]],
  [7n, [89046n, 56438n, 41561n, 49697n, 54986n]],
  [10n, [103299n, 75600n, 55194n, 68656n, 74738n]],
  [15n, [125644n, 102970n, 87509n, 92335n, 96315n]],
  [20n, [148362n, 128065n, 126701n, 150753n, 177495n]],
  [30n, [178478n, 185082n, 213514n, 230348n, 276852n]],
  [40n, [219788n, 247521n, 283922n, 314040n, 363731n]],
  [50n, [284793n, 320024n, 360201n, 399351n, 445445n]],
  [60n, [371674n, 402505n, 438685n, 491479n, 576187n]],
  [70n, [495355n, 476535n, 540777n, 610840n, 677742n]],
  [80n, [657667n, 621869n, 652256n, 689993n, 723899n]],
  [90n, [892838n, 887732n, 897241n, 836085n, 826927n]],
  [100n, [977090n, 951490n, 946404n, 946389n, 946389n]],
];

/** Prices here are whole numbers with 8 decimals, as the feed posts them. */
export interface Market {
  price: number;
  /** Average size of a five-second move. */
  level: number;
}

export interface Price {
  /** The random-walk formula's chance, and the one real prices showed. */
  formula: number;
  real: number;
  /** Hundredths paid per unit staked, before the limits on what is sold. */
  pays: number;
}

/** Prices the row whose lowest price is `row` rows up, for a column starting in `wait` ms. */
export function price(market: Market, wait: number, row: number): Price {
  const level = max(max(BigInt(market.level), (ROW * 446n) / 1000n), 1n);
  const start = deviation(level, wait);
  const spread = max(deviation(level, COLUMN * 1000), 1n);
  const now = BigInt(market.price);
  const bottom = BigInt(row) * ROW;
  const top = bottom + ROW;

  let chance = 0n;
  WEIGHTS.forEach((weight, i) => {
    const at = now + (BigInt(i - 16) * start) / 4n;
    chance += weight * touch(max(max(bottom - at, at - top), 0n), spread);
  });
  chance /= ONE;
  const held = real(chance, level);
  return {
    formula: Number(chance) / Number(ONE),
    real: Number(held) / Number(ONE),
    pays: Number((FAIR * ONE) / held),
  };
}

/** What the board shows: hundredths, or 0 for a square that is not sold. */
export function multiplier(market: Market, wait: number, row: number) {
  if (Math.abs(row - Math.floor(market.price / Number(ROW))) > REACH) return 0;
  const { pays } = price(market, wait, row);
  return pays >= LEAST && pays <= MOST ? pays : 0;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

function deviation(level: bigint, ms: number) {
  return (level * BigInt(Math.floor(Math.sqrt(ms * 314_159_265)))) / 1_000_000n;
}

function touch(gap: bigint, spread: bigint) {
  const z = (gap * 8n * ONE) / spread;
  const i = Number(z >> 20n);
  if (i >= TOUCH.length - 1) return 0n;
  return TOUCH[i]! - ((TOUCH[i]! - TOUCH[i + 1]!) * (z % ONE)) / ONE;
}

/** The real chance, given the formula's. `level` is the average five-second move. */
export function real(chance: bigint, level: bigint) {
  const scaled = (chance < ONE ? chance : ONE) * 100n;
  const i = Math.max(1, CURVE.findIndex(([percent]) => scaled <= percent * ONE));
  const [[from, low], [to, high]] = [CURVE[i - 1]!, CURVE[i]!];
  const at = (speed: number) =>
    low[speed]! + ((high[speed]! - low[speed]!) * (scaled - from * ONE)) / ((to - from) * ONE);

  const speeds = LEVELS.map((l) => l * ROW);
  const now = max(speeds[0]!, min(speeds.at(-1)!, level * 5n));
  const next = Math.max(1, speeds.findIndex((l) => now <= l));
  const [slow, fast] = [speeds[next - 1]!, speeds[next]!];
  return (at(next - 1) * (fast - now) + at(next) * (now - slow)) / (fast - slow);
}
