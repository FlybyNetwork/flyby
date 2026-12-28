import { engineAddress, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { countUp } from "../../arrival.ts";
import { $, buttons, guesses, whyNot } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { lately } from "../../lately.ts";
import { Told, xlm } from "../../money.ts";
import { startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { brief } from "../../who.ts";
import { add, amountIn, cover, type Ended, type House, LEAST, NONE, ours, outcome, type Pair, promise, size, standing, together, worth } from "./bet.ts";
import { ago, ledgerSeconds, readKept, roundsOf, rowsOf } from "./kept.ts";
import { Player, START } from "./player.ts";
import * as seat from "./seat.ts";
import { ANSWER_MS, CLOSED_MS, HOUSE_MS, type Pressed, ROUND_MS, seated } from "./seat.ts";
import { startSounds } from "./sounds.ts";

/** The price of a second is known once it is over, and a little later here. */
const KNOWN_MS = 1200;
const PAST = 6;
const SECONDS = ROUND_MS / 1000;

const play = startSounds($<HTMLButtonElement>("mute"));
const NOTHING: Awaited<ReturnType<Player["stakes"]>> = { pots: NONE, mine: NONE };
/** On the round that `market` has open. */
let stakes = NOTHING;
/** This player's, on the round that runs. */
let riding = NOTHING;
let owed: Awaited<ReturnType<Player["bets"]>> = [];
/** On every other round that isn't decided yet, also one that is over. */
let undecided = 0n;
let balance = 0n;
const inBets = () => stakes.mine[0] + stakes.mine[1] + undecided;
const toCollect = () => owed.reduce((sum, one) => sum + one.amount, 0n);

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "predict",
  name: "Up or down",
  names: false,
  arrival: async () => (await joined, me.arrival($("balance"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  keeps: "Your XLM and your bets are kept by this browser. Cash out before you clear its data.",
  stays: () => {
    const down = inBets();
    const all = balance + toCollect();
    return [all ? `${xlm(all)} XLM` : "", down ? `${xlm(down)} XLM in bets` : ""].filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
const me = new Player(flyby, contracts);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;
const feed = engineAddress(flyby.status.feeds[0]!.engine);

const guess = guesses();
let market: Awaited<ReturnType<Player["market"]>>;
/** Rounds that this page showed with a stake of theirs. */
const watched = new Set<bigint>();
/** Our computer's account, and what it has on the open round. */
let its: ReturnType<typeof engineAddress> | undefined;
let house: House | undefined;
/** When its program last gave a sign of life, on the session's clock. */
let heard = -Infinity;
const isNear = () => clock.now() - heard < HOUSE_MS;
/** Whether that was answered since they last came back to this page, and how often they did. */
let isAsked = false;
let returns = 0;
/** In milliseconds: how long this player's last bet took from the press until the session had it, and a Stellar ledger on average. */
let took: number | undefined;
let ledger: number | undefined;
/** Their last bet that landed, and what the page said of it. */
let placed: { round: bigint; text: string } | undefined;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
/** What whoever is signed in has was read once. */
let isLooked = false;
let isRead = false;
let price: bigint | undefined;
/** Recent prices and their time on the session in milliseconds, to draw. */
let trace: [at: number, price: number][] = [];

const dollars = (p: bigint) =>
  (Number(p) / 1e8).toLocaleString("en", { style: "currency", currency: "USD" });
/** The clock makes the rounds: which one takes stakes, and the milliseconds until it runs. */
const open = () => Math.floor(clock.now() / ROUND_MS);
const left = () => (market ? ROUND_MS - (clock.now() % ROUND_MS) : 0);
/** A round goes by the time at which it starts to run. */
const named = (round: number | bigint) => new Date((Number(round) + 1) * ROUND_MS).toLocaleTimeString("en-GB");
const span = (round: number) => `${named(round)} to ${named(round + 1)}`;

/** One of these is on its way out as the next one comes in from the right. */
let scene = 0;
let reach = 0;
const isStill = matchMedia("(prefers-reduced-motion: reduce)");
const ticks = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `M${((from + i) / SECONDS) * 100} 49.2v1.6`).join("");

/** The running round's price against its start price, which is the middle. The round before is left of it. */
function chart() {
  requestAnimationFrame(chart);
  const from = open() * ROUND_MS, now = clock.now(), last = trace.at(-1);
  const [gone, ahead, area, line] = document.querySelectorAll(".chart path");
  const head = document.querySelector<HTMLElement>(".head")!;
  const second = Math.floor((now - from) / 1000);
  gone!.setAttribute("d", ticks(0, second));
  ahead!.setAttribute("d", ticks(second, SECONDS));
  // The session knows the start price a second late. Until then the first price seen has to do.
  const start = Number((Number(market?.open) === open() && market?.start) || trace.find(([at]) => at >= from)?.[1] || last?.[1]);
  head.hidden = !last;
  if (!last) return;
  const wasAt = head.style.top;
  if (scene !== from) reach = 0;
  // At least 0.01% each way, so that a still price looks still.
  const most = 1.2 * trace.reduce((most, [at, p]) => (at < from ? most : Math.max(most, Math.abs(p - start))), start / 10_000);
  reach = reach ? reach + (most - reach) / 8 : most;
  const place = (at: number, p: number) => [((at - from) / ROUND_MS) * 100, 50 - ((p - start) / reach) * 50] as const;
  const path = [...trace, [now, last[1]] as const].map(([at, p]) => place(at, p).join(" ")).join("L");
  const [x, y] = place(now, last[1]);
  line!.setAttribute("d", `M${path}`);
  area!.setAttribute("d", `M${place(trace[0]![0], start)[0]} 50L${path}L${x} 50Z`);
  head.firstElementChild!.textContent = signed(last[1] - start);
  Object.assign(head.style, { left: `${x}%`, top: `${y}%` });
  head.classList.toggle("late", x > 60);
  head.classList.toggle("below", y > 50);
  if (scene && scene !== from && !isStill.matches) {
    const box = document.querySelector<HTMLElement>(".chart")!;
    const translate = `${box.clientWidth}px ${((parseFloat(wasAt) - 50) / 100) * box.clientHeight}px`;
    for (const one of [box.querySelector("svg")!, head]) one.animate([{ translate }, {}], { duration: 600, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  }
  scene = from;
}
const signed = (moved: number) => `${moved < 0 ? "−" : "+"}${dollars(BigInt(Math.round(Math.abs(moved))))}`;

const both = ([up, down]: Pair) => [up && `${xlm(up)} on up`, down && `${xlm(down)} on down`].filter(Boolean).join(" and ");

/** What the bet that is typed would get if it went on this side, or what one that is there gets, as things stand. */
function offer(isUp: boolean, { pots, mine }: typeof stakes, isKnown: boolean, house?: House) {
  const has = mine[isUp ? 0 : 1];
  if (has) return mine[isUp ? 1 : 0] ? together(isUp, mine, pots) : standing(isUp, has, pots);
  let bet: bigint;
  try {
    bet = amountIn($<HTMLInputElement>("amount").value);
  } catch (e) {
    return whyNot(e).replace(/\.$/, "");
  }
  if (bet < LEAST) return "Bet at least 0.1 XLM";
  if (ready && bet > balance) return `You have ${xlm(balance)} XLM`;
  if (!isKnown) return "Checking what this pays";
  return promise(isUp, bet, pots, house, mine);
}

/** The side they pressed for a round that had closed by then. It takes one more press, as what it gets may differ. */
let carried: boolean | undefined;

/** What the contract refuses, in words. */
const REFUSED = {
  Closed: "Bets on that round have closed, so nothing was taken. Press again to bet on the next one.",
  BadAmount: "The round can't take that amount, so nothing was taken. Try a smaller one.",
  NotOver: "That round isn't over yet. Try again in a few seconds.",
};

const { on, say, draw } = buttons(() => [
  ...(balance + toCollect() >= TOKEN ? ["out"] : []),
  ...(market && left() > CLOSED_MS ? ["stakeup", "stakedown"] : []),
  ...(owed.length ? ["claim"] : []),
], () => {
  $("balance").hidden = !signIn.who;
  if (isLooked) countUp($("has"), balance + toCollect(), TOKEN, xlm);
  $("price").textContent = price === undefined ? "–" : dollars(price);

  const isNow = !!market && open() === Number(market.open), { pots, mine } = isNow ? riding : NOTHING;
  const down = mine[0] + mine[1], start = isNow ? market!.start : null;
  const ends = start && price !== undefined ? (price === start ? down : worth(pots, mine, price > start)) : down;
  document.querySelector("main")!.dataset.side = down ? both(mine) : "";
  document.querySelector("main")!.dataset.how = ends > down ? "won" : ends < down ? "lost" : "";
  $("running").textContent = !market ? (isRead ? "No rounds right now. Bets on unfinished rounds go back. This page keeps looking" : "") : !start ? "Waiting for the start price"
    : down ? `You bet ${both(mine)}. As it stands you ${ends ? `get ${xlm(ends)} back` : "lose it"}` : `This round started at ${dollars(start)}`;

  const closes = Math.ceil((left() - CLOSED_MS) / 1000);
  $("left").textContent = !market ? "–" : String(closes > 0 ? closes : Math.ceil(left() / 1000));
  $("next").textContent = closes > 0 || !market ? "seconds until bets close" : "seconds until bets open";
  // Once a round is closed the buttons are for the next, which has no bets yet. A bet of theirs stays in sight.
  const isShut = closes <= 0, isShown = isNow && (!isShut || stakes.mine[0] + stakes.mine[1] > 0n);
  const taking = isShown ? stakes : NOTHING, helper = house && (isShown ? house : { ...house, stake: NONE });
  // It has to be there, and to have time for an answer. Once this round is closed, it has that for the next.
  const canAnswer = isShut || left() > CLOSED_MS + ANSWER_MS, covering = canAnswer && isNear() ? helper : undefined;
  const isKnown = !canAnswer || (isNear() ? !!helper : isAsked);
  const most = Number(taking.pots[0] > taking.pots[1] ? taking.pots[0] : taking.pots[1]) || 1;
  for (const [i, side] of ["up", "down"].entries()) {
    $(side).textContent = xlm(taking.pots[i]!);
    $(`its${side}`).textContent = ours(taking.pots[i]!, helper?.stake[i] ?? 0n);
    const isCarried = carried === !i;
    $(`if${side}`).textContent = !market ? "" : isShut && isShown && !taking.mine[i] ? "Bets have closed" : `${isCarried && !isShut ? "Press to confirm: " : ""}${offer(!i, taking, isKnown, covering)}`;
    $(`stake${side}`).classList.toggle("carried", isCarried);
    $(`stake${side}`).classList.toggle("mine", taking.mine[i]! > 0n);
    $(`stake${side}`).style.setProperty("--pot", String(Number(taking.pots[i]) / most));
    $(`stake${side}`).style.setProperty("--met", String(Number(taking.pots[1 - i]) / most));
  }
  const due = toCollect(), covers = covering ? cover(covering) : 0n;
  const isOut = !!signIn.who && isLooked && balance + due < TOKEN && !inBets();
  $("tip").textContent = isOut ? `You have no test XLM. Your next bet gets you ${START}.`
    : !market ? "Press Up or Down to bet on the next round."
    : isShut ? `The next round to bet on is ${span(open() + 1)}.`
    : !(taking.pots[0] + taking.pots[1]) && covers >= LEAST ? `No bets on ${span(open())} yet. Our bot covers up to ${xlm(covers)} XLM.`
    : `Press Up or Down to bet on ${span(open())}.`;
  $("claim").hidden = !due || !isStuck;
  $("claim").textContent = `Collect ${xlm(due)} XLM`;
  $("out").hidden = balance + due < TOKEN;
}, REFUSED);

/** A round's time, with its day if that was not today. */
const whenever = (round: bigint) => {
  const at = new Date((Number(round) + 1) * ROUND_MS);
  return at.toDateString() === new Date().toDateString() ? named(round) : `${at.toLocaleDateString("en", { day: "numeric", month: "long" })}, ${named(round)}`;
};

/** Rounds of a contract that this one replaced may have had another length, so their number gives no time. */
const timeOf = ({ app, round }: Ended) => (app === contracts.app ? whenever(round) : undefined);

/** Says how bets ended, all that nobody was told of yet at once. It stays, with what follows it, until the player's next bet. */
function tell() {
  const { news } = me;
  // It waits for somebody to read it.
  if (!news.length || document.hidden) return;
  const isAway = news.some(({ round }) => !watched.has(round));
  me.told(news);
  const { gained, how, text } = outcome(news, timeOf, isAway);
  $("ended").append(Object.assign(document.createElement("p"), { textContent: text, className: how }));
  if (isAway) return;
  play(gained > 0n ? "won" : gained < 0n ? "lost" : "back");
  // Large, at the end of the line that decided it, for as long as the new one is far from there.
  $("result").textContent = gained ? `${size(gained).replace(/^\d/, `${gained > 0n ? "+" : "−"}$&`)} XLM` : "Returned";
  $("result").className = how;
  $("result").animate([{ opacity: 1 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], ROUND_MS / 2);
}

/** Does this now, again after so long, and at once when they come back to the page. Not while it is hidden. */
function whileSeen(ms: number, does: () => Promise<void>) {
  let isBusy = false;
  const go = () => {
    if (isBusy || document.hidden) return;
    isBusy = true;
    void does().finally(() => { isBusy = false; });
  };
  setInterval(go, ms);
  document.addEventListener("visibilitychange", go);
  go();
}

/** Follows our computer's program, which may start later than this page, or stop. Only an answer says that it isn't there. */
async function followHouse() {
  while (!document.hidden) {
    const from = returns;
    try {
      const answer = await fetch("/house.json", { cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!answer.ok && answer.status !== 404) throw new Error(`/house.json gave ${answer.status}`);
      // Some servers give a page for what they don't have.
      const { app, bot, at }: { app?: string; bot?: string; at?: number } = answer.ok ? await answer.json().catch((e) => { if (e instanceof SyntaxError) return {}; throw e; }) : {};
      // Asked before the page rested, it says nothing of now.
      if (from !== returns) continue;
      isAsked = true;
      if (app !== contracts.app || !bot || !at) return;
      const isNew = !its;
      [its, heard] = [engineAddress(bot), at];
      if (isNew) await again();
      return;
    } catch (e) {
      console.warn("Could not look for our bot:", e);
      isAsked = false;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
}

async function read() {
  const { mark } = guess, whose = signIn.who, likely = BigInt(open());
  const around = (round: bigint) => Promise.all([me.stakes(round), me.stakes(round - 1n), past(round), its && me.house(round, its)]);
  // The clock mostly knows the open round already, so its bets needn't wait for the market's answer.
  const [now, soon, held, approved, bets] = await Promise.all([
    me.market(), around(likely), ...(signIn.who ? [me.balance(), me.approved(), me.bets()] as const : [0n, false, []] as const),
  ]);
  const [found, runs, before, covering] = !now ? [] : now.open === likely ? soon : await around(now.open);
  return { mark, whose, now, held, approved, bets, found, runs, before, covering };
}

function show({ mark, whose, now, held, approved, bets, found, runs, before, covering }: Awaited<ReturnType<typeof read>>) {
  if (guess.isOld(mark)) return;
  [market, balance, owed, ready] = [now, held, bets.filter(({ amount }) => amount), approved && held >= TOKEN];
  isRead = true;
  isLooked ||= !!signIn.who && whose === signIn.who;
  // Once the market went home, all of them come back.
  [stakes, riding] = [found ?? NOTHING, runs ?? NOTHING];
  undecided = now ? bets.reduce((sum, { app, round, over, staked }) => (over || (round === now.open && toBase58(app) === contracts.app) ? sum : sum + staked), 0n) : 0n;
  house = covering;
  if (placed && !bets.some(({ round, over }) => round === placed!.round && !over)) {
    if ($("notice").textContent === placed.text) say("");
    placed = undefined;
  }
  if (now) for (const [round, { mine }] of [[now.open, stakes], [now.open - 1n, riding]] as const) if (mine[0] + mine[1]) watched.add(round);
  if (signIn.who) tell();
  if (before) $("past").replaceChildren(...before);
  draw();
  void collect();
}

let isCollecting = false;
/** What was won did not come by itself, so there is a button for it. */
let isStuck = false;
async function collect() {
  if (isCollecting || isStuck || !owed.length) return;
  isCollecting = true;
  const due = owed, had = balance, hope = had + toCollect();
  [balance, owed] = [hope, []];
  try {
    await guess.until(async () => { for (const one of due) await me.claim(one); }, () => { if (balance === hope) [balance, owed] = [had, due]; }, again);
  } catch (e) {
    console.warn("Could not collect:", e);
    isStuck = true;
  } finally {
    isCollecting = false;
  }
}

/** The rows of rounds that are over, which do not change. */
const over = new Map<bigint, HTMLElement>();
/** What a round without bets did, from the seconds in which it would have started and ended. */
async function quiet(round: bigint) {
  const from = (Number(round) + 1) * ROUND_MS;
  const [start, end] = (await Promise.all([from, from + ROUND_MS].map((ms) => lately(flyby.client, feed, ms + 1000, 1)))).map(([one]) => one && BigInt(Math.round(one.price * 1e8)));
  return start && end ? { outcome: end > start ? 0n : end < start ? 1n : 2n, start, end } : undefined;
}
async function rowOf(round: bigint) {
  // Before its last second is over there is no telling.
  if (over.has(round) || clock.now() < (Number(round) + 2) * ROUND_MS + KNOWN_MS) return;
  // Before the result, which comes with their end: a round with bets and without a result is not over for the contract.
  const { pots } = await me.stakes(round), closed = await me.result(round);
  const result = closed ?? (pots[0] + pots[1] ? undefined : await quiet(round));
  if (!result) return;
  const row = document.createElement("li");
  row.className = `${["up", "down", ""][Number(result.outcome)]}${closed ? "" : " quiet"}`;
  row.textContent = closed?.outcome === 2n ? "Returned" : signed(Number(result.end - result.start));
  row.title = `${named(round)}: ${result.start && result.end ? `${dollars(result.start)} to ${dollars(result.end)}` : "returned"}${closed ? "" : ", no bets"}`;
  over.set(round, row);
}
async function past(open: bigint) {
  const rounds = Array.from({ length: PAST }, (_, i) => open - 2n - BigInt(i)).filter((round) => round >= 0n);
  await Promise.all(rounds.map(rowOf));
  for (const round of over.keys()) if (round < rounds.at(-1)!) over.delete(round);
  return rounds.flatMap((round) => over.get(round) ?? []);
}

on("out", "Cashing out", async () => {
  const who = await signIn.need();
  await payable(flyby.status.network, who, flyby.status.tokens[0]!.stellar, say);
  say(`Cashing out to ${brief(who.address)}`);
  const left = await me.collect();
  const stays = left ? `${xlm(left)} XLM couldn't be collected and is still here. Cash out again to send it too.` : "";
  if (left) isStuck = true;
  // Shown before the balance goes, and also if it cannot go.
  await again();
  if (left && balance < TOKEN) return `Nothing was sent. ${stays}`;
  const going = await cashOut(me, flyby, again);
  return `${going} ${stays}`.trim();
});
const stands = (round: bigint) => !!market && seat.stands(round, clock.now());
/** Leaves it to one more press. Gives what to say of it. */
function carry(round: bigint, up: boolean) {
  carried = up;
  return seat.carry(named(round), up);
}

/** A side was pressed by somebody who may not be able to stake yet, and that gets them what they need. */
const sit = (pressed: Pressed) => seated(signIn, pressed, () => ready, again, async () => {
  if (inBets() && balance + toCollect() < TOKEN) throw new Told("Your XLM is in bets. Bet again once they're decided.");
  say("Getting your test money");
  await signIn.moneyAgain(say);
  await again();
});

for (const up of [true, false]) {
  on(up ? "stakeup" : "stakedown", "", async () => {
    const amount = amountIn($<HTMLInputElement>("amount").value), round = BigInt(open());
    if (!(await sit({ up, round: String(round), amount: $<HTMLInputElement>("amount").value }))) return "";
    if (!stands(round)) return carry(round, up);
    carried = undefined;
    if (amount > balance) throw new Told(`You have ${xlm(balance)} XLM. Bet less. Or cash out, and your next bet starts with ${START} new test XLM.`);
    // Shown at once if it can go through, and put back if the session refuses.
    const was = { balance, stakes };
    const hope = { pots: add(stakes.pots, up, amount), mine: add(stakes.mine, up, amount) };
    if (amount >= LEAST && amount <= balance && round === market?.open) {
      [balance, stakes] = [balance - amount, hope];
      play(up ? "up" : "down");
      draw();
    }
    for (const one of [...$("ended").children].slice(0, -1)) one.remove();
    const from = performance.now();
    // The next bet needn't wait for the answer to this one.
    let isIn = false;
    guess.until(async () => {
      await me.stake(round, up, amount);
      isIn = true;
      took = performance.now() - from;
      showPace();
      placed = { round, text: `${xlm(amount)} XLM is on ${up ? "up" : "down"} for ${named(round)}. ${pace("You were", took)}` };
      say(placed.text);
    }, () => { if (stakes === hope) ({ balance, stakes } = was); }, again).catch((e) => {
      if (isIn) return console.warn("Could not read the market:", e);
      say(whyNot(e, REFUSED));
      draw();
    });
    return "";
  });
}
on("claim", "Collecting", async () => {
  isStuck = false;
  await collect();
  if (isStuck) throw new Told("That didn't go through. It's still yours, so try again in a moment.");
  return "";
});

let looks = 0;
/** The line of this round from before this page listened. */
async function before(at: number) {
  const look = ++looks;
  const kept = await lately(flyby.client, feed, at, SECONDS);
  if (look !== looks) return;
  trace = [...kept.filter((p) => p.at < trace[0]![0]).map((p): typeof trace[number] => [p.at, p.price * 1e8]), ...trace];
}

const { again } = flyby.watch({
  contracts: [engineAddress(contracts.app), feed],
  read,
  show,
  take: (events) => {
    let ours = false;
    for (const e of events) {
      const quote = PriceEvent.decode(e);
      if (!quote) ours = true;
      else {
        clock.heard(quote.fields.at);
        price = quote.fields.price;
        const at = Number(quote.fields.at / 1_000_000n);
        // After a rest of the page, too, the line is read again.
        if (at - (trace.at(-1)?.[0] ?? 0) > 5000) {
          trace = [];
          before(at).catch((e) => console.warn("Could not read the prices before:", e));
        }
        if (at - (trace.at(-1)?.[0] ?? 0) >= 50) trace = [...trace.filter(([t]) => t > at - 2 * ROUND_MS), [at, Number(price)]];
      }
    }
    return ours;
  },
});

let known = 0;
let asked = 0;
setInterval(() => {
  draw();
  // Nothing on the session says that a round started, and its first price comes a second later.
  const now = Math.floor(clock.now() / ROUND_MS) + Math.floor((clock.now() - KNOWN_MS) / ROUND_MS);
  // A feed that was silent then has its first price later.
  const late = market?.start === null && performance.now() - asked > KNOWN_MS;
  if (now === known && !late) return;
  known = now;
  asked = performance.now();
  again().catch((e) => console.warn("Could not read the market:", e));
}, 100);
signIn.onChange(() => void again());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  returns++;
  // What it knows of our computer is as old as the page's rest.
  if (!isNear()) [house, isAsked] = [undefined, false];
  draw();
  again().catch((e) => console.warn("Could not read the market:", e));
});

/** How long a bet took beside a Stellar ledger, both as measured. */
function pace(who: string, took?: number) {
  const ledgers = ledger === undefined ? "" : `A Stellar ledger takes ${(ledger / 1000).toFixed(1)} seconds.`;
  return `${took === undefined ? "" : `${who} in after ${Math.round(took)} ms. `}${ledgers}`.trim();
}
function showPace() {
  $("pace").textContent = pace("Your last bet was", took);
}
ledgerSeconds(flyby.status.network).then((seconds) => { ledger = seconds && seconds * 1000; showPace(); }, (e) => console.warn("Could not time Stellar's ledgers:", e));

/** Reads what Stellar has of the market. It asks Stellar and not the session, which may rest. */
let commit: Awaited<ReturnType<typeof readKept>>["commit"];
let last = -1n;
async function followKept() {
  const page = (kind: string, id: string) => (flyby.status.network.passphrase.startsWith("Test") ? `https://testnet.steexp.com/${kind}/${id}` : "");
  const link = (text: string, href: string) => (href ? Object.assign(document.createElement("a"), { href, target: "_blank", textContent: text }) : text);
  try {
    const now = await readKept(flyby, contracts.home), played = now.market?.played ?? 0n;
    // Without word of the commit, the one known may still be the newest.
    commit = now.commit ?? (played === last ? commit : undefined);
    last = played;
    $("kept").hidden = !now.market;
    if (now.market) {
      rowsOf(now.market).forEach((text, i) => ($("kept").querySelectorAll("dd")[i]!.textContent = text));
      $("rounds").replaceChildren(...roundsOf(now.market, whenever).map((text) => Object.assign(document.createElement("li"), { textContent: text })));
    }
    $("saved").replaceChildren(...(now.market
      ? commit ? [link("Saved", page("tx", commit.tx)), ` ${ago(Date.now() - commit.at.getTime())}`] : ["Saved"]
      : ["Nothing is saved yet. That comes seconds after a round with bets."]));
  } catch (e) {
    console.warn("Could not read Stellar:", e);
    if (last < 0n) $("saved").textContent = "Stellar isn't answering. This page asks again.";
  }
}
whileSeen(20_000, followKept);
whileSeen(15_000, followHouse);
// The tool wants an account to ask for, also for a read. This one is all zeros, and nobody's.
$("ask").textContent = `stellar contract invoke --network testnet --source-account GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF --id ${contracts.home} -- market`;
$("notice").textContent = "";
draw();
chart();

/** Goes on with what was pressed before the page started over for whoever signed in, if its round still takes stakes. */
const pressed = signIn.wanted();
if (pressed !== undefined) {
  const { up, round, amount }: Pressed = JSON.parse(pressed);
  // They may be watching their first money come, or close that.
  const isIn = await signIn.need().then(again).then(() => true, () => false);
  // After the wait, in which it could be changed.
  $<HTMLInputElement>("amount").value = amount;
  if (isIn && ready && stands(BigInt(round))) $(up ? "stakeup" : "stakedown").click();
  else say(isIn && ready ? carry(BigInt(round), up) : "You're logged in. Press Up or Down to bet.");
}
