// Asks every part of Flyby whether it works, for as long as the page is open.

import { connect, engineAddress, type Status } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { GATEWAY, isResting, onLedger, onSession, paceText } from "./pulse.ts";
import { APPS } from "./shell.ts";

/** A price is given this long to move on, by this browser's clock, before it counts as stuck. */
const STUCK_MS = 20_000;
const EVERY_MS = 5000;
/** The operator is warned below this too. */
const LOW_GB = 10;

const results = new Map<string, boolean>();
const rows = [...document.querySelectorAll<HTMLElement>("[data-check]")];

function show(name: string, good: boolean | undefined, text: string) {
  const row = rows.find((r) => r.dataset.check === name)!;
  if (good === undefined) results.delete(name);
  else results.set(name, good);
  row.className = good === undefined ? "" : good ? "good" : "bad";
  row.querySelector("dd")!.textContent = text;
  const down = rows.filter((r) => results.get(r.dataset.check!) === false);
  const verdict = down.length
    ? down.length === 1
      ? `${down[0]!.querySelector("dt")!.textContent} has a problem`
      : `${down.length} parts have a problem`
    : results.size === rows.length
      ? "Everything answers"
      : "Checking";
  const title = document.getElementById("verdict")!;
  if (title.textContent !== verdict) title.textContent = verdict;
}

let status: Status | undefined;
onSession((s) => {
  status = s?.status;
  if (!s) {
    show("session", false, "It does not answer from here");
    for (const name of ["blocks", "btc", "xlm", "disk"]) show(name, undefined, "Unknown while the session does not answer");
    return;
  }
  show("session", true, "It answers");
  if (s.perSecond !== undefined) {
    const pace = `${paceText(s)} a second`;
    show("blocks", s.perSecond > 0.5, s.perSecond <= 0.5 ? "No new blocks" : isResting(s) ? `Resting, ${pace}. Any call wakes it` : pace);
  }
  const { freeGb } = s.status;
  show("disk", freeGb >= LOW_GB, freeGb >= LOW_GB ? `${freeGb.toLocaleString("en")} GB free` : `Only ${freeGb} GB free`);
});
onLedger((l) =>
  show("stellar", Boolean(l), l ? `Ledger ${l.sequence.toLocaleString("en")}` : "The Stellar node does not answer from here"),
);

let client: Awaited<ReturnType<typeof connect>> | undefined;
const moved = new Map<string, { at: bigint; seen: number }>();
async function price(name: string, feed: string) {
  if (!status) return;
  try {
    // Reading a price should not keep a resting session awake.
    client ??= await connect(`${GATEWAY}/rpc?background`);
    const address = engineAddress(status.feeds.find((f) => f.name === feed)!.engine);
    const { value } = await FlybyFeed.v0_1.quote.view({ client, address, args: undefined });
    const now = performance.now();
    const last = moved.get(name);
    if (value && last && value.at !== last.at) {
      moved.set(name, { at: value.at, seen: now });
      return show(name, true, `$${(Number(value.price) / 1e8).toLocaleString("en", { maximumFractionDigits: 4 })}`);
    }
    if (!last) moved.set(name, { at: value?.at ?? 0n, seen: now });
    else if (now - last.seen > STUCK_MS) show(name, false, "It has stopped moving");
  } catch {
    if (status) show(name, false, "It cannot be read");
  }
}

async function app(name: string) {
  // Another site's answer cannot be read, only that there was one.
  const there = await fetch(APPS[name]!, { mode: "no-cors" }).then(() => true, () => false);
  show(name, there, there ? "Its page answers" : "Its page does not answer from here");
}

for (;;) {
  if (!document.hidden) {
    await Promise.all([price("btc", "BTC/USD"), price("xlm", "XLM/USD"), ...["tapline", "overgrow", "exchange"].map(app)]);
  }
  await new Promise((done) => setTimeout(done, EVERY_MS));
}
