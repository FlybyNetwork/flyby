import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./site.css";
import "./reading.css";
import { startChrome } from "./chrome.ts";
import { loadTape, UNIT } from "./feed.ts";
import { COLUMN, COLUMNS, LEAD, PAIRS } from "./market.ts";
import { BARE, heightOf, LEAST, LOOKS, type Market, mostAt, ORDINARY, type Price, price } from "./odds.ts";

startChrome();

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
/** An example price and moment: the next column starts in two and a half seconds. */
const BASE = 48_000;
const WAIT_MS = LEAD * 1000;
const ROWS = 13;
const HALF = (ROWS - 1) / 2;
/** Row height in dollars, by how much the price moves. */
let high = 0;
let top = 0;

const calm = $<HTMLInputElement>("calm");
const level = $<HTMLInputElement>("level");
const grid = $("lab-grid");
const cells: HTMLButtonElement[] = [];
let picked = { column: 2, row: HALF - 2 };
let priced: Price[] = [];
let shape: number[] = [0, 0];

for (let row = 0; row < ROWS; row++) {
  for (let column = 0; column < COLUMNS; column++) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.dataset.column = String(column);
    cell.onclick = () => pick(column, row);
    cells.push(cell);
    grid.append(cell);
  }
}
grid.addEventListener("keydown", (e) => {
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!move) return;
  e.preventDefault();
  const columns = cells.filter((c, i) => i < COLUMNS && c.offsetParent).length;
  pick(
    Math.min(columns - 1, Math.max(0, picked.column + move[0]!)),
    Math.min(ROWS - 1, Math.max(0, picked.row + move[1]!)),
  );
  cells[picked.row * COLUMNS + picked.column]!.focus();
});

function pick(column: number, row: number) {
  picked = { column, row };
  show();
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const times = (pays: number) => `${(pays / 100).toFixed(2)}×`;
const sold = ({ pays }: Price, wait: number) => pays >= LEAST && pays <= mostAt(wait, PAIRS.btc.most);

const wait = (column: number) => WAIT_MS + column * COLUMN * 1000;

function show() {
  const offset = Number(calm.value);
  const size = Number(level.value);
  const now = Math.round((BASE + offset) * UNIT);
  const market = resting(now, size);
  const row = heightOf(market.slow, Number(PAIRS.btc.row));
  high = row / UNIT;
  top = Math.floor(BASE / high) + HALF;
  priced = cells.map((_, i) => price(market, ORDINARY, wait(i % COLUMNS), top - Math.floor(i / COLUMNS), { ...PAIRS.btc, row: BigInt(row) }));
  cells.forEach((cell, i) => {
    const at = priced[i]!;
    const chosen = i === picked.row * COLUMNS + picked.column;
    const low = (top - Math.floor(i / COLUMNS)) * high;
    const ahead = wait(i % COLUMNS);
    cell.textContent = sold(at, ahead) ? times(at.pays) : "–";
    cell.style.setProperty("--chance", `${Math.round(Math.min(1, at.chance) * 100)}%`);
    cell.ariaPressed = String(chosen);
    cell.tabIndex = chosen ? 0 : -1;
    cell.ariaLabel = `$${low.toLocaleString("en-US")} to $${(low + high).toLocaleString("en-US")}, starting in ${(WAIT_MS / 1000 + (i % COLUMNS) * COLUMN).toFixed(1)} seconds: ${sold(at, ahead) ? `pays ${times(at.pays)}` : "not sold"}`;
  });
  $("calm-now").textContent = `$${(BASE + offset).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  $("level-now").textContent = `$${size.toFixed(2)} in five seconds`;
  explain(priced[picked.row * COLUMNS + picked.column]!);
  bend(market, wait(picked.column), priced[picked.row * COLUMNS + picked.column]!);
  path(offset, size);
}

/** As if the price had rested for ten seconds, and gone as far as usual in the minutes before. */
function resting(now: number, size: number): Market {
  const move = Math.round(size * UNIT);
  const then = LOOKS.map((back) => (back > 10 ? Math.round(now - move * Math.sqrt(back / COLUMN)) : now));
  return { price: now, fast: move, slow: move, low: now, high: now, then };
}

function explain(at: Price) {
  $("real").textContent = percent(at.chance);
  $("fair").textContent = `${(1 / at.chance).toFixed(2)}×`;
  const isSold = sold(at, wait(picked.column));
  $("pays").textContent = isSold ? times(at.pays) : "Not sold";
  $("verdict").textContent = isSold
    ? `Stake 100 on squares like this again and again, and by these odds about ${Math.round(at.chance * at.pays)} come back.`
    : at.pays < LEAST
      ? "It would pay under 1.05×: the line is almost sure to touch it."
      : `It would pay over ${mostAt(wait(picked.column), PAIRS.btc.most) / 100}×: too unlikely to sell.`;
}

/** The chance of a touch in the chosen column, for each row on the chosen square's side of the line. */
function bend(market: Market, wait: number, chosen: Price) {
  const row = Math.floor(market.price / UNIT / high);
  const away = top - picked.row - row;
  const side = away < 0 ? -1 : 1;
  const chances = Array.from({ length: 13 }, (_, up) => price(market, ORDINARY, wait, row + side * up, { row: BigInt(high * UNIT), ...BARE }).chance);
  const x = (up: number) => (up / 12) * 100;
  $("curve").setAttribute("d", chances.map((chance, up) => `${up ? "L" : "M"}${x(up).toFixed(2)} ${(100 - chance * 100).toFixed(2)}`).join(""));
  $("dot").setAttribute("cx", String(x(side * away)));
  $("dot").setAttribute("cy", String(100 - chosen.chance * 100));
}

/** The recorded half minute, stretched so its five-second moves match the slider. */
function path(offset: number, size: number) {
  const y = (dollars: number) => ((HALF + 1 - dollars / high) / ROWS) * 100;
  const d = shape.map((v, i) => {
    const at = y(offset + (v - shape.at(-1)!) * size).toFixed(2);
    return i ? `H${((i / (shape.length - 1)) * 92).toFixed(2)}V${at}` : `M0 ${at}`;
  });
  $("lab-line").setAttribute("d", d.join(""));
  $("lab-tip").style.top = `${y(offset)}%`;
}

/** So many of the setting make a percent. */
const SET = { lean: 1, near: 10, likely: 1 };
for (const at of document.querySelectorAll<HTMLElement>("[data-set]")) {
  const [coin, key] = at.dataset.set!.split(" ") as [keyof typeof PAIRS, keyof typeof SET];
  at.textContent = String(Number(PAIRS[coin][key]) / SET[key]);
}

const chart = $("lab-path");
const drag = (e: PointerEvent) => {
  const box = chart.getBoundingClientRect();
  const dollars = (HALF + 1 - ((e.clientY - box.top) / box.height) * ROWS) * high;
  calm.value = String(dollars);
  show();
};
chart.addEventListener("pointerdown", (e) => {
  chart.setPointerCapture(e.pointerId);
  drag(e);
});
chart.addEventListener("pointermove", (e) => {
  if (chart.hasPointerCapture(e.pointerId)) drag(e);
});

calm.oninput = level.oninput = show;
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
  button.onclick = () => {
    level.value = button.dataset.level!;
    show();
  };
}
show();

void loadTape().then(({ points }) => {
  // One price every quarter second for thirty seconds.
  const prices = Array.from({ length: 121 }, (_, i) => {
    const at = 33_000 + i * 25;
    return (points.findLast(([t]) => t <= at) ?? points[0]!)[1] / 100;
  });
  const moves = prices.slice(20).map((p, i) => Math.abs(p - prices[i]!));
  const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
  if (!mean) return;
  shape = prices.map((p) => p / mean);
  show();
}, () => {});
