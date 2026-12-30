// Asks every part of Flyby whether it works, for as long as the page is open.

import { connect, engineAddress, isCrowded, type Status } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { holdings } from "../../live/holdings.ts";
import { booksNow, cell, counter, from, readSums, type Sums } from "./books.ts";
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
  row.querySelector("dd")!.textContent = text;
  const verdict = headline(rows.map((r) => ({ name: r.querySelector("dt")!.textContent!, good: results.get(r.dataset.check!) })));
  const title = document.getElementById("verdict")!;
  if (title.textContent !== verdict) title.textContent = verdict;
}

const table = document.getElementById("books") as HTMLTableElement;
let sums: Sums[] = [];
const shortfalls = counter();

let status: Status | undefined;
/** When it was asked for, by the clock that nobody sets. */
let asked = 0;
const looks = new Set<() => void>();
/** The session's first answer that was asked for at `since` or later, however long that takes. */
const answerSince = (since: number) => new Promise<Status>((done) => {
  const look = () => {
    if (!status || asked < since) return;
    looks.delete(look);
    done(status);
  };
  looks.add(look);
  look();
});
/** The session that the shortfalls were counted for. One that doesn't answer for a moment is still the same. */
let counted: Status | undefined;
/** What the checks need is known once the session was asked. */
let begin!: () => void;
const begun = new Promise<void>((done) => (begin = done));
onSession((s, crowded) => {
  const isOther = !isSession(status ?? {}, s?.status ?? {});
  status = s?.status;
  asked = s ? performance.now() - (Date.now() - s.asked) : 0;
  // What an app was on the session before says nothing of it on this one.
  if (isOther) for (const name of Object.keys(APPS)) show(name, undefined, "Asking");
  if (s && counted && !isSession(counted, s.status)) shortfalls.forget();
  counted = s?.status ?? counted;
  if (isOther && sums.length) {
    drawBooks(sums.map(({ token, symbol }) => ({ token, symbol })));
    show("money", undefined, "Asking");
  }
  for (const look of looks) look();
  begin();
  if (!s) {
    show("session", crowded ? undefined : false, crowded ? "Too many calls from your network. Trying again" : "It isn't answering");
    for (const name of ["blocks", "btc", "xlm", "link", "cashouts", "money", "disk", "memory", "council"]) show(name, undefined, crowded ? "Unknown until then" : "Unknown while the session isn't answering");
    if (!crowded && sums.length) drawBooks(sums.map(({ token, symbol }) => ({ token, symbol })));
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
onLedger((l) =>
  show("stellar", Boolean(l), l ? `Ledger ${l.sequence.toLocaleString("en")}` : "The Stellar node isn't answering, or has no new ledgers"),
);

let client: Awaited<ReturnType<typeof connect>> | undefined;
const moved = new Map<string, { at: bigint; seen: number }>();
async function price(name: string, feed: string) {
  if (!status) return;
  try {
    // Reading a price should not keep a resting session awake.
    client ??= await connect(`${GATEWAY}/rpc?background`, { timeoutMs: ANSWER_MS });
    const address = engineAddress(status.feeds.find((f) => f.name === feed)!.engine);
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address, args: undefined });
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
    const missing = status.feeds.find((f) => f.name === feed)?.missing;
    if (now - last.seen > STUCK_MS) show(name, false, `It has stopped${missing ? `. ${missing.why}` : ""}`);
  } catch (e) {
    if (status && !isCrowded(e)) show(name, false, "It can't be read");
  }
}

/** A reading that took longer is left out. */
const OLD_MS = 15_000;
/** How often the hub's own balance is read. */
const WHOLE_MS = 60_000;
/** What the hub has, which hub that is, and when it was read. */
let whole: { hub: string; now: Awaited<ReturnType<typeof holdings>> | null; at: number } | undefined;

function drawBooks(all: Sums[]) {
  sums = all;
  table.tBodies[0]!.replaceChildren(...all.map((one) => {
    const row = document.createElement("tr");
    const [name, ...columns] = [...table.tHead!.rows[0]!.cells].map(({ textContent }) => textContent!);
    row.append(...[[name!, one.symbol], ...[one.held, one.owed, one.waiting].map((units, i) => [columns[i]!, cell(units)])].map(([title, text]) => {
      const made = document.createElement("td");
      Object.assign(made.dataset, { in: title });
      made.textContent = text!;
      return made;
    }));
    return row;
  }));
}

/** Read from Stellar and from the session by this browser, so nobody has to believe the operator's sums. Which hub it is the session says
 * itself, so its address stands there, to compare with the one that the operator has made known. */
async function money() {
  if (!status) return;
  const { hub, operator, tokens, network } = status, start = performance.now();
  try {
    client ??= await connect(`${GATEWAY}/rpc?background`, { timeoutMs: ANSWER_MS });
    const all = await readSums(tokens, from({ ...status, network: serverOf(network) }, client, answerSince));
    // It may be gone by now, or another. And after a long wait, as while it refuses calls, too much was paid meanwhile to say anything.
    if (performance.now() - start > OLD_MS || status?.hub !== hub || status.operator !== operator) return;
    drawBooks(all);
    const { waiting = 0, failed = 0, spaced = 0 }: Partial<Status["cashOuts"]> = status.cashOuts ?? {};
    const [good, text] = booksNow(all, whole?.hub === hub && performance.now() - whole.at < 2 * WHOLE_MS ? whole.now : undefined, shortfalls.count(all, waiting + failed + spaced));
    show("money", good, `${text}. The hub is ${hub}`);
  } catch (e) {
    if (!status || isCrowded(e)) return;
    drawBooks(tokens.map(({ stellar, symbol }) => ({ token: stellar, symbol })));
    show("money", undefined, "Unknown, as it can't be read now");
  }
}

/** The hub's own balance, against its books for all its operators. Once a minute, but sooner for another hub and after no answer. */
async function tokensThere() {
  if (!status || (whole?.hub === status.hub && performance.now() - whole.at < (whole.now ? WHOLE_MS : 15_000))) return;
  const { hub, network, tokens } = status;
  const now = await holdings({ hub, tokens, network: serverOf(network) }).catch((e) => (console.warn("The hub's tokens can't be read:", e), null));
  whole = { hub, now, at: performance.now() };
}

interface Region { title: string; gateway: string }
/** Every session of ours has its own council. Without a list of them there is only this one. */
const regions: Region[] = JSON.parse(import.meta.env.VITE_HOLDFAST_REGIONS || "[]");
const others = regions.filter(({ gateway }) => gateway !== GATEWAY);
const councils = document.getElementById("councils")!;

async function council() {
  const here = status;
  const own = regions.find(({ gateway }) => gateway === GATEWAY)?.title ?? "";
  await Promise.all([
    !here ? draw(own) : readCouncil(GATEWAY, here).then((its) => {
      if (!its.members.length) show("council", null, NOBODY);
      else {
        const [on, need] = [its.members.filter((m) => works(m, here.block, its.time)).length, its.threshold - 1];
        const lost = its.members.find((m) => m.report?.state === "stopped" || m.report?.state === "stuck");
        its.isOnHub === false ? show("council", false, "The hub on Stellar has other keys, see below") : show("council", on >= need && !lost, `${on} of ${its.members.length} members at work, ${need} needed${lost ? ". One signs nothing more, see below" : ""}`);
      }
      draw(own, here.block, its);
    }).catch(() => {
      draw(own, here.block);
      if (status) show("council", false, "It can't be read");
    }),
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
const checks = [() => price("btc", "BTC/USD"), () => price("xlm", "XLM/USD"), money, council, ...Object.keys(APPS).map((name) => () => app(name))];
void watchChange(document.getElementById("keys")!, onSession);
for (const check of checks) void begun.then(() => often(check));
void begun.then(() => often(tokensThere));
