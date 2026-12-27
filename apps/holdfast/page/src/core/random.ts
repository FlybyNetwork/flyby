// Shared by the world's scatter and the ambience, which a worker also loads: nothing heavy imported here.

/** One number in [0, 1) from a state of mulberry32's, already stepped on. */
export const unit = (seed: number) => {
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** What mulberry32's state moves on by, a number. */
export const STEP = 0x6d2b79f5;
/** mulberry32: a fixed sequence of numbers in [0, 1) from a seed. */
export const random = (seed: number) => () => unit((seed = (seed + STEP) | 0));
