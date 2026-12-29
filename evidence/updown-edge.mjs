// What somebody gains in Up or down who sees Binance's price before our feed has it, or who chooses the moment of the end.
// Usage: node evidence/updown-edge.mjs prices.csv.gz, with lines of: time in ms, spot or binfut, the middle of the best bid and offer
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

/** How long a bet runs, how far the feed is behind Binance, how often it posts, how late a timer is, and what a win brings for a stake of 1. */
const [RUN, BEHIND, POST, LATE, WIN] = [10_000, 200, 100, 25, 0.95];
const all = { spot: { at: [], price: [] }, binfut: { at: [], price: [] } };
for await (const line of createInterface({ input: createReadStream(process.argv[2]).pipe(createGunzip()) })) {
  const [at, name, price] = line.split(",");
  all[name]?.at.push(+at);
  all[name]?.price.push(+price);
}
/** Reads the price at a time. Quick if each reader's times go on. */
function reader({ at, price }) {
  let i = 0;
  return (time) => {
    while (i > 0 && at[i] > time) i--;
    while (at[i + 1] <= time) i++;
    return time >= at[i] && time - at[i] < 30_000 ? price[i] : undefined;
  };
}
const { spot, binfut } = all;
const from = Math.max(spot.at[0], binfut.at[0]) + 60_000, to = Math.min(spot.at.at(-1), binfut.at.at(-1)) - 60_000;
console.log(`Prices from ${new Date(from).toISOString()} to ${new Date(to).toISOString()}`);

/** [lost, came back, won] as shares of 100, and what is gained on a stake. */
function said([lost, back, won]) {
  const bets = lost + back + won, of = (n, sum) => ((100 * n) / sum).toFixed(2);
  return `right in ${of(won, won + lost)} of 100, ${of(back, bets)} came back, gains ${of(WIN * won - lost, bets)}% of a stake, ${bets} bets`;
}
const kind = (start, end, up) => (end === start ? 1 : end > start === up ? 2 : 0);

console.log(`\nWatches Binance, and bets when it has moved from what the feed shows. Looks twice a second. The bet starts at the price of the press, or as in the contract at that of a timer 200 ms later`);
for (const press of [100, 20]) for (const wait of [0, 200 + LATE]) for (const [name, seen] of Object.entries(all)) for (const least of [0, 1, 3]) {
  const [now, shown, start, end] = [reader(seen), reader(seen), reader(spot), reader(spot)], count = [0, 0, 0];
  for (let at = from; at < to; at += 500) {
    const move = now(at) / shown(at - BEHIND) - 1;
    if (!move || Math.abs(move) * 10_000 < least) continue;
    const lands = at + press - BEHIND, [a, b] = [start(lands + wait), end(lands + RUN + LATE)];
    if (a && b) count[kind(a, b, move > 0)]++;
  }
  console.log(`${name}, moves over 0.0${least}%, a press takes ${press} ms, starts ${wait} ms after it: ${said(count)}`);
}

console.log("\nKnows nothing, but chooses when the bet ends");
const ways = {
  [`the timer, ${LATE} ms after the end`]: (seen, late) => late,
  "at the first moment if that wins, else the timer": (seen, late, middle, wins) => (wins(seen[0]) ? seen[0] : late),
  "holds the end off for 100 ms, else the second's middle": (seen, late, middle, wins) => seen.find(wins) ?? middle,
};
/** Bets at any moment, or only in the first 100 ms of a second. */
for (const isTimed of [false, true]) {
  const counts = Object.keys(ways).map(() => ({})), [first, near, whole] = [reader(spot), reader(spot), reader(spot)];
  let dice = 7;
  const roll = () => (dice = (dice * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let now = from; now < to; now += 50 + Math.floor(roll() * 100)) {
    const at = isTimed ? Math.floor(now / 1000) * 1000 + Math.floor(roll() * 100) : now;
    // What the feed shows is what Binance had at the last post.
    const phase = Math.floor(roll() * POST), feed = (read, time) => read(Math.floor((time - phase) / POST) * POST + phase - BEHIND);
    const ends = at + RUN, second = Math.floor(ends / 1000) * 1000, up = roll() < 0.5, start = feed(first, at);
    const seen = Array.from({ length: 11 }, (_, i) => feed(near, ends + i * 10)), late = feed(near, ends + LATE);
    const posts = Array.from({ length: 10 }, (_, i) => feed(whole, second + i * POST + phase));
    if (!start || ![...seen, ...posts].every(Boolean)) continue;
    const [low, high] = [Math.min(...posts), Math.max(...posts)], day = new Date(at).toISOString().slice(0, 10);
    Object.values(ways).forEach((way, i) => {
      const end = way(seen, late, low + (high - low) / 2, (price) => kind(start, price, up) === 2);
      (counts[i][day] ??= [0, 0, 0])[kind(start, end, up)]++;
    });
  }
  console.log(isTimed ? "\nThe same, with bets only in the first 100 ms of a second" : "");
  Object.keys(ways).forEach((name, i) => {
    console.log(`${name}: ${said(Object.values(counts[i]).reduce((sum, day) => sum.map((n, k) => n + day[k])))}`);
    for (const [day, [lost, back, won]] of Object.entries(counts[i])) console.log(`  ${day}: ${((100 * (WIN * won - lost)) / (lost + back + won)).toFixed(2)}%`);
  });
}
