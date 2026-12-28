// Both speeds of a price, side by side: the session's feed as it is posted, and the oracle's copy on Stellar.

import { engineAddress, NotTaken, openFlyby, readOptions } from "@flyby/sdk";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Client as Guard } from "@flyby/sdk/bindings/stellar/guard/index.js";
import { Client as Oracle } from "@flyby/sdk/bindings/stellar/oracle/index.js";
import { lately } from "../../apps/lately.ts";
import { ownContracts, short } from "./entries.ts";
import { reader } from "./guard.ts";
import { GATEWAY, isTestnet } from "./pulse.ts";

const SPAN_MS = 60_000;
const ASK_MS = 3000;
/** The others change every few minutes at most. */
const GUARD_MS = 15_000;
/** The least the picture is high, as a part of the price, so that a still market looks still. */
const LEAST = 0.0004;
/** A price not posted for this long has stopped. */
const QUIET_MS = 5000;

interface Mark { at: number; price: number }
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const dollars = (price: number) =>
  `$${price.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: price < 10 ? 5 : 2 })}`;

/** How long ago a Unix second was. */
const ago = (second: number) => {
  const seconds = Math.max(0, Math.round(Date.now() / 1000 - second));
  const [n, unit] = seconds < 100 ? [seconds, "second"] : seconds < 6000 ? [Math.round(seconds / 60), "minute"] : [Math.round(seconds / 3600), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
};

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
/** None on a network that has no other oracles, or before it is there. */
let guard: Guard | undefined;
/** Asks for the oracle's address until it is there. */
async function findOracle() {
  if (oracle) return oracle;
  const { home, guard: guardHome, worth } = (await (await fetch("/oracle.json")).json()) as { home: string; guard?: string; worth?: string };
  guard = guardHome ? new Guard({ contractId: guardHome, ...readOptions(network) }) : undefined;
  oracle = new Oracle({ contractId: home, ...readOptions(network) });
  // Only testnet has an explorer.
  if (isTestnet(flyby.status)) {
    const explorer = "https://testnet.steexp.com";
    const address = $<HTMLAnchorElement>("home");
    Object.assign(address, { href: `${explorer}/contract/${home}`, textContent: short(home), title: home, hidden: false });
    if (worth) {
      $("used").querySelector("a")!.href = `${explorer}/tx/${worth}`;
      $("used").hidden = false;
    }
  }
  return oracle;
}

/** Draws one feed until the visitor picks another. */
function show(feed: (typeof feeds)[number]) {
  let run: Mark[] = [];
  let stair: Mark[] = [];
  let posted: { price: number; seconds: number } | undefined;
  let open = true;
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

  const read = reader();
  async function askGuard() {
    $("guard-table").hidden = true;
    const say = (text: string) => ($("guard-note").textContent = text);
    if (quote !== "USD") return void say("It has prices in dollars alone.");
    say("Asking the guard");
    for (; open; await new Promise((done) => setTimeout(done, GUARD_MS))) {
      if (document.hidden) continue;
      try {
        await findOracle();
        if (!open) return;
        if (!guard) {
          return void say(isTestnet(flyby.status)
            ? "It isn't on Stellar yet."
            : "There's one source here, ours, and no guard: this network has no other oracle. On testnet it asks Reflector, RedStone and Chainlink.");
        }
        const { result } = await guard.look({ asset: base });
        if (!open) return;
        const { median, note, rows } = read(result);
        if (rows.every((row) => row.price === undefined)) say("None of its oracles has this one.");
        else say(median === undefined ? `${note} A contract that asks is told so, and gets no price.` : note);
        const table = $("guard-table");
        table.querySelector("tbody")!.replaceChildren(...rows.map((row) => {
          const line = document.createElement("tr");
          const name = document.createElement("td");
          if (isTestnet(flyby.status)) {
            name.append(Object.assign(document.createElement("a"), { href: `https://testnet.steexp.com/contract/${row.address}`, title: row.address, textContent: row.name }));
          } else name.textContent = row.name;
          const cells = [row.price === undefined ? "–" : dollars(row.price), row.seconds === undefined ? "–" : ago(row.seconds), row.note];
          line.append(name, ...cells.map((text) => Object.assign(document.createElement("td"), { textContent: text })));
          return line;
        }));
        table.querySelector("tfoot td")!.textContent = median === undefined ? "None now" : dollars(median);
        table.hidden = false;
      } catch {
        if (!open) return;
        // The last answer would grow old unseen.
        $("guard-table").hidden = true;
        say("Stellar isn't answering. Trying again.");
      }
    }
  }
  void askGuard();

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
