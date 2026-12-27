import { engineAddress, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons, guesses } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { join } from "../../join.ts";
import { lately } from "../../lately.ts";
import { typed, xlm } from "../../money.ts";
import { startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { brief } from "../../who.ts";
import { due as pays, LEAST, Player, START } from "./player.ts";
import { type Pressed, seated } from "./seat.ts";
import { startSounds } from "./sounds.ts";

/** As in contract/src/lib.rs: a round's length, and how long before it runs staking stops. */
const ROUND_MS = 30_000;
const CLOSED_MS = 4_000;
/** The price of a second is known once it is over, and a little later here. */
const KNOWN_MS = 1200;
const PAST = 6;

const play = startSounds($<HTMLButtonElement>("mute"));
const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "predict",
  name: "Up or down",
  line: `You get ${START} test XLM to play with.`,
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const down = [...stakes.mine, ...riding.mine].reduce((sum, one) => sum + one, 0n);
    const all = balance + toCollect();
    return [all ? `${xlm(all)} XLM` : "", down ? `${xlm(down)} XLM in stakes` : ""].filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
const me = new Player(flyby, contracts);
const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;

const guess = guesses();
let market: Awaited<ReturnType<Player["market"]>>;
const NOTHING: Awaited<ReturnType<Player["stakes"]>> = { pots: [0n, 0n], mine: [0n, 0n] };
/** On the round that `market` has open. */
let stakes = NOTHING;
/** This player's, on the round that runs. */
let riding = NOTHING;
/** Rounds with a stake of theirs whose end they were not told of, and the newest whose end they were. */
let awaited: { round: bigint; mine: typeof riding.mine }[] = [];
let toldOf = -1n;
let owed: Awaited<ReturnType<Player["owed"]>> = [];
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;
/** What whoever is signed in has was read once. */
let isLooked = false;
/** The test XLM to begin with, on their way. */
let coming: Promise<void> | undefined;
const deposit = () => (coming ??= me.start(() => {}, () => {}).finally(() => { coming = undefined; }));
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

/** The running round's price against its start price, which is the middle of the chart. */
function chart() {
  const [area, line] = document.querySelectorAll(".chart path");
  const head = document.querySelector<HTMLElement>(".head")!;
  const start = Number(market?.start ?? 0);
  const from = Number(market?.open ?? 0) * ROUND_MS;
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

/** How this player's stake on the running round would end now. */
function standing() {
  const { mine: [up, down], pots } = riding;
  if (!market?.start || price === undefined || open() !== Number(market.open) || (!up && !down)) return "";
  if (!pots[0] || !pots[1]) return " Nobody is on the other side, so you get your stake back.";
  if (up && down) return ` You have ${xlm(up)} XLM on up and ${xlm(down)} on down.`;
  const ahead = price === market.start ? "level" : price > market.start === !!up ? "winning" : "losing";
  return ` Your ${xlm(up || down)} XLM on ${up ? "up" : "down"} is ${ahead}.`;
}

const strong = (text: string) => Object.assign(document.createElement("strong"), { textContent: text });
const toCollect = () => owed.reduce((sum, one) => sum + one.amount, 0n);

const { on, say, draw } = buttons(() => [
  ...(balance + toCollect() >= TOKEN ? ["out"] : []),
  ...(market && left() > CLOSED_MS ? ["stakeup", "stakedown"] : []),
  ...(owed.length ? ["claim"] : []),
], () => {
  chart();
  const [before, sum, after] = !signIn.who
    ? [`Log in to play. You get ${START} test XLM, worth nothing.`]
    : !isLooked ? ["Looking up what you have."]
    : coming && !ready ? [`Your ${START} test XLM are on their way.`] : ["You have ", xlm(balance), " test XLM."];
  if ($("balance").textContent !== [before, sum, after].join("")) $("balance").replaceChildren(before!, ...(sum ? [strong(sum), after!] : []));
  $("price").textContent = price === undefined ? "–" : dollars(price);
  $("running").textContent = !market
    ? "The market is not on the session."
    : market.start === null ? "" : `The ${named(market.open - 1n)} round started at ${dollars(market.start)}.${standing()}`;
  const closes = Math.ceil((left() - CLOSED_MS) / 1000);
  $("next").textContent = !market ? "" : closes > 0 ? `Stake on ${named(open())}: ${closes}\u00a0s left` : `${named(open())}: staking is closed`;
  const { pots, mine: own } = market && open() === Number(market.open) ? stakes : NOTHING;
  const [up, down] = pots;
  $("up").textContent = xlm(up);
  $("down").textContent = xlm(down);
  const [mineUp, mineDown] = own;
  const mine = [mineUp && `${xlm(mineUp)} on up`, mineDown && `${xlm(mineDown)} on down`].filter(Boolean);
  const empty = mine.length && (!up || !down);
  $("mine").textContent = mine.length ? `You have ${mine.join(" and ")}.${empty ? ` Nobody is on ${up ? "down" : "up"} yet. If it stays so, you get your stake back.` : ""}` : "";
  const due = toCollect();
  // It keeps its place, or a second press would land on another button.
  $("claim").style.visibility = due ? "" : "hidden";
  $("claim").textContent = due ? `Collect ${xlm(due)} XLM` : "Collect";
});

/** How a round ended for this player, who `gained` that much or lost it. */
function tell(round: bigint, gained: bigint) {
  play(gained > 0n ? "won" : gained < 0n ? "lost" : "back");
  say(gained > 0n
    ? `You won ${xlm(gained)} XLM on ${named(round)}.`
    : gained < 0n ? `You lost ${xlm(-gained)} XLM on ${named(round)}.` : `${named(round)} gave your stake back.`);
}

async function read() {
  const { mark } = guess, whose = signIn.who;
  const [now, held, approved, due] = await Promise.all([
    me.market(), ...(signIn.who ? [me.balance(), me.approved(), me.owed()] as const : [0n, false, []] as const),
  ]);
  const [found, runs, before] = now ? await Promise.all([me.stakes(now.open), me.stakes(now.open - 1n), past(now.open)]) : [];
  const ended = await Promise.all(awaited.map(async (one) => ({ one, result: await me.result(one.round) })));
  return { mark, whose, now, held, approved, due, found, runs, before, ended };
}

function show({ mark, whose, now, held, approved, due, found, runs, before, ended }: Awaited<ReturnType<typeof read>>) {
  if (guess.isOld(mark)) return;
  [market, balance, owed, ready] = [now, held, [...due], approved && held >= TOKEN];
  isLooked ||= !!signIn.who && whose === signIn.who;
  if (found) stakes = found;
  if (runs) riding = runs;
  for (const { one, result } of ended) {
    if (!result) continue;
    awaited = awaited.filter((other) => other !== one);
    if (one.round > toldOf) toldOf = one.round;
    tell(one.round, pays(result, one.mine) - one.mine[0] - one.mine[1]);
  }
  const runsNow = now ? now.open - 1n : -1n;
  if (riding.mine[0] + riding.mine[1] > 0n && runsNow > toldOf && !awaited.some(({ round }) => round === runsNow)) awaited.push({ round: runsNow, mine: riding.mine });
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
      ? `${named(round)}: stakes given back`
      : `${named(round)}: ${result.outcome === 0n ? "up" : "down"}, ${dollars(result.start)} to ${dollars(result.end)}`;
    return [row];
  });
}

on("out", "Cashing out", async () => {
  const who = await signIn.need();
  await payable(flyby.status.network, who, flyby.status.tokens[0]!.stellar, say);
  say(`Cashing out to ${brief(who.address)}`);
  const told = toldOf;
  const left = await me.collect();
  const stays = left ? `${xlm(left)} XLM could not be collected and is still here. Cash out again to take it along.` : "";
  // Shown before the balance goes, and also if it cannot go.
  await again();
  if (left && balance < TOKEN) return `Nothing was sent. ${stays}`;
  const going = await cashOut(me, flyby, again);
  if (stays) return `${going} ${stays}`;
  return toldOf !== told ? "" : going;
});
const add = ([up, down]: readonly [bigint, bigint], isUp: boolean, amount: bigint) =>
  isUp ? [up + amount, down] as const : [up, down + amount] as const;
const stands = (round: bigint) => round === BigInt(open()) && left() > CLOSED_MS;
const isLate = (round: bigint) => `You are in. Staking on ${named(round)} has closed, so nothing was staked. Press again for the next round.`;

/** A side was pressed by somebody who cannot stake yet, and that gets them what they need. */
let isSeating = false;
async function money() {
  await deposit();
  await again();
}
async function sit(pressed: Pressed) {
  isSeating = true;
  try {
    return await seated(signIn, pressed, () => ready, again, () => {
      say("Getting your test money. Stellar takes about 10 seconds.");
      return money();
    });
  } finally {
    isSeating = false;
  }
}

for (const up of [true, false]) {
  on(up ? "stakeup" : "stakedown", "", async () => {
    const amount = typed($<HTMLInputElement>("amount").value), round = BigInt(open());
    if (!(await sit({ up, round: String(round), amount: $<HTMLInputElement>("amount").value }))) return "";
    if (!stands(round)) return isLate(round);
    // Shown at once if it can go through, and put back if the session refuses.
    const was = { balance, stakes }, told = toldOf;
    const hope = { pots: add(stakes.pots, up, amount), mine: add(stakes.mine, up, amount) };
    if (amount >= LEAST && amount <= balance && round === market?.open) {
      [balance, stakes] = [balance - amount, hope];
      play(up ? "up" : "down");
      draw();
    }
    await guess.until(() => me.stake(round, up, amount), () => { if (stakes === hope) ({ balance, stakes } = was); }, again);
    // How a round ended says more.
    return toldOf === told ? `${xlm(amount)} XLM is on ${up ? "up" : "down"} for ${named(round)}.` : "";
  });
}
on("claim", "Collecting", async () => {
  const due = owed, had = balance, told = toldOf;
  const hope = balance += due.reduce((sum, one) => sum + one.amount, 0n);
  owed = [];
  play("collected");
  draw();
  await guess.until(async () => { for (const one of due) await me.claim(one); }, () => { if (balance === hope) [balance, owed] = [had, due]; }, again);
  return toldOf === told ? `${xlm(due.reduce((sum, one) => sum + one.amount, 0n))} XLM is in your balance.` : "";
});

const feed = engineAddress(flyby.status.feeds[0]!.engine);
let looks = 0;
/** The line of this round from before this page listened. */
async function before(at: number) {
  const look = ++looks;
  const kept = await lately(flyby.client, feed, at, ROUND_MS / 1000, 2);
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
signIn.onChange(() => {
  // A stake that waits for the sign-in gets the money itself.
  if (!isSeating) again().then(() => (ready ? undefined : money())).catch(console.warn);
});
$("notice").textContent = "";
draw();

/** Goes on with what was pressed before the page started over for whoever signed in, if its round still takes stakes. */
const pressed = signIn.wanted();
if (pressed !== undefined) {
  const { up, round, amount }: Pressed = JSON.parse(pressed);
  $<HTMLInputElement>("amount").value = amount;
  await again().catch(console.warn);
  if (ready && stands(BigInt(round))) $(up ? "stakeup" : "stakedown").click();
  else say(ready ? isLate(BigInt(round)) : "You are in. Press Up or Down to stake.");
}
