import { engineAddress, randomSeed, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { countUp } from "../../arrival.ts";
import { $, buttons, choices } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { Told, xlm } from "../../money.ts";
import { nameTag } from "../../names.ts";
import { startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { startCoin } from "./coin.ts";
import { type Flip, Flipper, hex, LandEvent, type Landed, LOST_MS, type Seat, STAKES, TossEvent } from "./flipper.ts";
import { startSounds } from "./sounds.ts";

const part = (name: string) => document.querySelector<HTMLElement>(name)!;
const name = (heads: boolean) => (heads ? "heads" : "tails");

const play = startSounds($<HTMLButtonElement>("mute"));
const coin = startCoin($<HTMLCanvasElement>("coin"));

let heads = true;
let stake = 5n * TOKEN;
let balance = 0n;
/** The money and the approval are both there. */
let ready = false;
let now: Awaited<ReturnType<Flipper["look"]>> | undefined;
let count: Awaited<ReturnType<Flipper["count"]>>;
/** This player's stake while they wait for a person. */
let seat: Seat | undefined;
/** The coin in the air, from the press on, with the seed that this browser gave it if it knows. The session says who has
 * the other side. */
let air: { heads: boolean; stake: bigint; since: number; seed: string; flip?: Flip } | undefined;
/** The last one that landed, and how many were won before it by leaving the stake on. */
let last: (Landed & { won: boolean; stake: bigint; ms: number; seed: string }) | undefined;
let row = 0;
/** The newest first. */
let past: { heads: boolean; won: boolean }[] = [];
/** Counts tosses and landings. What was read before one says nothing of the money after it. */
let turn = 0;

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "coinflip",
  name: "Coin flip",
  arrival: async () => (await joined, me.arrival(part(".money"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const down = (seat?.stake ?? 0n) + (air?.stake ?? 0n);
    return [balance ? `${xlm(balance)} XLM` : "", down ? `${xlm(down)} XLM on a flip` : ""].filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
const me = new Flipper(flyby, contracts);

/** Whoever waits on a side with this stake, but for this player. */
const waiting = (side: boolean, on = stake) =>
  now?.seats.find((one) => one.heads === side && one.stake === on && toBase58(one.player) !== toBase58(me.address));
/** Whether the next flip has somebody on the other side at once. */
const isMet = (on: bigint) => !!waiting(!heads, on) || on <= (now?.most ?? 0n);
/** What was won and could go on the next flip. */
const riding = () => (last?.won && !air && !seat ? 2n * last.stake : 0n);

const { on, say, draw } = buttons(
  () => [
    ...(balance >= TOKEN && !air ? ["out"] : []),
    ...(air || !now?.is_open ? [] : seat ? ["leave"] : [
      ...(isMet(stake) ? ["flip"] : []),
      ...(riding() && riding() <= balance && isMet(riding()) ? ["ride"] : []),
      ...(waiting(!heads) ? [] : ["wait"]),
    ]),
  ],
  () => {
    part(".money").hidden = !signIn.who;
    if (signIn.who) countUp($("balance"), balance, TOKEN, xlm);
    $("out").hidden = balance < TOKEN;
    const state = air ? "air" : seat ? "seat" : last ? (last.won ? "won" : "lost") : "";
    $("game").dataset.state = state;
    const sum = air ?? seat;
    $("what").textContent = sum ? `On ${name(sum.heads)}` : last?.won ? (row > 1 ? `Won, ${row} in a row` : "Won") : last ? "Lost" : "On this flip";
    $("sum").textContent = sum ? xlm(sum.stake) : last ? `${last.won ? "+" : "−"}${xlm(last.stake)}` : xlm(stake);
    $("flip").textContent = `Flip ${xlm(stake)} XLM`;
    $("ride").textContent = riding() ? `Leave it on: ${xlm(riding())}` : "Leave it on";
    $("ride").hidden = !!seat;
    $("leave").hidden = !seat;
    $("check").classList.toggle("known", !!last && last.heads !== null && !air);
    STAKES.forEach((one, i) => $("stakes").children[i]!.classList.toggle("waits", !!(waiting(true, one) || waiting(false, one))));
    for (const button of document.querySelectorAll<HTMLButtonElement>(".row button")) button.disabled = !!air || !!seat;
    const [link, ...line] = against();
    // Written anew only if it says something else, as the card of whoever is named may be open.
    if (String(line) !== part("#against").dataset.line) {
      part("#against").dataset.line = String(line);
      part("#against span").replaceChildren(...line.map((words, i) => (i === 1 ? nameTag(words) : words)));
    }
    $("wait").textContent = link;
    $("wait").hidden = !link;
    $("last").replaceChildren(...past.slice(0, 5).map((one) => {
      const item = document.createElement("li");
      item.textContent = one.heads ? "H" : "T";
      item.className = one.won ? "won" : "";
      item.ariaLabel = `${name(one.heads)}, ${one.won ? "won" : "lost"}`;
      return item;
    }));
    $("count").textContent = count?.flips ? `${count.heads.toLocaleString("en")} of ${count.flips.toLocaleString("en")} flips were heads` : "";
  },
  {
    NotHere: "The coin is on its way to Stellar. Try again in a few seconds.",
    InTheAir: "Your last coin hasn't landed yet.",
    SeatTaken: "Somebody else waits on that side now. Take the other one, and you flip against them.",
    BankTooSmall: "That's more than our computer takes right now. Try a smaller amount, or wait for a person.",
  },
);

/** What the link says, and before it, who has the other side: words, their address, and words. */
function against(): [link: string, ...line: string[]] {
  if (!now) return [""];
  if (!now.is_open) return ["", "The coin is on its way to Stellar."];
  if (seat) return ["", `Waiting for a person on ${name(!seat.heads)} with ${xlm(seat.stake)} XLM`];
  if (air) {
    const other = air.flip && me.other(air.flip);
    return other ? ["", "Against ", other] : ["", air.flip ? "Against our computer" : ""];
  }
  const rival = waiting(!heads);
  if (rival) return ["", "Against ", toBase58(rival.player), `, who waits on ${name(!heads)}`];
  const same = waiting(heads);
  if (same) return [`Take ${name(!heads)}`, "", toBase58(same.player), ` waits on ${name(heads)} too.`];
  return ["Wait for a person", stake <= now.most ? "Against our computer." : now.most >= TOKEN ? `Our computer takes up to ${xlm(now.most)} XLM right now.` : "Our computer is out of XLM right now."];
}

/** For who cannot see it on the screen. */
function heard(text: string) {
  $("said").textContent = text;
  return "";
}

const side = choices($("sides"), [true, false], heads, (one) => (one ? "Heads" : "Tails"), (one) => {
  heads = one;
  coin.lay(one);
  draw();
});
const amount = choices($("stakes"), STAKES, stake, xlm, (one) => {
  [stake, last] = [one, undefined];
  draw();
});

/** What was pressed, for a page that starts over for whoever signs in. */
const pressed = (id: string) => JSON.stringify({ id, heads, stake: String(stake) });
signInFirst(signIn, document, "#flip, #wait", pressed, () => {});

/** Sees to it that whoever pressed has the stake. */
async function has(on: bigint) {
  if (!ready) {
    say("Getting your test money");
    await signIn.moneyAgain(say);
    await again();
    say("");
  }
  if (balance < on) throw new Told(`You have ${xlm(balance)} XLM.`);
}

async function toss(on: bigint, isRide = false) {
  await has(on);
  if (!isRide) row = 0;
  const was = { balance, last };
  const seed = randomSeed();
  const mine = air = { heads, stake: on, since: performance.now(), seed: hex(seed) };
  turn++;
  [balance, last] = [balance - on, undefined];
  coin.toss();
  play("toss");
  say("");
  draw();
  try {
    await me.flip(heads, on, seed);
  } catch (e) {
    if (air === mine) {
      [air, balance, last] = [undefined, was.balance, was.last];
      coin.drop(heads);
      void again();
    }
    throw e;
  }
  void again();
  return "";
}

/** Shows how this player's coin landed, once. */
let landing: string | undefined;
async function land({ flip, heads: up }: Landed) {
  const id = toBase58(flip.player.seed);
  if (landing === id) return;
  landing = id;
  const mine = me.side(flip);
  const ms = air ? performance.now() - air.since : 0;
  const seed = air?.seed || me.waits?.seed || "";
  me.waits = undefined;
  if (up === null) {
    air = seat = undefined;
    turn++;
    coin.drop(mine);
    play("back");
    say("The coin never landed, and your stake is back.");
  } else {
    const won = up === mine;
    if (!air) coin.toss();
    air ??= { heads: mine, stake: flip.stake, since: performance.now(), seed };
    air.flip = flip;
    seat = undefined;
    draw();
    await coin.land(up, won ? "won" : "lost");
    air = undefined;
    turn++;
    last = { flip, heads: up, won, stake: flip.stake, ms, seed };
    row = won ? row + 1 : 0;
    past.unshift({ heads: up, won });
    past = past.slice(0, 5);
    if (won) balance += 2n * flip.stake;
    play(won ? "won" : "lost", { row });
    say(heard(`${up ? "Heads" : "Tails"}. ${won ? `You won ${xlm(flip.stake)} XLM.` : `You lost ${xlm(flip.stake)} XLM.`}`));
  }
  draw();
  void again();
}

on("flip", "", () => toss(stake));
on("ride", "", () => toss(riding(), true));
on("wait", "", async () => {
  if (waiting(heads)) {
    heads = !heads;
    side(heads);
    coin.lay(heads);
    return "";
  }
  await has(stake);
  [last, row] = [undefined, 0];
  const seed = randomSeed();
  const mine = { heads, stake, seed: hex(seed), since: Date.now() };
  // Kept before it is sent, as somebody can come at once.
  me.waits = mine;
  try {
    await me.flip(heads, stake, seed, true);
  } catch (e) {
    me.waits = undefined;
    throw e;
  }
  // Somebody may have come with the call.
  if (!air && me.waits) seat = mine;
  await again();
  return "";
});
on("leave", "", async () => {
  const { heads, stake } = seat!;
  try {
    await me.leave(heads, stake);
  } catch (e) {
    // Somebody came first, and the coin is in the air.
    if ((e as Error).message !== "NobodyWaits") throw e;
    return "";
  }
  me.waits = seat = undefined;
  await again();
  return `Your ${xlm(stake)} XLM are back.`;
});
on("out", "Cashing out", async () => {
  await payable(flyby.status.network, await signIn.need(), flyby.status.tokens[0]!.stellar, say);
  return cashOut(me, flyby, again);
});

const { again } = flyby.watch({
  contracts: [engineAddress(contracts.app)],
  read: async () => {
    const waits = me.waits, before = turn;
    const stakes = [...new Set([...STAKES, ...(waits ? [waits.stake] : [])])];
    const [found, all, held, approved] = await Promise.all([
      me.look(stakes), me.count(), ...(signIn.who ? [me.balance(), me.approved()] as const : [0n, false] as const),
    ]);
    const isMine = !!waits && found.seats.some((one) => one.heads === waits.heads && one.stake === waits.stake && toBase58(one.player) === toBase58(me.address));
    // It may be over, and this page have missed it.
    const seed = waits && !isMine ? waits.seed : air?.flip && !found.flip ? me.seedIn(air.flip) : undefined;
    const done = seed ? await me.landed(seed) : undefined;
    return { found, all, held, approved, waits, isMine, done, before };
  },
  show: ({ found, all, held, approved, waits, isMine, done, before }) => {
    [now, count, ready] = [found, all, approved && held >= TOKEN];
    if (waits?.seed === me.waits?.seed && !air) {
      seat = isMine ? waits : undefined;
      if (waits && !isMine && !done && Date.now() - waits.since > 2 * LOST_MS) me.waits = undefined;
    }
    if (found.flip && me.isMine(found.flip)) up(found.flip);
    if (done) void land(done);
    // What came of a coin shows only once it lies there.
    if (!air && before === turn) balance = held;
    draw();
  },
  take: (events) => {
    for (const e of events) {
      const { flip } = TossEvent.decode(e)?.fields ?? {};
      if (flip && me.isMine(flip)) up(flip);
      const landed = LandEvent.decode(e)?.fields;
      if (landed && me.isMine(landed.flip)) void land(landed);
    }
    return true;
  },
});

/** The session has this player's coin in the air. */
function up(flip: Flip) {
  if (toBase58(flip.player.seed) === landing) return;
  if (!air) {
    // Somebody came for one who waited, or the page was opened just now.
    air = { heads: me.side(flip), stake: flip.stake, since: performance.now(), seed: me.waits?.seed ?? "" };
    [seat, me.waits, last] = [undefined, undefined, undefined];
    turn++;
    side(heads = air.heads);
    coin.toss();
    play("toss");
  }
  air.flip = flip;
  draw();
}
setInterval(() => {
  if (!air && !me.waits) return;
  // An event can be missed.
  void again();
  if (air?.flip && performance.now() - air.since > LOST_MS + 1000) me.giveBack(air.flip).catch(console.warn);
}, 2000);

$("proof").addEventListener("beforetoggle", async (e) => {
  if ((e as ToggleEvent).newState !== "open" || !last) return;
  const tell = (text: string, state: string) => {
    $("verdict").textContent = text;
    $("proof").dataset.state = state;
  };
  tell("Checking", "");
  const one = last;
  try {
    if (!one.seed) throw new Told("This page was opened after the coin went up, so it can't check it.");
    const { value, seed, key, asked, answered, isRight } = await me.proof(one, one.seed);
    if (one !== last) return tell("You have flipped again. Open the proof of the new flip.", "");
    $("value").innerHTML = [...value].map((digit) => `<i class="hex">${digit}</i>`).join("");
    $("rule").innerHTML = `It begins with <b>${value[0]}</b>. From 0 to 7 is heads, and from 8 to f is tails.`;
    $("whose").textContent = one.flip.rival ? "Both browsers' seeds, as one" : "Your browser's seed";
    $("seed").textContent = seed;
    $("key").textContent = key;
    $("blocks").textContent = `Asked in block ${asked.toLocaleString("en")}, answered in block ${answered.toLocaleString("en")}. The answer was here ${(one.ms / 1000).toFixed(2)} s after the coin went up`;
    if (isRight) tell("This flip checks out. The seed and the operator's key could give no other number. Your browser worked it out just now.", "right");
    else tell("This flip does not check out. The seed and the operator's key do not give this number.", "wrong");
  } catch (why) {
    console.warn(why);
    tell(why instanceof Told ? why.message : "The session doesn't answer, so it can't be checked right now.", "");
  }
});

/** Whoever is signed in finds the money there before the first press. */
const prepare = () => signIn.who && again().then(() => (ready ? undefined : signIn.money(say).then(again))).catch(console.warn);
signIn.onChange(prepare);
say("");
draw();
const wanted = signIn.wanted();
if (wanted) {
  const { id, heads: one, stake: xlms }: { id: string; heads: boolean; stake: string } = JSON.parse(wanted);
  [heads, stake] = [one, BigInt(xlms)];
  side(heads);
  amount(stake);
  coin.lay(heads);
  again().then(() => pressAgain($(id), () => {})).catch(console.warn);
} else prepare();
