// Both speeds of a price, side by side: the session's feed as it is posted, and the oracle's copy on Stellar.

import { engineAddress, NotTaken, openFlyby, readOptions } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Client as Oracle } from "@flyby/sdk/bindings/stellar/oracle/index.js";
import { pageOf } from "../../apps/explorer.ts";
import { lately } from "../../apps/lately.ts";
import { ownContracts, short } from "./entries.ts";
import { dollars } from "./guard.ts";
import { askGuard, tell } from "./guard-table.ts";
import { GATEWAY, isTestnet, soon } from "./pulse.ts";

const SPAN_MS = 60_000;
const ASK_MS = 3000;
/** The least the picture is high, as a part of the price, so that a still market looks still. */
const LEAST = 0.0004;
/** The page asks for the past in so many parts, one a second, as visitors behind one address share a limit. The SDK asks again for what is refused. */
const PARTS = 3;
/** After this long without an answer from Stellar the page says so: one may get lost, or be slow. */
const SILENT_MS = 15_000;
/** A price not posted for this long has stopped. */
const QUIET_MS = 5000;

interface Mark { at: number; price: number }
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const linked = new URLSearchParams(location.search).get("feed");
// The guard needs Stellar alone, so it doesn't wait for the session.
const [first, other] = (linked && /^\w{1,32}\/\w{1,32}$/.test(linked) ? linked : "BTC/USD").split("/") as [string, string];
void askGuard(first, other);

const flyby = await (async () => {
  for (;;) {
    try {
      return await openFlyby(GATEWAY, { background: true, expect: await ownContracts() });
    } catch (e) {
      $("fast-note").textContent = `${e instanceof NotTaken ? "Too many calls from your network" : "The session isn't answering"}. Trying again`;
      $("slow-note").textContent = "Its address comes from the session";
      await wait(ASK_MS);
    }
  }
})();
const { feeds, network } = flyby.status;
let oracle: Oracle | undefined;
/** Asks for the oracle's address until it is there. */
async function findOracle() {
  if (oracle) return oracle;
  const { home } = (await (await fetch("/oracle.json")).json()) as { home: string };
  oracle = new Oracle({ contractId: home, ...readOptions(network) });
  $<HTMLAnchorElement>("commits").href = `/explorer/?contract=${home}#lookup`;
  // Only testnet has an explorer.
  if (isTestnet(flyby.status)) {
    const address = $<HTMLAnchorElement>("home");
    Object.assign(address, { href: pageOf(home), textContent: short(home), title: home, hidden: false });
  }
  return oracle;
}

/** Draws one feed until the visitor picks another. */
function show(feed: (typeof feeds)[number]) {
  let run: Mark[] = [];
  let stair: Mark[] = [];
  let open = true;
  let posted: { price: number; seconds: number } | undefined;
  tell(undefined);
  $("fast").textContent = $("slow").textContent = "–";
  $("fast-note").textContent = "Waiting for a price";
  $("slow-note").textContent = "Asking the contract";
  $("slow-range").textContent = "";

  const address = engineAddress(feed.engine);
  /** The time of a price that was posted before this page asked for it. */
  let old: number | undefined;
  /** Whether the line has what was posted before the page listened. */
  let filled = false;
  const hear = (price: bigint, ago = 0) => {
    old = undefined;
    const at = performance.now() - ago;
    if (open && at >= (run.at(-1)?.at ?? -Infinity)) run.push({ at, price: Number(price) / 1e8 });
  };
  const unfollow = flyby.follow({
    contracts: [address],
    connected: async () => {
      const { value } = await FlybyFeed.v0_1.quote.view({ client: flyby.client, address, args: undefined });
      if (!value) return;
      const at = Number(value.at / 1_000_000n);
      // Some clocks are off by seconds.
      const ago = Date.now() - at < 5000 ? 0 : Date.now() - at;
      hear(value.price, ago);
      if (ago > SPAN_MS) old = at;
      else if (!filled) {
        const now = performance.now() - ago;
        filled = true;
        const part = SPAN_MS / PARTS;
        for (let i = 0; i < PARTS; i++) {
          if (i) await wait(1000);
          if (!open) return;
          const read = () => lately(flyby.client, address, at - i * part, part / 1000);
          const kept = await read().catch(() => wait(1000).then(read)).catch(() => undefined);
          // What is older would leave a gap. The next connection asks again.
          if (!kept) {
            filled = false;
            break;
          }
          const before = kept.map((p) => ({ at: now - (at - p.at), price: p.price }));
          run.unshift(...before.filter((p) => p.at < (run[0]?.at ?? Infinity)));
        }
      }
    },
    take: (events) => {
      for (const e of events) {
        const found = flyby_engine.v0_1.PriceEvent.decode(e);
        if (found) hear(found.fields.price);
      }
    },
  });

  const [base, quote] = feed.name.split("/") as [string, string];
  void askGuard(base, quote, !isTestnet(flyby.status));
  /** Since when Stellar has been asked without an answer that is of use, and what is wrong. */
  let asking: number | undefined;
  let trouble = "Stellar isn't answering";
  /** Whether the oracle's last answer had no price. */
  let isEmpty = false;
  async function ask() {
    while (open) {
      if (document.hidden) [asking, isEmpty] = [undefined, false];
      else {
        asking ??= performance.now();
        let failed = "The oracle's address didn't load. Trying again";
        try {
          const contract = quote === "USD" ? await soon(findOracle()) : undefined;
          failed = "Stellar isn't answering";
          const answer = contract && (await soon(contract.last_save({ asset: { tag: "Other", values: [base] } })));
          failed = "The oracle's call failed";
          const last = answer?.result;
          if (!open) return;
          asking = undefined;
          trouble = "Stellar isn't answering";
          isEmpty = !last;
          if (last) {
            posted = { price: Number(last.price) / 1e8, seconds: Number(last.second) };
            tell({ price: last.price * 10n ** 6n, seconds: posted.seconds });
            const [low, high] = [last.low, last.high].map((p) => dollars(Number(p) / 1e8, Number(last.price) / 1e8));
            const span = Number(last.second - last.since) + 1;
            $("slow-range").textContent = `Between ${low} and ${high} in the ${span === 1 ? "second" : `${span} seconds`} before`;
            const before = stair.at(-1);
            // The first step was there before this page: it starts when its price was new.
            const ago = before ? 0 : Math.min(SPAN_MS, Math.max(0, Date.now() - posted.seconds * 1000));
            if (before?.price !== posted.price) stair.push({ at: performance.now() - ago, price: posted.price });
          } else if (!posted) $("slow-note").textContent = "The oracle has no price for this one right now";
        } catch {
          trouble = failed;
          if (open && !posted) $("slow-note").textContent = failed;
        }
      }
      await wait(ASK_MS);
    }
  }
  void ask();

  const beat = setInterval(() => {
    const now = performance.now();
    // Each line needs its last point from before the picture begins.
    const keep = (marks: Mark[]) => marks.slice(Math.max(0, marks.findLastIndex((m) => m.at < now - SPAN_MS)));
    run = keep(run);
    stair = keep(stair);
    const last = run.at(-1);
    if (last) {
      $("fast").textContent = dollars(last.price);
      const since = run.findIndex((m) => m.at > now - 1000);
      const marks = since < 0 ? [] : run.slice(since);
      const changes = marks.filter((m, i) => m.price !== (i ? marks[i - 1] : run[since - 1])?.price).length;
      const times = (n: number) => `${n} ${n === 1 ? "time" : "times"}`;
      $("fast-note").textContent = old
        ? `Stopped. Posted ${new Date(old).toLocaleString()}`
        : now - last.at > QUIET_MS
        ? `Not posted for ${Math.round((now - last.at) / 1000)} seconds`
        : `Changed ${times(changes)}, posted ${times(marks.length)} in the last second`;
    }
    if (posted) {
      $("slow").textContent = dollars(posted.price);
      const age = Math.max(0, Math.round(Date.now() / 1000 - posted.seconds));
      const from = asking && now - asking > SILENT_MS ? `${trouble}. Price from` : isEmpty ? "The oracle has no current price. The last one is from" : "From";
      $("slow-note").textContent = `${from} ${age} ${age === 1 ? "second" : "seconds"} ago`;
    }
    const all = [...run, ...stair].map((m) => m.price);
    if (!all.length) return;
    const [low, high] = [Math.min(...all), Math.max(...all)];
    const tall = Math.max(high - low, high * LEAST);
    const middle = (low + high) / 2;
    const x = (at: number) => (1000 * Math.max(0, at - now + SPAN_MS)) / SPAN_MS;
    const y = (price: number) => 150 - (250 * (price - middle)) / tall;
    const steps = (marks: Mark[]) =>
      marks.map((m, i) => `${i ? "H" : "M"}${x(m.at).toFixed(1)}${i ? "V" : " "}${y(m.price).toFixed(1)}`).join("") + (marks.length ? "H1000" : "");
    $("run").setAttribute("d", steps(run));
    $("stair").setAttribute("d", steps(stair));
    $("span").textContent = `${dollars(tall, high)} from top to bottom`;
  }, 100);

  return () => {
    open = false;
    unfollow();
    clearInterval(beat);
  };
}

let stop = () => {};
const buttons = feeds.map((feed) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = feed.name;
  button.onclick = (e) => {
    // Only a visitor's own click, so that the page's plain address stays plain.
    if (e.isTrusted) history.replaceState(null, "", `?feed=${feed.name}${location.hash}`);
    $("absent").hidden = true;
    stop();
    for (const b of buttons) b.setAttribute("aria-pressed", String(b === button));
    $("run").removeAttribute("d");
    $("stair").removeAttribute("d");
    stop = show(feed);
  };
  return button;
});
$("feeds").append(...buttons);
const found = feeds.findIndex((feed) => feed.name === linked);
buttons[Math.max(0, found)]?.click();
$("absent").hidden = linked === null || found >= 0;
