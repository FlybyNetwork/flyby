import { type Board, dayAgain, days, FILE, type Flow, type Income, lastDay, type Note, pool, readNotes, sinceStart, startOf } from "./income.ts";
import { PAIRS } from "./market.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** As many bars as a phone has room for. */
const SHOWN = 30;
export const barsOf = (all: Flow[]) => all.slice(-SHOWN);

/** With a minus sign for a loss. */
export const dollars = (sum: number) => {
  const text = Math.abs(sum).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return sum < 0 && /[1-9]/.test(text) ? `−${text}` : text;
};
const shareOf = (kept: number, staked: number) => (staked ? dollars((100 * kept) / staked) : "–");
const on = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const timeOf = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
/** Put together here, as browsers write other words between a day and a time. */
const when = (at: number) => `${on(at)}, ${timeOf(at)}`;

/** The day of a flow, or the days if there was no note between them. */
export function named({ from, until }: Flow) {
  // A note stands for the midnight just before it.
  const [first, last] = [on(from), on(until - 600_001)];
  return first === last || until - from < 600_001 ? first : `${first} to ${last}`;
}

/** How long a flow was, if that is not a day. */
function spanOf({ from, until }: Flow) {
  const minutes = Math.round((until - from) / 60_000);
  return minutes !== 1440 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : "";
}

/** What the pools kept of every $100 in our tests: for more than one board by what was staked on each in the same time. */
export function testedOf(names: Board[], tested: Income["tested"] = {}, flow?: Flow) {
  const share = names.length === 1 ? tested[names[0]!] : flow?.staked ? flow.stakes.reduce((sum, its, i) => sum + (its && its * (tested[names[i]!] ?? NaN)), 0) / flow.staked : undefined;
  return share === undefined || Number.isNaN(share) ? "–" : dollars(share);
}

/** Not a number if one of them is not known. */
const add = (names: Board[], of: (name: Board) => number | undefined) => names.reduce((sum, name) => sum + (of(name) ?? NaN), 0);

/** The last 24 hours and all in this session, with a column for each board and one for all together. */
export function tableOf({ boards, notes, tested }: Income) {
  const columns = [...boards.map((name) => [name]), boards];
  const day = columns.map((names) => lastDay(notes, names)), all = columns.map((names) => sinceStart(notes, names));
  const row = (flows: (Flow | undefined)[], name: string, of: (flow: Flow, i: number) => string) => [name, ...flows.map((flow, i) => (flow ? of(flow, i) : "–"))];
  const sums = (flows: (Flow | undefined)[]) => [
    row(flows, "Staked", ({ staked }) => dollars(staked)),
    row(flows, "Paid out", ({ paid }) => dollars(paid)),
    row(flows, "Kept", ({ kept }) => dollars(kept)),
    row(flows, "Kept per $100", ({ kept, staked }) => shareOf(kept, staked)),
    ["In our tests", ...columns.map((names, i) => testedOf(names, tested, flows[i]))],
  ];
  const pools = columns.map((names) => ({ holds: add(names, (name) => pool(notes, name)?.holds), given: add(names, (name) => pool(notes, name)?.given) }));
  return {
    heads: ["Last 24 hours", ...boards.map((name) => PAIRS[name].name), "Together"],
    // The program may have been away since.
    under: [`until ${when(notes.at(-1)!.at)}`, ...day.map((flow) => (flow ? spanOf(flow) : ""))],
    day: [
      ...sums(day),
      ["Pool", ...pools.map(({ holds }) => (Number.isNaN(holds) ? "–" : `$${Math.floor(holds).toLocaleString("en-US")}`))],
      ["Of what it was given", ...pools.map(({ holds, given }) => (given > 0 ? `${((100 * holds) / given).toFixed(1)}%` : "–"))],
    ],
    start: ["In this session", ...all.map((flow) => (flow ? named(flow) : ""))],
    all: sums(all),
  };
}

/** When it was noted, which boards are missing now, and why the last 24 hours may be. */
export function notedOn({ boards, notes }: Income) {
  const newest = notes.at(-1)!, last = (name: Board) => notes.findLast(({ boards }) => boards[name])?.at;
  const missing = boards.filter((name) => !newest.boards[name]);
  const says = [`Noted on ${when(newest.at)} UTC.`, ...missing.map((name) => `${PAIRS[name].name} was ${last(name) ? `last noted on ${when(last(name)!)} UTC` : "not noted yet"}. “Together” and the bars wait for it.`)];
  const columns = [...boards.map((name) => ({ name: PAIRS[name].name, names: [name] })), { name: "Together", names: boards }];
  const waiting = columns.filter(({ names }) => names.every((name) => newest.boards[name]) && !lastDay(notes, names));
  if (waiting.length) says.push(`There is no note from about a day before for ${waiting.map(({ name }) => name).join(", ")}. The last 24 hours should be back on ${when(Math.max(...waiting.map(({ names }) => dayAgain(notes, names))))} UTC.`);
  return says.join(" ");
}

/** Round numbers around what the bars reach, with nothing between them. */
export function scaleOf(sums: number[]) {
  const [high, low] = [Math.max(0, ...sums), Math.min(0, ...sums)];
  const rough = Math.max(high - low, 0.01) / 3, ten = 10 ** Math.floor(Math.log10(rough));
  const step = ten * [1, 2, 5, 10].find((times) => times * ten >= rough * 0.999)!;
  const [top, bottom] = [Math.ceil(high / step - 1e-9), Math.floor(low / step + 1e-9)];
  return Array.from({ length: Math.max(top - bottom, 1) + 1 }, (_, i) => (Math.max(top, bottom + 1) - i) * step);
}

/** The day of a flow, and which part of it if it is not the whole. */
export function partOf(flow: Flow) {
  const name = named(flow);
  const [from, until] = [flow.from, flow.until].map((at) => {
    // A note that came late ends the day before a little into the next.
    const time = timeOf(at);
    return time === "00:00" ? "" : name.endsWith(on(at)) || at === flow.from ? time : when(at);
  });
  return `${name}${from ? `, from ${from}` : ""}${until ? `, until ${until}` : ""}${from || until ? " UTC" : ""}`;
}

export const saysOf = (flow: Flow) => {
  const { staked, paid, kept } = flow;
  const what = staked ? `${dollars(staked)} staked, ${dollars(paid)} paid out.` : "no tap was settled.";
  return `${partOf(flow)}: ${what}${staked ? ` The house ${kept < 0 ? "lost" : "kept"} ${dollars(Math.abs(kept))}.` : ""}`;
};

const element = (name: string, className: string, textContent = "") => Object.assign(document.createElement(name), { className, textContent });

function draw(all: Flow[]) {
  const shown = barsOf(all), lines = scaleOf(shown.map(({ kept }) => kept));
  const [top, bottom] = [lines[0]!, lines.at(-1)!];
  const at = (sum: number) => (100 * (top - sum)) / (top - bottom);
  const digits = lines.some((sum) => Math.abs(sum % 1) > 1e-9) ? 2 : 0;
  const bars = element("div", "bars");
  const select = (i: number) => {
    [...bars.children].forEach((bar, n) => bar.classList.toggle("on", n === i));
    $("h-says").textContent = saysOf(shown[i]!);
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
  line.append(...cells.map((text, i) => {
    const [first, small] = text.split("\n"), cell = element(i ? "td" : "th", i ? "n" : "", first);
    if (small) cell.append(element("small", "", small));
    return cell;
  }));
  return line;
};

/** All boards together, and each by itself. */
const tablesOf = ({ boards, notes }: Income) => {
  return [{ name: "all boards", names: boards }, ...boards.map((name) => ({ name: PAIRS[name].name, names: [name] }))].map((one) => ({ ...one, days: days(notes, one.names) }));
};

async function show() {
  const { boards, notes: noted, tested } = await fetch(`/${FILE}`, { cache: "no-store" }).then((r) => r.json() as Promise<Income>);
  const notes = readNotes({ notes: noted }), its = { boards: boards.filter((name) => name in PAIRS), notes, tested };
  if (!notes.length) return void ($("h-note").textContent = "There are no notes yet. Our program makes the first once a market answers it.");
  const { heads, under, day, start, all } = tableOf(its);
  $("h-heads").replaceChildren(...heads.map((text, i) => {
    const head = element("th", "", text);
    head.append(element("small", "", under[i]));
    return head;
  }));
  $("h-day").replaceChildren(...day.map(rowed));
  $("h-start").replaceChildren(...start.map((text) => element("th", "", text)));
  $("h-all-sums").replaceChildren(...all.map(rowed));
  const tables = tablesOf(its), [together] = tables;
  $("h-days").replaceChildren(...tables.filter((one) => one.days.length).map((one) => {
    const table = $<HTMLTemplateElement>("h-table").content.cloneNode(true) as DocumentFragment;
    table.querySelector("summary")!.textContent = `Every day in numbers, ${one.name}`;
    table.querySelector("tbody")!.replaceChildren(...one.days.toReversed().map((flow) => rowed([partOf(flow), dollars(flow.staked), dollars(flow.paid), dollars(flow.kept), `${shareOf(flow.kept, flow.staked)}\n${testedOf(one.names, tested, flow)}`])));
    return table;
  }));
  $("h-all").hidden = false;
  $("h-bars").hidden = !together!.days.length;
  if (together!.days.length) draw(together!.days);
  $("h-note").textContent = `This session's first market was made on ${on(startOf(notes, its.boards))}, and all figures begin there. ${notedOn(its)}`;
}
if (typeof document !== "undefined") show().catch((e) => {
  console.warn(e);
  $("h-all").hidden = true;
  $("h-note").textContent = "What our program noted could not be read just now. Load the page again to retry.";
});
