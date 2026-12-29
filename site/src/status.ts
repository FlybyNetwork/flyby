// Asks every part of Flyby whether it works, for as long as the page is open.

import { connect, engineAddress, isCrowded, readBacking, type Status } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { AWAY, type Council, NOBODY, readCouncil, seatText, trustText, UNREAD, works } from "./council.ts";
import { lasts } from "./pace.ts";
import { ANSWER_MS, GATEWAY, isLow, isResting, LOW_GB, LOW_MEMORY, onLedger, onSession, paceText } from "./pulse.ts";
import { cashOutsNow, recordsRefused, SLOW_S } from "./refused.ts";
import { APPS } from "./shell.ts";
import { watchChange } from "./signers.ts";

/** A price is given this long to move on, by this browser's clock, before it counts as stuck. */
const STUCK_MS = 20_000;
const EVERY_MS = 5000;

const results = new Map<string, boolean>();
const rows = [...document.querySelectorAll<HTMLElement>("[data-check]")];

/** `undefined` is not known yet, and `null` never will be, which is no fault. */
function show(name: string, good: boolean | undefined | null, text: string) {
  const row = rows.find((r) => r.dataset.check === name)!;
  if (good === undefined) results.delete(name);
  else results.set(name, good !== false);
  row.className = good === true ? "good" : good === false ? "bad" : "";
  row.querySelector("dd")!.textContent = text;
  const down = rows.filter((r) => results.get(r.dataset.check!) === false);
  const names = down.map((r) => r.querySelector("dt")!.textContent);
  const verdict = down.length
    ? down.length === 1
      ? `${names[0]} has a problem`
      : `${names[0]}${down.length === 2 ? "" : `, ${names[1]}`} and ${down.length === 2 ? names[1] : down.length === 3 ? names[2] : `${down.length - 2} others`} have a problem`
    : results.size === rows.length
      ? "Everything answers"
      : "Checking";
  const title = document.getElementById("verdict")!;
  if (title.textContent !== verdict) title.textContent = verdict;
}

let status: Status | undefined;
/** What the checks need is known once the session was asked. */
let begin!: () => void;
const begun = new Promise<void>((done) => (begin = done));
onSession((s, crowded) => {
  status = s?.status;
  begin();
  if (!s) {
    show("session", crowded ? undefined : false, crowded ? "Too many calls from your network. Trying again" : "It isn't answering");
    for (const name of ["blocks", "btc", "xlm", "link", "cashouts", "money", "disk", "memory", "council"]) show(name, undefined, crowded ? "Unknown until then" : "Unknown while the session isn't answering");
    return;
  }
  const { closing, full } = s.status;
  show("session", !closing && !full, closing ? "It's about to end. Cash out what you have in it" : full ? "Nearly out of room, so it takes only cash-outs" : "It answers");
  if (s.perSecond !== undefined) {
    const pace = `${paceText(s)} a second`;
    show("blocks", s.perSecond > 0, s.perSecond === 0 ? "No new blocks" : !isResting(s) ? pace : isLow(s.status) ? `Slowed down to save room, ${pace}` : s.status.onDemand ? `Idle, ${pace}. A call gets one at once` : `Resting, ${pace}. Any call wakes it`);
  }
  const { freeGb, hoursLeft, memory, cashOuts, link } = s.status;
  // An older gateway does not say.
  if (!cashOuts) show("cashouts", null, "It doesn't say how many wait");
  else show("cashouts", ...cashOutsNow(cashOuts));
  if (!link) show("link", null, "It doesn't say");
  else {
    const { waiting, seconds, heard, reset } = link;
    // One app's fault, which holds up nobody else.
    const own = recordsRefused(link);
    show("link", !reset && seconds < SLOW_S && heard < SLOW_S,
      reset ? "Stellar's network has begun again, and this session's hub is gone with all in it"
      : heard >= SLOW_S ? `Nothing heard from Stellar for ${heard} s`
      : seconds >= SLOW_S ? `${waiting.toLocaleString("en")} commits waiting, and none has landed for ${seconds} s`
      : waiting ? `On its way: ${waiting.toLocaleString("en")}${own}` : `All saved${own}`);
  }
  show("disk", freeGb >= LOW_GB, `${freeGb >= LOW_GB ? "" : "Only "}${freeGb.toLocaleString("en")} GB free${lasts(freeGb, hoursLeft)}`);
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
    if (now - last.seen > STUCK_MS) show(name, false, "It has stopped");
  } catch (e) {
    if (status && !isCrowded(e)) show(name, false, "It can't be read");
  }
}

let short = 0;
/** Read from Stellar and from the session by this browser, so nobody has to believe the operator's sums. */
async function money() {
  if (!status) return;
  try {
    client ??= await connect(`${GATEWAY}/rpc?background`, { timeoutMs: ANSWER_MS });
    const all = await readBacking(status, client);
    const lacks = all.find((t) => t.held < t.owed);
    // Once can be a Stellar server that is a ledger behind.
    short = lacks ? short + 1 : 0;
    if (lacks && short === 1) return;
    const whole = (n: bigint) => (n / 10_000_000n).toLocaleString("en");
    const say = (t: (typeof all)[number]) => `${whole(t.held)} ${t.symbol} in the hub's books for ${whole(t.owed)} in the session`;
    // The engine has let go of these, and only the operator knows for how much.
    const { waiting, failed } = status.cashOuts;
    const many = waiting + failed;
    const besides = many ? `. Not counted: ${many} cash-out${many > 1 ? "s" : ""} that wait${many > 1 ? "" : "s"} to be paid` : "";
    show("money", !lacks, (lacks ? `Only ${say(lacks)}` : all.map(say).join(", ")) + besides);
  } catch (e) {
    if (status && !isCrowded(e)) show("money", false, "It can't be read");
  }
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
  add(part, "h2", title ? `Council of the session in ${title === "Europe" ? title : `the ${title}`}` : "Council");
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
  // Another site's answer cannot be read, only that there was one.
  const there = await fetch(APPS[name]!, { mode: "no-cors", signal: AbortSignal.timeout(ANSWER_MS) }).then(() => true, () => false);
  show(name, there, there ? "Its page answers" : "Its page isn't answering");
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
