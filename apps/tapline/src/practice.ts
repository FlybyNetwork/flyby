import { type Board, Chart, type Mark, payAt, ROWS } from "./chart.ts";
import { Prices, UNIT } from "./feed.ts";
import { COLUMN, COLUMNS, columnAt } from "./market.ts";
import { multiplier } from "./odds.ts";

const START = 100;
const STAKE = 5;
/** Taps on a column end this long before it starts, as in the contract. */
const LEAD_MS = 1000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dollars = (n: number, digits = 0) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

/** The board on the front page. It plays by the contract's rules and calls no contract. */
export function startPractice() {
  const canvas = $<HTMLCanvasElement>("board");
  const marks = new Map<string, Mark>();
  let board: Board | undefined;
  let points = START;
  let priced = 0;

  const say = (text: string) => {
    $("said").textContent = text;
  };
  const showPoints = () => {
    $("points").textContent = points.toFixed(2);
    $("again").hidden = points >= STAKE || [...marks.values()].some((m) => m.state === "open");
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
    mark.ended = performance.now();
    points += state === "won" ? mark.payout : state === "back" ? mark.stake : 0;
    say(
      state === "won"
        ? `Touched. ${mark.payout.toFixed(2)} points back.`
        : state === "lost"
          ? `Missed. ${mark.stake} points gone.`
          : "The price broke off, so your points came back.",
    );
    showPoints();
  }

  function tap(column: number, row: number) {
    const key = `${column}/${row}`;
    if (marks.has(key)) return;
    const pays = payAt(board, column, row);
    if (!pays) return say("That square is not on sale. Tap one with a number in it.");
    if (points < STAKE) return say("Not enough points left for a tap.");
    points -= STAKE;
    const mark: Mark = { column, row, stake: STAKE, payout: (STAKE * pays) / 100, state: "open" };
    marks.set(key, mark);
    $("hint").hidden = true;
    say(`${STAKE} points on ${dollars(row * 5)} to ${dollars(row * 5 + 5)}. It pays ${mark.payout.toFixed(2)} if the line touches it.`);
    showPoints();
  }

  const chart = new Chart(canvas, tap, "click");
  canvas.addEventListener("keydown", (e) => {
    const { aimed } = chart;
    if (!aimed || !e.key.startsWith("Arrow")) return;
    const pays = payAt(board, aimed.column, aimed.row);
    say(`${dollars(aimed.row * 5)}, ${aimed.column - columnAt(prices.now())} columns ahead: ${pays ? `pays ${(pays / 100).toFixed(2)} times` : "not on sale"}.`);
  });
  $("again").onclick = () => {
    points = START;
    say("100 fresh practice points.");
    showPoints();
  };
  showPoints();

  function settle(now: number) {
    for (const mark of marks.values()) {
      if (mark.state !== "open") continue;
      const low = mark.row * 5 * UNIT;
      const { high, low: least, complete } = prices.range(mark.column * COLUMN, COLUMN);
      if (high >= low && least < low + 5 * UNIT) finish(mark, "won");
      else if (now >= (mark.column + 1) * COLUMN * 1000) finish(mark, complete ? "lost" : "back");
    }
  }

  function quote(now: number) {
    const market = prices.market();
    if (!market) return;
    const column = columnAt(now) + 1;
    const row = Math.max(0, chart.bottom);
    const pays: number[] = [];
    for (let c = column; c < column + COLUMNS; c++) {
      const wait = c * COLUMN * 1000 - now;
      for (let r = row; r < row + ROWS; r++) pays.push(wait >= LEAD_MS ? multiplier(market, Math.floor(wait), r) : 0);
    }
    board = { column, row, pays };
    $("quote").textContent = dollars(market.price / UNIT, 2);
  }

  let seen = true;
  new IntersectionObserver(([entry]) => {
    seen = entry!.isIntersecting;
  }).observe(canvas);

  requestAnimationFrame(function frame(at) {
    requestAnimationFrame(frame);
    prices.step();
    const now = prices.now();
    settle(now);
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
    });
  });
}
