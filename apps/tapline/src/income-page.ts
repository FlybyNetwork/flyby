import { type Board, boardsOf, days, FILE, type Flow, type Income, lastDay, type Note, pool, TESTED } from "./income.ts";
import { PAIRS } from "./market.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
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

/** The last 24 hours: the heads and the rows of a table with a column for each board and one for all together. */
export function tableOf(notes: Note[], boards = boardsOf(notes)) {
  const flows = [...boards.map((name) => lastDay(notes, [name])), lastDay(notes, boards)];
  // In a table of one day, a column that covers more says so.
  const since = flows.map((flow) => (flow && !flow.isDay ? `since ${on(flow.from, TIME)}` : ""));
  const tests = boards.map((name) => TESTED[name]);
  const staked = flows.at(-1)?.staked;
  // By what each board had of the stakes, which is known if all columns cover the same day.
  const all = staked && flows.every((flow) => flow?.isDay) ? boards.reduce((sum, _, i) => sum + (flows[i]!.staked && flows[i]!.staked * (tests[i] ?? NaN)), 0) / staked : NaN;
  const row = (name: string, of: (flow: Flow, i: number) => string) => [name, ...flows.map((flow, i) => (flow ? of(flow, i) : "–"))];
  const pools = boards.map((name) => pool(notes, name));
  const sum = (parts: (number | undefined)[]) => [...parts, parts.reduce<number>((sum, part) => sum + (part ?? NaN), 0)].map((part) => part || undefined);
  const [holds, given] = [sum(pools.map((one) => one?.holds)), sum(pools.map((one) => one?.given))];
  return {
    heads: ["Last 24 hours", ...boards.map((name) => PAIRS[name].name), "Together"],
    // The program may have been away since.
    under: [notes.length ? `until ${on(notes.at(-1)!.at, TIME)}` : "", ...since],
    rows: [
      row("Staked", ({ staked }) => dollars(staked)),
      row("Paid out", ({ paid }) => dollars(paid)),
      row("Kept", ({ kept }) => dollars(kept)),
      row("Kept per $100", ({ kept, staked }) => shareOf(kept, staked)),
      row("In our tests", ({ staked }, i) => (staked ? shown(i < boards.length ? tests[i] : all) : "–")),
      ["Pool", ...holds.map((sum) => (sum === undefined ? "–" : `$${Math.floor(sum).toLocaleString("en-US")}`))],
      ["Of what it was given", ...holds.map((sum, i) => (sum && given[i] ? `${((100 * sum) / given[i]).toFixed(1)}%` : "–"))],
    ],
  };
}

/** When it was noted, and which board is missing now. */
export function notedOn(notes: Note[]) {
  const newest = notes.at(-1)!, last = (name: Board) => on(notes.findLast(({ boards }) => boards[name])!.at, TIME);
  const missing = boardsOf(notes).filter((name) => !newest.boards[name]);
  return [`Noted on ${on(newest.at, TIME)} UTC.`, ...missing.map((name) => `${PAIRS[name].name} was last noted on ${last(name)} UTC. “Together” and the bars wait for it.`)].join(" ");
}
const shown = (sum = NaN) => (Number.isNaN(sum) ? "–" : dollars(sum));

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

/** All boards together, and each by itself. */
const tablesOf = (notes: Note[]) => {
  const boards = boardsOf(notes);
  return [{ name: "all boards", days: days(notes, boards) }, ...boards.map((name) => ({ name: PAIRS[name].name, days: days(notes, [name]) }))];
};

async function show() {
  const { notes } = await fetch(`/${FILE}`, { cache: "no-store" }).then((r) => r.json() as Promise<Income>);
  if (!notes.length) throw new Error("no notes yet");
  const { heads, under, rows } = tableOf(notes);
  $("h-heads").replaceChildren(...heads.map((text, i) => {
    const head = element("th", "", text);
    if (under[i]) head.append(element("small", "", under[i]));
    return head;
  }));
  $("h-day").replaceChildren(...rows.map(rowed));
  const tables = tablesOf(notes), [together] = tables;
  $("h-days").replaceChildren(...tables.filter((one) => one.days.length).map((one) => {
    const table = $<HTMLTemplateElement>("h-table").content.cloneNode(true) as DocumentFragment;
    table.querySelector("summary")!.textContent = `Every day in numbers, ${one.name}`;
    table.querySelector("tbody")!.replaceChildren(...one.days.toReversed().map((flow) => rowed([named(flow), dollars(flow.staked), dollars(flow.paid), dollars(flow.kept), shareOf(flow.kept, flow.staked)])));
    return table;
  }));
  $("h-all").hidden = false;
  $("h-bars").hidden = !together!.days.length;
  if (together!.days.length) draw(together!.days);
  $("h-note").textContent = notedOn(notes);
}
if (typeof document !== "undefined") show().catch((e) => {
  console.warn(e);
  $("h-note").textContent = "There are no notes to read yet. Our program makes the first when a market opens. Load the page again to retry.";
});
