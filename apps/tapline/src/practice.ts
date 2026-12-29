import { type Board, Chart, firstOnSale, type Mark, payAt, ROWS } from "./chart.ts";
import { Prices, UNIT } from "./feed.ts";
import { secondsLeft } from "./breaks.ts";
import { COLUMN, COLUMNS, columnAt, LEAD, PAIRS } from "./market.ts";
import { multiplier, ORDINARY, whyUnsold } from "./odds.ts";
import { startSounds } from "./sounds.ts";
import { COSTS, ending, START, Trial } from "./trial.ts";

/** Taps on a column end this long before it starts, as in the contract. */
const LEAD_MS = LEAD * 1000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Row height in dollars. */
const ROW = Number(PAIRS.btc.row) / UNIT;
const dollars = (n: number, digits = 0) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

/** The board on the front page. It has the contract's odds and calls no contract. */
export function startPractice() {
  const canvas = $<HTMLCanvasElement>("board");
  /** Only its points and squares. Here the feed's price ends them, not the session's. */
  const trial = new Trial(PAIRS.btc.row);
  const marks = trial.bets.mine;
  let board: Board | undefined;
  let priced = 0;
  let isClosed = false;
  let back: number | undefined;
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
    const key = `${column}/${row}`;
    if (marks.has(key)) return;
    const pays = column < firstOnSale(prices.now(), LEAD_MS) ? 0 : payAt(board, column, row);
    if (!pays || trial.points < COSTS) {
      play("refused");
      return say(pays ? "Not enough points left for a tap." : "Tap a square with a number in it.");
    }
    trial.points -= COSTS;
    const mark: Mark = { column, row, stake: COSTS, payout: (COSTS * pays) / 100, state: "open" };
    marks.set(key, mark);
    play("tap", { row });
    trial.hasTapped = true;
    say(`${COSTS} points on ${dollars(row * ROW)} to ${dollars(row * ROW + ROW)}. It pays ${mark.payout.toFixed(2)} if the line touches it.`);
    showPoints();
  }

  const chart = new Chart(canvas, PAIRS.btc, tap);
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
      const end = prices.outcome(mark.column, mark.row * ROW * UNIT, ROW * UNIT);
      if (end) finish(mark, end);
    }
  }

  function quote(now: number) {
    const market = prices.market();
    if (!market) return;
    const column = columnAt(now) + 1;
    const row = Math.max(0, chart.bottom);
    // A recording is of another time of the day than this one.
    const isLive = prices.source === "live";
    const pays: number[] = [];
    for (let c = column; c < column + COLUMNS; c++) {
      const wait = c * COLUMN * 1000 - now;
      for (let r = row; r < row + ROWS; r++) pays.push(wait >= LEAD_MS ? multiplier(market, isLive ? c : ORDINARY, Math.floor(wait), r) : 0);
    }
    board = { column, row, pays };
    const why = isLive ? whyUnsold(column, now) : undefined;
    hint.textContent = why ?? (trial.hasTapped ? "Practice round" : invitation);
    if (!!why !== isClosed) say(why ?? "Squares are back on sale.");
    isClosed = !!why;
    back = why ? secondsLeft(why) : undefined;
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
      hint: !trial.hasTapped && !isClosed,
      back,
    });
  });
}
