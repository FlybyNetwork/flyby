// Asks every part of Flyby whether it works, for as long as the page is open.

import { connect, engineAddress, isCrowded, readBacking, type Backing, type Status, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { AWAY, type Council, NOBODY, readCouncil, seatText, trustText, UNREAD, works } from "./council.ts";
import { type Good, headline } from "./headline.ts";
import { appNow } from "./homes.ts";
import { serverOf } from "./hub.ts";
import { isSession } from "./last.ts";
import { lasts } from "./pace.ts";
import { ANSWER_MS, GATEWAY, isLow, isResting, LOW_GB, LOW_MEMORY, onLedger, onSession, paceText } from "./pulse.ts";
import { cashOutsNow, linkNow } from "./refused.ts";
import { APPS } from "./shell.ts";
import { watchChange } from "./signers.ts";

/** A price is given this long to move on, by this browser's clock, before it counts as stuck. */
const STUCK_MS = 20_000;
const EVERY_MS = 5000;

const results = new Map<string, Good>();
const rows = [...document.querySelectorAll<HTMLElement>("[data-check]")];

function show(name: string, good: Good, text: string) {
  const row = rows.find((r) => r.dataset.check === name)!;
  results.set(name, good);
  row.className = good === true ? "good" : good === false ? "bad" : "";
  const said = row.querySelector("dd")!;
  // Or what somebody has selected there, such as the hub's address, is lost.
  if (said.textContent !== text) said.textContent = text;
  const verdict = headline(rows.map((r) => ({ name: r.querySelector("dt")!.textContent!, good: results.get(r.dataset.check!) })));
  const title = document.getElementById("verdict")!;
  if (title.textContent !== verdict) title.textContent = verdict;
}

/** What is said of the money was asked for in the last half minute. A reading takes a second or so, every five seconds. */
const OLD_MS = 30_000;
/** By the clock on the wall, as the other one can stand still while the computer sleeps. Set back by a few seconds, it keeps a figure for as much longer. */
const isFresh = (at: number) => Math.abs(Date.now() - at) < OLD_MS;
/** The last reading of the money, and when it began. */
let books: { of: Status; at: number; good: boolean; text: string; sums: Backing[] } | undefined;
const table = document.getElementById("books") as HTMLTableElement;
/** To the last unit, where a number would round it. */
const cell = (units?: bigint | string) => (units === undefined ? "Unknown" : `${(BigInt(units) / TOKEN).toLocaleString("en")}.${String(BigInt(units) % TOKEN).padStart(7, "0")}`);

/** Only here it is decided what stands there of the money, by the time of the last reading and of the session's last answer, whyever there is no newer one. */
function drawMoney() {
  const last = status && books && isSession(status, books.of) && isFresh(books.at) ? books : undefined;
  const unpaid = status && isFresh(heard) ? status.cashOuts?.unpaid : undefined;
  const heads = [...table.tHead!.rows[0]!.cells].map(({ textContent }) => textContent!);
  // The engine has let go of what waits, and only the operator knows how much that is.
  const lines = ((status ?? books?.of)?.tokens ?? []).map(({ symbol, stellar }, i) => [symbol, cell(last?.sums[i]?.held), cell(last?.sums[i]?.owed), cell(unpaid?.[stellar]?.amount)]);
  if (table.dataset.now !== String(lines)) {
    table.dataset.now = String(lines);
    table.tBodies[0]!.replaceChildren(...lines.map((line) => {
      const row = document.createElement("tr");
      row.append(...line.map((text, i) => {
        const made = document.createElement("td");
        made.dataset.in = heads[i];
        made.textContent = text;
        return made;
      }));
      return row;
    }));
  }
  // Of a session that is away its own row speaks.
  const isNew = isFresh(since);
  if (status) show("money", last ? last.good : isNew ? undefined : "unread", last?.text ?? (isNew ? "Asking" : "Unknown, as it can't be read now"));
}

let status: Status | undefined;
/** The last session that answered. One that misses an answer and comes back is no other. */
let answered: Status | undefined;
/** Of when the session's sum of what waits is, and since when it is this session and somebody looks. */
let [heard, since] = [0, 0];
/** What the checks need is known once the session was asked. */
let begin!: () => void;
const begun = new Promise<void>((done) => (begin = done));
onSession((s, crowded) => {
  const isOther = !isSession(status ?? {}, s?.status ?? {});
  status = s?.status;
  heard = s ? s.asked - (s.status.cashOuts?.unpaidAge ?? Infinity) * 1000 : 0;
  if (isOther) since = Date.now();
  // What an app was on the session before says nothing of it on this one.
  if (isOther) for (const name of Object.keys(APPS)) show(name, undefined, "Asking");
  if (s && isOther && answered) {
    for (const name of ["blocks", "btc", "xlm", "council"]) show(name, undefined, "Asking");
    if (!isSession(answered, s.status)) {
      moved.clear();
      const seats = document.getElementById(`council-${own}`);
      if (seats) seats.textContent = "";
    }
    for (const ask of [btc, xlm, ownCouncil]) void ask();
  }
  answered = s?.status ?? answered;
  drawMoney();
  begin();
  if (!s) {
    show("session", crowded ? undefined : false, crowded ? "Too many calls from your network. Trying again" : "It isn't answering");
    for (const name of ["blocks", "btc", "xlm", "link", "cashouts", "money", "disk", "memory", "council"]) show(name, undefined, crowded ? "Unknown until then" : "Unknown while the session isn't answering");
    return;
  }
  const { closing, full, waits } = s.status;
  show("session", !closing && !full && !waits, waits ? `Its computer's clock was set back, so it takes only withdrawals for ${waits < 120 ? `${waits} seconds` : `${Math.ceil(waits / 60)} minutes`}` : closing ? "It's about to end. Withdraw what you have in it" : full ? "Nearly out of room, so it takes only withdrawals" : "It answers");
  if (s.perSecond !== undefined) {
    const pace = `${paceText(s)} a second`;
    show("blocks", s.perSecond > 0, s.perSecond === 0 ? "No new blocks" : !isResting(s) ? pace : isLow(s.status) ? `Slowed down to save room, ${pace}` : s.status.onDemand ? `Idle, ${pace}. A call gets one at once` : `Resting, ${pace}. Any call wakes it`);
  }
  const { freeGb, hoursLeft, keepHours, memory, cashOuts, link } = s.status;
  // An older gateway does not say.
  if (!cashOuts) show("cashouts", null, "It doesn't say how many wait");
  else show("cashouts", ...cashOutsNow(cashOuts, link));
  if (!link) show("link", null, "It doesn't say");
  else show("link", ...linkNow(link));
  show("disk", freeGb >= LOW_GB, `${freeGb >= LOW_GB ? "" : "Only "}${freeGb.toLocaleString("en")} GB free${lasts(freeGb, hoursLeft, keepHours)}`);
  if (memory === undefined) show("memory", null, "It doesn't say");
  else show("memory", memory <= LOW_MEMORY, `${memory <= LOW_MEMORY ? "" : "Little left. "}${memory < 0.01 ? "Under 1" : Math.round(memory * 100)}% of the engine's memory is in use`);
});
/** What Stellar's server says of the hub is as old as its newest ledger, and the first one that a page hears can be hours old. It goes on if a
 * higher one follows within half a minute. When it last did, and how often it was found to stand still. */
let [roseAt, stops] = [0, 0];
let highest = { sequence: 0, at: 0 };
/** Called when it goes on. */
let rose = () => {};
onLedger((l, stands) => {
  const isNext = l && l.sequence > highest.sequence && isFresh(highest.at);
  // Never lower, or two servers that stand still and answer in turn look new each time. A network that began again needs a reload.
  if (l && (isNext || !isFresh(highest.at))) highest = { sequence: Math.max(l.sequence, highest.sequence), at: Date.now() };
  if (isNext) {
    roseAt = Date.now();
    rose();
  }
  // An answer that is only missed says nothing of what was read a moment ago.
  if (stands) {
    roseAt = 0;
    stops++;
    if (books) books.at = 0;
  }
  drawMoney();
  show("stellar", Boolean(l), l ? `Ledger ${l.sequence.toLocaleString("en")}` : "The Stellar node isn't answering, or has no new ledgers");
});

/** Whether the page has heard of another session since, or that it doesn't answer. */
const isGone = (one: Status) => !isSession(one, status ?? {});

let client: Awaited<ReturnType<typeof connect>> | undefined;
const moved = new Map<string, { at: bigint; seen: number }>();
async function price(name: string, feed: string) {
  const here = status;
  if (!here) return;
  try {
    // Reading a price should not keep a resting session awake.
    client ??= await connect(`${GATEWAY}/rpc?background`, { timeoutMs: ANSWER_MS });
    const address = engineAddress(here.feeds.find((f) => f.name === feed)!.engine);
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address, args: undefined });
    if (isGone(here)) return;
    const now = performance.now();
    const last = moved.get(name);
    if (value && last && value.at !== last.at) {
      moved.set(name, { at: value.at, seen: now });
      return show(name, true, `$${(Number(value.price) / 1e8).toLocaleString("en", { maximumFractionDigits: 4 })}`);
    }
    if (!last) {
      moved.set(name, { at: value?.at ?? 0n, seen: now });
      // The next one is seconds away, and until it moved nothing is said.
      await new Promise((done) => setTimeout(done, 1500));
      return price(name, feed);
    }
    const missing = here.feeds.find((f) => f.name === feed)?.missing;
    if (now - last.seen > STUCK_MS) show(name, false, `It has stopped${missing ? `. ${missing.why}` : ""}`);
  } catch (e) {
    if (!isGone(here) && !isCrowded(e)) show(name, false, "It can't be read");
  }
}

const btc = () => price("btc", "BTC/USD"), xlm = () => price("xlm", "XLM/USD");

/** The session whose last reading had too little. */
let short: Status | undefined;
/** Read from Stellar and from the session by this browser, so nobody has to believe the operator's sums. Which hub it is the session says
 * itself, so its address stands there, to compare with the one that the operator has made known. */
async function money() {
  if (!isFresh(roseAt)) await new Promise<void>((done) => (rose = done));
  if (!status) return;
  const of = status, at = Date.now(), before = stops;
  try {
    client ??= await connect(`${GATEWAY}/rpc?background`, { timeoutMs: ANSWER_MS });
    const all = await readBacking({ ...of, network: serverOf(of.network) }, client);
    if (!status || !isSession(status, of) || stops > before) return;
    const lacks = all.find((t) => t.held < t.owed), isFirst = !short || !isSession(short, of);
    short = lacks && of;
    // Once can be a Stellar server that is a ledger behind.
    if (lacks && isFirst) return;
    const says = lacks ? `Only ${cell(lacks.held)} ${lacks.symbol} in the hub's books for ${cell(lacks.owed)} in the session` : "The hub's books have all that the accounts in the session have";
    books = { of, at, good: !lacks, text: `${says}. What waits to be paid out comes on top and stands in its own column. The hub is ${of.hub}`, sums: all };
    drawMoney();
  } catch (e) {
    console.warn("The money can't be read:", e);
  }
}

interface Region { title: string; gateway: string }
/** Every session of ours has its own council. Without a list of them there is only this one. */
const regions: Region[] = JSON.parse(import.meta.env.VITE_HOLDFAST_REGIONS || "[]");
const others = regions.filter(({ gateway }) => gateway !== GATEWAY);
const own = regions.find(({ gateway }) => gateway === GATEWAY)?.title ?? "";
const councils = document.getElementById("councils")!;

async function ownCouncil() {
  const here = status;
  if (!here) return draw(own);
  try {
    const its = await readCouncil(GATEWAY, here);
    if (isGone(here)) return;
    if (!its.members.length) show("council", null, NOBODY);
    else {
      const [on, need] = [its.members.filter((m) => works(m, here.block, its.time)).length, its.threshold - 1];
      const lost = its.members.find((m) => m.report?.state === "stopped" || m.report?.state === "stuck");
      its.isOnHub === false ? show("council", false, "The hub on Stellar has other keys, see below") : show("council", on >= need && !lost, `${on} of ${its.members.length} members at work, ${need} needed${lost ? ". One signs nothing more, see below" : ""}`);
    }
    draw(own, here.block, its);
  } catch {
    if (isGone(here)) return;
    draw(own, here.block);
    show("council", false, "It can't be read");
  }
}

async function council() {
  await Promise.all([
    ownCouncil(),
    ...others.map(async ({ title, gateway }) => {
      const answer = await fetch(`${gateway}/status`, { signal: AbortSignal.timeout(ANSWER_MS) });
      const there: Status = await answer.json();
      draw(title, there.block, await readCouncil(gateway, there).catch(() => undefined));
    }).map((asked, i) => asked.catch(() => draw(others[i]!.title))),
  ]);
}

/** A table for each session, in the order of the list. Without its `block` the session doesn't answer. */
function draw(title: string, block?: number, its?: Council) {
  const id = `council-${title}`;
  const part = document.getElementById(id) ?? document.createElement("section");
  part.id = id;
  const add = <K extends keyof HTMLElementTagNameMap>(to: Element, name: K, text = "") => {
    const made = document.createElement(name);
    made.textContent = text;
    to.append(made);
    return made;
  };
  part.replaceChildren();
  add(part, "h2", title ? `Council of the session in ${title}` : "Council");
  add(part, "p", block === undefined ? AWAY : its ? trustText(its, block) : UNREAD);
  const seats = its ? [...its.members, ...its.joining] : [];
  if (block !== undefined && its && seats.length) {
    const table = add(add(part, "div"), "table");
    table.parentElement!.className = "wide";
    const head = add(add(table, "thead"), "tr");
    for (const name of ["Member", "Run by", "Where", "Now", "Last signed"]) add(head, "th", name);
    const body = add(table, "tbody");
    for (const seat of seats) {
      const row = add(body, "tr");
      for (const text of seatText(seat, block, its.time)) add(row, "td", text);
      if (its.joining.includes(seat)) row.lastElementChild!.textContent = "Joining, signs nothing yet";
    }
  }
  part.dataset.at = String(regions.findIndex((r) => r.title === title));
  if (!part.isConnected) councils.append(...[...councils.children, part].sort((a, b) => Number((a as HTMLElement).dataset.at) - Number((b as HTMLElement).dataset.at)));
}

async function app(name: string) {
  const on = status, now = await appNow(name, APPS[name]!, ANSWER_MS, on);
  if (!isSession(on ?? {}, status ?? {})) return app(name);
  show(name, ...now);
}

/** Each on its own, so one that is slow to answer holds up no other. */
async function often(check: () => Promise<void>) {
  for (;;) {
    if (!document.hidden) await check();
    await new Promise((done) => setTimeout(done, EVERY_MS));
  }
}
// Only our own site is built with regions.
document.getElementById("elsewhere")!.hidden = !import.meta.env.VITE_HOLDFAST_REGIONS;
// `npm start -- --apps` names those that it leaves out.
for (const name of import.meta.env.VITE_LEFT_OUT?.split(",") ?? []) show(name, null, "This start left it out");
const checks = [btc, xlm, money, council, ...Object.keys(APPS).map((name) => () => app(name))];
void watchChange(document.getElementById("keys")!, onSession);
for (const check of checks) void begun.then(() => often(check));
setInterval(drawMoney, 1000);
document.addEventListener("visibilitychange", () => {
  since = Date.now();
  drawMoney();
});
