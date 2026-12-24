import { engineAddress, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { Player } from "./player.ts";

/** As in contract/src/lib.rs: a round's length, and how long before its end staking stops. */
const ROUND_MS = 30_000;
const CLOSED_MS = 4_000;
/** The contract starts a timer again once a turn is this late. */
const GIVEN_UP_MS = 60_000;
const PAST = 6;

const { flyby, contracts } = await join();
const me = new Player(flyby, contracts);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;

let market: Awaited<ReturnType<Player["market"]>>;
let stakes: Awaited<ReturnType<Player["stakes"]>> = { pots: [0n, 0n], mine: [0n, 0n] };
/** Whether this player has been set up, with money left or not. */
let here = false;
let owed: Awaited<ReturnType<Player["owed"]>> = [];
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
let price: bigint | undefined;
/** Recent prices and their time on the session in milliseconds, to draw. */
let trace: [at: number, price: number][] = [];

const dollars = (p: bigint) =>
  (Number(p) / 1e8).toLocaleString("en", { style: "currency", currency: "USD" });
/** Milliseconds until the open round's turn. */
const left = () => (market ? ROUND_MS - (clock.now() - Number(market.turned / 1_000_000n)) : 0);

/** The running round's price against its start price, which is the middle of the chart. */
function chart() {
  const [area, line] = document.querySelectorAll(".chart path");
  const head = document.querySelector<HTMLElement>(".head")!;
  const start = Number(market?.start ?? 0);
  const from = market ? Number(market.turned / 1_000_000n) : 0;
  const points = start ? trace.filter(([at]) => at >= from) : [];
  // At least 0.01% each way, so that a still price looks still.
  const reach = 1.2 * points.reduce((most, [, p]) => Math.max(most, Math.abs(p - start)), start / 10_000);
  const drawn = points.map(([at, p]) => [Math.min(100, (at - from) / ROUND_MS * 100), 50 - (p - start) / reach * 50] as const);
  const path = drawn.map((point) => point.join(" ")).join("L");
  const last = drawn.at(-1);
  head.hidden = !last;
  line!.setAttribute("d", last ? `M${path}` : "");
  area!.setAttribute("d", last ? `M${drawn[0]![0]} 50L${path}L${last[0]} 50Z` : "");
  if (!last) return;
  const moved = points.at(-1)![1] - start;
  head.textContent = `${moved < 0 ? "−" : moved > 0 ? "+" : ""}${dollars(BigInt(Math.abs(moved)))}`;
  head.style.left = `${last[0]}%`;
  head.style.top = `${last[1]}%`;
  head.classList.toggle("late", last[0] > 60);
}

const { on, draw } = buttons(() => [
  ...(ready ? [] : ["start"]),
  ...(balance >= TOKEN ? ["out"] : []),
  ...(ready && left() > CLOSED_MS ? ["stakeup", "stakedown"] : []),
  ...(owed.length ? ["claim"] : []),
], () => {
  chart();
  $("balance").textContent = xlm(balance);
  $("price").textContent = price === undefined ? "–" : dollars(price);
  $("running").textContent = !market
    ? "The market is not on the session."
    : market.start === null ? "" : `Round ${market.open - 1n} started at ${dollars(market.start)}.`;
  const closes = Math.ceil((left() - CLOSED_MS) / 1000);
  $("next").textContent = !market ? "" : `Round ${market.open}: ${closes > 0 ? `stake within ${closes} s` : "staking is closed"}`;
  const [up, down] = stakes.pots;
  $("up").textContent = xlm(up);
  $("down").textContent = xlm(down);
  const [mineUp, mineDown] = stakes.mine;
  const mine = [mineUp && `${xlm(mineUp)} on up`, mineDown && `${xlm(mineDown)} on down`].filter(Boolean);
  $("mine").textContent = mine.length ? `You have ${mine.join(" and ")}.` : "";
});

async function read() {
  const [now, held, approved, due] = await Promise.all([me.market(), me.balance(), me.approved(), me.owed()]);
  const [found, before] = now ? await Promise.all([me.stakes(now.open), past(now.open)]) : [];
  return { now, held, approved, due, found, before };
}

function show({ now, held, approved, due, found, before }: Awaited<ReturnType<typeof read>>) {
  [market, balance, owed, ready] = [now, held, due, approved && held >= TOKEN];
  here = approved;
  if (found) stakes = found;
  if (before) $("past").replaceChildren(...before);
  draw();
}

async function past(open: bigint) {
  const rounds = Array.from({ length: PAST }, (_, i) => open - 2n - BigInt(i)).filter((round) => round >= 0n);
  const closed = await Promise.all(rounds.map((round) => me.result(round)));
  return rounds.flatMap((round, i) => {
    const result = closed[i];
    if (!result) return [];
    const row = document.createElement("li");
    row.className = ["up", "down", ""][Number(result.outcome)]!;
    row.textContent = result.outcome === 2n
      ? `Round ${round}: stakes given back`
      : `Round ${round}: ${result.outcome === 0n ? "up" : "down"}, ${dollars(result.start)} to ${dollars(result.end)}`;
    return [row];
  });
}

on("start", "Asking for test money. Stellar takes about 10 seconds.", async () => {
  await me.start(() => {}, () => {});
  await again();
});
on("out", "Cashing out", async () => {
  const amount = await me.cashOut(me.account);
  await again();
  return `${xlm(amount)} XLM is on its way to ${me.account.slice(0, 4)}…${me.account.slice(-4)} on Stellar.`;
});
for (const up of [true, false]) {
  on(up ? "stakeup" : "stakedown", "", async () => {
    await me.stake(market!.open, up, typed($<HTMLInputElement>("amount").value));
    await again();
  });
}
on("claim", "Collecting", async () => {
  const won = owed.reduce((sum, { amount }) => sum + amount, 0n);
  for (const { round } of owed) await me.claim(round);
  await again();
  return `You collected ${xlm(won)} XLM.`;
});

const { again } = flyby.watch({
  contracts: [engineAddress(contracts.app), engineAddress(flyby.status.feeds[0]!.engine)],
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
        if (at - (trace.at(-1)?.[0] ?? 0) >= 50) trace = [...trace.filter(([t]) => t > at - 2 * ROUND_MS), [at, Number(price)]];
      }
    }
    return ours;
  },
});

setInterval(draw, 100);
setInterval(() => {
  if (here && market && left() < -GIVEN_UP_MS) me.wake().catch((e) => console.warn("Could not wake the market:", e));
}, 5000);
$("notice").textContent = "";
draw();
