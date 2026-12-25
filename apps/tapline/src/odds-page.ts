import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "@fontsource-variable/martian-mono";
import "./site.css";
import "./reading.css";
import { startChrome } from "./chrome.ts";
import { loadTape, UNIT } from "./feed.ts";
import { COLUMN, COLUMNS } from "./market.ts";
import { LEAST, MOST, assumed, type Price, price, real } from "./odds.ts";

startChrome();

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
/** An example price and moment: the next column starts in two and a half seconds. */
const BASE = 48_000;
const WAIT_MS = 2500;
/** A column that does not start with a minute. */
const ORDINARY = 200;
const ROWS = 13;
const HALF = (ROWS - 1) / 2;
const TOP = BASE / 5 + HALF;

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
const sold = ({ pays }: Price) => pays >= LEAST && pays <= MOST;

function show() {
  const offset = Number(calm.value);
  const size = Number(level.value);
  const now = Math.round((BASE + offset) * UNIT);
  // As if the price had rested for five seconds, and gone nowhere in five minutes.
  const market = { price: now, level: Math.round(size * UNIT), far: 0, low: now, high: now };
  const wait = (column: number) => WAIT_MS + column * COLUMN * 1000;
  priced = cells.map((_, i) => price(market, ORDINARY, wait(i % COLUMNS), TOP - Math.floor(i / COLUMNS)));
  cells.forEach((cell, i) => {
    const at = priced[i]!;
    const chosen = i === picked.row * COLUMNS + picked.column;
    const low = (TOP - Math.floor(i / COLUMNS)) * 5;
    cell.textContent = sold(at) ? times(at.pays) : "–";
    cell.style.setProperty("--chance", `${Math.round(Math.min(1, at.real) * 100)}%`);
    cell.ariaPressed = String(chosen);
    cell.tabIndex = chosen ? 0 : -1;
    cell.ariaLabel = `$${low.toLocaleString("en-US")} to $${(low + 5).toLocaleString("en-US")}, starting in ${(WAIT_MS / 1000 + (i % COLUMNS) * COLUMN).toFixed(1)} seconds: ${sold(at) ? `pays ${times(at.pays)}` : "not sold"}`;
  });
  $("calm-now").textContent = `$${(BASE + offset).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  $("level-now").textContent = `$${size.toFixed(2)} in five seconds`;
  explain(priced[picked.row * COLUMNS + picked.column]!);
  bend(TOP - picked.row === Math.floor((BASE + offset) / 5), wait(picked.column), market.level);
  path(offset, size);
}

function explain(at: Price) {
  $("formula").textContent = percent(at.formula);
  $("real").textContent = percent(at.real);
  $("fair").textContent = `${(1 / at.real).toFixed(2)}×`;
  $("pays").textContent = sold(at) ? times(at.pays) : "Not sold";
  $("verdict").textContent = sold(at)
    ? `Stake 100 on squares like this again and again, and the odds aim for no more than ${Math.round(at.real * at.pays)} to come back.`
    : at.pays < LEAST
      ? "It would pay under 1.05×: the line is almost sure to touch it."
      : "It would pay over 25×: too unlikely to sell.";
  $("dot").setAttribute("cx", String(at.formula * 100));
  $("dot").setAttribute("cy", String(100 - at.real * 100));
}

/** The correction for squares like the chosen one, for every chance the formula can give. */
function bend(inside: boolean, wait: number, level: number) {
  const d = Array.from({ length: 101 }, (_, x) => {
    const held = real(inside, BigInt(Math.round((x / 100) * 2 ** 20)), wait, assumed(inside, level));
    return `${x ? "L" : "M"}${x} ${(100 - (Number(held) / 2 ** 20) * 100).toFixed(2)}`;
  });
  $("curve").setAttribute("d", d.join(""));
}

/** The recorded half minute, stretched so its five-second moves match the slider. */
function path(offset: number, size: number) {
  const y = (dollars: number) => ((HALF + 1 - dollars / 5) / ROWS) * 100;
  const d = shape.map((v, i) => {
    const at = y(offset + (v - shape.at(-1)!) * size).toFixed(2);
    return i ? `H${((i / (shape.length - 1)) * 92).toFixed(2)}V${at}` : `M0 ${at}`;
  });
  $("lab-line").setAttribute("d", d.join(""));
  $("lab-tip").style.top = `${y(offset)}%`;
}

const chart = $("lab-path");
const drag = (e: PointerEvent) => {
  const box = chart.getBoundingClientRect();
  const dollars = (HALF + 1 - ((e.clientY - box.top) / box.height) * ROWS) * 5;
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
