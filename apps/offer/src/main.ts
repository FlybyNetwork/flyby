import { engineAddress, openFlyby } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { able, whyNot } from "../../buttons.ts";
import { Trip } from "./trip.ts";

const $ = (id: string) => document.getElementById(id)!;
const say = (text: string) => { $("notice").textContent = text; };

const contracts = await (await fetch("/app.json")).json();
// Only the session that `deploy.ts` made this page for, whatever answers at the gateway's address.
const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787", { expect: contracts })
  .catch((e) => {
    say("Can't reach the session. Start it, then reload the page.");
    throw e;
  });

/** The contract has one offer with one seller: a throwaway account of the browser that makes it. */
const KEPT = `offer-test-keys ${contracts.home}`;
const kept: { seller: string; player: number[] } = JSON.parse(localStorage.getItem(KEPT) ?? "null")
  ?? { seller: Keypair.random().secret(), player: [...crypto.getRandomValues(new Uint8Array(32))] };
localStorage.setItem(KEPT, JSON.stringify(kept));
const trip = new Trip(flyby, contracts, Keypair.fromSecret(kept.seller), Uint8Array.from(kept.player));
flyby.follow({ contracts: [engineAddress(contracts.app)], take() {} });

/** One button at a time. `next` are the ones that make sense once this one is done. */
function on(id: string, doing: string, work: () => Promise<unknown>, next: string[]) {
  $(id).addEventListener("click", async () => {
    if ($(id).ariaDisabled === "true") return;
    const before = [...document.querySelectorAll('[aria-disabled="false"]')].map((b) => b.id);
    enable([]);
    say(doing);
    try {
      say((await work()) as string | undefined ?? "");
      enable(next);
    } catch (e) {
      say(whyNot(e));
      // They may be home by now, also if another tab or the session brought them there.
      const isHome = id !== "over" && !(await trip.isAway().catch(() => true));
      if (isHome) landed();
      enable(isHome ? ["over"] : before);
    }
  });
}
function enable(ids: string[]) {
  for (const b of document.querySelectorAll("button")) able(b, ids.includes(b.id));
}

/** What 1 XLM costs. After a commit without a valid one, nobody trades. */
const price = (p: { sell_price: number | bigint; buy_price: number | bigint } | null) =>
  !p ? "–" : Number(p.sell_price) && Number(p.buy_price) ? `$${(Number(p.buy_price) / Number(p.sell_price)).toFixed(3)}` : "No valid price: trades have stopped";
const showHere = async () => { $("here").textContent = price(await trip.here()); };
const showThere = async () => { $("there").textContent = price(await trip.there()); };
function landed() {
  trip.delegation = undefined;
  $("here").textContent = "–";
  void showThere().catch(console.warn);
}
const away = ["raise", "move", "commit", "home"];

const raise = async (by: bigint) => {
  const now = await trip.here();
  if (!now) throw new Error("The prices are not on the session");
  await trip.change({ ...now, buy_price: now.buy_price + by });
  await showHere();
};
on("over", "Lending the prices. Stellar takes about 10 seconds.", async () => {
  await trip.lend();
  await showHere();
}, away);
on("raise", "", () => raise(1n), away);
on("move", "", async () => {
  const start = performance.now();
  for (let i = 0; i < 20; i++) await raise(i % 2 ? 1n : -1n);
  return `20 moves in ${((performance.now() - start) / 1000).toFixed(1)} seconds`;
}, away);
on("commit", "Committing to Stellar", async () => {
  await trip.commit();
  await showThere();
}, away);
on("home", "Coming home", async () => {
  await trip.bringHome();
  landed();
}, ["over"]);

say("Getting the offer ready on Stellar");
try {
  const mine = await trip.prepare();
  await showThere();
  if (!mine) say("Another browser made this offer, so only that one can change its price.");
  else if (await trip.resume()) {
    await showHere();
    say("");
    enable(away);
  } else {
    say("An offer of XLM on Stellar. Lend its prices to change them fast. Nobody can buy under $0.200, whatever the session says.");
    enable(["over"]);
  }
} catch (e) {
  say(whyNot(e));
}
