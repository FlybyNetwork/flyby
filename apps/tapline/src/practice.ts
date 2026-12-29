import { type Board, Chart, firstOnSale, type Line, type Mark, payAt, ROWS } from "./chart.ts";
import { Prices, UNIT } from "./feed.ts";
import { COLUMN, COLUMNS, columnAt, Heights, LEAD, PAIRS } from "./market.ts";
import { heightOf, multiplier, ORDINARY } from "./odds.ts";
import { startSounds } from "./sounds.ts";
import { COSTS, ending, START, Trial } from "./trial.ts";

/** Taps on a column end this long before it starts, as in the contract. */
const LEAD_MS = LEAD * 1000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dollars = (n: number, digits = 0) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

/** The board on the front page. It has the contract's odds and calls no contract. */
export function startPractice() {
  const canvas = $<HTMLCanvasElement>("board");
  /** Only its points and squares. Here the feed's price ends them, not the session's. */
  const heights = new Heights(PAIRS.btc.row);
  const trial = new Trial(heights);
  const marks = trial.bets.mine;
  let board: Board | undefined;
  let priced = 0;
  let drawn = 0;
  let away = false;
  const hint = $("hint");
  const invitation = hint.textContent;

  const play = startSounds($<HTMLButtonElement>("mute"));
  const say = (text: string) => {
    $("said").textContent = text;
  };
  const showPoints = () => {
    trial.keep();
    $("points").textContent = trial.points.toFixed(2);
    $("again").hidden = trial.points >= COSTS || trial.bets.running.length > 0;
  };

  const prices = new Prices(() => {
    for (const mark of marks.values()) if (mark.state === "open") finish(mark, "back");
    board = undefined;
    $("source").textContent = {
      finding: "Looking for the live price",
      live: "Live price",
      recorded: `Recorded price, ${new Date(prices.recordedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. No steady live price right now.`,
    }[prices.source];
    $("source").dataset.source = prices.source;
  });

  function finish(mark: Mark, state: "won" | "lost" | "back") {
    mark.state = state;
    mark.ended = mark.sure = performance.now();
    trial.points += state === "won" ? mark.payout : state === "back" ? mark.stake : 0;
    say(ending(state, mark.payout));
    if (!away) play(state, { row: mark.row, times: mark.payout / mark.stake });
    showPoints();
  }

  function tap(column: number, row: number) {
    const pays = column < firstOnSale(prices.now(), LEAD_MS) ? 0 : payAt(board, column, row);
    if (!pays || trial.points < COSTS) {
      play("refused");
      return say(pays ? "Not enough points left for a tap." : "Tap a square with a number in it.");
    }
    trial.tap(column, row, pays);
    const mark = marks.get(`${column}/${row}`)!;
    play("tap", { row });
    say(`${mark.stake} points on ${[row, row + 1].map((at) => dollars((at * heights.at(column)) / UNIT)).join(" to ")}. It pays ${mark.payout.toFixed(2)} if the line touches it.`);
    showPoints();
  }

  const chart = new Chart(canvas, PAIRS.btc, heights, tap);
  chart.sign = "";
  canvas.addEventListener("keydown", (e) => {
    const hasMoved = chart.moved();
    if (e.key.startsWith("Arrow") || hasMoved) say(`${hasMoved ? "The odds moved. Press Enter again. " : ""}${chart.describe(board)}`);
  });
  $("again").onclick = () => {
    trial.again();
    say("100 fresh practice points.");
    showPoints();
  };
  const goOn = () => {
    trial.resume();
    showPoints();
  };
  goOn();
  // The page they come back from may have changed the points.
  addEventListener("pageshow", goOn);

  function settle() {
    for (const mark of marks.values()) {
      if (mark.state !== "open") continue;
      const end = prices.outcome(mark.column, mark.row * heights.at(mark.column), heights.at(mark.column));
      if (end) finish(mark, end);
    }
  }

  function quote(now: number) {
    const market = prices.market();
    if (!market) return;
    const column = columnAt(now) + 1;
    // A recording is of another time of the day than this one.
    const isLive = prices.source === "live";
    const lines = Array.from({ length: COLUMNS }, (_, i): Line => {
      const c = column + i;
      const wait = c * COLUMN * 1000 - now;
      if (!heights.has(c)) heights.set(c, heightOf(market.slow, Number(PAIRS.btc.row), heights.latest));
      const height = heights.at(c);
      const row = Math.max(0, Math.floor(chart.middle / height) + 1 - (ROWS >> 1));
      const pays = (r: number) => (wait >= LEAD_MS ? multiplier(market, isLive ? c : ORDINARY, Math.floor(wait), r, { ...PAIRS.btc, row: BigInt(height) }) : 0);
      return { height, row, pays: Array.from({ length: ROWS }, (_, up) => pays(row + up)) };
    });
    board = { column, lines };
    hint.textContent = trial.hasTapped ? "Practice round" : invitation;
    $("quote").textContent = dollars(chart.shown || market.price / UNIT, 2);
  }

  let seen = true;
  new IntersectionObserver(([entry]) => {
    seen = entry!.isIntersecting;
  }).observe(canvas);

  requestAnimationFrame(function frame(at) {
    requestAnimationFrame(frame);
    // No frames come while the tab is hidden. What ended meanwhile makes no sound.
    away = at - drawn > 1000;
    drawn = at;
    prices.step();
    const now = prices.now();
    settle();
    for (const [key, mark] of marks) {
      if (mark.ended && performance.now() - mark.ended > 3000) marks.delete(key);
    }
    if (!seen) return;
    if (at - priced > 200 && prices.readings.length) {
      priced = at;
      quote(now);
    }
    chart.draw({
      now,
      prices: prices.readings,
      board,
      marks: marks.values(),
      marked: (c, r) => marks.has(`${c}/${r}`),
      lead: LEAD_MS,
      hint: !trial.hasTapped,
    });
  });
}
