// Asks every part of Flyby whether it works, for as long as the page is open.

import { connect, engineAddress, isCrowded, readBacking, type Status } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ANSWER_MS, GATEWAY, isResting, onLedger, onSession, paceText } from "./pulse.ts";
import { APPS } from "./shell.ts";

/** A price is given this long to move on, by this browser's clock, before it counts as stuck. */
const STUCK_MS = 20_000;
const EVERY_MS = 5000;
/** The operator is warned below this too. */
const LOW_GB = 10;
/** From here on the session runs slowly. */
const LOW_MEMORY = 0.35;
/** They go one a ledger, so a minute or two is only a queue. */
const SLOW_S = 300;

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
const isLow = ({ freeGb, memory = 0 }: Status) => freeGb < LOW_GB || memory > LOW_MEMORY;
/** What the checks need is known once the session was asked. */
let begin!: () => void;
const begun = new Promise<void>((done) => (begin = done));
onSession((s, crowded) => {
  status = s?.status;
  begin();
  if (!s) {
    show("session", crowded ? undefined : false, crowded ? "It answers, but not to so many calls from your network. Trying again" : "It does not answer from here");
    for (const name of ["blocks", "btc", "xlm", "link", "cashouts", "money", "disk", "memory", "council"]) show(name, undefined, crowded ? "Unknown until then" : "Unknown while the session does not answer");
    return;
  }
  const { closing, full } = s.status;
  show("session", !closing && !full, closing ? "It answers, and is about to end. Cash out what you have in it" : full ? "It answers, but has nearly run out of room, so it takes only cash-outs" : "It answers");
  if (s.perSecond !== undefined) {
    const pace = `${paceText(s)} a second`;
    show("blocks", s.perSecond > 0.5, s.perSecond <= 0.5 ? "No new blocks" : !isResting(s) ? pace : isLow(s.status) ? `Slowed down to save room, ${pace}` : s.status.onDemand ? `${pace}, as nobody calls. A call gets one at once` : `Resting, ${pace}. Any call wakes it`);
  }
  const { freeGb, memory, cashOuts, link } = s.status;
  // An older gateway does not say.
  if (!cashOuts) show("cashouts", null, "It does not say how many wait");
  else {
    const { waiting, seconds, failed, held } = cashOuts;
    const again = failed ? `, ${failed.toLocaleString("en")} tried again after a refusal` : "";
    if (held) show("cashouts", false, `None is paid for now, as Stellar holds less than it should. ${waiting.toLocaleString("en")} are waiting`);
    else show("cashouts", seconds < SLOW_S, waiting ? `${waiting.toLocaleString("en")} waiting, the first for ${seconds} s${again}` : `None waiting${again}`);
  }
  if (!link) show("link", null, "It does not say");
  else {
    const { waiting, seconds, refused, heard } = link;
    // One app's fault, which holds up nobody else.
    const own = refused ? `. ${refused === 1 ? "1 record is" : `${refused.toLocaleString("en")} records are`} refused by their own app` : "";
    show("link", seconds < SLOW_S && heard < SLOW_S,
      heard >= SLOW_S ? `It has heard nothing from Stellar for ${heard} s`
      : seconds >= SLOW_S ? `${waiting.toLocaleString("en")} commits waiting, and none has landed for ${seconds} s`
      : waiting ? `On its way: ${waiting.toLocaleString("en")}${own}` : `All saved${own}`);
  }
  show("disk", freeGb >= LOW_GB, freeGb >= LOW_GB ? `${freeGb.toLocaleString("en")} GB free` : `Only ${freeGb} GB free`);
  if (memory === undefined) show("memory", null, "It does not say");
  else show("memory", memory <= LOW_MEMORY, `${memory <= LOW_MEMORY ? "" : "Little left. "}${memory < 0.01 ? "Under 1" : Math.round(memory * 100)}% of the engine's memory is in use`);
});
onLedger((l) =>
  show("stellar", Boolean(l), l ? `Ledger ${l.sequence.toLocaleString("en")}` : "The Stellar node does not answer from here, or has no new ledgers"),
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
    if (now - last.seen > STUCK_MS) show(name, false, "It has stopped moving");
  } catch (e) {
    if (status && !isCrowded(e)) show(name, false, "It cannot be read");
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
    const say = (t: (typeof all)[number]) => `${whole(t.held)} ${t.symbol} held on Stellar for ${whole(t.owed)} in the session`;
    // The engine has let go of these, and only the operator knows for how much.
    const { waiting, failed } = status.cashOuts;
    const many = waiting + failed;
    const besides = many ? `. Not counted: ${many} cash-out${many > 1 ? "s" : ""} that wait${many > 1 ? "" : "s"} to be paid` : "";
    show("money", !lacks, (lacks ? `Only ${say(lacks)}` : all.map(say).join(", ")) + besides);
  } catch (e) {
    if (status && !isCrowded(e)) show("money", false, "It cannot be read");
  }
}

async function council() {
  if (!status) return;
  if (!status.council) return show("council", true, "It has none: the operator signs alone");
  const { members, threshold } = status.council;
  const states = await Promise.all(members.map(async ({ url }) => {
    const answer = await fetch(url, { signal: AbortSignal.timeout(ANSWER_MS) }).catch(() => undefined);
    return await answer?.json().catch(() => undefined) as { state: string; why?: string } | undefined;
  }));
  if (!status) return;
  const lost = states.find((s) => s?.state === "stopped" || s?.state === "stuck");
  if (lost) return show("council", false, `A member can sign nothing new: ${lost.why}`);
  const watching = states.filter((s) => s?.state === "watching").length;
  // The operator is one of those who sign.
  show("council", watching >= threshold - 1, `${watching} of ${members.length} members watching, ${threshold - 1} needed`);
}

async function app(name: string) {
  // Another site's answer cannot be read, only that there was one.
  const there = await fetch(APPS[name]!, { mode: "no-cors", signal: AbortSignal.timeout(ANSWER_MS) }).then(() => true, () => false);
  show(name, there, there ? "Its page answers" : "Its page does not answer from here");
}

/** Each on its own, so one that is slow to answer holds up no other. */
async function often(check: () => Promise<void>) {
  for (;;) {
    if (!document.hidden) await check();
    await new Promise((done) => setTimeout(done, EVERY_MS));
  }
}
const checks = [() => price("btc", "BTC/USD"), () => price("xlm", "XLM/USD"), money, council, ...Object.keys(APPS).map((name) => () => app(name))];
for (const check of checks) void begun.then(() => often(check));
