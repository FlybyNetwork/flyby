import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { type Board, Chart, eased, firstOnSale, follow, piecesOf, refusedFor, renewed, ROWS, squaresOn } from "./chart.ts";
import { Book } from "./feed.ts";
import { COLUMN, COLUMNS,Heights, leastFor, PAIRS, playedOn } from "./market.ts";
import { multiplier } from "./odds.ts";
import { countdown } from "./panel.ts";

const PAIR = { ...PAIRS.btc, row: 1_000_000_000n };
const ROW = Number(PAIR.row);

test("a square keeps its size to the pixel while somebody plays", () => {
  for (const [all, tall, dots] of [[1440, 730, 1], [1280, 550, 2], [390, 480, 3], [844, 390, 2], [821, 640, 1.5]] as const) {
    const right = all < 640 ? 54 : 76;
    const one = squaresOn(all, tall, right, 28, dots);
    for (const size of [one.width, one.height, one.now]) assert.equal(size * dots, Math.round(size * dots), "whole pixels of the screen");
    const columns = (all - right - one.now) / one.width;
    assert.ok(columns >= (all < 640 ? 5 : COLUMNS) && columns < COLUMNS + 0.5, `${columns} columns fit`);
    assert.deepEqual(squaresOn(all, tall, right, 28, dots, one), one);
    assert.deepEqual(squaresOn(all, tall - 50, right, 28, dots, one), one, "a phone's address bar comes and goes");
    assert.notEqual(squaresOn(all, 2 * tall, right, 28, dots, one).height, one.height, "another window has its own size");
  }
});

test("the board rests until the price is far from its middle, and then goes there without a jerk", () => {
  for (const rate of [30, 60, 120]) {
    const view = { middle: 1000, centre: 1000, speed: 0 };
    /** The board shows $100 from top to bottom. */
    const run = (price: number, seconds: number) => Array.from({ length: Math.round(seconds * rate) }, () => (follow(view, price, 100, 1 / rate), view.middle));
    assert.deepEqual([...new Set([...run(1017, 2), ...run(983, 2)])], [1000], "squares hold still under a finger");
    const way = [1000, ...run(1030, 2.5)];
    const steps = way.slice(1).map((middle, i) => (middle - way[i]!) * rate);
    assert.ok(steps.every((speed) => speed >= 0 && speed < 30), `${rate} frames: it neither turns back nor races`);
    assert.ok(Math.abs(way.at(-1)! - 1030) < 0.6, `${rate} frames: it is there in time`);
  }
  const view = { middle: 1000, centre: 1000, speed: 0 };
  follow(view, 1200, 100, 1 / 60);
  assert.equal(view.middle, 1200, "far off the board it jumps");
  follow(view, 1210, 100, 5);
  assert.equal(view.middle, 1210, "and after a pause");
});

test("the tip of the line smooths ticks, is quick over a real move, and never goes where the price was not", () => {
  const walk = (from: number, price: number, ms: number) => {
    let tip = from;
    for (let t = 0; t < ms; t += 16) {
      const next = eased(tip, price, 10, 16);
      assert.ok(next >= tip && next <= price);
      tip = next;
    }
    return (tip - from) / (price - from);
  };
  assert.ok(walk(1000, 1000.2, 100) < 0.5, "a tick");
  assert.ok(walk(1000, 1010, 100) > 0.75, "a row");
  assert.ok(walk(1000, 1010, 600) > 0.97);
});

test("the board goes by the newest price, and a square that rises above the most shows the most", () => {
  const at = (price: number) => ({ price, fast: 4 * 10 ** 8, slow: 4 * 10 ** 8, low: price - 1, high: price + 1, then: Array<number>(6).fill(price) });
  const [now, column] = [1_700_000_000_000, 340_000_003];
  const from = 6000 - (ROWS - 1) / 2;
  const odds = (price: number) => Array.from({ length: ROWS }, (_, j) => multiplier(at(price), column, 15_000, from + j, { ...PAIR, row: PAIR.row }));
  const [before, after] = [6000.5 * ROW, 5998.5 * ROW].map(odds) as [number[], number[]];
  const board = { column, lines: [{ height: ROW, row: from, pays: before }, { height: 0, row: 0, pays: [] }, { height: ROW, row: from, pays: before.map(() => 0) }] };
  const { lines } = renewed(board, at(5998.5 * ROW), now, PAIR);
  const rose = before.flatMap((pays, j) => (pays && !after[j] ? [j] : []));
  assert.ok(rose.length > 0 && after.some(Boolean));
  assert.deepEqual(lines[0]!.pays, after.map((pays, j) => (rose.includes(j) ? Number(PAIR.most) : pays)));
  assert.deepEqual(lines.slice(1), board.lines.slice(1), "what is not open stays so");
});

test("a column goes off sale as long before it starts as the market says", () => {
  assert.equal(firstOnSale(100_000, 0), 20, "the one that starts now");
  assert.equal(firstOnSale(103_999, 1000), 21);
  assert.equal(firstOnSale(104_001, 1000), 22);
  assert.equal(firstOnSale(100_001, 5000), 22, "five seconds: the whole next one is closed");
  assert.equal(firstOnSale(104_999, 6000), 23);
});

test("a square counts down to its start and then to its end", () => {
  assert.deepEqual([92_100, 99_999, 100_000, 104_100, 106_000].map((now) => countdown(20, now)), ["in 8 s", "in 1 s", "5 s left", "1 s left", "0 s left"]);
});

/** As much of a browser as the chart needs. */
function browser(t: TestContext) {
  const were = Object.fromEntries(["getComputedStyle", "ResizeObserver", "matchMedia", "document", "devicePixelRatio"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => { for (const [name, was] of Object.entries(were)) was ? Object.defineProperty(globalThis, name, was) : Reflect.deleteProperty(globalThis, name); });
  for (const [name, value] of Object.entries({
    getComputedStyle: () => ({ getPropertyValue: () => "#101010" }), ResizeObserver: class { observe() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    document: { fonts: { load: async () => {} } }, devicePixelRatio: 1,
  })) Object.defineProperty(globalThis, name, { value, configurable: true });
}

test("a square that is not on sale beside others that are shows a dash, the price goes with the line, and the line has a gap where nobody knows it", (t) => {
  browser(t);
  const words: string[] = [];
  const calls: string[] = [];
  const pen: object = new Proxy({}, {
    get: (_, name) => (name === "measureText" ? () => ({ width: 8 }) : name === "fillText" ? (text: string) => words.push(text) : () => (calls.push(String(name)), { addColorStop() {} })),
    set: () => true,
  });
  const canvas = { clientWidth: 1200, clientHeight: 600, style: {}, getContext: () => pen, addEventListener() {} };
  const chart = new Chart(canvas as unknown as HTMLCanvasElement, PAIR, new Heights(PAIR.row), () => {});
  const column = 340_000_002, now = (column * COLUMN - 3) * 1000;
  /** The first column pays these, and nothing is sold in the others. */
  const board = (column: number, pays: number[]): Board => ({ column, lines: Array.from({ length: COLUMNS }, (_, i) => ({ height: ROW, row: 5992, pays: i ? none : pays })) });
  const none = Array<number>(ROWS).fill(0);
  const shows = (pays: number[], price = 60_005) => {
    words.length = 0;
    // The second time all has faded in.
    for (let i = 0; i < 2; i++) {
      Object.assign(chart, { drawn: performance.now() - 200 });
      chart.draw({ now, prices: [{ at: now - 100, price: 60_005 }, { at: now, price }], board: board(column, pays), marks: [].values(), marked: () => false, others: [].values(), lead: 1000 } as unknown as Parameters<Chart["draw"]>[0]);
    }
    return words;
  };
  assert(shows(none).includes("–"), "a square that isn't for sale says so");
  assert.equal(chart.shown, 60_005);
  const one = none.with(8, 200);
  assert(shows(one).includes("2.00") && words.includes("–") && !words.includes("0.00"));
  const far = (pays: number[], column: number) => {
    words.length = 0;
    chart.draw({ now, prices: [{ at: now, price: 60_005 }], board: board(column, pays), marks: [].values(), marked: () => false, others: [].values(), lead: 1000 } as unknown as Parameters<Chart["draw"]>[0]);
    return words.filter((word) => word === "–").length;
  };
  Object.assign(chart, { cells: new Map() });
  const [all, fewer] = [far(one, column), (Object.assign(chart, { cells: new Map() }), far(one, column - 4))];
  assert(all > 0 && fewer >= all, "and so do those that the board does not reach");
  shows(one, 60_006);
  assert(chart.shown > 60_005 && chart.shown < 60_006, "on its way");
  assert(words.includes(chart.shown.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })), "and so does the price beside the board");
  const moves = (ago: number[]) => {
    calls.length = 0;
    chart.draw({ now, prices: ago.map((s) => ({ at: now - 1000 * s, price: 60_006 })), board: undefined, marks: [].values(), marked: () => false, others: [].values(), lead: 1000 } as unknown as Parameters<Chart["draw"]>[0]);
    return calls.filter((name) => name === "moveTo").length;
  };
  const whole = moves([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  assert.equal(moves([9, 8, 7, 5.001, 5, 4, 3, 2, 1, 0]), whole, "nearly two seconds apart, but each second has one");
  assert.equal(moves([9, 8, 7, 5, 4, 3, 2, 1, 0]), whole + 1, "no line over a second without a price");
});

test("the line touches what the prices of each second touch, and nothing else", (t) => {
  browser(t);
  type Path = [number, number][][];
  let [clock, path, before] = [1000, [] as Path, [] as Path];
  let line: Path | undefined;
  t.mock.method(performance, "now", () => clock);
  const does: Record<string, unknown> = {
    measureText: () => ({ width: 8 }),
    beginPath: () => { [before, path] = [path, []]; },
    moveTo: (x: number, y: number) => path.push([[x, y]]),
    // The first of a path only goes there.
    lineTo: (x: number, y: number) => path.length ? path.at(-1)!.push([x, y]) : path.push([[x, y]]),
    // The dot at its tip comes right after the line.
    arc: () => { line ??= before; },
  };
  const pen: object = new Proxy({}, { get: (_, name) => does[String(name)] ?? (() => ({ addColorStop() {} })), set: () => true });
  const canvas = { clientWidth: 1200, clientHeight: 600, style: {}, getContext: () => pen, addEventListener() {} };
  const chart = new Chart(canvas as unknown as HTMLCanvasElement, PAIR, new Heights(PAIR.row), () => {});
  const inside = chart as unknown as { size: { squares: { now: number; width: number } }; priceAt(y: number): number };

  /** The stretches that cover these, each of [low, high]. */
  const merged = (all: number[][]) => all.sort((a, b) => a[0]! - b[0]!).reduce<number[][]>((into, [low, high]) => {
    const last = into.at(-1);
    if (last && low! <= last[1]! + 0.01) last[1] = Math.max(last[1]!, high!);
    else into.push([low!, high!]);
    return into;
  }, []);
  const covers = (big: number[][], small: number[][]) => small.every(([low, high]) => big.some(([from, to]) => from! <= low! + 0.02 && to! >= high! - 0.02));

  let seed = 7;
  const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  const book = new Book(), prices: { at: number; price: number }[] = [];
  const start = 340_000_000 * COLUMN * 1000;
  let [price, next, checked, holes] = [60_005, start + 300, 0, 0];
  for (let now = start; now < start + 240_000; now += 17) {
    clock += 17;
    for (; next <= now; next += Math.ceil(random() < 0.03 ? 1000 + random() * 3000 : random() < 0.3 ? 990 : random() * 250)) {
      if (prices.length && Math.floor(next / 1000) - Math.floor(prices.at(-1)!.at / 1000) > 1) holes++;
      price = Math.round((price + (random() - 0.5) * (random() < 0.1 ? 60 : 3)) * 100) / 100;
      book.push(price * 1e8, next);
      prices.push({ at: next, price });
      while (prices[0]!.at < now - 30_000) prices.shift();
    }
    if (!prices.length) continue;
    line = undefined;
    chart.draw({ now, prices, marks: [], marked: () => false, lead: 1000 });
    const { now: x0, width } = inside.size.squares;
    const last = prices.at(-1)!, current = Math.floor(now / 1000 / COLUMN);
    const drawn = line!.map((piece) => piece.map(([x, y]) => [now + ((x - x0) / width) * COLUMN * 1000, inside.priceAt(y)] as const));
    for (const column of [current - 1, current]) {
      const [from, to] = [column * COLUMN * 1000, (column + 1) * COLUMN * 1000];
      const kept = Array.from({ length: COLUMN }, (_, i) => book.range(column * COLUMN + i, 1)).filter((one) => one.complete).map(({ low, high }) => [low / 1e8, high / 1e8]);
      // Until the next price is there, the one in force goes on.
      if (column === Math.floor((Math.floor(last.at / 1000) + 1) / COLUMN)) kept.push([last.price, last.price]);
      const touched = drawn.flatMap((piece) => piece.slice(1).flatMap(([at, price], i) => {
        const [before, was] = piece[i]!;
        const [left, right] = [Math.max(before, from), Math.min(at, to)];
        // From the end of a second to the start of the next is no way.
        if (at - before < 1.5 || right - left < 0.1) return [];
        const ends = [left, right].map((ms) => was + ((price - was) * (ms - before)) / (at - before));
        return [[Math.min(...ends), Math.max(...ends)]];
      }));
      const [has, may] = [merged(touched), merged(kept)];
      assert.ok(covers(may, has), `at ${now - start}, column from ${from - start}: ${JSON.stringify(has)} is in ${JSON.stringify(may)}`);
      if (column < current && from > start && now - to > 1000) {
        assert.ok(covers(has, may), `at ${now - start}, column from ${from - start}: ${JSON.stringify(has)} has ${JSON.stringify(may)}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 1000 && holes > 10, `${checked} looks, ${holes} holes`);
});

test("a price's change is in the second that it came in, and a second without one has no line", () => {
  const line = (now: number, ...all: [number, number][]) => piecesOf(all.map(([at, price]) => ({ at, price })), now).map((piece) => piece.map(({ at, price }) => [at, price]));
  assert.deepEqual(line(5100, [4100, 1], [5100, 2]), [[[4100, 1], [4999, 1], [5000, 1], [5100, 2], [5100, 2]]], "a column's edge");
  assert.deepEqual(line(6400, [4100, 1], [6200, 2]), [[[4100, 1], [4999, 1]], [[6200, 2], [6400, 2]]]);
  assert.deepEqual(line(5600, [4100, 1]), [[[4100, 1], [4999, 1], [5000, 1], [5600, 1]]], "it goes on while the next price may come");
  assert.deepEqual(line(6100, [4100, 1]), [[[4100, 1], [4999, 1], [5000, 1], [5999, 1]]], "or may be on its way");
  assert.deepEqual(line(6300, [4100, 1]), [[[4100, 1], [4999, 1]]]);
});

test("an open square says what it cost and what it pays, and what one more tap pays now if there is room", (t) => {
  browser(t);
  const words: string[] = [];
  const pen: object = new Proxy({}, {
    get: (_, name) => (name === "measureText" ? () => ({ width: 8 }) : name === "fillText" ? (text: string) => words.push(text) : () => ({ addColorStop() {} })),
    set: () => true,
  });
  const says = (width: number, { stake, payout, ahead = 3 }: { stake: number; payout: number; ahead?: number }) => {
    const canvas = { clientWidth: width, clientHeight: 600, style: {}, getContext: () => pen, addEventListener() {} };
    const chart = new Chart(canvas as unknown as HTMLCanvasElement, PAIR, new Heights(PAIR.row), () => {});
    const first = 340_000_002, now = (first * COLUMN - 3) * 1000;
    const board: Board = { column: first, lines: Array.from({ length: COLUMNS }, () => ({ height: ROW, row: 5992, pays: Array<number>(ROWS).fill(632) })) };
    const mark = { column: first + ahead, row: 6000, stake, payout, counts: { stake, payout }, waits: [], state: "open" };
    words.length = 0;
    for (let i = 0; i < 2; i++) {
      Object.assign(chart, { drawn: performance.now() - 200 });
      chart.draw({ now, prices: [{ at: now, price: 60_005 }], board, marks: [mark].values(), marked: () => true, others: [].values(), lead: 1000 } as unknown as Parameters<Chart["draw"]>[0]);
    }
    const from = words.findLastIndex((word) => word.includes(payout.toFixed(2)));
    return words.slice(from).filter((word) => /for|now:|max|^\$/.test(word));
  };
  assert.deepEqual(says(1440, { stake: 1, payout: 6.4 }), ["$6.40", "$1 for ", "now: 6.32×"]);
  assert.deepEqual(says(1440, { stake: 22, payout: 103.4 }), ["$103.40", "$22 for ", "now: 6.32×"], "several taps");
  assert.deepEqual(says(390, { stake: 1, payout: 6.4 }), ["$6.40", "$1 for"], "no room for more");
  assert.deepEqual(says(1440, { stake: 5, payout: 499.9 }), ["$499.90", "$5 for ", "max"]);
  assert.deepEqual(says(1440, { stake: 1, payout: 6.4, ahead: -1 }), ["$6.40", "$1 for "], "none can be added");
});

test("a tap goes by the odds that were seen or read out, and nobody buys far from those", (t) => {
  browser(t);
  const hears: Record<string, (e: object) => void> = {};
  const canvas = { clientWidth: 1200, clientHeight: 600, style: {}, getContext: () => ({}), addEventListener: (name: string, hear: (e: object) => void) => (hears[name] = hear) };
  const taps: number[][] = [];
  /** What the player chose, if not the usual. */
  let least: number | undefined;
  const heights = new Heights(PAIR.row);
  const chart = new Chart(canvas as unknown as HTMLCanvasElement, PAIR, heights, (...tap) => taps.push(tap), (seen) => least ?? leastFor(seen));
  const step = ROW / 1e8;
  const column = 340_000_002;
  const board = (pays: number) => ({ column, lines: Array.from({ length: COLUMNS }, () => ({ height: ROW, row: 5992, pays: Array<number>(ROWS).fill(pays) })) });
  /** What the canvas shows. */
  const draws = (pays: number) => Object.assign(chart, { board: board(pays) });
  Object.assign(chart, { now: (column * COLUMN - 3) * 1000, lead: 1000, view: { middle: 6000 * step, centre: 6000 * step, speed: 0 } });
  const press = (key: string) => hears.keydown!({ key, preventDefault() {} });

  draws(200);
  const { x, y } = chart.middleOf(column, 6001);
  hears.click!({ offsetX: x, offsetY: y });
  assert.deepEqual(taps, [[column, 6001, 200]], "with the mouse");

  taps.length = 0;
  press("ArrowUp");
  assert.match(chart.describe(board(200)), /pays 2.00 times/);
  draws(175);
  press("Enter");
  assert.equal(chart.moved(), false);
  assert.equal(taps.length, 1);
  assert.equal(taps[0]![2], 200, "with the keyboard, what was read out");
  draws(174);
  press("Enter");
  assert.deepEqual([taps.length, chart.moved()], [1, true], "the contract would refuse it, as 140 is over 80% of what it pays");
  chart.describe(board(174));
  press("Enter");
  assert.deepEqual([taps.length, taps[1]![2]], [2, 174], "it was read out anew");

  // It pays less in the session than here, which refuses the tap.
  chart.flash(column, 6000, 120);
  press("Enter");
  assert.equal(taps[2]![2], 174, "that was another square");
  chart.flash(column, 6001, 120);
  draws(120);
  press("Enter");
  assert.deepEqual([taps.length, taps[3]![2], chart.moved()], [4, 120, false], "the next press takes the odds that the refusal told");

  least = 0;
  draws(20);
  press("Enter");
  assert.deepEqual([taps.length, chart.moved()], [5, false], "who takes any odds is not held up");
  least = undefined;
  chart.flash(column, 6001, 0);
  press("Enter");
  assert.deepEqual([taps.length, chart.moved()], [5, true], "and nobody buys at odds that were not told");
  chart.describe(board(20));

  // The next column has rows twice as high, so the square beside is the one that has the same price.
  heights.set(column, ROW);
  heights.set(column + 1, 2 * ROW);
  press("ArrowRight");
  assert.deepEqual(chart.aimed, { column: column + 1, row: 3000 });
  const beside = chart.middleOf(column + 1, 3000);
  assert(beside.y < chart.middleOf(column, 6000).y && beside.y > chart.middleOf(column, 6001).y);
  taps.length = 0;
  hears.click!({ offsetX: beside.x, offsetY: beside.y });
  hears.click!({ offsetX: x, offsetY: beside.y - 1 });
  assert.deepEqual(taps.map(([c, r]) => [c, r]), [[column + 1, 3000], [column, 6001]]);
});

test("a square that closed meanwhile is not said to pay too little", () => {
  assert.equal(refusedFor(20, 21, 0, 140), "ColumnClosed");
  assert.equal(refusedFor(21, 21, 0, 140), "OddsMoved");
  assert.equal(refusedFor(21, 21, 175, 140), undefined);
  assert.equal(refusedFor(21, 21, 174, 140), "OddsMoved");
});

test("the board shows what a market pays by the numbers that it was made with, and not by those of new ones", () => {
  // The contract's own tests hold it to these.
  const lines = readFileSync(new URL("../contract/tests/btc.txt", import.meta.url), "utf8").trim().split("\n").map((line) => line.split(" ").map(Number));
  let differ = 0;
  for (const line of lines) {
    const [price, fast, slow, low, high, ...rest] = line as [number, number, number, number, number, ...number[]];
    const [starts, wait, row, height, ...share] = rest.slice(6) as [number, number, number, number, ...number[]];
    const [more, thin, lean, near, likely, jumpy, most, wild, cut] = share.map(BigInt) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
    const pays = line.at(-1)!;
    if (!pays) continue;
    const market = { price, fast, slow, low, high, then: rest.slice(0, 6), apart: false };
    const board: Board = { column: starts / COLUMN, lines: [{ height, row, pays: [105] }] };
    const shows = (pair: Parameters<typeof renewed>[3]) => renewed(board, market, starts * 1000 - wait, pair).lines[0]!.pays[0];
    const its = { row: PAIRS.btc.row, wildest: 990n, share: { more, thin, lean, near, likely, jumpy, most, wild, cut, apart: 10n } };
    assert.equal(shows(playedOn(PAIRS.btc, its)), pays, line.join(" "));
    assert.equal(playedOn(PAIRS.btc, its).wildest, 990n);
    if (shows(PAIRS.btc) !== pays) differ++;
  }
  assert(differ > 100);
});
