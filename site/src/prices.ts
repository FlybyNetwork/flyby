// Both speeds of a price, side by side: the session's feed as it is posted, and the oracle's copy on Stellar.

import { engineAddress, NETWORKS, NotTaken, openFlyby, readOptions } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Client as Guard } from "@flyby/sdk/bindings/stellar/guard/index.js";
import { Client as Oracle } from "@flyby/sdk/bindings/stellar/oracle/index.js";
import { lately } from "../../apps/lately.ts";
import { ownContracts, short } from "./entries.ts";
import { read, when } from "./guard.ts";
import { GATEWAY, isTestnet } from "./pulse.ts";

const SPAN_MS = 60_000;
const ASK_MS = 3000;
/** The others change every few minutes at most. */
const GUARD_MS = 15_000;
/** The least the picture is high, as a part of the price, so that a still market looks still. */
const LEAST = 0.0004;
/** A price not posted for this long has stopped. */
const QUIET_MS = 5000;

const EXPLORER = "https://testnet.steexp.com";

interface Mark { at: number; price: number }
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const dollars = (price: number) =>
  `$${price.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: price < 10 ? 5 : 2 })}`;

/** Our price on Stellar, of the feed that is shown. */
let posted: { price: number; seconds: number } | undefined;

/** Only testnet has one, as other networks have no other oracles. */
let guard: { home: string; client: Guard } | undefined;
/** Asks for the guard's address each time, as a new one takes its place when an oracle moves. */
async function findGuard() {
  const answer = fetch("/oracle.json", { cache: "no-store" }).then((r) => r.json() as Promise<{ guard?: string; worth?: string }>);
  const told = await (guard ? answer.catch(() => undefined) : answer);
  // The one that is known goes on.
  if (!told) return guard?.client;
  if (told.guard !== guard?.home) guard = told.guard ? { home: told.guard, client: new Guard({ contractId: told.guard, ...readOptions(NETWORKS.testnet) }) } : undefined;
  $("used").hidden = !told.guard || !told.worth;
  $("used").querySelector("a")!.href = `${EXPLORER}/tx/${told.worth}`;
  return guard?.client;
}

const table = $("guard-table");
/** The cells with a time, and when the guard was heard last. */
let times: { cell: HTMLElement; second: number; ours?: number }[] = [];
let heard = 0;
/** What the guard is asked for now, and the number of that turn: the loop of an earlier one ends. */
let asked = "";
let turn = 0;
let wake = () => {};
const say = (text: string) => {
  if ($("guard-note").textContent !== text) $("guard-note").textContent = text;
};
/** Lets the ages count on, and takes the answer away once it is old: the tab was away, or Stellar is silent. */
function ageGuard() {
  if (table.hidden) return;
  if (Date.now() - heard > 2 * GUARD_MS) {
    table.hidden = true;
    return say("Asking the guard");
  }
  for (const time of times) {
    // Ours comes with the start of its minute, and the tile above has the second, once it has the same price.
    if (time.ours === posted?.price && posted && posted.seconds - (posted.seconds % 60) === time.second) time.second = posted.seconds;
    if (time.cell.textContent !== when(time.second)) time.cell.textContent = when(time.second);
  }
}
/** Shows what the guard says of one feed, until it is called for another. */
async function askGuard(base: string, quote: string, isAlone = false) {
  const what = `${base}/${quote}${isAlone ? " alone" : ""}`;
  if (what === asked) return;
  asked = what;
  const mine = ++turn;
  wake();
  table.hidden = true;
  if (quote !== "USD") return say("It has prices in dollars alone.");
  if (isAlone) return say("There's one source here, ours, and no guard: this network has no other oracle. On testnet it asks Reflector, RedStone and Chainlink.");
  say("Asking the guard");
  for (; mine === turn; await new Promise<void>((done) => (wake = done, setTimeout(done, GUARD_MS)))) {
    if (document.hidden) continue;
    let failed = "The guard's address didn't load. Trying again.";
    try {
      const found = await findGuard();
      failed = "Stellar isn't answering. Trying again.";
      const look = (await found?.look({ asset: base }))?.result;
      if (mine !== turn) return;
      if (!look) {
        table.hidden = true;
        say("There's no guard here yet.");
        continue;
      }
      const { price, note, rows } = read(look);
      say(note);
      times = [];
      table.querySelector("tbody")!.replaceChildren(...rows.map((row) => {
        const line = document.createElement("tr");
        const cell = () => line.appendChild(document.createElement("td"));
        const [name, cost, from, state] = [cell(), cell(), cell(), cell()];
        name.append(Object.assign(document.createElement("a"), { href: `${EXPLORER}/contract/${row.address}`, title: row.address, textContent: row.name }));
        cost.textContent = row.price === undefined ? "–" : dollars(row.price);
        if (row.seconds === undefined) from.textContent = "–";
        else times.push({ cell: from, second: row.seconds, ours: row.name === "Ours" ? row.price : undefined });
        state.textContent = row.note;
        return line;
      }));
      table.querySelector("tfoot th")!.textContent = `${base} price`;
      table.querySelector("tfoot td")!.textContent = price === undefined ? "None now" : dollars(price);
      table.hidden = !rows.length;
      heard = Date.now();
      ageGuard();
    } catch {
      if (mine !== turn) return;
      // The last answer would grow old unseen.
      table.hidden = true;
      say(failed);
    }
  }
}
setInterval(ageGuard, 100);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  ageGuard();
  wake();
});
// It needs Stellar alone, so it doesn't wait for the session.
void askGuard("BTC", "USD");

const flyby = await (async () => {
  for (;;) {
    try {
      return await openFlyby(GATEWAY, { background: true, expect: await ownContracts() });
    } catch (e) {
      $("fast-note").textContent = `${e instanceof NotTaken ? "Too many calls from your network" : "The session isn't answering"}. Trying again`;
      $("slow-note").textContent = "Its address comes from the session";
      await new Promise((done) => setTimeout(done, ASK_MS));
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
  // Only testnet has an explorer.
  if (isTestnet(flyby.status)) {
    const address = $<HTMLAnchorElement>("home");
    Object.assign(address, { href: `${EXPLORER}/contract/${home}`, textContent: short(home), title: home, hidden: false });
  }
  return oracle;
}

/** Draws one feed until the visitor picks another. */
function show(feed: (typeof feeds)[number]) {
  let run: Mark[] = [];
  let stair: Mark[] = [];
  let open = true;
  posted = undefined;
  $("fast").textContent = $("slow").textContent = "–";
  $("fast-note").textContent = "Waiting for a price";
  $("slow-note").textContent = "Asking the contract";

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
        const kept = await lately(flyby.client, address, at, SPAN_MS / 1000, 3).catch(() => []);
        const before = kept.map((p) => ({ at: now - (at - p.at), price: p.price }));
        run.unshift(...before.filter((p) => p.at < (run[0]?.at ?? Infinity)));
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
  async function ask() {
    while (open) {
      if (!document.hidden) {
        let failed = "The oracle's address didn't load. Trying again";
        try {
          const contract = quote === "USD" ? await findOracle() : undefined;
          failed = "Stellar isn't answering";
          const last = (await contract?.last_save({ asset: { tag: "Other", values: [base] } }))?.result;
          if (!open) return;
          if (last) {
            posted = { price: Number(last.price) / 1e8, seconds: Number(last.second) };
            const before = stair.at(-1);
            // The first step was there before this page: it starts when its price was new.
            const ago = before ? 0 : Math.min(SPAN_MS, Math.max(0, Date.now() - posted.seconds * 1000));
            if (before?.price !== posted.price) stair.push({ at: performance.now() - ago, price: posted.price });
          } else $("slow-note").textContent = "The oracle doesn't have this one";
        } catch {
          if (open && !posted) $("slow-note").textContent = failed;
        }
      }
      await new Promise((done) => setTimeout(done, ASK_MS));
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
      const lately = run.filter((m) => m.at > now - 1000).length;
      $("fast-note").textContent = old
        ? `Stopped. Posted ${new Date(old).toLocaleString()}`
        : now - last.at > QUIET_MS
        ? `Not posted for ${Math.round((now - last.at) / 1000)} seconds`
        : `Posted ${lately} ${lately === 1 ? "time" : "times"} in the last second`;
    }
    if (posted) {
      $("slow").textContent = dollars(posted.price);
      const age = Math.max(0, Math.round(Date.now() / 1000 - posted.seconds));
      $("slow-note").textContent = `From ${age} ${age === 1 ? "second" : "seconds"} ago`;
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
    $("span").textContent = `${dollars(tall)} from top to bottom`;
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
  button.onclick = () => {
    stop();
    for (const b of buttons) b.setAttribute("aria-pressed", String(b === button));
    $("run").removeAttribute("d");
    $("stair").removeAttribute("d");
    stop = show(feed);
  };
  return button;
});
$("feeds").append(...buttons);
buttons[0]?.click();
