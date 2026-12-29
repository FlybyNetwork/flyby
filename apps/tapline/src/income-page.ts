import { type Board, days, FILE, type Flow, flow, type Income, lastDay, type Note, pool, TESTED } from "./income.ts";

const $ = (id: string) => document.getElementById(id)!;
const BOARDS = Object.keys(TESTED) as Board[];
/** As many days as a phone has room for. */
const SHOWN = 30;

/** With a minus sign for a loss. */
export const dollars = (sum: number) => {
  const text = Math.abs(sum).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return sum < 0 && /[1-9]/.test(text) ? `−${text}` : text;
};
const shareOf = (kept: number, staked: number) => (staked ? dollars((100 * kept) / staked) : "–");
const on = (at: number, more: Intl.DateTimeFormatOptions = {}) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "UTC", ...more });
const TIME = { hour: "2-digit", minute: "2-digit" } as const;

/** The day of a flow, or the days if there was no note between them. */
export function named({ from, until }: Flow) {
  // A note stands for the midnight just before it.
  const [first, last] = [on(from), on(until - 600_001)];
  return first === last || until - from < 600_001 ? first : `${first} to ${last}`;
}

/** The rows of the last 24 hours: a name, then each board and both together. */
export function rowsOf(notes: Note[]) {
  const { from, until } = lastDay(notes)!;
  const each = BOARDS.map((name) => (until.boards[name] ? flow(from, until, [name]) : undefined));
  const all = flow(from, until);
  const row = (name: string, of: (flow: Flow, tested: number) => string) => {
    const tested = all.staked ? each.reduce((sum, flow, i) => sum + (flow?.staked ?? 0) * TESTED[BOARDS[i]!], 0) / all.staked : 0;
    return [name, ...each.map((flow, i) => (flow ? of(flow, TESTED[BOARDS[i]!]) : "–")), of(all, tested)];
  };
  const pools = BOARDS.map((name) => pool(notes, name));
  const holds = [...pools.map((one) => one?.holds), pools.reduce((sum, one) => sum + (one?.holds ?? 0), 0)];
  // Unknown for one, it is for both.
  const given = [...pools.map((one) => one?.given), pools.reduce((sum, one) => sum + (one ? (one.given ?? NaN) : 0), 0)];
  return [
    row("Staked", ({ staked }) => dollars(staked)),
    row("Paid out", ({ paid }) => dollars(paid)),
    row("Kept", ({ kept }) => dollars(kept)),
    row("Kept per $100", ({ kept, staked }) => shareOf(kept, staked)),
    row("In our tests", ({ staked }, tested) => (staked ? dollars(tested) : "–")),
    ["Pool now", ...holds.map((sum) => (sum === undefined ? "–" : `$${Math.floor(sum).toLocaleString("en-US")}`))],
    ["Of what it was given", ...holds.map((sum, i) => (sum !== undefined && given[i] ? `${((100 * sum) / given[i]).toFixed(1)}%` : "–"))],
  ];
}

/** Round numbers around what the bars reach, with nothing between them. */
export function scaleOf(sums: number[]) {
  const [high, low] = [Math.max(0, ...sums), Math.min(0, ...sums)];
  const rough = Math.max(high - low, 0.01) / 3, ten = 10 ** Math.floor(Math.log10(rough));
  const step = ten * [1, 2, 5, 10].find((times) => times * ten >= rough * 0.999)!;
  const [top, bottom] = [Math.ceil(high / step - 1e-9), Math.floor(low / step + 1e-9)];
  return Array.from({ length: Math.max(top - bottom, 1) + 1 }, (_, i) => (Math.max(top, bottom + 1) - i) * step);
}

export const saysOf = (flow: Flow, isLast: boolean) => {
  const { staked, paid, kept } = flow;
  const day = `${named(flow)}${isLast ? `, until ${on(flow.until, TIME).split(", ").at(-1)} UTC` : ""}`;
  const what = staked ? `${dollars(staked)} staked, ${dollars(paid)} paid out.` : "no tap was settled.";
  return `${day}: ${what}${staked ? ` The house ${kept < 0 ? "lost" : "kept"} ${dollars(Math.abs(kept))}.` : ""}`;
};

const element = (name: string, className: string, textContent = "") => Object.assign(document.createElement(name), { className, textContent });

function draw(all: Flow[]) {
  const shown = all.slice(-SHOWN), lines = scaleOf(shown.map(({ kept }) => kept));
  const [top, bottom] = [lines[0]!, lines.at(-1)!];
  const at = (sum: number) => (100 * (top - sum)) / (top - bottom);
  const digits = lines.some((sum) => Math.abs(sum % 1) > 1e-9) ? 2 : 0;
  const bars = element("div", "bars");
  const select = (i: number) => {
    [...bars.children].forEach((bar, n) => bar.classList.toggle("on", n === i));
    $("h-says").textContent = saysOf(shown[i]!, i === shown.length - 1);
  };
  shown.forEach(({ kept }, i) => {
    const bar = element("div", ""), mark = element("i", kept < 0 ? "lost" : "");
    Object.assign(mark.style, { top: `${at(Math.max(kept, 0))}%`, height: `${Math.abs(at(kept) - at(0))}%` });
    bar.append(mark);
    bar.addEventListener("pointerenter", () => select(i));
    bar.addEventListener("click", () => select(i));
    bars.append(bar);
  });
  const newest = () => select(shown.length - 1);
  bars.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && newest());
  $("h-plot").replaceChildren(...lines.map((sum) => {
    const line = element("div", Math.abs(sum) < 1e-9 ? "line none" : "line");
    line.style.top = `${at(sum)}%`;
    line.append(element("span", "", `${sum < 0 ? "−" : ""}$${Math.abs(sum).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`));
    return line;
  }), bars);
  const ends = element("div", "ends");
  ends.append(...[shown[0]!, ...(shown.length > 1 ? [shown.at(-1)!] : [])].map((flow) => element("span", "", named(flow))));
  $("h-plot").after(ends);
  newest();
}

const rowed = (cells: string[]) => {
  const line = document.createElement("tr");
  line.append(...cells.map((text, i) => element(i ? "td" : "th", i ? "n" : "", text)));
  return line;
};

async function show() {
  const { notes } = await fetch(`/${FILE}`, { cache: "no-store" }).then((r) => r.json() as Promise<Income>);
  const { from, until } = lastDay(notes)!;
  if (!from || until.at - from.at > 25 * 3_600_000) $("h-span").textContent = `Since ${on(flow(from, until).from, TIME)} UTC`;
  $("h-day").replaceChildren(...rowsOf(notes).map(rowed));
  const all = days(notes);
  $("h-days").replaceChildren(...all.toReversed().map((flow) => rowed([named(flow), dollars(flow.staked), dollars(flow.paid), dollars(flow.kept), shareOf(flow.kept, flow.staked)])));
  $("h-all").hidden = false;
  draw(all);
  $("h-note").textContent = `Noted on ${on(until.at, TIME)} UTC.`;
}
if (typeof document !== "undefined") show().catch((e) => {
  console.warn(e);
  $("h-note").textContent = "There are no notes to read yet. Our program makes the first when a market opens. Load the page again to retry.";
});
