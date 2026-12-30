import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { engineAddress, NotTaken, refusal } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import type { ContractAddress } from "@thruputchain/client";
import { countUp, SHORT } from "../../arrival.ts";
import { $, choices, guesses, whyNot as plainly } from "../../buttons.ts";
import { sessionClock } from "../../clock.ts";
import { crowdedOut } from "../../closing.ts";
import { join } from "../../join.ts";
import { startMoney } from "../../panel.ts";
import { startSignIn } from "../../signin.ts";
import { unanswered } from "../../why.ts";
import { startWheel } from "./draw.ts";
import { askingAgain, isShort, waiting } from "./gift.ts";
import { layTable } from "./grid.ts";
import { type Latest, startLook } from "./look.ts";
import { Player, whyNot } from "./player.ts";
import { roundNow, seated, takes, tappedBefore, TRAVEL_MS } from "./seat.ts";
import { startSounds } from "./sounds.ts";
import { atTable, BETS_MS, broughtBy, called, CHIPS, closes, DOLLAR, dollars, due, FIRM_MS, inUnits, type Laid, LEAST, most, roundAt, spoken, SPOTS, taken, toneOf, total } from "./table.ts";
import { ballAt, clicks, LANDS_MS, type Run, runTo, wheelAt } from "./wheel.ts";

/** Stellar closes a ledger about every five seconds. A ball that runs for longer than this is said to wait for one. */
const SLOW_MS = 12_000;
/** The ball is taken off the wheel so long after it was thrown: shortly before the next one. */
const LIFTED_MS = 17_000;
/** But it rests at least this long. */
const RESTS_MS = 3000;
const { PriceEvent } = flyby_engine.v0_1;

interface Round extends Laid {
  isThrown: boolean;
  /** Those of this player's bets that have no answer yet. */
  asked: readonly bigint[];
  run?: Run;
  /** The ball was seen to rest, or it did before this page came. */
  isTold: boolean;
}
const nothing = Array<bigint>(SPOTS).fill(0n);
const fresh = (): Round => ({ all: nothing, mine: nothing, computers: nothing, asked: nothing, isThrown: false, isTold: false });

/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "roulette",
  name: "Roulette",
  names: false,
  arrival: async () => {
    const { player } = await joined;
    return {
      beside: document.querySelector<HTMLElement>(".money")!,
      amount: 1000,
      text: (amount) => `$${amount.toLocaleString("en")}`,
      isHere: async () => !!purse?.coming() || (await player.funds()).held >= LEAST,
      bring: async (at) => {
        at(0, SHORT);
        await gift.ready();
        at(1, SHORT);
      },
    };
  },
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  keeps: "Your dollars and your bets are kept by this browser. Withdraw before you clear its data.",
  stays: () => atStake(uncollected + collecting).join(", ").replace(/, ([^,]*)$/, " and $1") || undefined,
});
const play = startSounds($<HTMLButtonElement>("mute"));
const clock = sessionClock();
const guess = guesses();
/** The one that runs and the one before it, once they were read. */
const rounds = new Map<number, Round>();
const isStill = matchMedia("(prefers-reduced-motion: reduce)");
let me: Player | undefined;
let again = async () => {};
let purse: ReturnType<typeof startMoney> | undefined;
let look: ReturnType<typeof startLook> | undefined;
let table: Awaited<ReturnType<Player["table"]>>;
/** Undefined until it is read for the first time. */
let money: bigint | undefined;
/** Rounds that this player saw end. */
const told = new Set<number>();
/** The rounds bet on from this page. */
const played = new Set<number>();
/** The last ball that this player had chips on, to be told while the next bets are open. */
let last: { round: number; number: number; brought: string; isWon: boolean } | undefined;
let chip = 1;
let isUndoing = false;
/** What the row of numbers shows: a table, without its newest number while that ball runs. */
let shown: Latest | undefined;
let shownFrom = 0;
/** The players that the operator's own computers are, once their list is there. */
let computers: ContractAddress[] = [];

let noticeTimer = 0;
function say(text: string, link?: { href: string; text: string }) {
  $("notice").textContent = text;
  if (link) $("notice").append(" ", Object.assign(document.createElement("a"), { href: link.href, textContent: link.text, target: "_blank", rel: "noopener" }));
  clearTimeout(noticeTimer);
  if (text) noticeTimer = window.setTimeout(() => $("notice").replaceChildren(), Math.max(4000, text.length * 80) * (link ? 3 : 1));
}
function put(element: Element, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

/** What is theirs and not in their balance. */
function atStake(won = uncollected) {
  const stuck = (me?.stuck ?? []).filter(({ round }) => !rounds.get(round)?.isTold);
  const running = [...rounds].filter(([of, { isTold }]) => !isTold && !stuck.some(({ round }) => round === of));
  const down = total([...running.flatMap(([, { mine }]) => mine), ...stuck.map(({ staked }) => staked)]);
  return [won ? `${dollars(won)} to collect` : "", down ? `${dollars(down)} in bets` : ""].filter(Boolean);
}

/** What a round's chips came to. */
const brought = (staked: bigint, won: bigint) =>
  won > staked ? `You won ${dollars(won - staked)}` : won === staked ? `You got your ${dollars(won)} back` : `You lost ${dollars(staked - won)}${won ? ` of ${dollars(staked)}` : ""}`;
const inLine = (text: string) => text[0]!.toLowerCase() + text.slice(1);

const gift = askingAgain(async () => (me ?? (await joined).player).ready(), () => {
  say("Your account is ready. Tap the table to bet.");
  again().catch(console.warn);
});

/** When a round's ball rests, as far as is known. */
const rests = (round: number) => closes(round) + (rounds.get(round)?.run?.lands ?? LANDS_MS);

const pickChip = choices($("chips"), CHIPS, chip, (one) => `$${one < 1 ? one.toFixed(2) : one}`, (one) => { chip = one; });
const showBets = layTable($("grid"), (spot) => void bet(spot));

const [state, detail] = $("state").children as unknown as [HTMLElement, HTMLElement];
const [label, big, small] = $("hub").children as unknown as [HTMLElement, HTMLElement, HTMLElement];
const signed = (amount: bigint) => `${amount < 0n ? "−" : amount > 0n ? "+" : ""}${dollars(amount < 0n ? -amount : amount)}`;

function draw() {
  const now = clock.now();
  const { round, isOpen, left } = roundAt(now);
  const seen = rounds.get(round) ?? fresh();
  const number = seen.run?.number;
  // Whether a chip was in time is for the table to say, so nothing is won with it before.
  const waits = isOpen ? 0n : total(seen.asked);
  const mine = waits ? taken(seen.mine, seen.asked) : seen.mine;
  const staked = total(mine);
  const hasLanded = !isOpen && number !== undefined && now >= rests(round);
  const won = hasLanded ? due(mine, number) : 0n;

  $("hub").className = hasLanded ? toneOf(number) : isOpen ? "open" : "";
  put(label, isOpen ? "Bets close in" : hasLanded ? "" : "No more bets");
  put(big, isOpen ? String(Math.ceil(left / 1000)) : hasLanded ? String(number) : "");
  put(small, hasLanded ? toneOf(number) : "");

  const isClosed = !!me && money !== undefined && !table;
  $("grid").classList.toggle("shut", !isOpen || isClosed);
  document.body.classList.toggle("spins", !isOpen);
  $("whose").hidden = !total(seen.computers);
  const before = isOpen && last?.round === round - 1 ? last : undefined;
  const ran = isOpen ? rounds.get(round - 1) : undefined;
  /** The ball of the round before still runs, as it waits for Stellar's next ledger. */
  const isRunning = !!ran?.isThrown && now < (ran.run ? rests(round - 1) : Infinity);
  const riding = isRunning ? total(ran.mine) : 0n;
  const slow = isRunning && !ran.run && now - closes(round - 1) > SLOW_MS;
  $("state").classList.toggle("won", before ? before.isWon : won > staked && !waits);
  $("state").classList.toggle("told", !!before || (hasLanded && !!staked && !waits));
  const [head, more] = isClosed
    ? ["The table is closed", "It opens here by itself once it is back."]
    : isOpen
    ? staked
      ? [`${dollars(staked)} on the table`, isRunning ? "The ball before is still running." : before ? `Last ball ${inLine(called(before.number))}: ${inLine(before.brought)}.` : "Add more, or wait for the ball."]
      : gift.waits
      ? waiting(gift.waits, money !== undefined && money >= LEAST)
      : isRunning
      ? [slow ? "Waiting for Stellar" : "The ball is still running", slow ? `Its next ledger is late. ${riding ? `${dollars(riding)} is on this ball.` : "Bets are open."}` : riding ? `${dollars(riding)} of yours is on it. Bets are open.` : "Bets are open for the next one."]
      : before
      ? [called(before.number), `${before.brought}. Bets are open again.`]
      : ["Tap the table to bet", "Undo works until the last 3 seconds."]
    : waits
    ? [hasLanded ? called(number) : "No more bets", `Still asking whether your ${dollars(waits)} was in time.`]
    : hasLanded
    ? [called(number), staked ? `${brought(staked, won)}.` : "The next round is about to open."]
    : ["No more bets", staked ? `Stellar's next ledger decides on your ${dollars(staked)}.` : rounds.has(round) && !seen.isThrown ? "Nobody bet, so there is no ball this time." : "Watch the ball, then join the next round."];
  put(state, head);
  put(detail, more);
  follow(isOpen, left);

  showBets(seen, seen.asked, hasLanded ? number : undefined);
  put($("mine"), dollars(staked + waits));
  put($("all"), dollars(total(seen.all)));
  const net = me?.last?.net;
  put($("result"), net === undefined ? "–" : signed(net));
  $("result").className = net && net > 0n ? "up" : "";
  put($("people"), atTable(seen, computers.length > 0));
  drawUndo(round, isOpen && left > FIRM_MS + TRAVEL_MS, total(seen.asked) > 0n);
  document.querySelector<HTMLElement>(".money")!.hidden = !signIn.who;
  $("cash").hidden = !signIn.who || !purse;
  // A chip can be down before the dollars it is paid with are here.
  if (money !== undefined) countUp($("balance"), money > 0n ? money : 0n, DOLLAR, dollars);

  // The session knows the number before the ball shows it.
  const from = table && now < rests(table.round) ? 1 : 0;
  const latest = table?.numbers.slice(from) ?? [];
  if (table && shown?.numbers.slice(shownFrom).join() !== latest.join()) {
    const before = [...$("numbers").children];
    const at = before.findIndex((li) => li.contains(document.activeElement));
    [shown, shownFrom] = [table, from];
    $("numbers").replaceChildren(...latest.map((number, i) => {
      const li = Object.assign(document.createElement("li"), { className: toneOf(number) });
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: String(number), ariaLabel: `${called(number)}: look at its round`, tabIndex: i ? -1 : 0 });
      button.onclick = () => void look?.number(from + i, shown!);
      li.append(button);
      return li;
    }));
    // The keyboard stays on the number it was on, which moves by one when a ball rests. The page stays where it is being read.
    if (at >= 0) toNumber(at + (latest.length > before.length ? 1 : 0), true);
  }
}

function drawUndo(round: number, isInTime: boolean, isAsked: boolean) {
  const button = $<HTMLButtonElement>("undo");
  const one = isInTime ? me?.chips.last(round) : undefined;
  if (!one && document.activeElement === button) $("grid").querySelector<HTMLElement>("[tabindex='0']")?.focus({ preventScroll: true });
  button.hidden = !one;
  // Not `disabled`, which would take the keyboard's place away for the blink that a call takes.
  button.ariaDisabled = String(isUndoing || isAsked);
  if (one) button.ariaLabel = `Undo: take ${dollars(one.amount)} back from ${spoken(one.spot)}`;
}

$("undo").onclick = async () => {
  const { round, left } = roundAt(clock.now());
  const one = me?.chips.last(round);
  if (!me || !one || left <= FIRM_MS || isUndoing || total(rounds.get(round)?.asked ?? [])) return;
  isUndoing = true;
  say("");
  draw();
  try {
    await guess.until(() => me!.undo(round), () => {}, again);
    play("chip");
  } catch (e) {
    console.warn(e);
    play("refused");
    const sum = dollars(one.amount);
    say(isShort(e) ? `Your account needs a free top-up first, so your ${sum} stays down. Getting it now.`
      : e instanceof Error && e.message.includes("Closed") ? `In the last 3 seconds all chips stay down. Yours is ${sum}.`
      : crowdedOut(e) ? `Too many calls from your network just now, so your ${sum} stays down. Wait a few seconds, then press Undo again.`
      : refusal(e) || e instanceof NotTaken ? `The table didn't give your ${sum} back, so it stays down.` : unanswered(e, "No answer to that. What is down shows on the table."));
    if (isShort(e)) gift.ready().catch(console.warn);
  } finally {
    isUndoing = false;
    draw();
  }
};

/** Keeps the time, and the running ball, in sight of someone who scrolled down the table or reads about a number. */
function follow(isOpen: boolean, left: number) {
  const [bar, wheel, count, grid] = [$("state"), $("wheel"), big, $("grid")].map((one) => one.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect, DOMRect];
  // Beside the wheel it covers nothing.
  const top = bar.left < wheel.right ? bar.bottom : 0;
  $("state").classList.toggle("stuck", bar.top <= 0 && scrollY > 0);
  put($("left").lastElementChild!, String(Math.ceil(left / 1000)));
  $("left").hidden = !isOpen || !(count.top < bar.bottom || look?.covers(count));
  const isBeside = !look?.isOpen && grid.bottom > top + 100;
  $("wheel").style.setProperty("--down", `${isOpen || !isBeside ? 0 : Math.max(0, Math.round(top + 8 - wheel.top))}px`);
}

/** One stop for the keyboard, like the table. Only the first row of them is in sight. */
function toNumber(to: number, preventScroll = false) {
  const all = [...$("numbers").querySelectorAll("button")];
  const seen = all.filter((one) => one.getBoundingClientRect().top === all[0]!.getBoundingClientRect().top);
  const next = seen[Math.max(0, Math.min(to, seen.length - 1))];
  all.forEach((one) => (one.tabIndex = one === next ? 0 : -1));
  next?.focus({ preventScroll });
}
$("numbers").addEventListener("keydown", (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  toNumber([...$("numbers").querySelectorAll("button")].indexOf(e.target as HTMLButtonElement) + step);
});
$("stellar").onclick = () => void look?.stellar();

const paint = startWheel($("disc").querySelector("canvas")!);
let heard = 0;
requestAnimationFrame(function frame() {
  const now = clock.now();
  const { round, isOpen, left } = roundAt(now);
  const thrown = isOpen ? round - 1 : round;
  const t = now - closes(thrown);
  const seen = rounds.get(thrown);
  const run = seen?.run;
  const isThere = run ? !isStill.matches || t >= run.lands : !!seen?.isThrown && !isStill.matches;
  const fade = (from: number, to: number) => Math.min(1, Math.max(0, (t - from) / (to - from)));
  const isRunning = !!seen?.isThrown && !run;
  const lifted = Math.max(LIFTED_MS, (run?.lands ?? 0) + RESTS_MS);
  const comes = isStill.matches && run ? fade(run.lands, run.lands + 200) : fade(0, 200);
  paint({
    turned: isStill.matches ? 0 : wheelAt(now),
    ball: isThere ? ballAt(t, run) : undefined,
    shown: comes * (1 - (isRunning ? 0 : fade(lifted, lifted + 400))),
    left: isOpen ? left / BETS_MS : undefined,
    won: run?.number,
    glow: run ? fade(run.lands, run.lands + 250) * (1 - fade(run.lands + 2500, run.lands + 3500)) : 0,
  });
  if (run && isThere && !isStill.matches) {
    const count = clicks(t, run, now);
    // A page that was away hears nothing of what it missed.
    if (count > heard && t < run.lands + 100) play("tick", { loud: count >= 1000 ? 1 : 0.35 });
    heard = count;
  }
  requestAnimationFrame(frame);
});

/** The ball of a round rests: tells this player what it brought. */
function land(round: number, seen: Round) {
  seen.isTold = true;
  const late = clock.now() - rests(round);
  const { staked, back: won, net } = broughtBy(seen.mine, seen.run!.number);
  if (!told.has(round) && !counted.includes(round)) uncollected += won;
  // Of an older round `settle` tells, and of one with a chip or an Undo that has no answer yet.
  if (late > 1500 || !staked || total(seen.asked) || isUndoing || told.has(round)) return;
  play(won > staked ? "won" : won ? "back" : "lost", { times: Number(won) / Number(staked) });
  told.add(round);
  me!.ended(round, net);
  const { number } = seen.run!;
  last = { round, number, brought: brought(staked, won), isWon: won > staked };
  if (!table) say(`${called(number)}: ${inLine(last.brought)}.`);
}

let settling: Promise<void> | undefined;
/** What the rounds that are over brought, as long as the table still has it. */
let uncollected = 0n;
/** What is being collected right now: the page shows it as theirs already, and the session has it in no balance yet. */
let collecting = 0n;
/** Whose winnings are in that by the latest read. */
let counted: number[] = [];
/** Collects what the rounds that are over brought, one time at a time. */
const settle = () => (settling ??= settles().finally(() => (settling = undefined)));
async function settles() {
  if (!me) return;
  try {
    const now = clock.now();
    let last = roundAt(now).round;
    while (now < rests(last)) last--;
    let [away, back, lost] = [0n, 0n, 0n];
    const all = await me.owed(last, now);
    uncollected = total(all.map(({ amount }) => amount));
    counted = all.map(({ round }) => round);
    for (const one of all) {
      const { amount, round, staked, net } = one;
      me.ended(round, net, true);
      const comes = (sum: bigint) => {
        if (money !== undefined) money += sum;
        uncollected -= sum;
      };
      comes(amount);
      try {
        collecting = amount;
        await guess.until(() => me!.collect(one).finally(() => (collecting = 0n)), () => comes(-amount), again);
      } catch (e) {
        // The next round tries again, and the other rounds do not wait for it.
        console.warn("Could not collect:", e);
        continue;
      }
      const isNews = !told.has(round);
      told.add(round);
      if (one.isVoid) back += amount;
      else if (isNews && amount) away += amount;
      else if (isNews && played.has(round)) lost += staked;
    }
    if (lost) say(`${dollars(lost)} of yours lost on an earlier ball.`);
    if (away) say(`${dollars(away)} from an earlier round is in your balance.`);
    if (back) say(`A ball never landed, so your ${dollars(back)} is back.`);
  } catch (e) {
    // The next round tries again.
    console.warn("Could not collect:", e);
  } finally {
    draw();
  }
}

const joined = join().then(({ flyby, contracts }) => {
  me = new Player(flyby, contracts);
  look = startLook(flyby, contracts, (round) => clock.now() >= rests(round));
  purse = startMoney({
    flyby, me, signIn, name: "roulette", coins: ["TESTUSD"], say, sent: () => play("cashed"), collect: settle, changed: () => void again().catch(console.warn),
    inPlay: () => (atStake().length ? `${atStake().join(" and ")} comes on top.` : ""),
  });
  $("cash").onclick = () => void purse!.open();
  const player = me;
  const findComputers = async () => {
    const house: { app: string; bots: string[] } = await (await fetch("/house.json", { cache: "no-store" })).json();
    if (house.app === contracts.app) computers = house.bots.map(engineAddress);
  };
  let looked = -1;
  const watched = flyby.watch({
    contracts: [engineAddress(contracts.app), engineAddress(flyby.status.feeds[0]!.engine)],
    read: async () => {
      const { mark } = guess;
      const { isTold } = clock;
      const { round } = roundAt(clock.now());
      // The computers may sit down later than this page opens.
      if (!computers.length && round !== looked) {
        looked = round;
        await findComputers().catch(() => {});
      }
      const [now, funds, bets, ball, before] = await Promise.all([
        player.table(), player.funds(), player.bets(round, computers), player.ball(round), player.ball(round - 1),
      ]);
      return { mark, isTold, round, now, funds, bets, balls: [[round, ball], [round - 1, before]] as const };
    },
    show: ({ mark, isTold, round, now, funds, bets, balls }) => {
      table = now;
      for (const [of, ball] of balls) {
        const known = rounds.get(of);
        const seen = known ?? fresh();
        rounds.set(of, seen);
        seen.isThrown ||= !!ball;
        // A ball that is on its way here goes on from where it is.
        if (ball?.number !== undefined) seen.run ??= runTo(ball.number, known?.isThrown ? clock.now() - closes(of) : 0);
      }
      if (!guess.isOld(mark)) {
        money = funds.held;
        const seen = rounds.get(round)!;
        // Once it is told, this player collects.
        if (!seen.isTold) Object.assign(seen, bets);
        // Of a round whose bets were all taken back there is no ball.
        seen.isThrown = !!seen.run || (!!balls[0][1] && total(seen.all) > 0n);
        if (isTold && clock.now() < closes(round)) player.chips.read(round, bets.mine);
      }
      draw();
    },
    take: (events) => {
      let ours = false;
      for (const e of events) {
        const quote = PriceEvent.decode(e);
        // What was read before the first price may be of a round that is not on.
        if (!quote || !clock.isTold) ours = true;
        if (quote) clock.heard(quote.fields.at);
      }
      return ours;
    },
  });
  again = watched.again;

  void clock.told();
  signIn.onChange(() => void again());
  let tapped = chip;
  void tappedBefore(signIn, isTaken, say, (tap) => {
    tapped = chip = CHIPS.find((one) => one === tap.chip) ?? chip;
    pickChip(chip);
  }).then((tap) => tap && bet(tap.spot, tapped, tap.round));
  return { flyby, player };
});

const isTaken = (round: number) => takes(clock, round);

async function bet(spot: number, mine = chip, of?: number) {
  const round = of ?? (await roundNow(clock, say));
  if (round === undefined) return;
  // Before anything else: who does not sign in leaves nothing behind.
  if (!(await seated(signIn, { spot, chip: mine, round }, isTaken, say))) return;
  if (!(await isTaken(round))) {
    play("refused");
    return say("No more bets for this ball. The next round opens in a moment.");
  }
  const amount = inUnits(mine);
  if ((rounds.get(round)?.mine[spot] ?? 0n) + amount > most(spot)) {
    play("refused");
    return say(`No more than ${dollars(most(spot))} on ${spoken(spot)} in one round.`);
  }
  const on = (bets: readonly bigint[], more: bigint) => bets.map((bet, i) => (i === spot ? bet + more : bet));
  // One who has less than any chip gets new dollars.
  if (money !== undefined && money < amount && money >= LEAST) {
    play("refused");
    return say("Not enough left for that chip. Pick a smaller one.");
  }
  // It is down at once, and comes back if the session does not take it.
  const add = (more: bigint) => {
    const seen = rounds.get(round) ?? fresh();
    rounds.set(round, seen);
    Object.assign(seen, { all: on(seen.all, more), mine: on(seen.mine, more), asked: on(seen.asked, more) });
    if (money !== undefined) money -= more;
    draw();
  };
  play("chip");
  say("");
  let isReady = false;
  try {
    await guess.until(async () => {
      add(amount);
      const player = me ?? (await joined).player;
      if (await gift.ready()) say("Here are more test dollars.");
      isReady = true;
      played.add(round);
      await player.bet(round, spot, amount);
      const seen = rounds.get(round);
      if (seen) Object.assign(seen, { isThrown: true, asked: on(seen.asked, -amount) });
    }, () => add(-amount), () => again());
  } catch (e) {
    console.warn(e);
    play("refused");
    refused = { why: e, sum: amount + (refused.why === e ? refused.sum : 0n) };
    say(why(e, isReady, dollars(refused.sum)));
    if (isReady && isShort(e)) gift.ready().then(() => say("Your account is topped up. Tap again."), console.warn);
  }
}

/** Chips that went out together fail with the same error, and are told of in one sum. */
let refused: { why: unknown; sum: bigint } = { why: undefined, sum: 0n };

function why(e: unknown, isReady: boolean, sum: string) {
  if (isShort(e)) return isReady ? "Your account needs a free top-up first, so nothing was bet. Getting it now." : "Nothing was bet, as you have no test dollars yet.";
  if (e instanceof NotTaken) return plainly(e);
  if (refusal(e)) return whyNot((e as Error).message, sum);
  if (crowdedOut(e)) return "Too many calls from your network just now, so nothing was bet. Wait a few seconds, then tap again.";
  return isReady ? unanswered(e, `No answer for your last ${sum}. What is down shows on the table.`) : "The table didn't answer, so nothing was bet. Tap again.";
}

let current = -1;
let asked = 0;
let spun = -1;
setInterval(() => {
  const now = clock.now();
  const { round, isOpen, into } = roundAt(now);
  for (const [of, seen] of rounds) {
    if (of < round - 1) rounds.delete(of);
    else if (seen.run && !seen.isTold && now >= rests(of)) {
      land(of, seen);
      void settle();
    }
  }
  const seen = rounds.get(round);
  // Nothing on the session says that a round began. A ball that does not come is asked for.
  const thrown = isOpen ? round - 1 : round, ball = rounds.get(thrown);
  const isLate = !!ball?.isThrown && !ball.run && now - closes(thrown) > 1000 && performance.now() - asked > 1000;
  if (me && (round !== current || isLate)) {
    asked = performance.now();
    if (round !== current) void settle();
    current = round;
    again().catch(console.warn);
  }
  if (!isOpen && spun !== round && into < 12_000 && seen?.isThrown) {
    spun = round;
    play("spin");
    // It lies over the wheel, and this ball is theirs.
    if (total(seen.mine) && look?.covers(big.getBoundingClientRect())) look.close();
  }
  if (!document.hidden) gift.tick();
  draw();
}, 100);
draw();
