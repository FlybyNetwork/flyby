export const DAY_MS = 86_400_000;

/** One's share of a day: a day's worth at once, and then only as fast as a day brings it back. All it takes to know
 * is until when what was used so far counts. */
export const isWithin = (until: number, now: number) => until - now <= DAY_MS;

/** Until when it counts after more was used, of which a day brings `most`. */
export const use = (until: number, now: number, amount: number, most: number) => Math.max(until, now) + (DAY_MS * amount) / most;
