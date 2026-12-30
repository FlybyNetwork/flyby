import { engineAddress, openFlyby, TOKEN } from "@flyby/sdk";
import { able, toNotice, whyNot } from "../../buttons.ts";
import { GATEWAY } from "../../gateway.ts";
import { keysFor } from "../../lent.ts";
import { FIRST, Loan, Trip } from "./trip.ts";

const $ = (id: string) => document.getElementById(id)!;
const say = (text: string) => { $("notice").textContent = text; };
const NO_SESSION = "Can't reach the session. Start it, then reload the page.";

const contracts = await (await fetch("/app.json")).json();
// Only the session that `deploy.ts` made this page for, whatever answers at the gateway's address.
const flyby = await openFlyby(GATEWAY, { expect: contracts }).catch((e) => void console.warn(e));

/** The contract has one offer with one seller: a throwaway account of the browser that makes it. */
const { owner, player } = await Promise.resolve(contracts.home).then(keysFor).catch((e) => {
  say(whyNot(e));
  throw e;
});
const trip = flyby ? new Trip(flyby, contracts, owner, player) : new Loan(contracts, owner);

/** One button at a time. `next` are the ones that make sense once this one is done, or else Stellar says that. */
function on(id: string, doing: string, work: () => Promise<unknown>, next?: string[]) {
  $(id).addEventListener("click", async () => {
    if ($(id).ariaDisabled === "true") return;
    clearTimeout(again);
    enable([]);
    say(doing);
    try {
      const said = (await work()) as string | undefined ?? "";
      if (!next) return await show(said);
      say(said);
      enable(next);
      comeBack();
    } catch (e) {
      await show(whyNot(e));
    }
  });
}
function enable(ids: string[]) {
  for (const b of document.querySelectorAll("button")) able(b, ids.includes(b.id));
}

const isValid = (p: { sell_price: number | bigint; buy_price: number | bigint }) => Number(p.sell_price) > 0 && Number(p.buy_price) > 0;
/** What 1 XLM costs. After a commit without a valid price, nobody trades. */
const price = (p: { sell_price: number | bigint; buy_price: number | bigint } | null) =>
  !p ? "–" : isValid(p) ? `$${(Number(p.buy_price) / Number(p.sell_price)).toFixed(3)}` : "No valid price: trades have stopped";
const showHere = async (on: Trip) => { $("here").textContent = price(await on.here()); };
const away = ["raise", "move", "commit", "buy", "home"];

/** When to ask for what the visitor needs. */
let asksAt = trip instanceof Trip ? 0 : Infinity;
/** If it fails, again in 30 seconds and not sooner, as the faucet counts who asks. */
const prepare = (trip: Trip) => trip.prepare().then(() => { asksAt = Infinity; }, (e) => {
  asksAt = performance.now() + 30_000;
  throw e;
});

let again: ReturnType<typeof setTimeout> | undefined;
/** Looks again after `wait`, or once it's time to ask, but leaves time to read what the page says. */
function comeBack(wait = Infinity) {
  wait = Math.max(Math.min(wait, asksAt - performance.now()), 5000);
  clearTimeout(again);
  if (wait < Infinity) again = setTimeout(start, wait);
}
const show = async (said?: string) => comeBack(await look(said));

/** Asks Stellar where the prices are, and has the buttons for that. `said` is what the last press came to. Gives how long to wait if it has to ask again. */
async function look(said = ""): Promise<number | undefined> {
  const [offer, now] = await Promise.all([trip.there(), trip.loan()]).catch((e) => void console.warn(e)) ?? [];
  if (!offer || !now) {
    say(said || (flyby ? "Stellar doesn't answer. Trying again." : NO_SESSION));
    return 30_000;
  }
  $("there").textContent = price(offer);
  if (!trip.isMine(offer)) {
    say(said || `Another browser made this offer, so only that one can change its price.${flyby ? "" : ` ${NO_SESSION}`}`);
    return void enable(flyby && isValid(offer) ? ["buy"] : []);
  }
  for (const [id, isNeeded] of [["back", now.late], ["price", !now.away && !isValid(offer)]] as const) {
    if (!isNeeded && $(id) === document.activeElement) toNotice();
    $(id).hidden = !isNeeded;
  }
  if (!now.away) {
    if (trip instanceof Trip) trip.delegation = undefined;
    $("here").textContent = "–";
    if (!flyby) return void say(NO_SESSION);
    const what = isValid(offer) ? "Lend its prices to change them fast. Nobody can buy under $0.200, whatever the session says." : "It has no valid price, so nobody can buy until you set one.";
    say(said || `An offer of XLM on Stellar. ${what}`);
    return void enable(isValid(offer) ? ["over", "buy"] : ["price"]);
  }
  if (now.late) {
    say(said || "The session didn't give the prices back in time. You can take them back as they last reached Stellar.");
    return void enable(["back"]);
  }
  if (now.asked) {
    say(`Stellar has asked for the prices. If the session doesn't give them back, a button here does it in about ${Math.ceil(now.wait / 60)} min.`);
    return 5000;
  }
  // Another tab may have lent them again since.
  if (trip instanceof Trip && (trip.delegation === now.delegation || await trip.resume().catch(() => false))) {
    say(said);
    await showHere(trip).catch(console.warn);
    return void enable(away);
  }
  say(said || `The prices are lent, and ${flyby ? "this session doesn't have them" : "the session doesn't answer"}. Bring them home, which takes about an hour if the session doesn't give them back.`);
  enable(flyby ? ["over", "home"] : ["home"]);
}

async function start() {
  enable([]);
  // A timer may go off a little early.
  if (!(trip instanceof Trip) || performance.now() < asksAt - 1000) return show();
  if (asksAt) say("Getting the offer ready again");
  await show(await prepare(trip).then(() => "", whyNot));
}

on("home", "Coming home", () => trip.bringHome());
on("back", "Taking the prices back", () => trip.takeBack());

if (trip instanceof Trip) {
  trip.flyby.follow({ contracts: [engineAddress(contracts.app)], take() {} });
  const raise = async (by: bigint) => {
    const now = await trip.here();
    if (!now) throw new Error("The prices are not on the session");
    await trip.change({ ...now, buy_price: now.buy_price + by });
    await showHere(trip);
  };
  $("price").textContent = `Set ${price(FIRST)}`;
  on("price", "Setting the price", () => trip.setPrice());
  on("over", "Lending the prices. Stellar takes about 10 seconds.", async () => {
    await prepare(trip);
    await trip.lend();
    await showHere(trip);
  }, away);
  on("raise", "", () => raise(1n), away);
  on("move", "", async () => {
    const start = performance.now();
    for (let i = 0; i < 20; i++) await raise(i % 2 ? 1n : -1n);
    return `20 moves in ${((performance.now() - start) / 1000).toFixed(1)} seconds`;
  }, away);
  on("buy", "Buying XLM on Stellar for 1 TESTUSD. The first time takes about half a minute.", async () => {
    await prepare(trip);
    const comes = Number(await trip.buy(TOKEN)) / Number(TOKEN);
    return `Bought ${comes.toFixed(2)} XLM for 1 TESTUSD, at the price on Stellar.`;
  });
  on("commit", "Committing to Stellar", async () => {
    await trip.commit();
    $("there").textContent = price(await trip.there());
  }, away);
}

say("Getting the offer ready on Stellar, which takes about 20 seconds the first time");
// A new visitor sees the price before their account is made.
trip.there().then((offer) => { if ($("there").textContent === "–") $("there").textContent = price(offer); }, () => {});
await start();
