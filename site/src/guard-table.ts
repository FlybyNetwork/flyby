// The price guard's part of the prices page: what each oracle says, and the price that comes out.

import { NETWORKS, readOptions } from "@flyby/sdk";
import { Client as Guard } from "@flyby/sdk/bindings/stellar/guard/index.js";
import { dollars, read, when } from "./guard.ts";
import { soon } from "./pulse.ts";

/** The others change every few minutes at most. */
const GUARD_MS = 15_000;
export const EXPLORER = "https://testnet.steexp.com";
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

/** Our price on Stellar, of the feed that is shown, with the guard's 14 decimals: as a fraction it would be rounded. */
let posted: { price: bigint; seconds: number } | undefined;
export const tell = (last: typeof posted) => void (posted = last);

/** Only testnet has one, as other networks have no other oracles. */
let guard: { home: string; client: Guard } | undefined;
/** Asks for the guard's address each time, as a new one takes its place when an oracle moves. */
async function findGuard() {
  const answer = soon(fetch("/oracle.json", { cache: "no-store" }).then((r) => r.json() as Promise<{ guard?: string; worth?: string }>));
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
let times: { cell: HTMLElement; second: number; ours?: bigint }[] = [];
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
export async function askGuard(base: string, quote: string, isAlone = false) {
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
      const answer = found && (await soon(found.look({ asset: base })));
      // Stellar did answer: one of the oracles may have used up the call's budget.
      failed = "The guard's call failed, so a contract that asks gets no price. Trying again.";
      const look = answer?.result;
      if (mine !== turn) return;
      if (!look) {
        table.hidden = true;
        say("There's no guard here yet.");
        continue;
      }
      const { price, note, rows } = read(look);
      say(note);
      times = [];
      table.querySelector("tbody")!.replaceChildren(...rows.map((row, i) => {
        const line = document.createElement("tr");
        const cell = () => line.appendChild(document.createElement("td"));
        const [name, cost, from, state] = [cell(), cell(), cell(), cell()];
        name.append(Object.assign(document.createElement("a"), { href: `${EXPLORER}/contract/${row.address}`, title: row.address, textContent: row.name }));
        cost.textContent = row.price === undefined ? "–" : dollars(row.price);
        if (row.seconds === undefined) from.textContent = "–";
        else times.push({ cell: from, second: row.seconds, ours: row.name === "Ours" ? look.answers[i]!.last.price : undefined });
        state.textContent = row.note;
        return line;
      }));
      table.querySelector("caption")!.textContent = `${base}/USD`;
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
