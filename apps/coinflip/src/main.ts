import { engineAddress, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { countUp } from "../../arrival.ts";
import { $, buttons, choices } from "../../buttons.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { Told, xlm } from "../../money.ts";
import { nameTag } from "../../names.ts";
import { startMoney } from "../../panel.ts";
import { sayDraw } from "../../secrets.ts";
import { pageOf, startSignIn } from "../../signin.ts";
import { isSure } from "../../why.ts";
import { startCoin } from "./coin.ts";
import { began, type Done, type Flip, Flipper, GONE_MS, idOf, LandEvent, type Landed, LOST_MS, type Older, type Sent, STAKES, START, TossEvent, type Waiting } from "./flipper.ts";
import { startSounds } from "./sounds.ts";
import { fromLink, linkTo } from "./stakes.ts";

const part = (name: string) => document.querySelector<HTMLElement>(name)!;
const name = (heads: boolean) => (heads ? "heads" : "tails");

const play = startSounds($<HTMLButtonElement>("mute"));
const coin = startCoin($<HTMLCanvasElement>("coin"));

let { heads, stake } = fromLink(location.search);
let balance = 0n;
/** The money and the approval are both there. */
let ready = false;
/** Their first money is here, or was. */
let hadFirst = false;
let now: Awaited<ReturnType<Flipper["look"]>> | undefined;
let count: Awaited<ReturnType<Flipper["count"]>>;
/** This player's stake while they wait for a person, as the session has it: they may have left it from another device. */
let seat: Waiting | undefined;
/** What was pressed before the sign-in is still to be pressed again. */
let isWanted = false;
/** A stake is on its way to the session. */
let sending = false;
/** The last stake that this page sent. Another tab may have seen its end, and forgotten what the browser kept. */
let own: Sent | undefined;
/** A flip or a stake that the session no longer has and whose end is not found, and since when. */
let gone: { id: string; at: number } | undefined;
/** The coin in the air. The session says who has the other side. `sent` is when its stake went out, if this page sent it. */
let air: { heads: boolean; stake: bigint; since: number; sent?: number; flip?: Flip } | undefined;
/** Whom somebody pressed to flip against, or the bot if there's no `rival`, until they are signed in and that press goes on. */
let chosen: { rival?: string } | undefined;
/** What was said of the link to a stake. */
let shared: string | undefined;
/** The last one that landed, until another stake is picked. */
let last: Done | undefined;
/** The same until the next one lands, also after a reload: it can be checked. */
let done: Done | undefined;
/** When each of those went up that this page has seen from the start and that landed within QUICK_MS. */
let quick: number[] = [];
/** This player's coin in the air at an older version of this contract. */
let behind: { app: ContractAddress; flip: Flip } | undefined;
let row = 0;
/** The newest first. */
let past: { heads: boolean; won: boolean }[] = [];
/** Counts tosses and landings. What was read before one says nothing of the money after it. */
let turn = 0;

const joined = join();
const QUICK_MS = 5000;

/** Before the player's keys are read. */
const signIn = startSignIn({
  app: "coinflip",
  name: "Coin flip",
  arrival: async () => (await joined, me.arrival(part(".money"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  keeps: "Your XLM and your flips are kept by this browser. Withdraw before you clear its data.",
  stays: () => {
    const down = (seat?.stake ?? 0n) + (air?.stake ?? 0n) + (behind?.flip.stake ?? 0n);
    return [balance ? `${xlm(balance)} XLM` : "", down ? `${xlm(down)} XLM on a flip` : ""].filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
const me = new Flipper(flyby, contracts);
done = me.done;
void me.readKey();

/** Whoever waits on a side with this stake, but for this player. */
const others = () => now?.seats.filter((one) => toBase58(one.player) !== toBase58(me.address)) ?? [];
const waiting = (side: boolean, on = stake) => others().find((one) => one.heads === side && one.stake === on);
/** Whether they have that much. Whoever has no test money yet gets it at the press. */
const has = (on: bigint) => !ready || on <= balance;
/** Somebody who waits with another stake, as the link beside their name takes it. */
let elsewhere: ReturnType<typeof waiting>;
/** Whether the next flip has somebody on the other side at once. */
const isMet = (on: bigint) => !!waiting(!heads, on) || on <= (now?.most ?? 0n);
/** Whether a person can come for the stake that waits. */
const isShared = () => !!seat && !seat.app && !!now?.is_open;
/** What was won and could go on the next flip. */
const riding = () => (last?.won && !air && !seat ? 2n * last.stake : 0n);

const { on, say, draw } = buttons(
  () => [
    ...(signIn.who ? ["out"] : []),
    // Also once the coin has gone home, or their stake would stay behind.
    ...(seat ? ["leave", ...(isShared() ? ["share"] : [])] : air || !now?.is_open ? [] : [
      ...(isMet(stake) && has(stake) ? ["flip"] : []),
      ...(riding() && riding() <= balance && isMet(riding()) ? ["ride"] : []),
      ...(waiting(!heads) || !has(stake) ? [] : [waiting(heads) ? "take" : "wait"]),
      "join",
    ]),
  ],
  (busy) => {
    if (shared && !isShared()) {
      if ($("notice").textContent === shared) say("");
      shared = undefined;
    }
    part(".money").hidden = !signIn.who;
    if (signIn.who) countUp($("balance"), balance, TOKEN, xlm);
    $("out").hidden = !signIn.who;
    const state = air ? "air" : seat ? "seat" : last ? (last.won ? "won" : "lost") : "";
    $("game").dataset.state = state;
    const sum = air ?? seat;
    $("what").textContent = sum ? `On ${name(sum.heads)}` : last?.won ? (row > 1 ? `Won, ${row} in a row` : "Won") : last ? "Lost" : "On this flip";
    $("sum").textContent = sum ? xlm(sum.stake) : last ? `${last.won ? "+" : "−"}${xlm(last.stake)}` : xlm(stake);
    $("flip").textContent = `Flip ${xlm(stake)} XLM`;
    $("ride").textContent = riding() ? `Flip all ${xlm(riding())} again` : "Flip it all again";
    $("ride").hidden = !!seat;
    $("leave").hidden = !seat;
    $("share").hidden = !($("flip").hidden = isShared());
    document.title = title();
    $("check").classList.toggle("known", !!done && !air);
    write("#fast", air || seat ? [] : speed());
    STAKES.forEach((one, i) => {
      const waits = !!(waiting(true, one) || waiting(false, one)), button = $("stakes").children[i]!;
      button.classList.toggle("waits", waits);
      button.ariaLabel = waits ? `${xlm(one)}, somebody waits` : null;
    });
    for (const button of document.querySelectorAll<HTMLButtonElement>(".row button")) button.disabled = busy || isWanted || !!air || !!seat;
    const [links, ...line] = against();
    write("#against span", line);
    $("take").textContent = `Take ${name(!heads)}`;
    for (const id of ["take", "wait", "join"] as const) $(id).hidden = !links.includes(id);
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
    NotHere: "The game is moving to Stellar right now. Try again in a few seconds.",
    InTheAir: "Your last coin hasn't landed yet.",
    SeatTaken: "Somebody else waits on that side now. Take the other one, and you flip against them.",
    BankTooSmall: "That's more than our bot takes right now. Try a smaller amount, or wait for a person.",
  },
);

/** Words, somebody's address, and words. Written anew only if they say something else, as the card of whoever is named may be
 * open. */
function write(box: string, line: string[]) {
  if (String(line) === (part(box).dataset.line ?? "")) return;
  part(box).dataset.line = String(line);
  part(box).replaceChildren(...line.map((words, i) => (i === 1 ? nameTag(words) : words)));
}

const TITLE = document.title;
/** Whoever waits for a person may be in another tab. */
function title() {
  if (!air && isShared()) return "Waiting for a person: Coin flip";
  const { flip } = air ?? last ?? {};
  if (!flip?.rival) return TITLE;
  return `${air ? "Your coin is in the air" : `You ${last!.won ? "won" : "lost"} ${xlm(flip.stake)} XLM`}: Coin flip`;
}

/** Who the last flip was against, how soon the session answered, and how many flips landed within QUICK_MS. Before the
 * first one, why it is here. */
function speed(): string[] {
  if (!done) return ["The random number comes after your stake, usually in under a second once you're in, and your browser can check it."];
  const { flip, ms } = done, other = me.other(flip), rest: string[] = [];
  if (ms !== undefined) {
    rest.push(`Answered in ${(ms / 1000).toFixed(2)} s.`);
    if (quick.length > 1) rest.push(`${quick.length} flips within ${QUICK_MS / 1000} seconds.`);
  }
  return other ? ["Against ", other, [".", ...rest].join(" ")] : rest.length ? [rest.join(" ")] : [];
}

/** Which links there are, and before them, who has the other side: words, their address, and words. */
function against(): [links: ("take" | "wait" | "join")[], ...line: string[]] {
  if (!now) return [[]];
  if (seat?.app) return [[], `Your ${xlm(seat.stake)} XLM still wait in an older version of this game. Stop waiting to get them back.`];
  if (!now.is_open) return [[], seat ? `The game is moving to Stellar right now, so nobody can join. Stop waiting to get your ${xlm(seat.stake)} XLM back.` : "The game is moving to Stellar right now."];
  if (seat && !air) return [[], `Waiting for a person on ${name(!seat.heads)} with ${xlm(seat.stake)} XLM`];
  if (air) {
    const other = air.flip && me.other(air.flip);
    return other ? [[], "Against ", other] : [[], air.flip ? "Against our bot" : ""];
  }
  elsewhere = others().find((one) => one.stake !== stake && has(one.stake));
  const theirs = elsewhere && [toBase58(elsewhere.player), ` waits on ${name(elsewhere.heads)} with ${xlm(elsewhere.stake)} XLM.`] as const;
  // Why it can't be flipped comes first, whoever waits.
  if (!has(stake)) return theirs ? [["join"], `You have ${xlm(balance)} XLM. `, ...theirs] : [[], `You have ${xlm(balance)} XLM. Pick a smaller stake.`];
  const rival = waiting(!heads);
  if (rival) return [[], "Against ", toBase58(rival.player), `, who waits on ${name(!heads)}`];
  const bot = stake <= now.most ? "" : now.most >= TOKEN ? `Our bot takes up to ${xlm(now.most)} XLM right now.` : "Our bot is out of XLM right now.";
  const same = waiting(heads), first = bot && `${bot} `;
  if (same) return [["take"], first, toBase58(same.player), ` waits on ${name(heads)} too.`];
  if (theirs) return [["join", "wait"], first, ...theirs];
  if (signIn.who && hadFirst && balance < TOKEN) return [["wait"], `You have no test XLM. Your next flip gets you ${START}.`];
  return [["wait"], bot || "Against our bot."];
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

/** Whoever is on the other side of this. */
const rival = (heads: boolean, on: bigint) => {
  const one = waiting(!heads, on);
  return one && toBase58(one.player);
};
/** What was pressed, for a page that starts over for whoever signs in. */
function pressed(id: string) {
  chosen = id === "flip" ? { rival: rival(heads, stake) } : undefined;
  return JSON.stringify({ id, heads, stake: String(stake), ...chosen });
}
/** What they pressed is not to be had any more. */
const off = () => {
  chosen = undefined;
  say("That changed while you logged in, so nothing was sent. Choose again.");
};
signInFirst({
  get who() { return signIn.who; },
  need: (wanted) => signIn.need(wanted).catch((why) => {
    chosen = undefined;
    throw why;
  }),
}, document, "#flip, #wait", pressed, off);

/** Sees to it that whoever pressed has the stake. */
async function pays(on: bigint) {
  if (!ready) {
    say("Getting your test money");
    await signIn.moneyAgain(say);
    await readAll();
    say("");
  }
  if (balance < on) throw new Told(`You have ${xlm(balance)} XLM. Pick a smaller stake, or add some from Stellar under "Your money".`);
}

/** Sends a stake. Its secret is kept before, as somebody can come at once and the answer can get lost. */
async function send(heads: boolean, stake: bigint, waits = false) {
  sending = true;
  const before = me.sent;
  try {
    const sent = own = me.sent = await me.note(heads, stake);
    if (air) air.sent = performance.now();
    await me.flip(sent, waits);
  } catch (e) {
    // Without an answer it may still land.
    if (isSure(e)) me.sent = before;
    throw e;
  } finally {
    sending = false;
  }
}

async function toss(heads: boolean, on: bigint, isRide = false) {
  const { rival: other } = chosen ?? { rival: rival(heads, on) };
  chosen = undefined;
  await pays(on);
  const was = { balance, last };
  // The money can take seconds, and the sign-in longer.
  if (other !== rival(heads, on)) throw new Told(other ? "That person isn't waiting any more, so nothing was sent. Choose again."
    : "Somebody sat down on the other side meanwhile, so nothing was sent. Flip again to play against them.");
  if (!isRide) row = 0;
  const mine = air = { heads, stake: on, since: performance.now() } as NonNullable<typeof air>;
  turn++;
  [balance, last] = [balance - on, undefined];
  coin.toss();
  play("toss");
  say("");
  draw();
  try {
    await send(heads, on);
  } catch (e) {
    // The session told of it, so only the answer is missing.
    if (mine.flip) return "";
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

/** The newest flip of this player's that has come down. */
let landing: Flip | undefined;
/** Whether it began before that one, or before the one in the air. A slow answer can still tell of it. */
const isOver = (flip: Flip) => [landing, air?.flip].some((newer) => newer && flip.at < newer.at) || (!!air && !air.flip && !isOwn(flip));
/** What this browser sent for it. */
const sentFor = (flip: Flip) => [me.sent, own].find((one) => one?.hash === me.hashIn(flip));
/** What came of a coin that never landed. */
function ended(landed: Landed) {
  const won = me.hasWon(landed), { flip } = landed;
  if (won === undefined) return "Your stake is back.";
  return won ? `The other side didn't open its secret within an hour, so you won ${xlm(flip.stake)} XLM.`
    : `Your browser didn't open its secret within an hour, so ${flip.rival ? "the other side" : "our bot"} got your ${xlm(flip.stake)} XLM.`;
}
/** Shows how this player's coin landed, once. */
async function land(landed: Landed) {
  const { flip, heads: up } = landed;
  if (landing && idOf(landing) === idOf(flip)) return;
  const isIts = (one?: Sent) => one?.hash === me.hashIn(flip);
  const sent = sentFor(flip);
  if (isOver(flip)) {
    if (isIts(me.sent)) me.sent = undefined;
    if (up === null) say(`An earlier coin never landed. ${ended(landed)}`);
    return;
  }
  landing = flip;
  const mine = me.side(flip);
  const landedAt = performance.now(), since = air?.since ?? landedAt;
  const ms = air?.sent === undefined || !isOwn(flip) ? undefined : landedAt - air.sent;
  if (up === null) {
    done = me.done = undefined;
    over("Your last coin never landed, so there's nothing to check.");
    air = seat = undefined;
    turn++;
    coin.drop(mine);
    play("back");
    say(`The coin never landed. ${ended(landed)}`);
  } else {
    const won = up === mine;
    if (!air) coin.toss();
    air ??= { heads: mine, stake: flip.stake, since: performance.now() };
    air.flip = flip;
    seat = undefined;
    draw();
    await coin.land(up, won ? "won" : "lost");
    air = undefined;
    turn++;
    last = done = me.done = { flip, heads: up, won, stake: flip.stake, ms, sent };
    over("You have flipped again. Open the proof of the new flip.");
    quick = ms === undefined ? [] : [...quick, since].filter((one) => landedAt - one < QUICK_MS);
    row = won ? row + 1 : 0;
    past.unshift({ heads: up, won });
    past = past.slice(0, 5);
    if (won) balance += 2n * flip.stake;
    play(won ? "won" : "lost", { row });
    say(heard(`${up ? "Heads" : "Tails"}. ${won ? `You won ${xlm(flip.stake)} XLM.` : `You lost ${xlm(flip.stake)} XLM.`}`));
  }
  // Only now, or a page that is loaded again while the coin comes down would not know of it.
  if (isIts(me.sent)) me.sent = undefined;
  draw();
  void again();
}

on("flip", "", () => toss(heads, stake));
on("ride", "", () => toss(heads, riding(), true));
on("take", "", async () => {
  heads = !heads;
  side(heads);
  coin.lay(heads);
  return "";
});
on("join", "", async () => {
  // Whom the line named when it was pressed.
  [heads, stake, last] = [!elsewhere!.heads, elsewhere!.stake, undefined];
  side(heads);
  amount(stake);
  coin.lay(heads);
  return "";
});
on("wait", "", async () => {
  // The session can show another side by the time that the money is here.
  const [on, amount] = [heads, stake];
  await pays(amount);
  [last, row] = [undefined, 0];
  balance -= amount;
  turn++;
  try {
    await send(on, amount, true);
  } catch (e) {
    const { message } = e as Error;
    if (message !== "SeatTaken") {
      void again();
      throw e;
    }
    await again();
    // The seat may be this player's, from a try that got no answer.
    if (!seat) throw e;
    return "";
  }
  await again();
  return "";
});
on("share", "", async () => {
  const { origin, pathname } = location, link = origin + pathname + linkTo(!seat!.heads, seat!.stake);
  try {
    await navigator.clipboard.writeText(link);
    shared = "Link copied. Whoever opens it can flip against you.";
  } catch {
    shared = `Send them this link: ${link}`;
  }
  return isShared() ? shared : "";
});
on("leave", "", async () => {
  const { heads, stake, app } = seat!;
  const isIts = (one?: Sent) => !app && one?.heads === heads && one.stake === stake;
  try {
    await me.leave(seat!);
  } catch (e) {
    // It may still come back, and its flip would be looked for in vain.
    if (!isSure(e) && isIts(me.sent)) me.sent = { ...me.sent!, left: true };
    // Somebody came first, and the coin is in the air.
    void again();
    if ((e as Error).message !== "NobodyWaits") throw e;
    return "";
  }
  if (isIts(me.sent)) me.sent = undefined;
  await again();
  return `Your ${xlm(stake)} XLM are back.`;
});
const { open } = startMoney({ flyby, me, signIn, name: "coinflip", coins: ["XLM"], say, changed: () => void again().catch(console.warn), inPlay: () => [
  air || seat ? `${xlm((air ?? seat)!.stake)} XLM is on the coin.` : "",
  behind ? `${xlm(behind.flip.stake)} XLM is still in the air in an older version of this game.` : "",
].filter(Boolean).join(" ") });
$("out").onclick = () => void open();

const { again } = flyby.watch({
  contracts: [engineAddress(contracts.app)],
  read: async () => {
    const [sent, before, isSending] = [me.sent, turn, sending];
    const stakes = [...new Set([...STAKES, ...(sent ? [sent.stake] : [])])];
    const [found, old, all, held, approved] = await Promise.all([
      me.look(stakes), me.older(), me.count(), ...(signIn.who ? [me.balance(), me.approved()] as const : [0n, false] as const),
    ]);
    const seats = found.seats.filter((one) => toBase58(one.player) === toBase58(me.address));
    const { flip } = found;
    // Neither of these, it may be over, and this page have missed it.
    const isThere = !!sent && (seats.some((one) => one.heads === sent.heads && one.stake === sent.stake) || (!!flip && me.hashIn(flip) === sent.hash));
    const ask = sent && !isThere && !isSending ? sent : flip ? undefined : air?.flip;
    let isOld = false;
    const done = ask && await me.landed(ask, undefined, () => { isOld = true; });
    // What it won may be newer than what was read before.
    const money = done ? await me.balance() : held;
    return { found, all, held: money, approved, before, done, seat: seats[0] ?? old?.seat, old, lost: done ? undefined : ask, isOld };
  },
  show: ({ found, all, held, approved, before, done, seat: mine, old, lost, isOld }) => {
    [now, count, ready] = [found, all, approved && held >= TOKEN];
    if (before === turn) {
      seat = mine;
      // What came of a coin shows only once it lies there.
      if (!air) balance = done && !isOver(done.flip) && done.heads !== null && me.hasWon(done) ? held - 2n * done.flip.stake : held;
    }
    if (found.flip) up(found.flip);
    follow(old);
    if (done) void land(done);
    if (lost) miss(lost, isOld);
    else gone = undefined;
    draw();
  },
  take: (events) => {
    for (const e of events) {
      const { flip } = TossEvent.decode(e)?.fields ?? {};
      // One from another tab has taken its stake off the balance, which has to be read.
      if (flip && me.isMine(flip)) seat || isOwn(flip) ? up(flip) : void again();
      const landed = LandEvent.decode(e)?.fields;
      if (landed && me.isMine(landed.flip)) void land(landed);
    }
    return true;
  },
});

/** Whether this page sent it. */
const isOwn = (flip: Flip) => me.hashIn(flip) === own?.hash;

/** Tells of a coin at an older version of this contract, and how it landed. */
function follow(old?: Older) {
  if (old?.flip && !behind) say(`Your ${xlm(old.flip.stake)} XLM are still in the air in an older version of this game. If that coin never lands, they come back.`);
  behind = old?.flip && { app: old.app, flip: old.flip };
  if (behind) reveal(behind.flip, behind.app);
  if (old?.isOld) say("Your last flip in an older version of this game was longer ago than this session keeps, so we can't tell how it ended. Your balance is right either way.");
  if (!old?.landed) return;
  const { flip, heads } = old.landed;
  const won = me.hasWon(old.landed);
  say(heads === null ? `Your last coin never landed in an older version of this game. ${ended(old.landed)}`
    : `${heads ? "Heads" : "Tails"} in an older version of this game. You ${won ? "won" : "lost"} ${xlm(flip.stake)} XLM.`);
  void again();
}

/** Gives a flip up whose end is not found, or the page would wait for it for ever. */
function miss(lost: Sent | Flip, isOld: boolean) {
  const sent = "hash" in lost ? lost : undefined;
  const id = sent?.hash ?? idOf(lost as Flip);
  if (sending) return;
  if (gone?.id !== id) gone = { id, at: Date.now() };
  // One that got no answer may still go up.
  const isOver = !!air || !sent || sent.left || Date.now() - sent.since > 2 * LOST_MS;
  if (!isOver || Date.now() - gone.at < GONE_MS) return;
  if (sent && sent.hash === me.sent?.hash) me.sent = undefined;
  gone = undefined;
  if (air) {
    coin.drop(air.heads);
    air = undefined;
    turn++;
  }
  say(sent?.left ? `Your ${xlm(sent.stake)} XLM are back.`
    : isOld ? "Your last flip is older than this session keeps, so we can't tell how it ended. Your balance is right either way."
    : "We can't find how your last flip ended, or whether it happened. Your balance is right either way.");
  void again();
}

/** The session has this player's coin in the air. */
function up(flip: Flip) {
  // Also another tab's. What this page is sending gets refused, and then that one shows.
  if ((landing && idOf(flip) === idOf(landing)) || isOver(flip)) return;
  if (!air) {
    // Somebody came for one who waited, or the page was opened just now. This page can't tell when it went up.
    air = { heads: me.side(flip), stake: flip.stake, since: performance.now() };
    [seat, last] = [undefined, undefined];
    turn++;
    side(heads = air.heads);
    coin.toss();
    play("toss");
  }
  air.flip = flip;
  reveal(flip);
  draw();
}
/** The coin whose secret is on its way, and when that began. */
let opening: { id: string; since: number } | undefined;
/** Opens this browser's secret as soon as the operator has given its part. Without that the coin can't land. */
function reveal(flip: Flip, app?: ContractAddress) {
  if (opening?.id === idOf(flip)) return;
  const mine = opening = { id: idOf(flip), since: performance.now() };
  me.open(flip, app).catch((e) => {
    console.warn(e);
    if (landing && idOf(landing) === mine.id) return;
    say(e instanceof Told ? e.message : "The session hasn't taken your secret yet, and the coin can't land without it. This page tries again.");
    // The next look tries again, unless this browser doesn't have the secret.
    if (opening === mine && (!(e instanceof Told) || e.cause)) opening = undefined;
  });
}
setInterval(() => {
  if (!air && !seat && !me.sent && !behind) return;
  // An event can be missed.
  void again();
  if (air?.flip && performance.now() - air.since > LOST_MS + 1000) me.giveBack(air.flip).catch(console.warn);
  if (behind && Date.now() - began(behind.flip) > LOST_MS + 1000) me.giveBack(behind.flip, behind.app).catch(console.warn);
}, 2000);

/** This opening of the proof. What was asked for in an earlier one says nothing any more. */
let shown: object | undefined;
function tell(text: string, state: string) {
  $("verdict").textContent = text;
  $("proof").dataset.state = state;
}
/** What an open proof says is of a flip that is not the last one any more. */
function over(why: string) {
  if (!shown) return;
  shown = undefined;
  tell(why, "");
}
$("proof").addEventListener("beforetoggle", async (e) => {
  const one = done, mine = shown = (e as ToggleEvent).newState === "open" ? {} : undefined;
  if (!mine || !one) return;
  const isShown = () => shown === mine;
  tell("Checking", "");
  $("operator").textContent = one.flip.rival ? ""
    : "The operator also runs the bot you flip against. It gave its part without knowing your secret, but it could refuse to take the secret of a flip that you've won.";
  $("stellar").textContent = "Looking";
  try {
    if (!one.sent) throw new Told("This page didn't send this flip, so it can't check it.");
    const { value, part: theirs, secrets, key, asked, answered, opened, is } = await me.proof(one, one.sent);
    if (!isShown()) return;
    $("value").innerHTML = [...value].map((digit) => `<i class="hex">${digit}</i>`).join("");
    $("rule").innerHTML = `It begins with <b>${value[0]}</b>. From 0 to 7 is heads, and from 8 to f is tails.`;
    $("part").textContent = theirs;
    $("whose").textContent = one.flip.rival ? "Both browsers' secrets" : "Your browser's secret";
    $("secrets").textContent = secrets.join(" ");
    $("key").textContent = key;
    $("blocks").textContent = `Asked in block ${asked.toLocaleString("en")}, the operator's part in ${answered.toLocaleString("en")}, the ${one.flip.rival ? "last secret" : "secret"} in ${opened.toLocaleString("en")}${one.ms === undefined ? "" : `. It had landed ${(one.ms / 1000).toFixed(2)} s after your stake was sent`}`;
    tell(...sayDraw(is, "This flip"));
    void compare(one, value, isShown);
  } catch (why) {
    console.warn(why);
    if (!isShown()) return;
    tell(why instanceof Told ? why.message : "The session doesn't answer, so it can't be checked right now.", "");
    if (why instanceof Told && onTestnet) $("verdict").replaceChildren(why.message, " Stellar keeps one hash of all flips. ", itsContract());
  }
});

const itsContract = () => Object.assign(document.createElement("a"), { href: pageOf(contracts.home), target: "_blank", rel: "noreferrer", textContent: "See its contract" });
const onTestnet = flyby.status.network.passphrase.startsWith("Test");
/** Tells whether Stellar has this flip, as soon as it does and while the proof is open. */
async function compare(one: Done, value: string, isShown: () => boolean) {
  while (isShown()) {
    let isDone = true, hash: string | undefined;
    const text = await me.onStellar(one, value).then((all) => {
      if (!all) {
        isDone = false;
        return "It isn't there yet. Stellar gets a hash of all flips about once a minute, and this page looks again until it does.";
      }
      if (all.isRight === undefined) {
        isDone = false;
        return "Not all flips are here yet, so this can't be compared. This page looks again until they are.";
      }
      hash = all.hash;
      const { number, flips, isRight } = all, many = (n: bigint) => n.toLocaleString("en");
      return isRight ? `This was flip ${many(number)}. Stellar keeps one hash of all ${many(flips)} so far, and your browser has just come to the same one with this flip in it:`
        : `The session says this was flip ${many(number)}, and what Stellar has of all ${many(flips)} so far does not fit that:`;
    }).catch((e) => {
      console.warn(e);
      isDone = e instanceof Told;
      return e instanceof Told ? e.message : "Stellar doesn't answer right now, and this page looks again until it does.";
    });
    if (!isShown()) return;
    $("stellar").replaceChildren(text, ...(hash ? [` ${hash} `, ...(onTestnet ? [itsContract()] : [])] : []));
    if (isDone) return;
    await new Promise((done) => setTimeout(done, 3000));
  }
}

/** With the first read, whose answer lets them press. */
const readAll = () => again();
/** Whoever is signed in finds the money there before the first press. */
const prepare = () => signIn.who && readAll().then(() => (ready ? undefined : signIn.money(say).then(again))).then(() => {
  hadFirst = true;
  draw();
}).catch(console.warn);
signIn.onChange(prepare);
say("");
coin.lay(heads);
draw();
const wanted = signIn.wanted();
if (wanted) {
  const { id, heads: one, stake: xlms, rival }: { id: string; heads: boolean; stake: string; rival?: string } = JSON.parse(wanted);
  [heads, stake, isWanted] = [one, BigInt(xlms), true];
  if (id === "flip") chosen = { rival };
  side(heads);
  amount(stake);
  coin.lay(heads);
  draw();
  readAll().then(() => pressAgain($(id), off)).catch(console.warn).finally(() => {
    [isWanted, chosen] = [false, undefined];
    draw();
  });
} else prepare();
