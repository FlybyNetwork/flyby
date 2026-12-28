// Plays the odds against recorded offers of two exchanges, as the contract would sell them, and says what players got back.
// Usage: node backtest/replay.ts FILE [row height in feed units] [extra margin in thousandths] [feed: agreed, which is the session's own, btc, fut, or the average of kraken and coinbase, xlm] [seconds between bets] [closing time in seconds] [--write]
// --write keeps some of the squares for the contract's tests and the page's.
// FILE has a line for each change of the best offers: time in ms, source, bid, ask.

import { readFileSync, writeFileSync } from "node:fs";
import { Book, UNIT } from "../src/feed.ts";
import { COLUMN, COLUMNS, ENOUGH, LEAD, outcome, PAIRS } from "../src/market.ts";
import { LOOKS, type Market, multiplier, ROWS } from "../src/odds.ts";

const [file, given = String(PAIRS.xlm.row), more = String(PAIRS.xlm.more), feed = "agreed", every = "3", closing = String(LEAD)] = process.argv.slice(2).filter((arg) => arg !== "--write");
const height = BigInt(given);
const pair = { row: height, more: BigInt(more) };
/** Milliseconds before a column at which its sales end. */
const shut = Number(closing) * 1000;
const FROM = { xlm: ["kraken", "coinbase"], agreed: ["agreed"], btc: ["btc"], fut: ["fut"] }[feed]!;
/** Who is ahead of the feed: a player may watch these. For Bitcoin `spot` is its own source, as it is before the feed has it. */
const LEADER = feed === "btc" ? "spot,binfut" : "btc,binfut";
const rows = readFileSync(file!, "utf8").trim().split("\n").map((line) => line.split(","));

const book = new Book();
const mids = new Map<string, number>();
const leads = new Map<string, { at: number; price: number }[]>();
let posted = { price: 0, at: 0 };
/** `first` is what it got if prices end after one second of its column, `second` after two. */
interface Got { got: number; void: boolean; first: number; second: number }
interface Bet { column: number; row: number; pays: number; wait: number; way: number; hint: number; at: number; fast: number }
let open: Bet[] = [];
const done: (Bet & Got)[] = [];
const sold: number[] = [];
const kept: string[] = [];
let next = 0;

function lead(at: number) {
  // How far the quicker markets went in the last second and a half that the feed has not gone yet, in parts of its price.
  let most = 0;
  const back = (list: { at: number; price: number }[], ms: number) => list.findLast((p) => p.at <= at - ms) ?? list[0]!;
  const own = leads.get("feed")!;
  const went = own.at(-1)!.price / back(own, 1500).price - 1;
  for (const name of LEADER.split(",")) {
    const list = leads.get(name);
    if (!list?.length) continue;
    const gone = list.at(-1)!.price / back(list, 1500).price - 1 - went;
    if (Math.abs(gone) > Math.abs(most)) most = gone;
  }
  return most * 1e4;
}
const note = (name: string, at: number, price: number) => {
  const list = leads.get(name) ?? leads.set(name, []).get(name)!;
  list.push({ at, price });
  if (list.length > 4000) list.splice(0, 2000);
};

function tick(at: number) {
  const all = FROM.map((name) => mids.get(name));
  if (all.some((mid) => mid === undefined)) return;
  const price = Math.round((all.reduce((sum, mid) => sum! + mid!, 0)! / all.length) * UNIT);
  if (price === posted.price ? at - posted.at < 400 : at - posted.at < 100) return;
  posted = { price, at };
  book.push(price, at);
  note("feed", at, price);
  if (at / 1000 < book.since + 300) return;
  const second = Math.floor(at / 1000);
  // Settled two seconds after the end, when all prices are in.
  open = open.filter((bet) => {
    if (second < (bet.column + 1) * COLUMN + 2) return true;
    const until = (seconds: number) => {
      const seen = (from: number, n: number) => (from < bet.column * COLUMN + seconds ? book.range(from, n) : { low: 0, high: 0, complete: false });
      const end = outcome(seen, bet.column, bet.row * Number(height), Number(height));
      return end === "won" ? bet.pays / 100 : end === "back" ? 1 : 0;
    };
    const seen = Array.from({ length: COLUMN }, (_, i) => book.range(bet.column * COLUMN + i, 1)).filter(({ complete }) => complete).length;
    done.push({ ...bet, got: until(COLUMN), void: seen < ENOUGH, first: until(1), second: until(2) });
    return false;
  });
  if (second < next) return;
  next = second + Number(every);
  const { low, high } = book.range(second - 4, 5);
  const then = LOOKS.map((back) => book.middle(second - back, Math.min(5, Math.floor(back / 2))));
  const market: Market = { price, fast: Math.round(book.fast), slow: Math.round(book.slow), low, high, then };
  const middle = Math.floor(price / Number(height));
  const hint = lead(at);
  let count = 0;
  for (let c = Math.ceil((at + 1000) / 1000 / COLUMN), end = Math.floor(second / COLUMN) + COLUMNS; c <= end; c++) {
    const wait = c * COLUMN * 1000 - at;
    if (wait < shut) continue;
    for (let row = middle - ROWS; row <= middle + ROWS; row++) {
      const pays = multiplier(market, c, wait, row, pair);
      if (!pays) continue;
      count++;
      // Some at three margins, once an hour of prices is known.
      if (!then.includes(undefined) && open.length % 97 === 0) for (const more of [0n, pair.more, 500n]) {
        const asked = multiplier(market, c, wait, row, { row: height, more });
        if (asked) kept.push([price, market.fast, market.slow, low, high, ...then, c * COLUMN, wait, row, height, more, asked].join(" "));
      }
      open.push({ column: c, row, pays, wait, way: Math.sign(row - middle), hint, at, fast: (market.fast / price) * 1e4 });
    }
  }
  sold.push(count);
}

let clock = 0;
for (const [ms, name, bid, ask] of rows) {
  const at = Number(ms);
  // Between two changes the last price is posted again, but not over a hole in the recording.
  for (; clock && clock + 100 < at && at - clock < 30_000; ) tick((clock += 100));
  clock = Math.max(clock, at);
  if (bid === "open") {
    mids.delete(name!);
    continue;
  }
  const mid = (Number(bid) + Number(ask)) / 2;
  mids.set(name!, mid);
  note(name!, at, mid);
  tick(at);
}

const show = (name: string, bets: typeof done) => {
  if (!bets.length) return;
  // Bets of one minute share their luck, so minutes are what is counted.
  const minutes = new Map<number, { n: number; got: number }>();
  for (const bet of bets) {
    const key = Math.floor(bet.at / 60_000);
    const sum = minutes.get(key) ?? minutes.set(key, { n: 0, got: 0 }).get(key)!;
    sum.n++;
    sum.got += bet.got;
  }
  const back = bets.reduce((sum, { got }) => sum + got, 0) / bets.length;
  const off = Math.sqrt([...minutes.values()].reduce((sum, { n, got }) => sum + (got - back * n) ** 2, 0)) / bets.length;
  console.log(`${name.padEnd(34)} ${(100 * back).toFixed(1).padStart(6)}% back ±${(100 * off).toFixed(1)}  (${bets.length} bets in ${minutes.size} minutes)`);
};
const hours = (rows.length ? Number(rows.at(-1)![0]) - Number(rows[0]![0]) : 0) / 3_600_000;
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
console.log(`${feed}, rows of ${Number(height) / UNIT} dollars, ${more} thousandths more, ${hours.toFixed(1)} hours. Squares on sale: ${mean(sold).toFixed(0)} on average; none ${((100 * sold.filter((n) => !n).length) / sold.length).toFixed(0)}% of the time`);
show("all", done);
for (const [low, high] of [[105, 150], [150, 300], [300, 800], [800, 2501]] as const) show(`pays ${low / 100} to ${high / 100}`, done.filter(({ pays }) => pays >= low && pays < high));
for (const [low, high] of [[1, 5], [5, 10], [10, 15], [15, 25], [25, 41]] as const) show(`starts in ${low} to ${high} s`, done.filter(({ wait }) => wait >= low * 1000 && wait < high * 1000));
for (const most of [0.5, 1, 2]) {
  show(`the leader went ${most}+ bp, with it`, done.filter(({ hint, way }) => Math.abs(hint) >= most && Math.sign(hint) === way));
  show(`   and among the soonest on sale`, done.filter(({ hint, way, wait }) => wait < shut + 5000 && Math.abs(hint) >= most && Math.sign(hint) === way));
}
for (const [low, high] of [[0, 0.2], [0.2, 0.5], [0.5, 1], [1, 99]] as const) show(`5 s moves of ${low} to ${high} bp`, done.filter(({ fast }) => fast >= low && fast < high));
// Touches are paid at once, and the rest of a column with too few prices comes back: what does that give away?
show("if such columns were void", done.filter((bet) => !bet.void));
show("in those columns", done.filter((bet) => bet.void));
show("if prices ended after a second", done.map((bet) => ({ ...bet, got: bet.first })));
show("   after two", done.map((bet) => ({ ...bet, got: bet.second })));
/** The pool as the contract keeps it, played by `picks`, each a list of bets in order of time and the stakes put on them. */
const POOL = 40_000;
function play(picks: { bet: Bet & Got; stake: number }[]) {
  let [free, least, refused, shut] = [POOL, POOL, 0, 0];
  const rooms = new Map<number, { left: number; bets: { got: number; stake: number; payout: number }[] } | undefined>();
  const lost = new Map<number, number>();
  const settle = (before: number) => {
    for (const [column, room] of rooms) {
      if ((column + 1) * COLUMN * 1000 > before) continue;
      rooms.delete(column);
      if (!room) continue;
      free += room.left;
      const hour = Math.floor(((column + 1) * COLUMN) / 3600);
      for (const { got, stake, payout } of room.bets) {
        const paid = got === 1 ? stake : got ? payout : 0;
        free += payout - paid;
        lost.set(hour, (lost.get(hour) ?? 0) + paid - stake);
      }
      least = Math.min(least, free + [...rooms.values()].reduce((sum, r) => sum + (r ? r.left + r.bets.reduce((a, b) => a + b.payout, 0) : 0), 0));
    }
  };
  for (const { bet, stake } of picks) {
    settle(bet.at);
    if (!rooms.has(bet.column)) {
      const hour = Math.floor(bet.at / 3_600_000);
      const down = (lost.get(hour) ?? 0) + (lost.get(hour - 1) ?? 0);
      if (down > free / 10) rooms.set(bet.column, undefined), shut++;
      else rooms.set(bet.column, { left: free / 20, bets: [] }), (free -= free / 20);
    }
    const room = rooms.get(bet.column);
    const payout = (stake * bet.pays) / 100;
    if (!room || payout - stake > room.left / 8) refused++;
    else (room.left -= payout - stake), room.bets.push({ got: bet.got, stake, payout });
  }
  settle(Infinity);
  return `ends with ${free.toFixed(0)}, least ${least.toFixed(0)}; ${refused} of ${picks.length} taps refused, ${shut} columns not opened`;
}
/** Always the same luck. */
let seed = 1;
const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
/** `each` taps of 1 to 5 in every half minute, on squares picked blindly. */
function some(bets: typeof done, each: number) {
  const halves = Map.groupBy(bets, ({ at }) => Math.floor(at / 30_000));
  return [...halves.values()].flatMap((list) => Array.from({ length: each }, () => ({ bet: list[Math.floor(chance() * list.length)]!, stake: 1 + Math.floor(chance() * 5) }))).sort((a, b) => a.bet.at - b.bet.at);
}
for (const s of [1, 2, 3, 5].filter((s) => s * 1000 >= shut)) {
  console.log(`\nSales that end ${s} s before a column`);
  const sold = done.filter(({ wait }) => wait >= s * 1000);
  const ahead = sold.filter(({ hint, way }) => Math.abs(hint) >= 0.5 && Math.sign(hint) === way);
  show("everyone", sold);
  show("on the nearest", sold.filter(({ wait }) => wait < s * 1000 + COLUMN * 1000));
  show("who sees the leader first", ahead);
  show("   on the nearest", ahead.filter(({ wait }) => wait < s * 1000 + COLUMN * 1000));
  show("   and only at moves of 1 bp", ahead.filter(({ wait, hint }) => wait < s * 1000 + COLUMN * 1000 && Math.abs(hint) >= 1));
  const plain = some(sold, 24);
  console.log(`   a pool of ${POOL}, 24 taps each half minute: ${play(plain)}`);
  const sharp = some(ahead.filter(({ wait }) => wait < s * 1000 + COLUMN * 1000), 2).map(({ bet }) => ({ bet, stake: 5 }));
  console.log(`   and one more player ahead of it, 2 taps of 5: ${play([...plain, ...sharp].sort((a, b) => a.bet.at - b.bet.at))}`);
}
if (process.argv.includes("--write")) {
  const each = Math.ceil(kept.length / 150);
  writeFileSync(new URL(`../contract/tests/${feed === "xlm" ? "xlm" : "btc"}.txt`, import.meta.url), `${kept.filter((_, i) => i % each === 0).join("\n")}\n`);
}
